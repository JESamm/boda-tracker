import { randomBytes } from 'node:crypto';
import { createApp } from './app.js';
import { hashPassword } from './auth/auth.js';
import { loadEnv } from './config/env.js';
import { prisma } from './db/prisma.js';
import { createPublicMapsRepository } from './resources/maps.js';
import type { CreateRiderInput, CreateVehicleInput, DirectoryPage, UpdateRiderInput } from './resources/directory.js';
import {
  OperationsRuleError,
  type AssignmentSummary,
  type ExpenseCategory,
  type ExpenseSummary,
  type LocationUpdateInput,
  type LocationUpdateSummary,
  type OperationsRepository,
  type OperationsSummary,
  type TripSummary,
  type WorkSessionSummary,
} from './resources/operations.js';
import type { ProvisionSaccoInput, SaccoSummary } from './resources/saccos.js';
import { AfricaTalkingSmsSender } from './sms/africas-talking.js';
import { BrevoEmailSender } from './email/brevo.js';

const env = loadEnv();
const allowedOrigins = env.CORS_ALLOWED_ORIGINS
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const app = createApp({
  allowedOrigins,
  accessTokenSecret: env.AUTH_ACCESS_TOKEN_SECRET,
  smsSender: new AfricaTalkingSmsSender({
    ...(env.AFRICAS_TALKING_USERNAME ? { username: env.AFRICAS_TALKING_USERNAME } : {}),
    ...(env.AFRICAS_TALKING_API_KEY ? { apiKey: env.AFRICAS_TALKING_API_KEY } : {}),
    ...(env.AFRICAS_TALKING_SENDER_ID ? { senderId: env.AFRICAS_TALKING_SENDER_ID } : {}),
  }),
  emailSender: new BrevoEmailSender({
    ...(env.BREVO_API_KEY ? { apiKey: env.BREVO_API_KEY } : {}),
    ...(env.BREVO_SENDER_EMAIL ? { senderEmail: env.BREVO_SENDER_EMAIL } : {}),
    ...(env.BREVO_SENDER_NAME ? { senderName: env.BREVO_SENDER_NAME } : {}),
  }),
  chat: {
    ...(env.GROQ_API_KEY ? { groqApiKey: env.GROQ_API_KEY } : {}),
    ...(env.GROQ_MODEL ? { groqModel: env.GROQ_MODEL } : {}),
    ...(env.TOMTOM_API_KEY ? { tomtomApiKey: env.TOMTOM_API_KEY } : {}),
  },
  database: {
    async ping() {
      await prisma.$queryRaw`SELECT 1`;
    },
  },
  auth: {
    async findUserByPhone(phoneNumber) {
      const user = await prisma.user.findUnique({
        where: { phoneNumber },
        include: { sacco: { select: { name: true, status: true } } },
      });
      if (!user) return null;
      return {
        ...user,
        saccoName: user.sacco?.name ?? null,
        saccoStatus: user.sacco?.status ?? null,
      };
    },
    async findUserByEmail(email) {
      const user = await prisma.user.findUnique({
        where: { email },
        include: { sacco: { select: { name: true, status: true } } },
      });
      if (!user) return null;
      return {
        ...user,
        saccoName: user.sacco?.name ?? null,
        saccoStatus: user.sacco?.status ?? null,
      };
    },
    async findUserById(userId) {
      const user = await prisma.user.findFirst({
        where: { id: userId, deletedAt: null },
        include: { sacco: { select: { name: true, status: true } } },
      });
      if (!user) return null;
      return {
        ...user,
        saccoName: user.sacco?.name ?? null,
        saccoStatus: user.sacco?.status ?? null,
      };
    },
    async findRefreshSession(tokenHash) {
      const session = await prisma.refreshToken.findUnique({
        where: { tokenHash },
        include: {
          user: { include: { sacco: { select: { name: true, status: true } } } },
        },
      });
      if (!session) return null;
      const { user } = session;
      return {
        id: session.id,
        userId: session.userId,
        expiresAt: session.expiresAt,
        revokedAt: session.revokedAt,
        user: {
          ...user,
          saccoName: user.sacco?.name ?? null,
          saccoStatus: user.sacco?.status ?? null,
        },
      };
    },
    async createRefreshSession(userId, tokenHash, expiresAt) {
      await prisma.refreshToken.create({
        data: { userId, tokenHash, expiresAt },
      });
    },
    async rotateRefreshSession(currentId, userId, tokenHash, expiresAt) {
      const result = await prisma.$transaction(async (transaction) => {
        const revoked = await transaction.refreshToken.updateMany({
          where: {
            id: currentId,
            userId,
            revokedAt: null,
            expiresAt: { gt: new Date() },
          },
          data: { revokedAt: new Date(), replacedBy: tokenHash },
        });
        if (revoked.count !== 1) return false;
        await transaction.refreshToken.create({
          data: { userId, tokenHash, expiresAt },
        });
        return true;
      });
      return result;
    },
    async revokeRefreshSession(tokenHash) {
      await prisma.refreshToken.updateMany({
        where: { tokenHash, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    },
    async revokeAllRefreshSessions(userId) {
      await prisma.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    },
    async createVerificationCode(input) {
      await prisma.verificationCode.create({ data: input });
    },
    async findLatestVerificationCode(userId, purpose) {
      return prisma.verificationCode.findFirst({
        where: { userId, purpose, consumedAt: null },
        orderBy: { createdAt: 'desc' },
        select: { id: true, createdAt: true },
      });
    },
    async countRecentVerificationCodes(userId, purpose, since) {
      return prisma.verificationCode.count({
        where: { userId, purpose, createdAt: { gte: since } },
      });
    },
    async consumeVerificationCode(id, codeHash, now) {
      const consumed = await prisma.verificationCode.updateMany({
        where: {
          id,
          codeHash,
          consumedAt: null,
          expiresAt: { gt: now },
          attempts: { lt: 5 },
        },
        data: { consumedAt: now },
      });
      if (consumed.count === 1) return true;
      await prisma.verificationCode.updateMany({
        where: {
          id,
          consumedAt: null,
          expiresAt: { gt: now },
          attempts: { lt: 5 },
        },
        data: { attempts: { increment: 1 } },
      });
      return false;
    },
    async setUserPassword(userId, passwordHash, activate) {
      await prisma.user.update({
        where: { id: userId },
        data: {
          passwordHash,
          ...(activate ? { status: 'ACTIVE' as const } : {}),
        },
      });
    },
    async setUserEmail(userId, email) {
      await prisma.user.update({
        where: { id: userId },
        data: { email, emailVerifiedAt: null },
      });
    },
    async markEmailVerified(userId, verifiedAt) {
      await prisma.user.update({
        where: { id: userId },
        data: { emailVerifiedAt: verifiedAt },
      });
    },
  },
  saccos: {
    async listSaccos(limit) {
      const records = await prisma.sacco.findMany({
        orderBy: { createdAt: 'desc' },
        take: limit,
        include: {
          users: {
            where: { role: 'SACCO_ADMIN' },
            orderBy: { createdAt: 'asc' },
            take: 1,
            select: { id: true, fullName: true, phoneNumber: true, email: true },
          },
        },
      });
      return records.map((record) => mapSaccoSummary(record, record.users[0]));
    },
    async createSacco(input: ProvisionSaccoInput) {
      return prisma.$transaction(async (transaction) => {
        const sacco = await transaction.sacco.create({
          data: {
            name: input.name,
            registrationNumber: input.registrationNumber,
            phoneNumber: input.phoneNumber,
            operatingArea: input.operatingArea,
          },
        });
        const administrator = await transaction.user.create({
          data: {
            fullName: input.adminFullName,
            phoneNumber: input.adminPhoneNumber,
            email: input.adminEmail,
            passwordHash: input.adminPasswordHash,
            role: 'SACCO_ADMIN',
            status: 'ACTIVE',
            saccoId: sacco.id,
          },
          select: { id: true, fullName: true, phoneNumber: true, email: true },
        });
        await transaction.auditLog.create({
          data: {
            saccoId: sacco.id,
            actorUserId: input.actor?.id ?? administrator.id,
            action: input.actor ? 'sacco.created' : 'sacco.self_registered',
            entityType: 'Sacco',
            entityId: sacco.id,
            metadata: { administratorId: administrator.id },
          },
        });
        return mapSaccoSummary(sacco, administrator);
      });
    },
  },
  directory: {
    async listRiders(saccoId, limit, cursor) {
      const records = await prisma.user.findMany({
        where: { saccoId, role: 'RIDER', deletedAt: null },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        ...(cursor
          ? { cursor: { id_saccoId: { id: cursor, saccoId } }, skip: 1 }
          : {}),
        select: { id: true, fullName: true, phoneNumber: true, email: true, status: true, createdAt: true },
      });
      return makeDirectoryPage(records, limit);
    },
    async createRider(input: CreateRiderInput) {
      return prisma.$transaction(async (transaction) => {
        const rider = await transaction.user.create({
          data: {
            fullName: input.fullName,
            phoneNumber: input.phoneNumber,
            email: input.email,
            passwordHash: input.passwordHash,
            role: 'RIDER',
            status: 'INVITED',
            saccoId: input.saccoId,
          },
          select: { id: true, fullName: true, phoneNumber: true, email: true, status: true, createdAt: true },
        });
        await transaction.auditLog.create({
          data: {
            saccoId: input.saccoId,
            actorUserId: input.actorUserId,
            action: 'rider.created',
            entityType: 'User',
            entityId: rider.id,
          },
        });
        return rider;
      });
    },
    async updateRider(input: UpdateRiderInput) {
      return prisma.$transaction(async (transaction) => {
        const existing = await transaction.user.findFirst({
          where: { id: input.riderId, saccoId: input.saccoId, role: 'RIDER', deletedAt: null },
          select: { email: true },
        });
        if (!existing) return null;

        const rider = await transaction.user.update({
          where: { id_saccoId: { id: input.riderId, saccoId: input.saccoId } },
          data: {
            fullName: input.fullName,
            phoneNumber: input.phoneNumber,
            email: input.email,
            ...(existing.email !== input.email ? { emailVerifiedAt: null } : {}),
          },
          select: { id: true, fullName: true, phoneNumber: true, email: true, status: true, createdAt: true },
        });
        await transaction.auditLog.create({
          data: {
            saccoId: input.saccoId,
            actorUserId: input.actorUserId,
            action: 'rider.updated',
            entityType: 'User',
            entityId: rider.id,
          },
        });
        return rider;
      });
    },
    async deactivateRider(riderId, saccoId, actorUserId) {
      return prisma.$transaction(async (transaction) => {
        const existing = await transaction.user.findFirst({
          where: { id: riderId, saccoId, role: 'RIDER', deletedAt: null },
          select: { id: true, status: true },
        });
        if (!existing) return null;
        if (existing.status === 'SUSPENDED') {
          return transaction.user.findUniqueOrThrow({
            where: { id_saccoId: { id: riderId, saccoId } },
            select: { id: true, fullName: true, phoneNumber: true, email: true, status: true, createdAt: true },
          });
        }

        const now = new Date();
        const rider = await transaction.user.update({
          where: { id_saccoId: { id: riderId, saccoId } },
          data: { status: 'SUSPENDED' },
          select: { id: true, fullName: true, phoneNumber: true, email: true, status: true, createdAt: true },
        });
        await transaction.vehicleAssignment.updateMany({
          where: { riderId, saccoId, status: 'ACTIVE' },
          data: { status: 'ENDED', unassignedAt: now },
        });
        await transaction.workSession.updateMany({
          where: { riderId, saccoId, status: 'ACTIVE' },
          data: { status: 'INTERRUPTED', endedAt: now },
        });
        await transaction.trip.updateMany({
          where: { riderId, saccoId, status: 'IN_PROGRESS' },
          data: { status: 'CANCELLED', endedAt: now },
        });
        await transaction.refreshToken.updateMany({
          where: { userId: riderId, revokedAt: null },
          data: { revokedAt: now },
        });
        await transaction.auditLog.create({
          data: {
            saccoId,
            actorUserId,
            action: 'rider.deactivated',
            entityType: 'User',
            entityId: rider.id,
          },
        });
        return rider;
      });
    },
    async anonymizeSuspendedRider(riderId, saccoId, actorUserId) {
      return prisma.$transaction(async (transaction) => {
        const existing = await transaction.user.findFirst({
          where: { id: riderId, saccoId, role: 'RIDER', deletedAt: null },
          select: { id: true, status: true },
        });
        if (!existing) return 'NOT_FOUND';
        if (existing.status !== 'SUSPENDED') return 'NOT_SUSPENDED';

        const now = new Date();
        await transaction.user.update({
          where: { id_saccoId: { id: riderId, saccoId } },
          data: {
            fullName: 'Deleted rider',
            phoneNumber: `deleted-${riderId}`,
            email: null,
            emailVerifiedAt: null,
            passwordHash: await hashPassword(randomBytes(32).toString('base64url')),
            status: 'SUSPENDED',
            deletedAt: now,
          },
        });
        await transaction.refreshToken.deleteMany({ where: { userId: riderId } });
        await transaction.passwordResetToken.deleteMany({ where: { userId: riderId } });
        await transaction.verificationCode.deleteMany({ where: { userId: riderId } });
        await transaction.idempotencyRecord.deleteMany({ where: { userId: riderId } });
        await transaction.auditLog.create({
          data: {
            saccoId,
            actorUserId,
            action: 'rider.account_anonymized',
            entityType: 'User',
            entityId: riderId,
          },
        });
        return 'ANONYMIZED';
      });
    },
    async listVehicles(saccoId, limit, cursor) {
      const records = await prisma.vehicle.findMany({
        where: { saccoId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        ...(cursor
          ? { cursor: { id_saccoId: { id: cursor, saccoId } }, skip: 1 }
          : {}),
        select: { id: true, registrationNumber: true, type: true, status: true, createdAt: true },
      });
      return makeDirectoryPage(records, limit);
    },
    async createVehicle(input: CreateVehicleInput) {
      return prisma.$transaction(async (transaction) => {
        const vehicle = await transaction.vehicle.create({
          data: {
            registrationNumber: input.registrationNumber,
            normalizedRegistration: input.normalizedRegistration,
            type: input.type,
            saccoId: input.saccoId,
          },
          select: { id: true, registrationNumber: true, type: true, status: true, createdAt: true },
        });
        await transaction.auditLog.create({
          data: {
            saccoId: input.saccoId,
            actorUserId: input.actorUserId,
            action: 'vehicle.created',
            entityType: 'Vehicle',
            entityId: vehicle.id,
          },
        });
        return vehicle;
      });
    },
  },
  maps: createPublicMapsRepository(),
  operations: {
    async listAssignments(saccoId) {
      const records = await prisma.vehicleAssignment.findMany({
        where: { saccoId },
        orderBy: [{ status: 'asc' }, { assignedAt: 'desc' }],
        include: {
          rider: { select: { id: true, fullName: true, phoneNumber: true } },
          vehicle: { select: { id: true, registrationNumber: true, type: true } },
        },
      });
      return records.map(mapAssignmentSummary);
    },
    async createAssignment(input) {
      return prisma.$transaction(async (transaction) => {
        const lockKeys = [
          `rider:${input.saccoId}:${input.riderId}`,
          `vehicle:${input.saccoId}:${input.vehicleId}`,
        ].sort();
        for (const key of lockKeys) {
          await transaction.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${key})::bigint)::text`;
        }
        const [rider, vehicle, activeRiderAssignment, activeVehicleAssignment] = await Promise.all([
          transaction.user.findFirst({
            where: { id: input.riderId, saccoId: input.saccoId, role: 'RIDER', status: 'ACTIVE' },
            select: { id: true },
          }),
          transaction.vehicle.findFirst({
            where: { id: input.vehicleId, saccoId: input.saccoId, status: 'ACTIVE' },
            select: { id: true },
          }),
          transaction.vehicleAssignment.findFirst({
            where: { saccoId: input.saccoId, riderId: input.riderId, status: 'ACTIVE' },
            select: { id: true },
          }),
          transaction.vehicleAssignment.findFirst({
            where: { saccoId: input.saccoId, vehicleId: input.vehicleId, status: 'ACTIVE' },
            select: { id: true },
          }),
        ]);
        if (!rider || !vehicle) {
          throw new OperationsRuleError('Choose an active rider and vehicle from this SACCO.', 'NOT_FOUND');
        }
        if (activeRiderAssignment || activeVehicleAssignment) {
          throw new OperationsRuleError('The rider or vehicle already has an active assignment.', 'CONFLICT');
        }

        const assignment = await transaction.vehicleAssignment.create({
          data: {
            saccoId: input.saccoId,
            riderId: input.riderId,
            vehicleId: input.vehicleId,
            assignedById: input.actorUserId,
          },
          include: {
            rider: { select: { id: true, fullName: true, phoneNumber: true } },
            vehicle: { select: { id: true, registrationNumber: true, type: true } },
          },
        });
        await transaction.auditLog.create({
          data: {
            saccoId: input.saccoId,
            actorUserId: input.actorUserId,
            action: 'vehicle.assignment.created',
            entityType: 'VehicleAssignment',
            entityId: assignment.id,
            metadata: { riderId: input.riderId, vehicleId: input.vehicleId },
          },
        });
        return mapAssignmentSummary(assignment);
      });
    },
    async endAssignment(input) {
      return prisma.$transaction(async (transaction) => {
        const assignment = await transaction.vehicleAssignment.findFirst({
          where: { id: input.assignmentId, saccoId: input.saccoId, status: 'ACTIVE' },
          include: {
            rider: { select: { id: true, fullName: true, phoneNumber: true } },
            vehicle: { select: { id: true, registrationNumber: true, type: true } },
          },
        });
        if (!assignment) return null;

        for (const key of [
          `rider:${input.saccoId}:${assignment.riderId}`,
          `vehicle:${input.saccoId}:${assignment.vehicleId}`,
        ].sort()) {
          await transaction.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${key})::bigint)::text`;
        }
        const activeSession = await transaction.workSession.findFirst({
          where: { assignmentId: assignment.id, saccoId: input.saccoId, status: 'ACTIVE' },
          select: { id: true },
        });
        if (activeSession) {
          throw new OperationsRuleError('End the rider’s work session before ending this assignment.', 'CONFLICT');
        }

        const updated = await transaction.vehicleAssignment.updateMany({
          where: { id: assignment.id, saccoId: input.saccoId, status: 'ACTIVE' },
          data: { status: 'ENDED', unassignedAt: new Date() },
        });
        if (updated.count !== 1) return null;
        await transaction.auditLog.create({
          data: {
            saccoId: input.saccoId,
            actorUserId: input.actorUserId,
            action: 'vehicle.assignment.ended',
            entityType: 'VehicleAssignment',
            entityId: assignment.id,
          },
        });
        const endedAssignment = await transaction.vehicleAssignment.findUniqueOrThrow({
          where: { id: assignment.id },
          include: {
            rider: { select: { id: true, fullName: true, phoneNumber: true } },
            vehicle: { select: { id: true, registrationNumber: true, type: true } },
          },
        });
        return mapAssignmentSummary(endedAssignment);
      });
    },
    async getRiderWorkspace(saccoId, riderId) {
      const [assignment, workSession] = await Promise.all([
        prisma.vehicleAssignment.findFirst({
          where: {
            saccoId,
            riderId,
            status: 'ACTIVE',
            rider: { status: 'ACTIVE' },
            vehicle: { status: 'ACTIVE' },
          },
          orderBy: { assignedAt: 'desc' },
          include: {
            rider: { select: { id: true, fullName: true, phoneNumber: true } },
            vehicle: { select: { id: true, registrationNumber: true, type: true } },
          },
        }),
        prisma.workSession.findFirst({
          where: { saccoId, riderId, status: 'ACTIVE' },
          orderBy: { startedAt: 'desc' },
          include: {
            vehicle: { select: { id: true, registrationNumber: true, type: true } },
          },
        }),
      ]);
      return {
        assignment: assignment ? mapAssignmentSummary(assignment) : null,
        workSession: workSession ? mapWorkSessionSummary(workSession) : null,
      };
    },
    async startWorkSession(saccoId, riderId) {
      return prisma.$transaction(async (transaction) => {
        await transaction.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`rider:${saccoId}:${riderId}`})::bigint)::text`;
        const assignment = await transaction.vehicleAssignment.findFirst({
          where: { saccoId, riderId, status: 'ACTIVE', rider: { status: 'ACTIVE' }, vehicle: { status: 'ACTIVE' } },
          orderBy: { assignedAt: 'desc' },
          include: { vehicle: { select: { id: true, registrationNumber: true, type: true } } },
        });
        if (!assignment) {
          throw new OperationsRuleError('Ask your SACCO administrator to assign you an active vehicle first.', 'CONFLICT');
        }

        const activeSession = await transaction.workSession.findFirst({
          where: { saccoId, riderId, status: 'ACTIVE' },
          select: { id: true },
        });
        if (activeSession) {
          throw new OperationsRuleError('Your work session is already active.', 'CONFLICT');
        }

        const workSession = await transaction.workSession.create({
          data: {
            saccoId,
            riderId,
            vehicleId: assignment.vehicleId,
            assignmentId: assignment.id,
          },
          include: { vehicle: { select: { id: true, registrationNumber: true, type: true } } },
        });
        await transaction.auditLog.create({
          data: {
            saccoId,
            actorUserId: riderId,
            action: 'work-session.started',
            entityType: 'WorkSession',
            entityId: workSession.id,
            metadata: { vehicleId: assignment.vehicleId, assignmentId: assignment.id },
          },
        });
        return mapWorkSessionSummary(workSession);
      });
    },
    async endWorkSession(saccoId, riderId, sessionId) {
      return prisma.$transaction(async (transaction) => {
        await transaction.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`rider:${saccoId}:${riderId}`})::bigint)::text`;
        const activeTrip = await transaction.trip.findFirst({
          where: { saccoId, riderId, status: 'IN_PROGRESS' },
          select: { id: true },
        });
        if (activeTrip) {
          throw new OperationsRuleError('Complete your in-progress trip before ending the work session.', 'CONFLICT');
        }
        const updated = await transaction.workSession.updateMany({
          where: { id: sessionId, saccoId, riderId, status: 'ACTIVE' },
          data: { status: 'COMPLETED', endedAt: new Date() },
        });
        if (updated.count !== 1) return null;

        const workSession = await transaction.workSession.findUniqueOrThrow({
          where: { id: sessionId },
          include: { vehicle: { select: { id: true, registrationNumber: true, type: true } } },
        });
        await transaction.auditLog.create({
          data: {
            saccoId,
            actorUserId: riderId,
            action: 'work-session.completed',
            entityType: 'WorkSession',
            entityId: sessionId,
          },
        });
        return mapWorkSessionSummary(workSession);
      });
    },
    async listTrips(saccoId, riderId, limit) {
      const records = await prisma.trip.findMany({
        where: { saccoId, riderId },
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
        take: limit,
        include: { vehicle: { select: { id: true, registrationNumber: true, type: true } } },
      });
      return records.map(mapTripSummary);
    },
    async listSaccoTrips(saccoId, limit) {
      const records = await prisma.trip.findMany({
        where: { saccoId },
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
        take: limit,
        include: {
          rider: { select: { id: true, fullName: true } },
          vehicle: { select: { id: true, registrationNumber: true, type: true } },
        },
      });
      return records.map((record) => ({
        ...mapTripSummary(record),
        rider: record.rider,
      }));
    },
    async listExpenses(saccoId, riderId, limit) {
      const records = await prisma.expense.findMany({
        where: { saccoId, ...(riderId ? { riderId } : {}) },
        orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
        take: limit,
        include: {
          rider: { select: { id: true, fullName: true } },
          workSession: { select: { vehicle: { select: { registrationNumber: true } } } },
        },
      });
      return records.map((record) => mapExpenseSummary(record));
    },
    async createExpense(input) {
      return prisma.$transaction(async (transaction) => {
        await transaction.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`rider:${input.saccoId}:${input.riderId}`})::bigint)::text`;
        const workSession = await transaction.workSession.findFirst({
          where: { saccoId: input.saccoId, riderId: input.riderId, status: 'ACTIVE' },
          select: { id: true },
        });
        if (!workSession) {
          throw new OperationsRuleError('Start a work session before recording an expense.', 'CONFLICT');
        }

        const expense = await transaction.expense.create({
          data: {
            saccoId: input.saccoId,
            riderId: input.riderId,
            workSessionId: workSession.id,
            category: input.category,
            amount: input.amount,
            description: input.description,
          },
          include: {
            rider: { select: { id: true, fullName: true } },
            workSession: { select: { vehicle: { select: { registrationNumber: true } } } },
          },
        });
        await transaction.auditLog.create({
          data: {
            saccoId: input.saccoId,
            actorUserId: input.riderId,
            action: 'expense.recorded',
            entityType: 'Expense',
            entityId: expense.id,
            metadata: { category: input.category, amount: input.amount },
          },
        });
        return mapExpenseSummary(expense);
      });
    },
    async listLocationUpdates(saccoId, limit, cursor) {
      const retentionCutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
      const records = await prisma.locationUpdate.findMany({
        where: { saccoId, recordedAt: { gte: retentionCutoff } },
        orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        include: {
          rider: { select: { id: true, fullName: true } },
          vehicle: { select: { id: true, registrationNumber: true, type: true } },
        },
      });
      const hasMore = records.length > limit;
      const data = records.slice(0, limit);
      return {
        data: data.map(mapLocationUpdateSummary),
        nextCursor: hasMore ? data[data.length - 1]?.id ?? null : null,
      };
    },
    async getOperationsSummary(saccoId): Promise<OperationsSummary> {
      const [tripAggregate, expenseAggregate, activeShifts] = await Promise.all([
        prisma.trip.aggregate({
          where: { saccoId, status: 'COMPLETED' },
          _sum: { fareAmount: true },
          _count: { _all: true },
        }),
        prisma.expense.aggregate({
          where: { saccoId },
          _sum: { amount: true },
          _count: { _all: true },
        }),
        prisma.workSession.count({ where: { saccoId, status: 'ACTIVE' } }),
      ]);
      const grossFaresCents = decimalToCents(tripAggregate._sum.fareAmount?.toFixed(2) ?? '0.00');
      const expenseTotalCents = decimalToCents(expenseAggregate._sum.amount?.toFixed(2) ?? '0.00');
      return {
        completedTrips: tripAggregate._count._all,
        grossFares: centsToDecimal(grossFaresCents),
        expenses: expenseAggregate._count._all,
        expenseTotal: centsToDecimal(expenseTotalCents),
        netAfterExpenses: centsToDecimal(grossFaresCents - expenseTotalCents),
        activeShifts,
      };
    },
    async createLocationUpdates(saccoId, riderId, updates: LocationUpdateInput[]) {
      return prisma.$transaction(async (transaction) => {
        await transaction.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`rider:${saccoId}:${riderId}`})::bigint)::text`;
        const workSession = await transaction.workSession.findFirst({
          where: { saccoId, riderId, status: 'ACTIVE' },
          select: { id: true, vehicleId: true, startedAt: true },
        });
        if (!workSession) {
          throw new OperationsRuleError('Location can only be recorded during an active work session.', 'CONFLICT');
        }

        const now = Date.now();
        const earliestAllowedTime = now - 90 * 24 * 60 * 60 * 1000;
        const latestAllowedTime = now + 5 * 60 * 1000;
        if (updates.some((update) =>
          update.recordedAt < workSession.startedAt
          || update.recordedAt.getTime() < earliestAllowedTime
          || update.recordedAt.getTime() > latestAllowedTime
        )) {
          throw new OperationsRuleError('Location updates must be recent and recorded during the active work session.', 'CONFLICT');
        }

        const hasPreviousLocation = await transaction.locationUpdate.findFirst({
          where: { workSessionId: workSession.id },
          select: { id: true },
        });
        const inserted = await transaction.locationUpdate.createMany({
          data: updates.map((update) => ({
            saccoId,
            riderId,
            vehicleId: workSession.vehicleId,
            workSessionId: workSession.id,
            latitude: update.latitude,
            longitude: update.longitude,
            accuracyMeters: update.accuracyMeters,
            recordedAt: update.recordedAt,
            idempotencyKey: update.idempotencyKey,
            source: 'ANDROID_GPS',
          })),
          skipDuplicates: true,
        });
        if (inserted.count > 0 && !hasPreviousLocation) {
          await transaction.auditLog.create({
            data: {
              saccoId,
              actorUserId: riderId,
              action: 'location.tracking.started',
              entityType: 'WorkSession',
              entityId: workSession.id,
            },
          });
        }
        return { created: inserted.count };
      });
    },
    async startTrip(saccoId, riderId, idempotencyKey) {
      return prisma.$transaction(async (transaction) => {
        await transaction.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`rider:${saccoId}:${riderId}`})::bigint)::text`;
        const previousTrip = await transaction.trip.findFirst({
          where: { riderId, idempotencyKey },
          include: { vehicle: { select: { id: true, registrationNumber: true, type: true } } },
        });
        if (previousTrip) return mapTripSummary(previousTrip);

        const workSession = await transaction.workSession.findFirst({
          where: { saccoId, riderId, status: 'ACTIVE' },
          select: { id: true, vehicleId: true },
        });
        if (!workSession) {
          throw new OperationsRuleError('Start a work session before recording a trip.', 'CONFLICT');
        }

        const trip = await transaction.trip.create({
          data: {
            saccoId,
            riderId,
            vehicleId: workSession.vehicleId,
            workSessionId: workSession.id,
            idempotencyKey,
            recordedSource: 'MOBILE',
          },
          include: { vehicle: { select: { id: true, registrationNumber: true, type: true } } },
        });
        await transaction.auditLog.create({
          data: {
            saccoId,
            actorUserId: riderId,
            action: 'trip.started',
            entityType: 'Trip',
            entityId: trip.id,
            metadata: { workSessionId: workSession.id, vehicleId: workSession.vehicleId },
          },
        });
        return mapTripSummary(trip);
      });
    },
    async completeTrip(saccoId, riderId, tripId, fareAmount) {
      return prisma.$transaction(async (transaction) => {
        await transaction.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`rider:${saccoId}:${riderId}`})::bigint)::text`;
        const trip = await transaction.trip.findFirst({
          where: { id: tripId, saccoId, riderId },
          include: { vehicle: { select: { id: true, registrationNumber: true, type: true } } },
        });
        if (!trip) return null;
        if (trip.status === 'COMPLETED') {
          if (trip.fareAmount?.toFixed(2) === fareAmount) return mapTripSummary(trip);
          throw new OperationsRuleError('This trip was already completed with a different fare.', 'CONFLICT');
        }
        if (trip.status !== 'IN_PROGRESS') {
          throw new OperationsRuleError('Only an in-progress trip can be completed.', 'CONFLICT');
        }

        const activeWorkSession = await transaction.workSession.findFirst({
          where: { id: trip.workSessionId, saccoId, riderId, status: 'ACTIVE' },
          select: { id: true },
        });
        if (!activeWorkSession) {
          throw new OperationsRuleError('An active work session is required to complete this trip.', 'CONFLICT');
        }

        const updated = await transaction.trip.updateMany({
          where: { id: tripId, saccoId, riderId, status: 'IN_PROGRESS' },
          data: { status: 'COMPLETED', endedAt: new Date(), fareAmount },
        });
        if (updated.count !== 1) return null;

        const completedTrip = await transaction.trip.findUniqueOrThrow({
          where: { id: tripId },
          include: { vehicle: { select: { id: true, registrationNumber: true, type: true } } },
        });
        await transaction.auditLog.create({
          data: {
            saccoId,
            actorUserId: riderId,
            action: 'trip.completed',
            entityType: 'Trip',
            entityId: tripId,
            metadata: { fareAmount },
          },
        });
        return mapTripSummary(completedTrip);
      });
    },
  } satisfies OperationsRepository,
});

