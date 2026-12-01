import { beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { hashPassword, type AuthAccount, type AuthRepository, type RefreshSession, type VerificationPurpose } from '../src/auth/auth.js';
import type { SmsSender } from '../src/sms/africas-talking.js';
import type { CreateRiderInput, CreateVehicleInput, DirectoryRepository, RiderSummary, VehicleSummary } from '../src/resources/directory.js';
import type { ChatConfiguration } from '../src/resources/chat.js';
import { MapsServiceError, type MapsRepository } from '../src/resources/maps.js';
import { OperationsRuleError, type AssignmentSummary, type ExpenseSummary, type OperationsRepository, type RiderWorkspaceSummary, type TripSummary, type WorkSessionSummary } from '../src/resources/operations.js';
import type { ProvisionSaccoInput, SaccoRepository, SaccoSummary } from '../src/resources/saccos.js';

const accessTokenSecret = 'auth-test-secret-that-is-long-enough-to-sign-access-tokens';
const password = 'secure-test-password';
const phoneNumber = '+254712345678';
let passwordHash: string;

const activeAccount: AuthAccount = {
  id: 'user-1',
  fullName: 'Test SACCO Admin',
  phoneNumber,
  email: 'admin@example.com',
  emailVerifiedAt: new Date('2026-01-01T00:00:00.000Z'),
  passwordHash: '',
  role: 'SACCO_ADMIN',
  saccoId: 'sacco-1',
  saccoName: 'Test SACCO',
  saccoStatus: 'ACTIVE',
  status: 'ACTIVE',
};

function createTestApi(
  role: AuthAccount['role'] = 'SACCO_ADMIN',
  saccoRepository?: SaccoRepository,
  directoryRepository?: DirectoryRepository,
  operationsRepository?: OperationsRepository,
  mapsRepository?: MapsRepository,
  chatConfiguration?: ChatConfiguration,
) {
  let account: AuthAccount = {
    ...activeAccount,
    passwordHash,
    role,
    saccoId: role === 'PLATFORM_ADMIN' ? null : activeAccount.saccoId,
    saccoName: role === 'PLATFORM_ADMIN' ? null : activeAccount.saccoName,
    saccoStatus: role === 'PLATFORM_ADMIN' ? null : activeAccount.saccoStatus,
  };
  const sessions: RefreshSession[] = [];
  const additionalAccounts = new Map<string, AuthAccount>();
  const verificationCodes: Array<{
    id: string;
    userId: string;
    purpose: VerificationPurpose;
    codeHash: string;
    expiresAt: Date;
    createdAt: Date;
    attempts: number;
    consumedAt: Date | null;
  }> = [];
  let latestSmsCode = '';
  let latestEmailCode = '';
  let latestEmailInvitation: { email: string; riderName: string; saccoName: string } | null = null;
  let emailDeliveryFailure = false;
  const revokedAll = vi.fn(async () => undefined);
  const repository: AuthRepository = {
    async findUserByPhone(phone) {
      return phone === account.phoneNumber
        ? account
        : [...additionalAccounts.values()].find((candidate) => candidate.phoneNumber === phone) ?? null;
    },
    async findUserByEmail(email) {
      return email.toLowerCase() === account.email?.toLowerCase()
        ? account
        : [...additionalAccounts.values()].find((candidate) => candidate.email?.toLowerCase() === email.toLowerCase()) ?? null;
    },
    async findUserById(id) {
      return id === account.id ? account : additionalAccounts.get(id) ?? null;
    },
    async findRefreshSession(tokenHash) {
      return sessions.find((session) => session.id === tokenHash) ?? null;
    },
    async createRefreshSession(userId, tokenHash, expiresAt) {
      sessions.push({
        id: tokenHash,
        userId,
        expiresAt,
        revokedAt: null,
        user: account,
      });
    },
    async rotateRefreshSession(currentId, userId, tokenHash, expiresAt) {
      const previous = sessions.find((session) => session.id === currentId);
      if (!previous || previous.revokedAt || previous.expiresAt <= new Date()) return false;
      previous.revokedAt = new Date();
      sessions.push({
        id: tokenHash,
        userId,
        expiresAt,
        revokedAt: null,
        user: account,
      });
      return true;
    },
    async revokeRefreshSession(tokenHash) {
      const session = sessions.find((item) => item.id === tokenHash);
      if (session) session.revokedAt = new Date();
    },
    async revokeAllRefreshSessions(userId) {
      revokedAll();
      for (const session of sessions) {
        if (session.userId === userId) session.revokedAt = new Date();
      }
    },
    async createVerificationCode(input) {
      verificationCodes.push({ ...input, createdAt: new Date(), attempts: 0, consumedAt: null });
    },
    async findLatestVerificationCode(userId, purpose) {
      const code = verificationCodes
        .filter((entry) => entry.userId === userId && entry.purpose === purpose && !entry.consumedAt)
        .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())[0];
      return code ? { id: code.id, createdAt: code.createdAt } : null;
    },
    async countRecentVerificationCodes(userId, purpose, since) {
      return verificationCodes.filter((entry) =>
        entry.userId === userId && entry.purpose === purpose && entry.createdAt >= since).length;
    },
    async consumeVerificationCode(id, codeHash, now) {
      const code = verificationCodes.find((entry) => entry.id === id);
      if (!code || code.consumedAt || code.expiresAt <= now || code.attempts >= 5 || code.codeHash !== codeHash) {
        if (code && !code.consumedAt && code.expiresAt > now && code.attempts < 5) code.attempts += 1;
        return false;
      }
      code.consumedAt = now;
      return true;
    },
    async setUserPassword(userId, nextPasswordHash, activate) {
      if (userId === account.id) {
        account = { ...account, passwordHash: nextPasswordHash, ...(activate ? { status: 'ACTIVE' as const } : {}) };
      }
    },
    async setUserEmail(userId, email) {
      if (userId === account.id) account = { ...account, email, emailVerifiedAt: null };
      const additional = additionalAccounts.get(userId);
      if (additional) additionalAccounts.set(userId, { ...additional, email, emailVerifiedAt: null });
    },
    async markEmailVerified(userId, verifiedAt) {
      if (userId === account.id) account = { ...account, emailVerifiedAt: verifiedAt };
      const additional = additionalAccounts.get(userId);
      if (additional) additionalAccounts.set(userId, { ...additional, emailVerifiedAt: verifiedAt });
    },
  };
  const defaultSaccoRepository: SaccoRepository = {
    async listSaccos() { return []; },
    async createSacco() { throw new Error('SACCO provisioning is not used in these tests.'); },
  };
  const defaultDirectoryRepository: DirectoryRepository = {
    async listRiders() { return { data: [], nextCursor: null }; },
    async createRider() { throw new Error('Directory methods are not used in this test.'); },
    async updateRider() { throw new Error('Directory methods are not used in this test.'); },
    async deactivateRider() { throw new Error('Directory methods are not used in this test.'); },
    async anonymizeSuspendedRider() { throw new Error('Directory methods are not used in this test.'); },
    async listVehicles() { return { data: [], nextCursor: null }; },
    async createVehicle() { throw new Error('Directory methods are not used in this test.'); },
  };
  const defaultOperationsRepository: OperationsRepository = {
    async listAssignments() { return []; },
    async createAssignment() { throw new Error('Operations are not used in this test.'); },
    async endAssignment() { return null; },
    async getRiderWorkspace() { return { assignment: null, workSession: null }; },
    async startWorkSession() { throw new Error('Operations are not used in this test.'); },
    async endWorkSession() { return null; },
    async listTrips() { return []; },
    async listSaccoTrips() { return []; },
    async listExpenses() { return []; },
    async createExpense() { throw new Error('Operations are not used in this test.'); },
    async listLocationUpdates() { return { data: [], nextCursor: null }; },
    async getOperationsSummary() {
      return {
        completedTrips: 0,
        grossFares: '0.00',
        expenses: 0,
        expenseTotal: '0.00',
        netAfterExpenses: '0.00',
        activeShifts: 0,
      };
    },
    async createLocationUpdates() { return { created: 0 }; },
    async startTrip() { throw new Error('Operations are not used in this test.'); },
    async completeTrip() { return null; },
  };
  const defaultMapsRepository: MapsRepository = {
    async searchPlaces() { return []; },
    async getRoutes() { return []; },
    async getTile() {
      return {
        body: new Uint8Array(),
        contentType: 'image/png',
        cacheControl: 'public, max-age=604800',
        etag: null,
        expires: null,
        lastModified: null,
      };
    },
  };

  const app = createApp({
    allowedOrigins: ['http://localhost:3000'],
    database: { async ping() {} },
    auth: repository,
    saccos: saccoRepository ?? defaultSaccoRepository,
    directory: directoryRepository ?? defaultDirectoryRepository,
    maps: mapsRepository ?? defaultMapsRepository,
    operations: operationsRepository ?? defaultOperationsRepository,
    accessTokenSecret,
    chat: chatConfiguration,
    smsSender: {
      async send(_phoneNumber, message) {
        const code = message.match(/code: (\d{6})/)?.[1];
        if (!code) throw new Error('Verification code missing from test message.');
        latestSmsCode = code;
      },
    } satisfies SmsSender,
    emailSender: {
      async sendVerificationCode(_email, code) {
        if (emailDeliveryFailure) throw new Error('Configured test email delivery failure.');
        latestEmailCode = code;
      },
      async sendRiderInvitation(email, riderName, saccoName) {
        if (emailDeliveryFailure) throw new Error('Configured test email delivery failure.');
        latestEmailInvitation = { email, riderName, saccoName };
      },
    },
  });

  return {
    app,
    sessions,
    revokedAll,
    getLastOtpCode() {
      return latestSmsCode;
    },
    getLastEmailCode() {
      return latestEmailCode;
    },
    getLastEmailInvitation() {
      return latestEmailInvitation;
    },
    setEmailVerifiedAt(value: Date | null) {
      account = { ...account, emailVerifiedAt: value };
    },
    setAccountEmail(value: string | null) {
      account = { ...account, email: value };
    },
    setEmailDeliveryFailure(value: boolean) {
      emailDeliveryFailure = value;
    },
    setAccountStatus(status: AuthAccount['status']) {
      account = { ...account, status };
    },
    setSaccoStatus(status: AuthAccount['saccoStatus']) {
      account = { ...account, saccoStatus: status };
    },
    setSaccoId(saccoId: string | null) {
      account = { ...account, saccoId };
    },
    setAdditionalAccount(additional: AuthAccount) {
      additionalAccounts.set(additional.id, additional);
    },
  };
}

async function signInAsRider(app: ReturnType<typeof createTestApi>['app'], getLastOtpCode: () => string) {
  const challenge = await request(app)
    .post('/api/v1/auth/login')
    .send({ phoneNumber, password });
  if (challenge.status !== 202) return challenge;
  return request(app)
    .post('/api/v1/auth/login/verify')
    .send({ phoneNumber, code: getLastOtpCode() });
}

beforeAll(async () => {
  passwordHash = await hashPassword(password);
});

describe('authentication endpoints', () => {
  it('requires email confirmation and a fresh email code for every email sign-in', async () => {
    const { app, getLastEmailCode, setEmailVerifiedAt } = createTestApi();
    setEmailVerifiedAt(null);

    const requested = await request(app)
      .post('/api/v1/auth/email/verification/request')
      .send({ email: 'admin@example.com' });
    expect(requested.status).toBe(202);

    const confirmed = await request(app)
      .post('/api/v1/auth/email/verify')
      .send({ email: 'admin@example.com', code: getLastEmailCode() });
    expect(confirmed.status).toBe(204);

    const challenge = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'ADMIN@example.com', password });
    expect(challenge.status).toBe(202);
    expect(challenge.body.verificationChannel).toBe('email');
    expect(challenge.body).not.toHaveProperty('accessToken');

    const verified = await request(app)
      .post('/api/v1/auth/login/email/verify')
      .send({ email: 'admin@example.com', code: getLastEmailCode() });
    expect(verified.status).toBe(200);
    expect(verified.body.user.email).toBe('admin@example.com');

    const replay = await request(app)
      .post('/api/v1/auth/login/email/verify')
      .send({ email: 'admin@example.com', code: getLastEmailCode() });
    expect(replay.status).toBe(401);
  });

  it('retains the phone login flow for accounts with email', async () => {
    const { app, getLastOtpCode } = createTestApi();
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });

    expect(login.status).toBe(200);
    expect(login.body.user.email).toBe('admin@example.com');
    expect(getLastOtpCode()).toBe('');
  });

  it('lets an existing phone account add and verify an email before email sign-in', async () => {
    const { app, getLastEmailCode, setAccountEmail } = createTestApi();
    setAccountEmail(null);
    const phoneLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });
    expect(phoneLogin.status).toBe(200);

    const added = await request(app)
      .post('/api/v1/auth/email/add')
      .set('Authorization', `Bearer ${phoneLogin.body.accessToken}`)
      .send({ email: 'new-address@example.com' });
    expect(added.status).toBe(202);

    const confirmed = await request(app)
      .post('/api/v1/auth/email/verify')
      .send({ email: 'new-address@example.com', code: getLastEmailCode() });
    expect(confirmed.status).toBe(204);

    const challenge = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'new-address@example.com', password });
    expect(challenge.status).toBe(202);
    expect(challenge.body.verificationChannel).toBe('email');
  });

  it('reports email delivery failure without losing the legacy phone-login recovery path', async () => {
    const { app, setAccountEmail, setEmailDeliveryFailure } = createTestApi();
    setAccountEmail(null);
    setEmailDeliveryFailure(true);
    const phoneLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });

    const response = await request(app)
      .post('/api/v1/auth/email/add')
      .set('Authorization', `Bearer ${phoneLogin.body.accessToken}`)
      .send({ email: 'new-address@example.com' });

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('EMAIL_UPDATE_DELIVERY_FAILED');
    expect(response.body.error.message).toMatch(/added/);
  });

  it('requires a valid SMS code before issuing a rider session', async () => {
    const { app, getLastOtpCode } = createTestApi('RIDER');
    const challenge = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });

    expect(challenge.status).toBe(202);
    expect(challenge.body.verificationRequired).toBe(true);
    expect(challenge.body).not.toHaveProperty('accessToken');

    const invalid = await request(app)
      .post('/api/v1/auth/login/verify')
      .send({ phoneNumber, code: '000000' });
    expect(invalid.status).toBe(401);

    const verified = await request(app)
      .post('/api/v1/auth/login/verify')
      .send({ phoneNumber, code: getLastOtpCode() });
    expect(verified.status).toBe(200);
    expect(verified.body.accessToken).toEqual(expect.any(String));

    const replay = await request(app)
      .post('/api/v1/auth/login/verify')
      .send({ phoneNumber, code: getLastOtpCode() });
    expect(replay.status).toBe(401);
  });

  it('activates invited riders only after a valid code and a rider-chosen password', async () => {
    const { app, getLastOtpCode, setAccountStatus } = createTestApi('RIDER');
    setAccountStatus('INVITED');
    const requested = await request(app)
      .post('/api/v1/auth/activation/request')
      .send({ phoneNumber });
    expect(requested.status).toBe(202);

    const activated = await request(app)
      .post('/api/v1/auth/activation/complete')
      .send({
        phoneNumber,
        code: getLastOtpCode(),
        password: 'a-new-secure-rider-password-123',
      });

    expect(activated.status).toBe(204);

    const oldPassword = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });
    expect(oldPassword.status).toBe(401);
    const newPassword = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password: 'a-new-secure-rider-password-123' });
    expect(newPassword.status).toBe(202);
  });

  it('activates invited riders with an email code and password', async () => {
    const { app, getLastEmailCode, setAccountStatus, setEmailVerifiedAt } = createTestApi('RIDER');
    setAccountStatus('INVITED');
    setEmailVerifiedAt(null);
    const requested = await request(app)
      .post('/api/v1/auth/email/verification/request')
      .send({ email: 'admin@example.com' });
    expect(requested.status).toBe(202);

    const activated = await request(app)
      .post('/api/v1/auth/activation/email/complete')
      .send({
        email: 'admin@example.com',
        code: getLastEmailCode(),
        password: 'a-new-secure-rider-password-123',
      });
    expect(activated.status).toBe(204);

    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'admin@example.com', password: 'a-new-secure-rider-password-123' });
    expect(login.status).toBe(202);
    expect(login.body.verificationChannel).toBe('email');
  });

  it('requires phone verification before changing a rider password and revokes refresh sessions', async () => {
    const { app, getLastOtpCode, sessions } = createTestApi('RIDER');
    const login = await signInAsRider(app, getLastOtpCode);
    const authorization = { Authorization: `Bearer ${login.body.accessToken}` };

    const requested = await request(app)
      .post('/api/v1/auth/password/change/request')
      .set(authorization);
    expect(requested.status).toBe(202);

    const changed = await request(app)
      .post('/api/v1/auth/password/change/complete')
      .set(authorization)
      .send({ code: getLastOtpCode(), password: 'another-new-secure-rider-password-456' });
    expect(changed.status).toBe(204);
    expect(sessions.every((session) => session.revokedAt !== null)).toBe(true);
  });

  it('limits verification-code guesses to five attempts', async () => {
    const { app, getLastOtpCode } = createTestApi('RIDER');
    await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await request(app)
        .post('/api/v1/auth/login/verify')
        .send({ phoneNumber, code: getLastOtpCode() === '999999' ? '000000' : '999999' });
      expect(response.status).toBe(401);
    }
    const locked = await request(app)
      .post('/api/v1/auth/login/verify')
      .send({ phoneNumber, code: getLastOtpCode() });
    expect(locked.status).toBe(401);
  });

  it('normalizes Kenyan phone numbers and returns an access token without exposing password data', async () => {
    const { app } = createTestApi();
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber: '0712 345 678', password });

    expect(login.status).toBe(200);
    expect(login.body.user).toEqual({
      id: 'user-1',
      fullName: 'Test SACCO Admin',
      phoneNumber,
      email: 'admin@example.com',
      emailVerified: true,
      role: 'SACCO_ADMIN',
      saccoId: 'sacco-1',
      saccoName: 'Test SACCO',
    });
    expect(login.body).not.toHaveProperty('passwordHash');
    expect(login.body.accessToken).toEqual(expect.any(String));

    const profile = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${login.body.accessToken}`);
    expect(profile.status).toBe(200);
    expect(profile.body.user.id).toBe('user-1');
  });

  it('returns the same unauthorized error for unknown accounts and incorrect passwords', async () => {
    const { app } = createTestApi();
    const wrongPassword = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password: 'wrong-password' });
    const unknownUser = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber: '+254722222222', password });

    expect(wrongPassword.status).toBe(401);
    expect(unknownUser.status).toBe(401);
    expect(wrongPassword.body).toEqual(unknownUser.body);
  });

  it('keeps unknown accounts and incorrect passwords indistinguishable', async () => {
    const { app } = createTestApi();
    const wrongPassword = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password: 'wrong-password' });
    const unknownUser = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber: '+254722222222', password });

    expect(wrongPassword.status).toBe(401);
    expect(unknownUser.status).toBe(401);
    expect(wrongPassword.body).toEqual(unknownUser.body);
    expect(wrongPassword.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('explains account and SACCO access problems only after the password is verified', async () => {
    const suspendedAccount = createTestApi();
    suspendedAccount.setAccountStatus('SUSPENDED');
    const accountResponse = await request(suspendedAccount.app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });
    expect(accountResponse.status).toBe(403);
    expect(accountResponse.body.error.code).toBe('ACCOUNT_SUSPENDED');

    const inactiveAccount = createTestApi();
    inactiveAccount.setAccountStatus('INVITED');
    const inactiveResponse = await request(inactiveAccount.app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });
    expect(inactiveResponse.status).toBe(403);
    expect(inactiveResponse.body.error.code).toBe('ACCOUNT_NOT_ACTIVE');

    const suspendedSacco = createTestApi();
    suspendedSacco.setSaccoStatus('SUSPENDED');
    const saccoResponse = await request(suspendedSacco.app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });
    expect(saccoResponse.status).toBe(403);
    expect(saccoResponse.body.error.code).toBe('SACCO_SUSPENDED');

    const unlinkedAccount = createTestApi();
    unlinkedAccount.setSaccoId(null);
    const unlinkedResponse = await request(unlinkedAccount.app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });
    expect(unlinkedResponse.status).toBe(403);
    expect(unlinkedResponse.body.error.code).toBe('SACCO_NOT_LINKED');

    const invalidPassword = await request(suspendedAccount.app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password: 'wrong-password' });
    expect(invalidPassword.status).toBe(401);
    expect(invalidPassword.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('rejects invalid access tokens and accounts suspended after the token was issued', async () => {
    const { app, setAccountStatus } = createTestApi();
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });

    const invalid = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', 'Bearer invalid.token.value');
    expect(invalid.status).toBe(401);

    setAccountStatus('SUSPENDED');
    const suspended = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${login.body.accessToken}`);
    expect(suspended.status).toBe(401);
  });

  it('rotates refresh tokens and prevents reuse of the replaced token', async () => {
    const { app, revokedAll } = createTestApi();
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });
    const refreshed = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: login.body.refreshToken });

    expect(refreshed.status).toBe(200);
    expect(refreshed.body.refreshToken).not.toBe(login.body.refreshToken);

    const replayed = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: login.body.refreshToken });
    expect(replayed.status).toBe(401);
    expect(revokedAll).toHaveBeenCalledOnce();
  });

  it('revokes a refresh token on logout', async () => {
    const { app, sessions } = createTestApi();
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });
    const response = await request(app)
      .post('/api/v1/auth/logout')
      .send({ refreshToken: login.body.refreshToken });

    expect(response.status).toBe(204);
    expect(sessions[0].revokedAt).toBeInstanceOf(Date);
  });

  it('rejects extra login fields and malformed credentials', async () => {
    const { app } = createTestApi();
    const response = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password, role: 'PLATFORM_ADMIN' });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('INVALID_REQUEST');
  });
});