function makeDirectoryPage<T extends { id: string }>(records: T[], limit: number): DirectoryPage<T> {
  const hasMore = records.length > limit;
  const data = records.slice(0, limit);
  return {
    data,
    nextCursor: hasMore ? data[data.length - 1]?.id ?? null : null,
  };
}

function mapSaccoSummary(
  record: {
    id: string;
    name: string;
    registrationNumber: string | null;
    phoneNumber: string | null;
    operatingArea: string | null;
    status: 'ACTIVE' | 'SUSPENDED';
    createdAt: Date;
  },
  administrator: SaccoSummary['administrator'] | undefined,
): SaccoSummary {
  if (!administrator) {
    throw new Error(`SACCO ${record.id} has no administrator.`);
  }
  return {
    id: record.id,
    name: record.name,
    registrationNumber: record.registrationNumber,
    phoneNumber: record.phoneNumber,
    operatingArea: record.operatingArea,
    status: record.status,
    createdAt: record.createdAt,
    administrator,
  };
}

function mapAssignmentSummary(record: {
  id: string;
  status: 'ACTIVE' | 'ENDED';
  assignedAt: Date;
  unassignedAt: Date | null;
  rider: AssignmentSummary['rider'];
  vehicle: AssignmentSummary['vehicle'];
}): AssignmentSummary {
  return {
    id: record.id,
    status: record.status,
    assignedAt: record.assignedAt,
    unassignedAt: record.unassignedAt,
    rider: record.rider,
    vehicle: record.vehicle,
  };
}

function mapWorkSessionSummary(record: {
  id: string;
  startedAt: Date;
  endedAt: Date | null;
  status: 'ACTIVE' | 'COMPLETED' | 'INTERRUPTED';
  vehicle: WorkSessionSummary['vehicle'];
}): WorkSessionSummary {
  return {
    id: record.id,
    startedAt: record.startedAt,
    endedAt: record.endedAt,
    status: record.status,
    vehicle: record.vehicle,
  };
}

function mapTripSummary(record: {
  id: string;
  startedAt: Date;
  endedAt: Date | null;
  fareAmount: { toFixed(decimalPlaces?: number): string } | null;
  status: 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
  vehicle: TripSummary['vehicle'];
}): TripSummary {
  return {
    id: record.id,
    startedAt: record.startedAt,
    endedAt: record.endedAt,
    fareAmount: record.fareAmount?.toFixed(2) ?? null,
    status: record.status,
    vehicle: record.vehicle,
  };
}

function mapExpenseSummary(record: {
  id: string;
  category: ExpenseCategory;
  amount: { toFixed(decimalPlaces?: number): string };
  description: string | null;
  recordedAt: Date;
  rider: ExpenseSummary['rider'];
  workSession: { vehicle: { registrationNumber: string } } | null;
}): ExpenseSummary {
  return {
    id: record.id,
    category: record.category,
    amount: record.amount.toFixed(2),
    description: record.description,
    recordedAt: record.recordedAt,
    rider: record.rider,
    vehicleRegistrationNumber: record.workSession?.vehicle.registrationNumber ?? null,
  };
}