describe('SACCO provisioning', () => {
  it('allows only platform administrators to provision a SACCO and its initial administrator', async () => {
    let provisioned: ProvisionSaccoInput | undefined;
    const record: SaccoSummary = {
      id: 'new-sacco',
      name: 'Nairobi Riders SACCO',
      registrationNumber: null,
      phoneNumber: '+254722222222',
      operatingArea: 'Nairobi',
      status: 'ACTIVE',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      administrator: {
        id: 'sacco-admin',
        fullName: 'SACCO Manager',
        phoneNumber: '+254711111111',
        email: 'manager@example.com',
      },
    };
    const saccoRepository: SaccoRepository = {
      async listSaccos() { return [record]; },
      async createSacco(input) {
        provisioned = input;
        return record;
      },
    };
    const { app: platformApp } = createTestApi('PLATFORM_ADMIN', saccoRepository);
    const login = await request(platformApp)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });
    const created = await request(platformApp)
      .post('/api/v1/saccos')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .send({
        name: 'Nairobi Riders SACCO',
        registrationNumber: '',
        phoneNumber: '0722 222 222',
        operatingArea: 'Nairobi',
        adminFullName: 'SACCO Manager',
        adminPhoneNumber: '0711 111 111',
        adminEmail: 'manager@example.com',
        adminPassword: 'A-unique-temporary-password-937!',
      });

    expect(created.status).toBe(201);
    expect(created.body.data.registrationNumber).toBeNull();
    expect(provisioned?.registrationNumber).toBeNull();
    expect(provisioned?.phoneNumber).toBe('+254722222222');
    expect(provisioned?.adminPhoneNumber).toBe('+254711111111');
    expect(provisioned?.adminPasswordHash).not.toBe('A-unique-temporary-password-937!');

    const { app: saccoAdminApp } = createTestApi('SACCO_ADMIN', saccoRepository);
    const saccoAdminLogin = await request(saccoAdminApp)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });
    const forbidden = await request(saccoAdminApp)
      .get('/api/v1/saccos')
      .set('Authorization', `Bearer ${saccoAdminLogin.body.accessToken}`);
    expect(forbidden.status).toBe(403);
  });

  it('rejects duplicate SACCO registration or administrator phone numbers', async () => {
    const saccoRepository: SaccoRepository = {
      async listSaccos() { return []; },
      async createSacco() {
        const error = new Error('Unique constraint violation.');
        Object.assign(error, { code: 'P2002' });
        throw error;
      },
    };
    const { app } = createTestApi('PLATFORM_ADMIN', saccoRepository);
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });
    const response = await request(app)
      .post('/api/v1/saccos')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .send({
        name: 'Nairobi Riders SACCO',
        registrationNumber: 'CS12345',
        adminFullName: 'SACCO Manager',
        adminPhoneNumber: '+254711111111',
        adminEmail: 'manager@example.com',
        adminPassword: 'A-unique-temporary-password-937!',
      });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('ALREADY_EXISTS');
  });

  it('lets a new SACCO administrator create an immediately active workspace without an existing account', async () => {
    let provisioned: ProvisionSaccoInput | undefined;
    const record: SaccoSummary = {
      id: 'self-registered-sacco',
      name: 'Westlands Riders SACCO',
      registrationNumber: 'CS12345',
      phoneNumber: '+254722222222',
      operatingArea: 'Nairobi',
      status: 'ACTIVE',
      createdAt: new Date('2026-03-01T00:00:00.000Z'),
      administrator: {
        id: 'self-registered-admin',
        fullName: 'SACCO Owner',
        phoneNumber: '+254711111111',
        email: 'owner@example.com',
      },
    };
    const saccoRepository: SaccoRepository = {
      async listSaccos() { return []; },
      async createSacco(input) {
        provisioned = input;
        return record;
      },
    };
    const { app, getLastEmailCode } = createTestApi('SACCO_ADMIN', saccoRepository);
    const response = await request(app)
      .post('/api/v1/saccos/register')
      .send({
        name: record.name,
        registrationNumber: 'CS 12345',
        phoneNumber: '0722 222 222',
        operatingArea: 'Nairobi',
        adminFullName: record.administrator.fullName,
        adminPhoneNumber: '0711 111 111',
        adminEmail: 'owner@example.com',
        adminPassword: 'A-unique-workspace-password-937!',
      });

    expect(response.status).toBe(201);
    expect(response.body.data.status).toBe('ACTIVE');
    expect(response.body.verificationRequired).toBe(true);
    expect(getLastEmailCode()).toMatch(/^\d{6}$/);
    expect(provisioned?.actor).toBeUndefined();
    expect(provisioned?.registrationNumber).toBe('CS12345');
    expect(provisioned?.phoneNumber).toBe('+254722222222');
    expect(provisioned?.adminPhoneNumber).toBe('+254711111111');
    expect(provisioned?.adminPasswordHash).not.toBe('A-unique-workspace-password-937!');
  });

  it('rejects invalid public SACCO registrations and reports duplicate details', async () => {
    const duplicateRepository: SaccoRepository = {
      async listSaccos() { return []; },
      async createSacco() {
        const error = new Error('Unique constraint violation.');
        Object.assign(error, { code: 'P2002' });
        throw error;
      },
    };
    const { app } = createTestApi('SACCO_ADMIN', duplicateRepository);
    const invalid = await request(app)
      .post('/api/v1/saccos/register')
      .send({
        name: 'Westlands Riders SACCO',
        adminFullName: 'SACCO Owner',
        adminPhoneNumber: 'not-a-phone',
        adminEmail: 'owner@example.com',
        adminPassword: 'short',
      });
    expect(invalid.status).toBe(400);

    const duplicate = await request(app)
      .post('/api/v1/saccos/register')
      .send({
        name: 'Westlands Riders SACCO',
        adminFullName: 'SACCO Owner',
        adminPhoneNumber: '+254711111111',
        adminEmail: 'owner@example.com',
        adminPassword: 'A-unique-workspace-password-937!',
      });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('ALREADY_EXISTS');
  });

  it('rate limits repeated public workspace registration attempts', async () => {
    const { app } = createTestApi();
    const clientIp = '198.51.100.12';

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await request(app)
        .post('/api/v1/saccos/register')
        .set('X-Forwarded-For', clientIp)
        .send({});
      expect(response.status).toBe(400);
    }

    const limited = await request(app)
      .post('/api/v1/saccos/register')
      .set('X-Forwarded-For', clientIp)
      .send({});
    expect(limited.status).toBe(429);
  });
});