function mapLocationUpdateSummary(record: {
  id: string;
  workSessionId: string | null;
  latitude: { toNumber(): number };
  longitude: { toNumber(): number };
  accuracyMeters: { toNumber(): number } | null;
  recordedAt: Date;
  rider: LocationUpdateSummary['rider'];
  vehicle: LocationUpdateSummary['vehicle'];
}): LocationUpdateSummary {
  return {
    id: record.id,
    workSessionId: record.workSessionId,
    latitude: record.latitude.toNumber(),
    longitude: record.longitude.toNumber(),
    accuracyMeters: record.accuracyMeters?.toNumber() ?? null,
    recordedAt: record.recordedAt,
    rider: record.rider,
    vehicle: record.vehicle,
  };
}

function decimalToCents(amount: string): bigint {
  const [wholePart, fraction = ''] = amount.split('.');
  const whole = wholePart ?? '0';
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

function centsToDecimal(cents: bigint): string {
  const sign = cents < 0n ? '-' : '';
  const absolute = cents < 0n ? -cents : cents;
  return `${sign}${absolute / 100n}.${(absolute % 100n).toString().padStart(2, '0')}`;
}

async function purgeExpiredLocationUpdates() {
  try {
    const result = await prisma.locationUpdate.deleteMany({
      where: { recordedAt: { lt: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000) } },
    });
    if (result.count > 0) {
      console.info(JSON.stringify({
        level: 'info',
        message: 'Expired rider location history deleted',
        count: result.count,
      }));
    }
  } catch (error) {
    console.error(JSON.stringify({
      level: 'error',
      message: 'Could not purge expired rider location history',
      error: error instanceof Error ? error.message : String(error),
    }));
  }
}

const server = app.listen(env.PORT, () => {
  console.info(JSON.stringify({
    level: 'info',
    message: 'Boda-Tracker API listening',
    port: env.PORT,
    environment: env.APP_ENV,
  }));
});
void purgeExpiredLocationUpdates();
const locationRetentionInterval = setInterval(() => void purgeExpiredLocationUpdates(), 60 * 60 * 1000);
locationRetentionInterval.unref();

async function shutdown(signal: string) {
  console.info(JSON.stringify({ level: 'info', message: 'Shutting down API', signal }));
  clearInterval(locationRetentionInterval);
  server.close(async (error) => {
    if (error) {
      console.error(JSON.stringify({ level: 'error', message: 'HTTP server shutdown failed', error: error.message }));
      process.exitCode = 1;
    }

    await prisma.$disconnect();
  });
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