describe('tenant-scoped rider and fleet directory', () => {
  it('derives rider tenant scope from the authenticated SACCO admin', async () => {
    let createInput: CreateRiderInput | undefined;
    let queriedSacco: string | undefined;
    const rider: RiderSummary = {
      id: 'rider-1',
      fullName: 'Rider One',
      phoneNumber: '+254733333333',
      email: 'rider@example.com',
      status: 'INVITED',
      createdAt: new Date('2026-02-01T00:00:00.000Z'),
    };
    const directoryRepository: DirectoryRepository = {
      async listRiders(saccoId) {
        queriedSacco = saccoId;
        return { data: [rider], nextCursor: null };
      },
      async createRider(input) {
        createInput = input;
        return rider;
      },
      async updateRider() { throw new Error('Not used in rider creation test.'); },
      async deactivateRider() { throw new Error('Not used in rider creation test.'); },
      async anonymizeSuspendedRider() { throw new Error('Not used in rider creation test.'); },
      async listVehicles() { return { data: [], nextCursor: null }; },
      async createVehicle() { throw new Error('Not used in rider test.'); },
    };
    const testApi = createTestApi('SACCO_ADMIN', undefined, directoryRepository);
    const { app, getLastEmailCode, getLastEmailInvitation } = testApi;
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });
    const authorization = { Authorization: `Bearer ${login.body.accessToken}` };

    const list = await request(app).get('/api/v1/riders?limit=25').set(authorization);
    expect(list.status).toBe(200);
    expect(queriedSacco).toBe('sacco-1');
    expect(list.body.data[0].phoneNumber).toBe('+254733333333');

    const created = await request(app)
      .post('/api/v1/riders')
      .set(authorization)
      .send({
        fullName: 'Rider One',
        phoneNumber: '0733 333 333',
        initialPassword: 'A-unique-rider-password-937!',
        saccoId: 'another-sacco',
      });
    expect(created.status).toBe(400);
    expect(createInput).toBeUndefined();

    const validCreate = await request(app)
      .post('/api/v1/riders')
      .set(authorization)
      .send({
        fullName: 'Rider One',
        phoneNumber: '0733 333 333',
        email: 'rider@example.com',
      });
    expect(validCreate.status).toBe(201);
      expect(getLastEmailCode()).toBe('');
      expect(getLastEmailInvitation()).toEqual({
        email: 'rider@example.com',
        riderName: 'Rider One',
        saccoName: 'Test SACCO',
      });
    expect(createInput?.saccoId).toBe('sacco-1');
    expect(createInput?.phoneNumber).toBe('+254733333333');
    expect(createInput?.passwordHash).toMatch(/^\$scrypt\$/);

      testApi.setAdditionalAccount({
        id: 'rider-1',
        fullName: 'Rider One',
        phoneNumber: '+254733333333',
        email: 'rider@example.com',
        emailVerifiedAt: null,
        passwordHash: createInput?.passwordHash ?? '',
        role: 'RIDER',
        saccoId: 'sacco-1',
        saccoName: 'Test SACCO',
        saccoStatus: 'ACTIVE',
        status: 'INVITED',
      });
      const requestedCode = await request(app)
        .post('/api/v1/auth/email/verification/request')
        .send({ email: 'rider@example.com' });
      expect(requestedCode.status).toBe(202);
      expect(getLastEmailCode()).toMatch(/^\d{6}$/);

      const activated = await request(app)
        .post('/api/v1/auth/activation/email/complete')
        .send({
          email: 'rider@example.com',
          code: getLastEmailCode(),
          password: 'a-new-secure-rider-password-123',
        });
      expect(activated.status).toBe(204);
  });

  it('updates an invited rider email with a no-code invitation', async () => {
    const riderAccount: AuthAccount = {
      id: 'rider-1',
      fullName: 'Rider One',
      phoneNumber: '+254733333333',
      email: null,
      emailVerifiedAt: null,
      passwordHash,
      role: 'RIDER',
      saccoId: 'sacco-1',
      saccoName: 'Test SACCO',
      saccoStatus: 'ACTIVE',
      status: 'INVITED',
    };
    const rider: RiderSummary = {
      id: riderAccount.id,
      fullName: riderAccount.fullName,
      phoneNumber: riderAccount.phoneNumber,
      email: 'rider@example.com',
      status: 'INVITED',
      createdAt: new Date('2026-02-01T00:00:00.000Z'),
    };
    let updateInput: Parameters<DirectoryRepository['updateRider']>[0] | undefined;
    let testApi: ReturnType<typeof createTestApi>;
    const directoryRepository: DirectoryRepository = {
      async listRiders() { return { data: [], nextCursor: null }; },
      async createRider() { throw new Error('Not used in rider update test.'); },
      async updateRider(input) {
        updateInput = input;
        testApi.setAdditionalAccount({ ...riderAccount, email: input.email, emailVerifiedAt: null });
        return rider;
      },
      async deactivateRider() { throw new Error('Not used in rider update test.'); },
      async anonymizeSuspendedRider() { throw new Error('Not used in rider update test.'); },
      async listVehicles() { return { data: [], nextCursor: null }; },
      async createVehicle() { throw new Error('Not used in rider update test.'); },
    };
    testApi = createTestApi('SACCO_ADMIN', undefined, directoryRepository);
    testApi.setAdditionalAccount(riderAccount);
    const login = await request(testApi.app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });

    const updated = await request(testApi.app)
      .patch('/api/v1/riders/rider-1')
      .set({ Authorization: `Bearer ${login.body.accessToken}` })
      .send({
        fullName: 'Rider One',
        phoneNumber: '0733 333 333',
        email: 'Rider@Example.com',
      });

    expect(updated.status).toBe(200);
    expect(updateInput).toMatchObject({
      riderId: 'rider-1',
      phoneNumber: '+254733333333',
      email: 'rider@example.com',
      saccoId: 'sacco-1',
      actorUserId: 'user-1',
    });
    expect(testApi.getLastEmailCode()).toBe('');
    expect(testApi.getLastEmailInvitation()).toEqual({
      email: 'rider@example.com',
      riderName: 'Rider One',
      saccoName: 'Test SACCO',
    });
    expect(updated.body.data.email).toBe('rider@example.com');
    expect(updated.body.message).toMatch(/create a password/);
  });

  it('deactivates riders using the authenticated SACCO scope', async () => {
    let deactivationInput: { riderId: string; saccoId: string; actorUserId: string } | undefined;
    const rider: RiderSummary = {
      id: 'rider-1',
      fullName: 'Rider One',
      phoneNumber: '+254733333333',
      email: 'rider@example.com',
      status: 'SUSPENDED',
      createdAt: new Date('2026-02-01T00:00:00.000Z'),
    };
    const directoryRepository: DirectoryRepository = {
      async listRiders() { return { data: [], nextCursor: null }; },
      async createRider() { throw new Error('Not used in rider deactivation test.'); },
      async updateRider() { throw new Error('Not used in rider deactivation test.'); },
      async deactivateRider(riderId, saccoId, actorUserId) {
        deactivationInput = { riderId, saccoId, actorUserId };
        return rider;
      },
      async anonymizeSuspendedRider() { throw new Error('Not used in rider deactivation test.'); },
      async listVehicles() { return { data: [], nextCursor: null }; },
      async createVehicle() { throw new Error('Not used in rider deactivation test.'); },
    };
    const { app } = createTestApi('SACCO_ADMIN', undefined, directoryRepository);
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });

    const deactivated = await request(app)
      .delete('/api/v1/riders/rider-1')
      .set({ Authorization: `Bearer ${login.body.accessToken}` });

    expect(deactivated.status).toBe(200);
    expect(deactivated.body.data.status).toBe('SUSPENDED');
    expect(deactivationInput).toEqual({
      riderId: 'rider-1',
      saccoId: 'sacco-1',
      actorUserId: 'user-1',
    });
  });

  it('anonymizes suspended riders using the authenticated SACCO scope', async () => {
    let anonymizationInput: { riderId: string; saccoId: string; actorUserId: string } | undefined;
    const directoryRepository: DirectoryRepository = {
      async listRiders() { return { data: [], nextCursor: null }; },
      async createRider() { throw new Error('Not used in rider anonymization test.'); },
      async updateRider() { throw new Error('Not used in rider anonymization test.'); },
      async deactivateRider() { throw new Error('Not used in rider anonymization test.'); },
      async anonymizeSuspendedRider(riderId, saccoId, actorUserId) {
        anonymizationInput = { riderId, saccoId, actorUserId };
        return 'ANONYMIZED';
      },
      async listVehicles() { return { data: [], nextCursor: null }; },
      async createVehicle() { throw new Error('Not used in rider anonymization test.'); },
    };
    const { app } = createTestApi('SACCO_ADMIN', undefined, directoryRepository);
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });

    const anonymized = await request(app)
      .delete('/api/v1/riders/rider-1/account')
      .set({ Authorization: `Bearer ${login.body.accessToken}` });

    expect(anonymized.status).toBe(200);
    expect(anonymized.body.data.id).toBe('rider-1');
    expect(anonymizationInput).toEqual({
      riderId: 'rider-1',
      saccoId: 'sacco-1',
      actorUserId: 'user-1',
    });
  });

  it('requires a rider to be suspended before account anonymization', async () => {
    const directoryRepository: DirectoryRepository = {
      async listRiders() { return { data: [], nextCursor: null }; },
      async createRider() { throw new Error('Not used in rider anonymization test.'); },
      async updateRider() { throw new Error('Not used in rider anonymization test.'); },
      async deactivateRider() { throw new Error('Not used in rider anonymization test.'); },
      async anonymizeSuspendedRider() { return 'NOT_SUSPENDED'; },
      async listVehicles() { return { data: [], nextCursor: null }; },
      async createVehicle() { throw new Error('Not used in rider anonymization test.'); },
    };
    const { app } = createTestApi('SACCO_ADMIN', undefined, directoryRepository);
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });

    const result = await request(app)
      .delete('/api/v1/riders/rider-1/account')
      .set({ Authorization: `Bearer ${login.body.accessToken}` });

    expect(result.status).toBe(409);
    expect(result.body.error.code).toBe('RIDER_NOT_SUSPENDED');
  });

  it('scopes vehicle registration to the current SACCO and restricts directory access to SACCO admins', async () => {
    let vehicleInput: CreateVehicleInput | undefined;
    const vehicle: VehicleSummary = {
      id: 'vehicle-1',
      registrationNumber: 'KCA 123A',
      type: 'MOTORCYCLE',
      status: 'ACTIVE',
      createdAt: new Date('2026-02-01T00:00:00.000Z'),
    };
    const directoryRepository: DirectoryRepository = {
      async listRiders() { return { data: [], nextCursor: null }; },
      async createRider() { throw new Error('Not used in vehicle test.'); },
      async updateRider() { throw new Error('Not used in vehicle test.'); },
      async deactivateRider() { throw new Error('Not used in vehicle test.'); },
      async anonymizeSuspendedRider() { throw new Error('Not used in vehicle test.'); },
      async listVehicles(saccoId) {
        expect(saccoId).toBe('sacco-1');
        return { data: [vehicle], nextCursor: null };
      },
      async createVehicle(input) {
        vehicleInput = input;
        return vehicle;
      },
    };
    const { app: adminApp } = createTestApi('SACCO_ADMIN', undefined, directoryRepository);
    const login = await request(adminApp)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });
    const authorization = { Authorization: `Bearer ${login.body.accessToken}` };
    const created = await request(adminApp)
      .post('/api/v1/vehicles')
      .set(authorization)
      .send({ registrationNumber: 'kca 123a', type: 'MOTORCYCLE', saccoId: 'foreign-sacco' });

    expect(created.status).toBe(400);
    const validCreate = await request(adminApp)
      .post('/api/v1/vehicles')
      .set(authorization)
      .send({ registrationNumber: 'kca 123a', type: 'MOTORCYCLE' });
    expect(validCreate.status).toBe(201);
    expect(vehicleInput?.saccoId).toBe('sacco-1');
    expect(vehicleInput?.normalizedRegistration).toBe('KCA123A');

    const { app: riderApp, getLastOtpCode } = createTestApi('RIDER', undefined, directoryRepository);
    const riderLogin = await signInAsRider(riderApp, getLastOtpCode);
    const forbidden = await request(riderApp)
      .get('/api/v1/vehicles')
      .set({ Authorization: `Bearer ${riderLogin.body.accessToken}` });
    expect(forbidden.status).toBe(403);
  });
});

describe('SACCO assignments and rider work sessions', () => {
  const assignment: AssignmentSummary = {
    id: 'assignment-1',
    status: 'ACTIVE',
    assignedAt: new Date('2026-11-05T05:00:00.000Z'),
    unassignedAt: null,
    rider: { id: 'user-1', fullName: 'Test SACCO Admin', phoneNumber },
    vehicle: { id: 'vehicle-1', registrationNumber: 'KCA 123A', type: 'MOTORCYCLE' },
  };
  const session: WorkSessionSummary = {
    id: 'session-1',
    startedAt: new Date('2026-11-05T05:15:00.000Z'),
    endedAt: null,
    status: 'ACTIVE',
    vehicle: assignment.vehicle,
  };

  it('scopes assignments to the admin SACCO and prevents ending an assignment during a shift', async () => {
    let createInput: Parameters<OperationsRepository['createAssignment']>[0] | undefined;
    const operationsRepository: OperationsRepository = {
      async listAssignments(saccoId) {
        expect(saccoId).toBe('sacco-1');
        return [assignment];
      },
      async createAssignment(input) {
        createInput = input;
        return assignment;
      },
      async endAssignment(input) {
        expect(input.saccoId).toBe('sacco-1');
        throw new OperationsRuleError('End the rider’s work session before ending this assignment.', 'CONFLICT');
      },
      async getRiderWorkspace() { return { assignment, workSession: session }; },
      async startWorkSession() { return session; },
      async endWorkSession() { return null; },
      async listTrips() { return []; },
      async listSaccoTrips(saccoId, limit) {
        expect({ saccoId, limit }).toEqual({ saccoId: 'sacco-1', limit: 100 });
        return [];
      },
      async listExpenses(saccoId, riderId, limit) {
        expect({ saccoId, riderId, limit }).toEqual({ saccoId: 'sacco-1', riderId: null, limit: 100 });
        return [];
      },
      async createExpense() { throw new Error('Expenses are not used in this test.'); },
      async listLocationUpdates(saccoId, limit, cursor) {
        expect({ saccoId, limit, cursor }).toEqual({ saccoId: 'sacco-1', limit: 100, cursor: null });
        return { data: [], nextCursor: null };
      },
      async getOperationsSummary(saccoId) {
        expect(saccoId).toBe('sacco-1');
        return {
          completedTrips: 0,
          grossFares: '0.00',
          expenses: 0,
          expenseTotal: '0.00',
          netAfterExpenses: '0.00',
          activeShifts: 0,
        };
      },
      async createLocationUpdates() { return { created: 0 }; },
      async startTrip() { throw new Error('Trips are not used in this test.'); },
      async completeTrip() { return null; },
    };
    const { app } = createTestApi('SACCO_ADMIN', undefined, undefined, operationsRepository);
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });
    const authorization = { Authorization: ['Bearer', login.body.accessToken].join(' ') };

    const rejected = await request(app)
      .post('/api/v1/assignments')
      .set(authorization)
      .send({ riderId: 'user-1', vehicleId: 'vehicle-1', saccoId: 'another-sacco' });
    expect(rejected.status).toBe(400);
    expect(createInput).toBeUndefined();

    const created = await request(app)
      .post('/api/v1/assignments')
      .set(authorization)
      .send({ riderId: 'user-1', vehicleId: 'vehicle-1' });
    expect(created.status).toBe(201);
    expect(createInput).toEqual({
      riderId: 'user-1',
      vehicleId: 'vehicle-1',
      saccoId: 'sacco-1',
      actorUserId: 'user-1',
    });

    const listed = await request(app).get('/api/v1/assignments').set(authorization);
    expect(listed.status).toBe(200);
    expect(listed.body.data[0].vehicle.registrationNumber).toBe('KCA 123A');

    const trips = await request(app).get('/api/v1/sacco/trips').set(authorization);
    const expenses = await request(app).get('/api/v1/sacco/expenses').set(authorization);
    const locations = await request(app).get('/api/v1/sacco/location-updates').set(authorization);
    const summary = await request(app).get('/api/v1/sacco/operations-summary').set(authorization);
    expect(trips.status).toBe(200);
    expect(expenses.status).toBe(200);
    expect(locations.status).toBe(200);
    expect(summary.body.data.netAfterExpenses).toBe('0.00');

    const ended = await request(app)
      .post('/api/v1/assignments/assignment-1/end')
      .set(authorization);
    expect(ended.status).toBe(409);
    expect(ended.body.error.code).toBe('CONFLICT');
  });

  it('lets only the authenticated rider start and end their own work session', async () => {
    let startScope: { saccoId: string; riderId: string } | undefined;
    let endScope: { saccoId: string; riderId: string; sessionId: string } | undefined;
    const riderWorkspace: RiderWorkspaceSummary = { assignment, workSession: null };
    const operationsRepository: OperationsRepository = {
      async listAssignments() { return []; },
      async createAssignment() { return assignment; },
      async endAssignment() { return null; },
      async getRiderWorkspace(saccoId, riderId) {
        expect(saccoId).toBe('sacco-1');
        expect(riderId).toBe('user-1');
        return riderWorkspace;
      },
      async startWorkSession(saccoId, riderId) {
        startScope = { saccoId, riderId };
        return session;
      },
      async endWorkSession(saccoId, riderId, sessionId) {
        endScope = { saccoId, riderId, sessionId };
        return { ...session, status: 'COMPLETED', endedAt: new Date('2026-11-05T13:00:00.000Z') };
      },
      async listTrips() { return []; },
      async listSaccoTrips() { return []; },
      async listExpenses() { return []; },
      async createExpense() { throw new Error('Expenses are not used in this test.'); },
      async listLocationUpdates() { return { data: [], nextCursor: null }; },
      async getOperationsSummary() {
        return {
          completedTrips: 0,
          grossFares: '0.00',
          expenses: 0,
          expenseTotal: '0.00',
          netAfterExpenses: '0.00',
          activeShifts: 0,
        };
      },
      async createLocationUpdates() { return { created: 0 }; },
      async startTrip() { throw new Error('Trips are not used in this test.'); },
      async completeTrip() { return null; },
    };
    const { app, getLastOtpCode } = createTestApi('RIDER', undefined, undefined, operationsRepository);
    const login = await signInAsRider(app, getLastOtpCode);
    const authorization = { Authorization: ['Bearer', login.body.accessToken].join(' ') };

    const workspace = await request(app).get('/api/v1/rider/workspace').set(authorization);
    expect(workspace.status).toBe(200);
    expect(workspace.body.data.assignment.vehicle.id).toBe('vehicle-1');
    expect(workspace.body.data.workSession).toBeNull();

    const forbiddenAssignmentList = await request(app).get('/api/v1/assignments').set(authorization);
    expect(forbiddenAssignmentList.status).toBe(403);

    const started = await request(app).post('/api/v1/work-sessions/start').set(authorization);
    expect(started.status).toBe(201);
    expect(startScope).toEqual({ saccoId: 'sacco-1', riderId: 'user-1' });

    const completed = await request(app)
      .post('/api/v1/work-sessions/session-1/end')
      .set(authorization);
    expect(completed.status).toBe(200);
    expect(completed.body.data.status).toBe('COMPLETED');
    expect(endScope).toEqual({ saccoId: 'sacco-1', riderId: 'user-1', sessionId: 'session-1' });
  });

  it('does not allow administrators to start rider work sessions', async () => {
    const { app } = createTestApi();
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });
    const response = await request(app)
      .post('/api/v1/work-sessions/start')
      .set({ Authorization: ['Bearer', login.body.accessToken].join(' ') });

    expect(response.status).toBe(403);
  });

  it('records shift expenses and GPS updates for the authenticated rider only', async () => {
    const expense: ExpenseSummary = {
      id: 'expense-1',
      category: 'FUEL',
      amount: '12.50',
      description: 'Fuel top-up',
      recordedAt: new Date('2026-11-05T05:30:00.000Z'),
      rider: { id: 'user-1', fullName: 'Test SACCO Admin' },
      vehicleRegistrationNumber: 'KCA 123A',
    };
    let expenseInput: Parameters<OperationsRepository['createExpense']>[0] | undefined;
    let locationInput: Parameters<OperationsRepository['createLocationUpdates']>[2] | undefined;
    const operationsRepository: OperationsRepository = {
      async listAssignments() { return []; },
      async createAssignment() { return assignment; },
      async endAssignment() { return null; },
      async getRiderWorkspace() { return { assignment, workSession: session }; },
      async startWorkSession() { return session; },
      async endWorkSession() { return null; },
      async listTrips() { return []; },
      async listSaccoTrips() { return []; },
      async listExpenses(saccoId, riderId, limit) {
        expect({ saccoId, riderId, limit }).toEqual({ saccoId: 'sacco-1', riderId: 'user-1', limit: 20 });
        return [expense];
      },
      async createExpense(input) {
        expenseInput = input;
        return expense;
      },
      async listLocationUpdates() { return { data: [], nextCursor: null }; },
      async getOperationsSummary() {
        return {
          completedTrips: 0,
          grossFares: '0.00',
          expenses: 0,
          expenseTotal: '0.00',
          netAfterExpenses: '0.00',
          activeShifts: 0,
        };
      },
      async createLocationUpdates(saccoId, riderId, updates) {
        expect({ saccoId, riderId }).toEqual({ saccoId: 'sacco-1', riderId: 'user-1' });
        locationInput = updates;
        return { created: updates.length };
      },
      async startTrip() { throw new Error('Trips are not used in this test.'); },
      async completeTrip() { return null; },
    };
    const { app, getLastOtpCode } = createTestApi('RIDER', undefined, undefined, operationsRepository);
    const login = await signInAsRider(app, getLastOtpCode);
    const authorization = { Authorization: `Bearer ${login.body.accessToken}` };

    const invalidExpense = await request(app)
      .post('/api/v1/expenses')
      .set(authorization)
      .send({ category: 'FUEL', amount: '0' });
    expect(invalidExpense.status).toBe(400);

    const recordedExpense = await request(app)
      .post('/api/v1/expenses')
      .set(authorization)
      .send({ category: 'FUEL', amount: '12.5', description: 'Fuel top-up' });
    expect(recordedExpense.status).toBe(201);
    expect(expenseInput).toEqual({
      saccoId: 'sacco-1',
      riderId: 'user-1',
      category: 'FUEL',
      amount: '12.50',
      description: 'Fuel top-up',
    });

    const history = await request(app).get('/api/v1/expenses?limit=20').set(authorization);
    expect(history.status).toBe(200);
    expect(history.body.data[0].amount).toBe('12.50');

    const locationUpdate = {
      latitude: -1.2864,
      longitude: 36.8172,
      accuracyMeters: 8.5,
      recordedAt: new Date().toISOString(),
      idempotencyKey: 'location-1700000000000',
    };
    const recordedLocation = await request(app)
      .post('/api/v1/location-updates')
      .set(authorization)
      .send({ updates: [locationUpdate] });
    expect(recordedLocation.status).toBe(201);
    expect(recordedLocation.body.data.created).toBe(1);
    expect(locationInput).toHaveLength(1);
    expect(locationInput?.[0]?.latitude).toBe(-1.2864);

    const forbiddenAdminView = await request(app).get('/api/v1/sacco/trips').set(authorization);
    expect(forbiddenAdminView.status).toBe(403);
  });

  it('records trips and fares only for the authenticated rider with idempotent starts', async () => {
    const trip: TripSummary = {
      id: 'trip-1',
      startedAt: new Date('2026-11-05T05:30:00.000Z'),
      endedAt: null,
      fareAmount: null,
      status: 'IN_PROGRESS',
      vehicle: assignment.vehicle,
    };
    let startInput: { saccoId: string; riderId: string; idempotencyKey: string } | undefined;
    let completionInput: { saccoId: string; riderId: string; tripId: string; fareAmount: string } | undefined;
    const operationsRepository: OperationsRepository = {
      async listAssignments() { return []; },
      async createAssignment() { return assignment; },
      async endAssignment() { return null; },
      async getRiderWorkspace() { return { assignment, workSession: session }; },
      async startWorkSession() { return session; },
      async endWorkSession() {
        throw new OperationsRuleError('Complete your in-progress trip before ending the work session.', 'CONFLICT');
      },
      async listTrips(saccoId, riderId, limit) {
        expect({ saccoId, riderId, limit }).toEqual({ saccoId: 'sacco-1', riderId: 'user-1', limit: 20 });
        return [trip];
      },
      async listSaccoTrips() { return []; },
      async listExpenses() { return []; },
      async createExpense() { throw new Error('Expenses are not used in this test.'); },
      async listLocationUpdates() { return { data: [], nextCursor: null }; },
      async getOperationsSummary() {
        return {
          completedTrips: 0,
          grossFares: '0.00',
          expenses: 0,
          expenseTotal: '0.00',
          netAfterExpenses: '0.00',
          activeShifts: 0,
        };
      },
      async createLocationUpdates() { return { created: 0 }; },
      async startTrip(saccoId, riderId, idempotencyKey) {
        startInput = { saccoId, riderId, idempotencyKey };
        return trip;
      },
      async completeTrip(saccoId, riderId, tripId, fareAmount) {
        completionInput = { saccoId, riderId, tripId, fareAmount };
        return {
          ...trip,
          status: 'COMPLETED',
          endedAt: new Date('2026-11-05T05:45:00.000Z'),
          fareAmount,
        };
      },
    };
    const { app, getLastOtpCode } = createTestApi('RIDER', undefined, undefined, operationsRepository);
    const login = await signInAsRider(app, getLastOtpCode);
    const authorization = { Authorization: ['Bearer', login.body.accessToken].join(' ') };

    const history = await request(app)
      .get('/api/v1/trips?limit=20')
      .set(authorization);
    expect(history.status).toBe(200);
    expect(history.body.data).toHaveLength(1);
    expect(history.body.data[0].vehicle.registrationNumber).toBe('KCA 123A');

    const invalidLimit = await request(app).get('/api/v1/trips?limit=101').set(authorization);
    expect(invalidLimit.status).toBe(400);

    const missingKey = await request(app).post('/api/v1/trips/start').set(authorization);
    expect(missingKey.status).toBe(400);

    const started = await request(app)
      .post('/api/v1/trips/start')
      .set({ ...authorization, 'Idempotency-Key': 'trip-start-key-0001' });
    expect(started.status).toBe(201);
    expect(startInput).toEqual({
      saccoId: 'sacco-1',
      riderId: 'user-1',
      idempotencyKey: 'trip-start-key-0001',
    });

    const blockedShiftEnd = await request(app)
      .post('/api/v1/work-sessions/session-1/end')
      .set(authorization);
    expect(blockedShiftEnd.status).toBe(409);
    expect(blockedShiftEnd.body.error.code).toBe('CONFLICT');

    const invalidFare = await request(app)
      .post('/api/v1/trips/trip-1/complete')
      .set(authorization)
      .send({ fareAmount: '125.555' });
    expect(invalidFare.status).toBe(400);
    expect(completionInput).toBeUndefined();

    const completed = await request(app)
      .post('/api/v1/trips/trip-1/complete')
      .set(authorization)
      .send({ fareAmount: '125.5' });
    expect(completed.status).toBe(200);
    expect(completed.body.data.fareAmount).toBe('125.50');
    expect(completionInput).toEqual({
      saccoId: 'sacco-1',
      riderId: 'user-1',
      tripId: 'trip-1',
      fareAmount: '125.50',
    });
  });

  it('does not allow administrators to view rider trip history', async () => {
    const { app } = createTestApi();
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });
    const response = await request(app)
      .get('/api/v1/trips')
      .set({ Authorization: ['Bearer', login.body.accessToken].join(' ') });

    expect(response.status).toBe(403);
  });

  it('lets riders search and request prototype road routes', async () => {
    const mapsRepository: MapsRepository = {
      async searchPlaces(input) {
        expect(input).toBe('Westlands');
        return [{
          placeId: 'place-1',
          description: 'Westlands, Nairobi, Kenya',
          latitude: -1.2676,
          longitude: 36.8108,
        }];
      },
      async getRoutes(origin, destination) {
        expect(origin).toEqual({ latitude: -1.2864, longitude: 36.8172 });
        expect(destination).toEqual({ latitude: -1.2676, longitude: 36.8108 });
        return [{
          id: 'route-1',
          distanceMeters: 3200,
          durationSeconds: 480,
          encodedPolyline: 'abc123',
        }];
      },
      async getTile() {
        return {
          body: new Uint8Array([137, 80, 78, 71]),
          contentType: 'image/png',
          cacheControl: 'public, max-age=86400',
          etag: '"tile"',
          expires: null,
          lastModified: null,
        };
      },
    };
    const { app, getLastOtpCode } = createTestApi('RIDER', undefined, undefined, undefined, mapsRepository);
    const login = await signInAsRider(app, getLastOtpCode);
    const authorization = { Authorization: ['Bearer', login.body.accessToken].join(' ') };

    const suggestions = await request(app)
      .get('/api/v1/maps/places?input=Westlands')
      .set(authorization);
    expect(suggestions.status).toBe(200);
    expect(suggestions.body.data[0].placeId).toBe('place-1');
    expect(suggestions.body.data[0].latitude).toBe(-1.2676);

    const routes = await request(app)
      .post('/api/v1/maps/routes')
      .set(authorization)
      .send({
        origin: { latitude: -1.2864, longitude: 36.8172 },
        destination: { latitude: -1.2676, longitude: 36.8108 },
      });
    expect(routes.status).toBe(200);
    expect(routes.body.data[0].distanceMeters).toBe(3200);

    const tile = await request(app).get('/api/v1/maps/tiles/12/2341/1420');
    expect(tile.status).toBe(200);
    expect(tile.headers['content-type']).toContain('image/png');
    expect(tile.headers['cache-control']).toBe('public, max-age=86400');
    expect(tile.headers.etag).toBe('"tile"');

    const invalidTile = await request(app).get('/api/v1/maps/tiles/12/4096/0');
    expect(invalidTile.status).toBe(400);

    const invalidCoordinates = await request(app)
      .post('/api/v1/maps/routes')
      .set(authorization)
      .send({ origin: { latitude: 300, longitude: 36 }, destination: { latitude: 0, longitude: 0 } });
    expect(invalidCoordinates.status).toBe(400);
  });

  it('keeps map search and routes restricted to riders', async () => {
    const { app } = createTestApi();
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ phoneNumber, password });
    const response = await request(app)
      .get('/api/v1/maps/places?input=Nairobi')
      .set({ Authorization: ['Bearer', login.body.accessToken].join(' ') });

    expect(response.status).toBe(403);
  });

  it('does not expose provider configuration or upstream failures to clients', async () => {
    const mapsRepository: MapsRepository = {
      async searchPlaces() { throw new MapsServiceError('The public map service could not be reached.', 'UPSTREAM_ERROR', 502); },
      async getRoutes() { return []; },
      async getTile() { throw new MapsServiceError('OpenStreetMap could not provide this map tile.', 'UPSTREAM_ERROR', 502); },
    };
    const { app, getLastOtpCode } = createTestApi('RIDER', undefined, undefined, undefined, mapsRepository);
    const login = await signInAsRider(app, getLastOtpCode);
    const response = await request(app)
      .get('/api/v1/maps/places?input=Nairobi')
      .set({ Authorization: ['Bearer', login.body.accessToken].join(' ') });

    expect(response.status).toBe(502);
    expect(response.body.error.code).toBe('UPSTREAM_ERROR');
    expect(response.text).not.toContain('API_KEY');
  });
});

describe('rider chat endpoints', () => {
  it('sends general questions through the configured server-side Groq model', async () => {
    const fetcher: typeof fetch = async (input, init) => {
      expect(String(input)).toBe('https://api.groq.com/openai/v1/chat/completions');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-server-key');
      const requestBody = JSON.parse(String(init?.body)) as {
        model: string;
        messages: Array<{ role: string; content: string }>;
      };
      expect(requestBody.model).toBe('account-free-model');
      expect(requestBody.messages[0].role).toBe('system');
      expect(requestBody.messages[requestBody.messages.length - 1].content).toBe('How can I stay safe on the road?');
      return new Response(JSON.stringify({
        choices: [{ message: { content: 'Wear a certified helmet and stay visible.' } }],
      }), { status: 200 });
    };
    const { app, getLastOtpCode } = createTestApi(
      'RIDER',
      undefined,
      undefined,
      undefined,
      undefined,
      { groqApiKey: 'test-server-key', groqModel: 'account-free-model', fetcher },
    );
    const login = await signInAsRider(app, getLastOtpCode);
    const response = await request(app)
      .post('/api/v1/chat')
      .set({ Authorization: `Bearer ${login.body.accessToken}` })
      .send({ messages: [{ role: 'user', content: 'How can I stay safe on the road?' }] });

    expect(response.status).toBe(200);
    expect(response.body.data.reply).toBe('Wear a certified helmet and stay visible.');
    expect(response.text).not.toContain('test-server-key');
  });

  it('hands map and current-location questions to the Maps tab without sending them to Groq', async () => {
    const fetcher: typeof fetch = async () => {
      throw new Error('Maps questions must not be sent to an external provider.');
    };
    const { app, getLastOtpCode } = createTestApi(
      'RIDER',
      undefined,
      undefined,
      undefined,
      undefined,
      { fetcher },
    );
    const login = await signInAsRider(app, getLastOtpCode);
    const response = await request(app)
      .post('/api/v1/chat')
      .set({ Authorization: `Bearer ${login.body.accessToken}` })
      .send({ messages: [{ role: 'user', content: 'Can you show me directions to Westlands?' }] });

    expect(response.status).toBe(200);
    expect(response.body.data.action).toBe('open_maps');

    const locationResponse = await request(app)
      .post('/api/v1/chat')
      .set({ Authorization: `Bearer ${login.body.accessToken}` })
      .send({ messages: [{ role: 'user', content: 'Where am I right now?' }] });

    expect(locationResponse.status).toBe(200);
    expect(locationResponse.body.data.action).toBe('open_maps');
    expect(locationResponse.body.data.reply).toContain('tap “Use my current location”');
    expect(locationResponse.body.data.reply).toContain('not to Groq');
  });

  it('answers nearby traffic questions from TomTom without sending coordinates to Groq', async () => {
    let requestCount = 0;
    const fetcher: typeof fetch = async (input, init) => {
      requestCount += 1;
      const url = new URL(String(input));
      expect(url.origin).toBe('https://api.tomtom.com');
      expect(url.pathname).toBe('/traffic/services/4/flowSegmentData/absolute/14/json');
      expect(url.searchParams.get('key')).toBe('test-tomtom-key');
      expect(url.searchParams.get('point')).toBe('-1.2864,36.8172');
      expect(new Headers(init?.headers).get('accept')).toBe('application/json');
      return new Response(JSON.stringify({
        flowSegmentData: {
          currentSpeed: 12,
          freeFlowSpeed: 50,
          confidence: 0.9,
          roadClosure: false,
        },
      }), { status: 200 });
    };
    const { app, getLastOtpCode } = createTestApi(
      'RIDER',
      undefined,
      undefined,
      undefined,
      undefined,
      { tomtomApiKey: 'test-tomtom-key', groqApiKey: 'unused-groq-key', groqModel: 'unused-model', fetcher },
    );
    const login = await signInAsRider(app, getLastOtpCode);
    const response = await request(app)
      .post('/api/v1/chat')
      .set({ Authorization: `Bearer ${login.body.accessToken}` })
      .send({
        messages: [{ role: 'user', content: 'How is traffic near me?' }],
        location: { latitude: -1.2864, longitude: 36.8172 },
      });

    expect(response.status).toBe(200);
    expect(response.body.data.source).toBe('TomTom Traffic');
    expect(response.body.data.reply).toContain('Traffic is very heavy.');
    expect(response.body.data.reply).toContain('12 km/h');
    expect(response.text).not.toContain('test-tomtom-key');
    expect(response.text).not.toContain('-1.2864');
    expect(requestCount).toBe(1);
  });

  it('explains TomTom speed readings in traffic follow-ups without contradicting the result', async () => {
    const fetcher: typeof fetch = async () => {
      throw new Error('Traffic follow-ups must not call an external provider.');
    };
    const { app, getLastOtpCode } = createTestApi(
      'RIDER',
      undefined,
      undefined,
      undefined,
      undefined,
      { fetcher },
    );
    const login = await signInAsRider(app, getLastOtpCode);
    const response = await request(app)
      .post('/api/v1/chat')
      .set({ Authorization: `Bearer ${login.body.accessToken}` })
      .send({
        messages: [
          { role: 'user', content: 'How is traffic near me?' },
          {
            role: 'assistant',
            content: 'TomTom traffic near your current location, checked at 1:43 PM EAT: Traffic is moving close to free-flow speed. Current speed is 50 km/h, compared with 56 km/h in free-flow conditions. This describes the closest mapped road segment, not the whole area.',
          },
          { role: 'user', content: 'Are there any traffic' },
          {
            role: 'assistant',
            content: 'TomTom traffic near your current location, checked at 1:44 PM EAT: Traffic is moving close to free-flow speed. Current speed is 56 km/h, compared with 56 km/h in free-flow conditions. This describes the closest mapped road segment, not the whole area.',
          },
          { role: 'user', content: 'What are these' },
        ],
      });

    expect(response.status).toBe(200);
    expect(response.body.data.source).toBe('TomTom Traffic');
    expect(response.body.data.reply).toContain('“Current speed” is TomTom’s estimated speed');
    expect(response.body.data.reply).toContain('50 km/h current speed versus 56 km/h free-flow speed');
    expect(response.body.data.reply).toContain('56 km/h current speed versus 56 km/h free-flow speed');
    expect(response.text).not.toContain('does not have access to real-time traffic');
  });

  it('reports live traffic as unconfigured until a TomTom key is provided', async () => {
    const { app, getLastOtpCode } = createTestApi(
      'RIDER',
      undefined,
      undefined,
      undefined,
      undefined,
      { fetcher: async () => { throw new Error('No external call expected.'); } },
    );
    const login = await signInAsRider(app, getLastOtpCode);
    const response = await request(app)
      .post('/api/v1/chat')
      .set({ Authorization: `Bearer ${login.body.accessToken}` })
      .send({
        messages: [{ role: 'user', content: 'How is traffic near me?' }],
        location: { latitude: -1.2864, longitude: 36.8172 },
      });

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('TRAFFIC_NOT_CONFIGURED');
  });

  it('answers fuel price questions from EPRA and warns when the published period has expired', async () => {
    const html = `
      <table>
        <tr><th>From</th><th>To</th><th>Town</th><th>Super (PMS)</th><th>Diesel (AGO)</th><th>Kerosene (IK)</th></tr>
        <tr><td>15-10-2020</td><td>14-11-2020</td><td>Nairobi</td><td>226.96</td><td>227.76</td><td>219.87</td></tr>
      </table>
    `;
    const fetcher: typeof fetch = async () => new Response(html, { status: 200 });
    const { app, getLastOtpCode } = createTestApi(
      'RIDER',
      undefined,
      undefined,
      undefined,
      undefined,
      { fetcher },
    );
    const login = await signInAsRider(app, getLastOtpCode);
    const response = await request(app)
      .post('/api/v1/chat')
      .set({ Authorization: `Bearer ${login.body.accessToken}` })
      .send({ messages: [{ role: 'user', content: 'What is petrol price in Nairobi?' }] });

    expect(response.status).toBe(200);
    expect(response.body.data.source).toBe('EPRA');
    expect(response.body.data.dataStatus).toBe('stale');
    expect(response.body.data.reply).toContain('KES 226.96');
    expect(response.body.data.reply).toContain('period has expired');
  });

  it('asks for a town before contacting EPRA when a fuel question has no location', async () => {
    let requestCount = 0;
    const fetcher: typeof fetch = async () => {
      requestCount += 1;
      return new Response(`
        <table>
          <tr><th>From</th><th>To</th><th>Town</th><th>Super (PMS)</th><th>Diesel (AGO)</th><th>Kerosene (IK)</th></tr>
          <tr><td>15-10-2020</td><td>14-11-2020</td><td>Nairobi</td><td>226.96</td><td>227.76</td><td>219.87</td></tr>
        </table>
      `, { status: 200 });
    };
    const { app, getLastOtpCode } = createTestApi(
      'RIDER',
      undefined,
      undefined,
      undefined,
      undefined,
      { fetcher },
    );
    const login = await signInAsRider(app, getLastOtpCode);
    const response = await request(app)
      .post('/api/v1/chat')
      .set({ Authorization: `Bearer ${login.body.accessToken}` })
      .send({ messages: [{ role: 'user', content: 'So what’s the cost of fuel right' }] });

    expect(response.status).toBe(200);
    expect(response.body.data.source).toBe('EPRA');
    expect(response.body.data.reply).toContain('Which town should I check?');
    expect(requestCount).toBe(0);

    const followUpResponse = await request(app)
      .post('/api/v1/chat')
      .set({ Authorization: `Bearer ${login.body.accessToken}` })
      .send({
        messages: [
          { role: 'user', content: 'So what’s the cost of fuel right' },
          {
            role: 'assistant',
            content: 'EPRA pump prices vary by town. Which town should I check? For example, Nairobi or Mombasa.',
          },
          { role: 'user', content: 'Nairobi' },
        ],
      });

    expect(followUpResponse.status).toBe(200);
    expect(followUpResponse.body.data.source).toBe('EPRA');
    expect(followUpResponse.body.data.reply).toContain('Nairobi EPRA pump prices per litre');
  });

  it('returns an explicit unavailable response until the server has a Groq model configured', async () => {
    const { app, getLastOtpCode } = createTestApi(
      'RIDER',
      undefined,
      undefined,
      undefined,
      undefined,
      { fetcher: async () => { throw new Error('No external call expected.'); } },
    );
    const login = await signInAsRider(app, getLastOtpCode);
    const response = await request(app)
      .post('/api/v1/chat')
      .set({ Authorization: `Bearer ${login.body.accessToken}` })
      .send({ messages: [{ role: 'user', content: 'How can I save fuel?' }] });

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('CHAT_NOT_CONFIGURED');
  });
});
