import { StatusBar } from 'expo-status-bar';
import * as SecureStore from 'expo-secure-store';
import * as Location from 'expo-location';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChatAssistant } from './ChatAssistant';
import { resumeShiftLocationTracking, startShiftLocationTracking, stopShiftLocationTracking } from './location-tracking';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar as NativeStatusBar,
  StyleSheet,
  Text as NativeText,
  TextInput,
  type NativeSyntheticEvent,
  type TextProps,
  useWindowDimensions,
  View,
} from 'react-native';
import { Camera, GeoJSONSource, Layer, Map as MapLibreMap, type CameraRef, type PressEvent, type StyleSpecification } from '@maplibre/maplibre-react-native';
import type { FeatureCollection, LineString, Point } from 'geojson';

const apiBaseUrl = (process.env.EXPO_PUBLIC_API_BASE_URL ?? 'http://127.0.0.1:3001/api/v1')
  .replace(/\/+$/, '');
const osmMapStyle: StyleSpecification = {
  version: 8,
  sources: {
    'osm-raster': {
      type: 'raster',
      tiles: [`${apiBaseUrl}/maps/tiles/{z}/{x}/{y}`],
      tileSize: 256,
      maxzoom: 19,
      attribution: '© OpenStreetMap contributors',
    },
  },
  layers: [{ id: 'osm-raster-layer', type: 'raster', source: 'osm-raster' }],
};
const sessionStorageKey = 'boda-rider-session';
const androidTopInset = Platform.OS === 'android' ? NativeStatusBar.currentHeight ?? 0 : 0;
const colors = {
  primary: '#0f6cbd',
  primaryDark: '#004578',
  primarySoft: '#eff6fc',
  ink: '#242424',
  muted: '#616161',
  line: '#d1d1d1',
  canvas: '#f5f5f5',
  white: '#ffffff',
  accent: '#0f6cbd',
  accentSoft: '#eff6fc',
  red: '#c42b1c',
  dangerSoft: '#fdf3f4',
};

type RiderUser = {
  id: string;
  fullName: string;
  phoneNumber: string;
  email: string | null;
  emailVerified: boolean;
  role: 'PLATFORM_ADMIN' | 'SACCO_ADMIN' | 'RIDER';
  saccoId: string | null;
  saccoName: string | null;
};

type AuthSession = {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: RiderUser;
};

type LoginStep = 'credentials' | 'login-code' | 'activation-email' | 'activation-code';
type LoginMethod = 'email' | 'phone';

type Tab = 'Today' | 'Trips' | 'Maps' | 'Account';

type WorkdayAssignment = {
  id: string;
  status: 'ACTIVE' | 'ENDED';
  assignedAt: string;
  unassignedAt: string | null;
  rider: { id: string; fullName: string; phoneNumber: string };
  vehicle: { id: string; registrationNumber: string; type: 'MOTORCYCLE' | 'MATATU' };
};

type WorkSession = {
  id: string;
  startedAt: string;
  endedAt: string | null;
  status: 'ACTIVE' | 'COMPLETED' | 'INTERRUPTED';
  vehicle: WorkdayAssignment['vehicle'];
};

type RiderWorkspace = {
  assignment: WorkdayAssignment | null;
  workSession: WorkSession | null;
};

type RiderTrip = {
  id: string;
  startedAt: string;
  endedAt: string | null;
  fareAmount: string | null;
  status: 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
  vehicle: WorkdayAssignment['vehicle'];
};

type ExpenseCategory = 'FUEL' | 'PARKING' | 'MAINTENANCE' | 'OTHER';

type RiderExpense = {
  id: string;
  category: ExpenseCategory;
  amount: string;
  description: string | null;
  recordedAt: string;
};

type MapCoordinate = {
  latitude: number;
  longitude: number;
};

type PlaceSuggestion = {
  placeId: string;
  description: string;
} & MapCoordinate;

type PlaceDestination = MapCoordinate & {
  name: string;
};

type RouteOption = {
  id: string;
  distanceMeters: number;
  durationSeconds: number;
  encodedPolyline: string;
};

const nairobiCoordinate: MapCoordinate = {
  latitude: -1.2864,
  longitude: 36.8172,
};

export default function App() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [isRestoring, setIsRestoring] = useState(true);
  const [phoneNumber, setPhoneNumber] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loginMethod, setLoginMethod] = useState<LoginMethod>('email');
  const [loginStep, setLoginStep] = useState<LoginStep>('credentials');
  const [verificationCode, setVerificationCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [loginNotice, setLoginNotice] = useState('');
  const [isPasswordChangeRequested, setIsPasswordChangeRequested] = useState(false);
  const [passwordChangeCode, setPasswordChangeCode] = useState('');
  const [passwordChangePassword, setPasswordChangePassword] = useState('');
  const [passwordChangeNotice, setPasswordChangeNotice] = useState('');
  const [emailUpdate, setEmailUpdate] = useState('');
  const [emailUpdateCode, setEmailUpdateCode] = useState('');
  const [isEmailUpdateCodeRequested, setIsEmailUpdateCodeRequested] = useState(false);
  const [emailUpdateNotice, setEmailUpdateNotice] = useState('');
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [activeTab, setActiveTab] = useState<Tab>('Today');
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [hasOpenedMaps, setHasOpenedMaps] = useState(false);
  const [riderWorkspace, setRiderWorkspace] = useState<RiderWorkspace | null>(null);
  const [isWorkspaceLoading, setIsWorkspaceLoading] = useState(true);
  const [isWorkSessionSubmitting, setIsWorkSessionSubmitting] = useState(false);
  const [trips, setTrips] = useState<RiderTrip[]>([]);
  const [isTripsLoading, setIsTripsLoading] = useState(true);
  const [isTripSubmitting, setIsTripSubmitting] = useState(false);
  const [fareAmount, setFareAmount] = useState('');
  const [expenses, setExpenses] = useState<RiderExpense[]>([]);
  const [isExpensesLoading, setIsExpensesLoading] = useState(true);
  const [isExpenseSubmitting, setIsExpenseSubmitting] = useState(false);
  const [expenseAmount, setExpenseAmount] = useState('');
  const [expenseCategory, setExpenseCategory] = useState<ExpenseCategory>('FUEL');
  const [expenseDescription, setExpenseDescription] = useState('');
  const [isLocationTracking, setIsLocationTracking] = useState(false);
  const [isLocationTrackingStarting, setIsLocationTrackingStarting] = useState(false);
  const [pendingTripKey, setPendingTripKey] = useState<string | null>(null);
  const initializedTrackingSessionRef = useRef<string | null>(null);
  const [todayLabel] = useState(() => new Intl.DateTimeFormat('en-KE', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(new Date()).toUpperCase());

  useEffect(() => {
    let mounted = true;
    void restoreSession().then((restored) => {
      if (!mounted) return;
      setSession(restored);
      setIsRestoring(false);
    });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    if (!session) return () => { mounted = false; };
    void fetchRiderWorkspace(session.accessToken)
      .then((workspace) => {
        if (mounted) setRiderWorkspace(workspace);
      })
      .catch((cause: unknown) => {
        if (mounted) {
          setError(cause instanceof Error
            ? cause.message
            : 'Could not load your rider workday. Check your connection and try again.');
        }
      })
      .finally(() => {
        if (mounted) setIsWorkspaceLoading(false);
      });

    return () => { mounted = false; };
  }, [session]);

  useEffect(() => {
    let mounted = true;
    if (!session) return () => { mounted = false; };
    void fetchRiderExpenses(session.accessToken)
      .then((loadedExpenses) => {
        if (mounted) setExpenses(loadedExpenses);
      })
      .catch((cause: unknown) => {
        if (mounted) {
          setError(cause instanceof Error
            ? cause.message
            : 'Could not load your expense history. Check your connection and try again.');
        }
      })
      .finally(() => {
        if (mounted) setIsExpensesLoading(false);
      });

    return () => { mounted = false; };
  }, [session]);

  useEffect(() => {
    const workSession = riderWorkspace?.workSession;
    if (isWorkspaceLoading || !session || !workSession) {
      if (!workSession) {
        initializedTrackingSessionRef.current = null;
      }
      return;
    }
    if (initializedTrackingSessionRef.current === workSession.id) return;
    initializedTrackingSessionRef.current = workSession.id;
    void resumeShiftLocationTracking(workSession.id)
      .then(setIsLocationTracking)
      .catch((cause: unknown) => {
        setIsLocationTracking(false);
        setError(cause instanceof Error
          ? cause.message
          : 'Could not resume shift location tracking. Check your location settings.');
      });
  }, [isWorkspaceLoading, riderWorkspace?.workSession, session]);

  useEffect(() => {
    let mounted = true;
    if (!session) return () => { mounted = false; };
    void fetchRiderTrips(session.accessToken)
      .then((loadedTrips) => {
        if (mounted) setTrips(loadedTrips);
      })
      .catch((cause: unknown) => {
        if (mounted) {
          setError(cause instanceof Error
            ? cause.message
            : 'Could not load your trip history. Check your connection and try again.');
        }
      })
      .finally(() => {
        if (mounted) setIsTripsLoading(false);
      });

    return () => { mounted = false; };
  }, [session]);

  const initials = useMemo(
    () => session?.user.fullName.split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('') ?? 'BT',
    [session?.user.fullName],
  );

  async function signIn() {
    setError('');
    setLoginNotice('');
    setIsSubmitting(true);
    try {
      const response = await fetch(`${apiBaseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(loginMethod === 'email' ? { email, password } : { phoneNumber, password }),
      });
      const result = await response.json() as AuthResponse;
      if (response.status === 202 && result.verificationRequired) {
        setLoginStep('login-code');
        setVerificationCode('');
        setLoginNotice(result.verificationChannel === 'email'
          ? 'A verification code has been sent to your email.'
          : 'A verification code has been sent to your phone.');
        return;
      }
      if (!response.ok || !result.user || !result.accessToken || !result.refreshToken) {
        setError(result.error?.message ?? 'Sign-in failed. Check your email or phone number and password.');
        return;
      }
      await acceptSession(result);
    } catch {
      setError(`Could not reach the sign-in service at ${apiBaseUrl}. Check the phone connection and try again.`);
    } finally {
      setIsSubmitting(false);
    }
  }

  async function acceptSession(result: AuthResponse) {
    if (!result.user || !result.accessToken || !result.refreshToken) {
      setError('Sign-in did not return a valid session. Please try again.');
      return;
    }
      if (result.user.role !== 'RIDER') {
        await fetch(`${apiBaseUrl}/auth/logout`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ refreshToken: result.refreshToken }),
        }).catch(() => undefined);
        setError('This app is for rider accounts. Sign in with the rider account created by your SACCO.');
        return;
      }
      const nextSession = result as AuthSession;
      await SecureStore.setItemAsync(sessionStorageKey, JSON.stringify(nextSession));
      setSession(nextSession);
      setIsWorkspaceLoading(true);
      setIsTripsLoading(true);
      setTrips([]);
      setPassword('');
      setVerificationCode('');
      setLoginStep('credentials');
      setActiveTab('Today');
  }

  async function verifyLoginCode() {
    setError('');
    setIsSubmitting(true);
    try {
      const emailLogin = loginMethod === 'email';
      const response = await fetch(`${apiBaseUrl}/auth/login/${emailLogin ? 'email/verify' : 'verify'}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ [emailLogin ? 'email' : 'phoneNumber']: emailLogin ? email : phoneNumber, code: verificationCode }),
      });
      const result = await response.json() as AuthResponse;
      if (!response.ok) {
        setError(result.error?.message ?? 'The code could not be verified. Request a new code and try again.');
        return;
      }
      await acceptSession(result);
    } catch {
      setError('Could not reach the verification service. Check your connection and try again.');
    } finally {
      setIsSubmitting(false);
    }
  }

  async function requestActivationCode() {
    setError('');
    setIsSubmitting(true);
    try {
      const response = await fetch(`${apiBaseUrl}/auth/email/verification/request`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const result = await response.json() as { error?: { message?: string } };
      if (!response.ok) {
        setError(result.error?.message ?? 'Could not request an activation code. Try again later.');
        return;
      }
      setLoginStep('activation-code');
      setVerificationCode('');
      setLoginNotice('If this email has an invited rider account, a verification code has been sent. Enter it to activate your account.');
    } catch {
      setError('Could not reach the activation service. Check your connection and try again.');
    } finally {
      setIsSubmitting(false);
    }
  }

  async function completeActivation() {
    setError('');
    setIsSubmitting(true);
    try {
      const response = await fetch(`${apiBaseUrl}/auth/activation/email/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, code: verificationCode, password: newPassword }),
      });
      const result = await response.json().catch(() => ({})) as { error?: { message?: string } };
      if (!response.ok) {
        setError(result.error?.message ?? 'Could not activate this account. Check the code and try again.');
        return;
      }
      setLoginStep('credentials');
      setPassword('');
      setVerificationCode('');
      setNewPassword('');
      setLoginNotice('Your password is set. Sign in to continue.');
    } catch {
      setError('Could not reach the activation service. Check your connection and try again.');
    } finally {
      setIsSubmitting(false);
    }
  }

  async function requestPasswordChangeCode() {
    if (!session) return;
    setError('');
    setPasswordChangeNotice('');
    setIsSubmitting(true);
    try {
      const response = await fetch(`${apiBaseUrl}/auth/password/change/request`, {
        method: 'POST',
        headers: { authorization: ['Bearer', session.accessToken].join(' ') },
      });
      const result = await response.json().catch(() => ({})) as { error?: { message?: string } };
      if (!response.ok) {
        setError(result.error?.message ?? 'Could not send a password verification code.');
        return;
      }
      setIsPasswordChangeRequested(true);
      setPasswordChangeCode('');
      setPasswordChangeNotice('A password verification code has been sent to your phone.');
    } catch {
      setError('Could not reach the password service. Check your connection and try again.');
    } finally {
      setIsSubmitting(false);
    }
  }

  async function completePasswordChange() {
    if (!session) return;
    setError('');
    setIsSubmitting(true);
    try {
      const response = await fetch(`${apiBaseUrl}/auth/password/change/complete`, {
        method: 'POST',
        headers: {
          authorization: ['Bearer', session.accessToken].join(' '),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ code: passwordChangeCode, password: passwordChangePassword }),
      });
      const result = await response.json().catch(() => ({})) as { error?: { message?: string } };
      if (!response.ok) {
        setError(result.error?.message ?? 'Could not change your password. Check the code and try again.');
        return;
      }
      await SecureStore.deleteItemAsync(sessionStorageKey);
      setSession(null);
      setRiderWorkspace(null);
      setIsWorkspaceLoading(false);
      setTrips([]);
      setIsTripsLoading(false);
      setPassword('');
      setPasswordChangePassword('');
      setIsPasswordChangeRequested(false);
      setPasswordChangeNotice('');
      setLoginNotice('Password updated. Sign in with your new password and verify your phone.');
    } catch {
      setError('Could not reach the password service. Check your connection and try again.');
    } finally {
      setIsSubmitting(false);
    }
  }

  async function requestEmailConfirmation() {
    if (!session) return;
    setError('');
    setEmailUpdateNotice('');
    setIsSubmitting(true);
    try {
      const addingEmail = !session.user.email && !isEmailUpdateCodeRequested;
      const emailToConfirm = session.user.email ?? emailUpdate.trim().toLowerCase();
      const response = await fetch(
        `${apiBaseUrl}/auth/${addingEmail ? 'email/add' : 'email/verification/request'}`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(addingEmail ? { authorization: `Bearer ${session.accessToken}` } : {}),
          },
          body: JSON.stringify({ email: emailToConfirm }),
        },
      );
      const result = await response.json().catch(() => ({})) as { error?: { code?: string; message?: string } };
      if (!response.ok) {
        if (addingEmail
          && ['EMAIL_UPDATE_DELIVERY_FAILED', 'VERIFICATION_RATE_LIMITED'].includes(result.error?.code ?? '')) {
          const updatedSession: AuthSession = {
            ...session,
            user: { ...session.user, email: emailToConfirm, emailVerified: false },
          };
          await SecureStore.setItemAsync(sessionStorageKey, JSON.stringify(updatedSession));
          setSession(updatedSession);
        }
        setError(result.error?.message ?? 'Could not send an email confirmation code.');
        return;
      }
      setEmailUpdate(emailToConfirm);
      setEmailUpdateCode('');
      setIsEmailUpdateCodeRequested(true);
      setEmailUpdateNotice(`A confirmation code was sent to ${emailToConfirm}.`);
    } catch {
      setError('Could not reach the email confirmation service. Check your connection and try again.');
    } finally {
      setIsSubmitting(false);
    }
  }

  async function confirmAccountEmail() {
    if (!session) return;
    setError('');
    setIsSubmitting(true);
    try {
      const response = await fetch(`${apiBaseUrl}/auth/email/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: emailUpdate, code: emailUpdateCode }),
      });
      const result = await response.json().catch(() => ({})) as { error?: { message?: string } };
      if (!response.ok) {
        setError(result.error?.message ?? 'The code is invalid or expired. Request another code.');
        return;
      }
      const updatedSession: AuthSession = {
        ...session,
        user: { ...session.user, email: emailUpdate, emailVerified: true },
      };
      await SecureStore.setItemAsync(sessionStorageKey, JSON.stringify(updatedSession));
      setSession(updatedSession);
      setIsEmailUpdateCodeRequested(false);
      setEmailUpdateCode('');
      setEmailUpdateNotice('Your email is confirmed and ready for email sign-in.');
    } catch {
      setError('Could not reach the email confirmation service. Check your connection and try again.');
    } finally {
      setIsSubmitting(false);
    }
  }

  async function signOut() {
    if (!session) return;
    if (riderWorkspace?.workSession) {
      setError('End your shift before signing out so shift location tracking can stop.');
      return;
    }
    setIsSubmitting(true);
    try {
      const response = await fetch(`${apiBaseUrl}/auth/logout`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: session.refreshToken }),
      });
      if (!response.ok) {
        setError('Could not end the server session. Check your connection and try again.');
        return;
      }
      await SecureStore.deleteItemAsync(sessionStorageKey);
      setSession(null);
      setRiderWorkspace(null);
      setIsWorkspaceLoading(false);
      setTrips([]);
      setIsTripsLoading(false);
      setExpenses([]);
      setIsExpensesLoading(false);
      setPassword('');
      setError('');
    } catch {
      setError('Could not reach the sign-in service. Reconnect and try signing out again.');
    } finally {
      setIsSubmitting(false);
    }
  }

  async function refreshAccessToken(): Promise<string> {
    if (!session) throw new Error('Your sign-in has expired. Please sign in again.');

    const response = await fetch(`${apiBaseUrl}/auth/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken: session.refreshToken }),
    });
    const result = await response.json() as AuthResponse;
    if (response.status === 401) {
      await SecureStore.deleteItemAsync(sessionStorageKey);
      setError('Your sign-in has expired. Please sign in again.');
      setSession(null);
      throw new Error('Your sign-in has expired. Please sign in again.');
    }
    if (!response.ok || !result.user || result.user.role !== 'RIDER'
      || !result.accessToken || !result.refreshToken) {
      throw new Error(result.error?.message ?? 'Could not renew your sign-in. Please try again.');
    }

    const nextSession = result as AuthSession;
    await SecureStore.setItemAsync(sessionStorageKey, JSON.stringify(nextSession));
    setSession(nextSession);
    return nextSession.accessToken;
  }

  async function refreshRiderWorkspace() {
    if (!session) return;
    setError('');
    setIsWorkspaceLoading(true);
    try {
      const workspace = await fetchRiderWorkspace(session.accessToken);
      setRiderWorkspace(workspace);
      if (!workspace.workSession) {
        await stopShiftLocationTracking();
        setIsLocationTracking(false);
        initializedTrackingSessionRef.current = null;
      }
    } catch (cause: unknown) {
      setError(cause instanceof Error
        ? cause.message
        : 'Could not load your rider workday. Check your connection and try again.');
    } finally {
      setIsWorkspaceLoading(false);
    }
  }

  async function changeWorkSession(action: 'start' | 'end') {
    if (!session || (action === 'start' && !riderWorkspace?.assignment)) return;
    if (action === 'end' && !riderWorkspace?.workSession) return;
    setError('');
    setIsWorkSessionSubmitting(true);
    try {
      const path = action === 'start'
        ? `${apiBaseUrl}/work-sessions/start`
        : `${apiBaseUrl}/work-sessions/${encodeURIComponent(riderWorkspace?.workSession?.id ?? '')}/end`;
      const response = await fetch(path, {
        method: 'POST',
        headers: { authorization: ['Bearer', session.accessToken].join(' ') },
      });
      const result = await response.json() as {
        data?: WorkSession;
        error?: { message?: string };
      };
      if (!response.ok || !result.data) {
        setError(result.error?.message ?? 'Could not update your work session. Try again.');
        return;
      }
      if (action === 'start') {
        initializedTrackingSessionRef.current = result.data.id;
        try {
          await startShiftLocationTracking(result.data.id);
          setIsLocationTracking(true);
          setError('');
        } catch (cause: unknown) {
          setIsLocationTracking(false);
          setError(cause instanceof Error
            ? `Shift started, but location tracking is not active: ${cause.message}`
            : 'Shift started, but location tracking could not start. Check your location settings.');
        }
      } else {
        try {
          await stopShiftLocationTracking();
          setError('');
        } catch {
          setError('Shift ended, but location tracking could not be stopped. Restart the app and check location settings.');
        }
        setIsLocationTracking(false);
        initializedTrackingSessionRef.current = null;
      }
      setRiderWorkspace((current) => current
        ? { ...current, workSession: action === 'start' ? result.data ?? null : null }
        : current);
    } catch {
      setError('Could not reach the workday service. Check your connection and try again.');
    } finally {
      setIsWorkSessionSubmitting(false);
    }
  }

  async function enableShiftLocationTracking() {
    const workSession = riderWorkspace?.workSession;
    if (!workSession) return;
    setIsLocationTrackingStarting(true);
    setError('');
    try {
      await startShiftLocationTracking(workSession.id);
      setIsLocationTracking(true);
    } catch (cause: unknown) {
      setIsLocationTracking(false);
      setError(cause instanceof Error
        ? cause.message
        : 'Could not start location tracking. Check your location settings.');
    } finally {
      setIsLocationTrackingStarting(false);
    }
  }

  async function startTrip() {
    if (!session || !riderWorkspace?.workSession || trips.some((trip) => trip.status === 'IN_PROGRESS')) return;
    setError('');
    setIsTripSubmitting(true);
    const idempotencyKey = pendingTripKey ?? createTripIdempotencyKey();
    setPendingTripKey(idempotencyKey);
    try {
      const response = await fetch(`${apiBaseUrl}/trips/start`, {
        method: 'POST',
        headers: {
          authorization: ['Bearer', session.accessToken].join(' '),
          'Idempotency-Key': idempotencyKey,
        },
      });
      const result = await response.json() as { data?: RiderTrip; error?: { message?: string } };
      if (!response.ok || !result.data) {
        setError(result.error?.message ?? 'Could not start this trip. Try again.');
        return;
      }
      const startedTrip = result.data;
      setTrips((current) => [startedTrip, ...current.filter((trip) => trip.id !== startedTrip.id)]);
      setPendingTripKey(null);
      setHasOpenedMaps(true);
      setActiveTab('Maps');
    } catch {
      setError('The trip start could not be confirmed. Retry to safely check the same request.');
    } finally {
      setIsTripSubmitting(false);
    }
  }

  async function completeTrip(tripId: string) {
    if (!session || !fareAmount.trim()) return;
    setError('');
    setIsTripSubmitting(true);
    try {
      const response = await fetch(`${apiBaseUrl}/trips/${encodeURIComponent(tripId)}/complete`, {
        method: 'POST',
        headers: {
          authorization: ['Bearer', session.accessToken].join(' '),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ fareAmount: fareAmount.trim() }),
      });
      const result = await response.json() as { data?: RiderTrip; error?: { message?: string } };
      if (!response.ok || !result.data) {
        setError(result.error?.message ?? 'Could not complete this trip. Check the fare and try again.');
        return;
      }
      const completedTrip = result.data;
      setTrips((current) => current.map((trip) => trip.id === completedTrip.id ? completedTrip : trip));
      setFareAmount('');
    } catch {
      setError('The trip completion could not be confirmed. Retry with the same fare.');
    } finally {
      setIsTripSubmitting(false);
    }
  }

  async function createExpense() {
    if (!session || !expenseAmount.trim() || !riderWorkspace?.workSession) return;
    setIsExpenseSubmitting(true);
    setError('');
    try {
      const response = await fetch(`${apiBaseUrl}/expenses`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${session.accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          category: expenseCategory,
          amount: expenseAmount.trim(),
          description: expenseDescription.trim() || null,
        }),
      });
      const result = await response.json() as { data?: RiderExpense; error?: { message?: string } };
      if (!response.ok || !result.data) {
        setError(result.error?.message ?? 'Could not save this expense. Check the amount and try again.');
        return;
      }
      setExpenses((current) => [result.data!, ...current]);
      setExpenseAmount('');
      setExpenseDescription('');
    } catch {
      setError('Could not reach the expense service. Check your connection and try again.');
    } finally {
      setIsExpenseSubmitting(false);
    }
  }

  if (isRestoring) {
    return (
      <SafeAreaView style={styles.loadingScreen}>
        <View style={styles.brandMark}><Text style={styles.brandLetter}>B</Text></View>
        <ActivityIndicator color={colors.primary} size="large" />
        <Text style={styles.loadingText}>Preparing your rider account…</Text>
        <StatusBar style="dark" />
      </SafeAreaView>
    );
  }

  if (!session) {
    return (
      <LoginScreen
        error={error}
        loginNotice={loginNotice}
        loginStep={loginStep}
        isSubmitting={isSubmitting}
        password={password}
        email={email}
        loginMethod={loginMethod}
        setEmail={setEmail}
        setLoginMethod={setLoginMethod}
        phoneNumber={phoneNumber}
        setPassword={setPassword}
        setPhoneNumber={setPhoneNumber}
        newPassword={newPassword}
        setNewPassword={setNewPassword}
        verificationCode={verificationCode}
        setVerificationCode={setVerificationCode}
        setLoginStep={setLoginStep}
        signIn={() => void signIn()}
        verifyLoginCode={() => void verifyLoginCode()}
        requestActivationCode={() => void requestActivationCode()}
        completeActivation={() => void completeActivation()}
      />
    );
  }

  return (
    <SafeAreaView style={styles.app}>
      <StatusBar style="dark" />
      {activeTab === 'Today' && <MapIllustration />}
      <View style={styles.topBar}>
        <View style={styles.brandRow}>
          <View style={styles.brandMarkSmall}><Text style={styles.brandLetterSmall}>B</Text></View>
          <Text style={styles.brandName}>Boda-Tracker</Text>
        </View>
        <View style={styles.avatar}><Text style={styles.avatarText}>{initials}</Text></View>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {activeTab === 'Today' && (
          <TodayScreen
            dateLabel={todayLabel}
            error={error}
            isLoading={isWorkspaceLoading}
            isLocationTracking={isLocationTracking}
            isLocationTrackingStarting={isLocationTrackingStarting}
            isSubmitting={isWorkSessionSubmitting}
            onEndShift={() => void changeWorkSession('end')}
            onEnableLocationTracking={() => void enableShiftLocationTracking()}
            onRefreshWorkspace={() => void refreshRiderWorkspace()}
            onStartShift={() => void changeWorkSession('start')}
            session={session}
            setActiveTab={setActiveTab}
            workspace={riderWorkspace}
          />
        )}
        {activeTab === 'Trips' && (
          <TripsScreen
            error={error}
            expenseAmount={expenseAmount}
            expenseCategory={expenseCategory}
            expenseDescription={expenseDescription}
            expenses={expenses}
            isExpenseSubmitting={isExpenseSubmitting}
            isExpensesLoading={isExpensesLoading}
            fareAmount={fareAmount}
            isLoading={isTripsLoading}
            isShiftActive={Boolean(riderWorkspace?.workSession)}
            isSubmitting={isTripSubmitting}
            onCompleteTrip={(tripId) => void completeTrip(tripId)}
            onCreateExpense={() => void createExpense()}
            onStartTrip={() => void startTrip()}
            setFareAmount={setFareAmount}
            setExpenseAmount={setExpenseAmount}
            setExpenseCategory={setExpenseCategory}
            setExpenseDescription={setExpenseDescription}
            trips={trips}
          />
        )}
        {hasOpenedMaps && (
          <View style={{ display: activeTab === 'Maps' ? 'flex' : 'none' }}>
          <MapsScreen
            activeTrip={trips.find((trip) => trip.status === 'IN_PROGRESS') ?? null}
            accessToken={session.accessToken}
            isShiftActive={Boolean(riderWorkspace?.workSession)}
            isStartingTrip={isTripSubmitting}
            isTripStatusLoading={isTripsLoading || isWorkspaceLoading}
            isVisible={activeTab === 'Maps'}
            onGoToToday={() => {
              setActiveTab('Today');
              setError('');
            }}
            onStartTrip={() => void startTrip()}
          />
          </View>
        )}
        {activeTab === 'Account' && (
          <AccountScreen
            error={error}
            isSubmitting={isSubmitting}
            isPasswordChangeRequested={isPasswordChangeRequested}
            passwordChangeCode={passwordChangeCode}
            passwordChangePassword={passwordChangePassword}
            passwordChangeNotice={passwordChangeNotice}
            emailUpdate={emailUpdate}
            emailUpdateCode={emailUpdateCode}
            emailUpdateNotice={emailUpdateNotice}
            isEmailUpdateCodeRequested={isEmailUpdateCodeRequested}
            session={session}
            requestPasswordChangeCode={() => void requestPasswordChangeCode()}
            completePasswordChange={() => void completePasswordChange()}
            setPasswordChangeCode={setPasswordChangeCode}
            setPasswordChangePassword={setPasswordChangePassword}
            setEmailUpdate={setEmailUpdate}
            setEmailUpdateCode={setEmailUpdateCode}
            requestEmailConfirmation={() => void requestEmailConfirmation()}
            confirmAccountEmail={() => void confirmAccountEmail()}
            cancelPasswordChange={() => {
              setIsPasswordChangeRequested(false);
              setPasswordChangeCode('');
              setPasswordChangePassword('');
              setPasswordChangeNotice('');
              setError('');
            }}
            signOut={() => void signOut()}
          />
        )}
        {error && activeTab !== 'Account' && activeTab !== 'Today' && (
          <Text accessibilityRole="alert" style={styles.inlineError}>{error}</Text>
        )}
      </ScrollView>

      <View pointerEvents="box-none" style={styles.chatLauncherContainer}>
        <Pressable
          accessibilityLabel="Open rider assistant"
          accessibilityRole="button"
          onPress={() => setIsChatOpen(true)}
          style={styles.chatLauncher}
        >
          <Text style={styles.chatLauncherIcon}>✦</Text>
          <Text style={styles.chatLauncherText}>Ask Boda</Text>
        </Pressable>
      </View>
      <ChatAssistant
        accessToken={session.accessToken}
        apiBaseUrl={apiBaseUrl}
        onClose={() => setIsChatOpen(false)}
        onOpenMaps={() => {
          setIsChatOpen(false);
          setActiveTab('Maps');
          setHasOpenedMaps(true);
          setError('');
        }}
        refreshAccessToken={refreshAccessToken}
        visible={isChatOpen}
      />

      <View style={styles.tabBar}>
        {([
          ['Today', '⌂'],
          ['Trips', '↗'],
          ['Maps', '⌖'],
          ['Account', '○'],
        ] as const).map(([tab, icon]) => (
          <Pressable
            accessibilityRole="tab"
            accessibilityState={{ selected: activeTab === tab }}
            key={tab}
            onPress={() => {
              setActiveTab(tab);
              if (tab === 'Maps') setHasOpenedMaps(true);
              setError('');
            }}
            style={[styles.tab, activeTab === tab && styles.tabActive]}
          >
            <Text style={[styles.tabIcon, activeTab === tab && styles.tabIconActive]}>{icon}</Text>
            <Text style={[styles.tabLabel, activeTab === tab && styles.tabLabelActive]}>{tab}</Text>
          </Pressable>
        ))}
      </View>
    </SafeAreaView>
  );
}

function LoginScreen({
  error,
  loginNotice,
  loginStep,
  isSubmitting,
  password,
  email,
  loginMethod,
  newPassword,
  phoneNumber,
  verificationCode,
  setLoginStep,
  setEmail,
  setLoginMethod,
  setNewPassword,
  setPassword,
  setPhoneNumber,
  setVerificationCode,
  signIn,
  verifyLoginCode,
  requestActivationCode,
  completeActivation,
}: {
  error: string;
  loginNotice: string;
  loginStep: LoginStep;
  isSubmitting: boolean;
  password: string;
  email: string;
  loginMethod: LoginMethod;
  newPassword: string;
  phoneNumber: string;
  verificationCode: string;
  setLoginStep: (step: LoginStep) => void;
  setNewPassword: (value: string) => void;
  setPassword: (value: string) => void;
  setPhoneNumber: (value: string) => void;
  setEmail: (value: string) => void;
  setLoginMethod: (method: LoginMethod) => void;
  setVerificationCode: (value: string) => void;
  signIn: () => void;
  verifyLoginCode: () => void;
  requestActivationCode: () => void;
  completeActivation: () => void;
}) {
  return (
    <SafeAreaView style={styles.loginScreen}>
      <MapIllustration />
      <StatusBar style="light" />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.loginKeyboard}
      >
        <ScrollView contentContainerStyle={styles.loginContent} keyboardShouldPersistTaps="handled">
          <View style={styles.loginBrand}>
            <View style={styles.brandMark}><Text style={styles.brandLetter}>B</Text></View>
            <Text style={[styles.loginBrandName, styles.loginBrandNameOnMap]}>Boda-Tracker</Text>
          </View>

          <View style={[styles.loginIntro, styles.loginIntroOnMap]}>
            <Text style={[styles.eyebrow, styles.loginEyebrowOnMap]}>RIDER APP · KENYA</Text>
            <Text style={[styles.loginTitle, styles.loginTitleOnMap]}>
              {loginStep === 'credentials'
                ? 'Your day starts here.'
                : loginStep.startsWith('activation')
                  ? loginStep === 'activation-email' ? 'Create your account.' : 'Verify your email.'
                  : `Verify your ${loginMethod === 'email' ? 'email' : 'phone'}.`}
            </Text>
            <Text style={[styles.loginDescription, styles.loginDescriptionOnMap]}>
              {loginStep === 'credentials'
                ? loginMethod === 'email'
                  ? 'Sign in with your email and password. A verification code will be sent to your email.'
                  : 'Sign in with your phone number and password. A verification code will be sent to your phone.'
                : loginStep.startsWith('activation')
                  ? loginStep === 'activation-email'
                    ? 'Use the email your SACCO invited and create a password. We’ll send you a code to verify your email.'
                    : 'Enter the verification code sent to your email to activate your rider account.'
                  : `Enter the six-digit code sent to your ${loginMethod === 'email' ? 'email' : 'phone'} to finish signing in.`}
            </Text>
          </View>

          <View style={styles.loginCard}>
            {(loginStep === 'credentials' || loginStep === 'activation-email') && (
              <>
                {loginStep === 'activation-email' || loginMethod === 'email' ? (
                  <>
                    <Text style={styles.fieldLabel}>Email address</Text>
                    <TextInput
                      accessibilityLabel="Email address"
                      autoComplete="email"
                      autoCapitalize="none"
                      keyboardType="email-address"
                      onChangeText={setEmail}
                      placeholder="name@example.com"
                      placeholderTextColor={colors.muted}
                      style={styles.input}
                      value={email}
                    />
                  </>
                ) : (
                  <>
                    <Text style={styles.fieldLabel}>Phone number</Text>
                    <TextInput
                      accessibilityLabel="Phone number"
                      autoComplete="tel"
                      autoCapitalize="none"
                      keyboardType="phone-pad"
                      onChangeText={setPhoneNumber}
                      placeholder="+254 7XX XXX XXX"
                      placeholderTextColor={colors.muted}
                      style={styles.input}
                      value={phoneNumber}
                    />
                  </>
                )}
              </>
            )}
            {loginStep === 'credentials' && (
              <>
                <Text style={[styles.fieldLabel, styles.passwordLabel]}>Password</Text>
                <TextInput
                  accessibilityLabel="Password"
                  autoCapitalize="none"
                  autoComplete="current-password"
                  onChangeText={setPassword}
                  onSubmitEditing={signIn}
                  placeholder="Enter your password"
                  placeholderTextColor={colors.muted}
                  secureTextEntry
                  style={styles.input}
                  value={password}
                />
              </>
            )}
            {loginStep === 'activation-email' && (
              <>
                <Text style={[styles.fieldLabel, styles.passwordLabel]}>Create a password</Text>
                <TextInput
                  accessibilityLabel="Create a password"
                  autoCapitalize="none"
                  autoComplete="new-password"
                  maxLength={128}
                  onChangeText={setNewPassword}
                  placeholder="At least 14 characters"
                  placeholderTextColor={colors.muted}
                  secureTextEntry
                  style={styles.input}
                  value={newPassword}
                />
              </>
            )}
            {(loginStep === 'login-code' || loginStep === 'activation-code') && (
              <>
                <Text style={styles.fieldLabel}>Six-digit code</Text>
                <TextInput
                  accessibilityLabel="Six-digit verification code"
                  autoComplete="one-time-code"
                  keyboardType="number-pad"
                  maxLength={6}
                  onChangeText={setVerificationCode}
                  placeholder="000000"
                  placeholderTextColor={colors.muted}
                  style={styles.input}
                  value={verificationCode}
                />
              </>
            )}
            {loginNotice ? <Text style={styles.loginNotice}>{loginNotice}</Text> : null}
            {error ? <Text accessibilityRole="alert" style={styles.loginError}>{error}</Text> : null}
            {loginStep === 'credentials' && (
              <>
                <LoginAction
                  label="Sign in  →"
                  disabled={isSubmitting || !(loginMethod === 'email' ? email.trim() : phoneNumber.trim()) || !password}
                  isSubmitting={isSubmitting}
                  onPress={signIn}
                />
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setLoginMethod(loginMethod === 'email' ? 'phone' : 'email')}
                  style={styles.loginSecondaryButton}
                >
                  <Text style={styles.loginSecondaryText}>
                    {loginMethod === 'email' ? 'Use phone number instead' : 'Use email instead'}
                  </Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={() => setLoginStep('activation-email')} style={styles.loginSecondaryButton}>
                  <Text style={styles.loginSecondaryText}>Create an invited rider account, only if you were invited</Text>
                </Pressable>
                <Text style={styles.loginHelp}>Email sign-in is preferred. Phone sign-in remains available.</Text>
              </>
            )}
            {loginStep === 'login-code' && (
              <>
                <LoginAction
                  label="Verify and sign in"
                  disabled={isSubmitting || verificationCode.length !== 6}
                  isSubmitting={isSubmitting}
                  onPress={verifyLoginCode}
                />
                <Pressable accessibilityRole="button" disabled={isSubmitting} onPress={signIn} style={styles.loginSecondaryButton}>
                  <Text style={styles.loginSecondaryText}>Resend code</Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={() => { setLoginStep('credentials'); setVerificationCode(''); }} style={styles.loginSecondaryButton}>
                  <Text style={styles.loginSecondaryText}>Back to sign in</Text>
                </Pressable>
              </>
            )}
            {loginStep === 'activation-email' && (
              <>
                <LoginAction
                  label="Create account and send code"
                  disabled={isSubmitting || !email.trim() || newPassword.length < 14}
                  isSubmitting={isSubmitting}
                  onPress={requestActivationCode}
                />
                <Pressable accessibilityRole="button" onPress={() => setLoginStep('credentials')} style={styles.loginSecondaryButton}>
                  <Text style={styles.loginSecondaryText}>Back to sign in</Text>
                </Pressable>
              </>
            )}
            {loginStep === 'activation-code' && (
              <>
                <LoginAction
                  label="Verify email and activate"
                  disabled={isSubmitting || verificationCode.length !== 6}
                  isSubmitting={isSubmitting}
                  onPress={completeActivation}
                />
                <Pressable accessibilityRole="button" disabled={isSubmitting} onPress={requestActivationCode} style={styles.loginSecondaryButton}>
                  <Text style={styles.loginSecondaryText}>Resend activation code</Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={() => setLoginStep('credentials')} style={styles.loginSecondaryButton}>
                  <Text style={styles.loginSecondaryText}>Back to sign in</Text>
                </Pressable>
              </>
            )}
          </View>
          <Text style={[styles.loginFooter, styles.loginFooterOnMap]}>Secure access for your transport workday</Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function LoginAction({
  label,
  disabled,
  isSubmitting,
  onPress,
}: {
  label: string;
  disabled: boolean;
  isSubmitting: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.primaryButton,
        disabled && styles.buttonDisabled,
        pressed && styles.buttonPressed,
      ]}
    >
      {isSubmitting
        ? <ActivityIndicator color={colors.white} />
        : <Text style={styles.primaryButtonText}>{label}</Text>}
    </Pressable>
  );
}

function MapIllustration() {
  const { width, height } = useWindowDimensions();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={styles.fullScreenMap}
    >
      <View
        style={[
          styles.fullMapPlane,
          {
            width: width * 1.75,
            height: height * 1.35,
            left: -width * 0.37,
            top: -height * 0.16,
          },
        ]}
      >
        <View style={[styles.fullMapPark, styles.fullMapParkOne]} />
        <View style={[styles.fullMapPark, styles.fullMapParkTwo]} />
        <View style={[styles.fullMapPark, styles.fullMapParkThree]} />
        <View style={[styles.fullMapStreetHorizontal, styles.fullMapStreetHorizontalOne]} />
        <View style={[styles.fullMapStreetHorizontal, styles.fullMapStreetHorizontalTwo]} />
        <View style={[styles.fullMapStreetHorizontal, styles.fullMapStreetHorizontalThree]} />
        <View style={[styles.fullMapStreetHorizontal, styles.fullMapStreetHorizontalFour]} />
        <View style={[styles.fullMapStreetVertical, styles.fullMapStreetVerticalOne]} />
        <View style={[styles.fullMapStreetVertical, styles.fullMapStreetVerticalTwo]} />
        <View style={[styles.fullMapStreetVertical, styles.fullMapStreetVerticalThree]} />
        <View style={[styles.fullMapBuilding, styles.fullMapBuildingOne]} />
        <View style={[styles.fullMapBuilding, styles.fullMapBuildingTwo]} />
        <View style={[styles.fullMapBuilding, styles.fullMapBuildingThree]} />
        <View style={[styles.fullMapBuilding, styles.fullMapBuildingFour]} />
        <View style={[styles.fullMapBuilding, styles.fullMapBuildingFive]} />
        <View style={[styles.fullMapBuilding, styles.fullMapBuildingSix]} />
        <View style={[styles.fullMapBuilding, styles.fullMapBuildingSeven]} />
        <View style={[styles.fullMapBuilding, styles.fullMapBuildingEight]} />
        <View style={[styles.fullMapBuilding, styles.fullMapBuildingNine]} />
        <View style={[styles.fullMapBuilding, styles.fullMapBuildingTen]} />
        <View style={[styles.fullMapBuilding, styles.fullMapBuildingEleven]} />
        <View style={[styles.fullMapBuilding, styles.fullMapBuildingTwelve]} />
        <View style={[styles.fullMapBuilding, styles.fullMapBuildingThirteen]} />
        <View style={[styles.fullMapBuilding, styles.fullMapBuildingFourteen]} />
        <View style={[styles.fullMapRoute, styles.fullMapRouteOne]} />
        <View style={[styles.fullMapRoute, styles.fullMapRouteTwo]} />
        <View style={[styles.fullMapRoute, styles.fullMapRouteThree]} />
        <View style={[styles.fullMapRoute, styles.fullMapRouteFour]} />
        <View style={styles.fullMapRouteMarker} />
      </View>
      <View style={styles.fullMapShade} />
    </View>
  );
}

function TodayScreen({
  dateLabel,
  error,
  isLocationTracking,
  isLocationTrackingStarting,
  isLoading,
  isSubmitting,
  onEndShift,
  onEnableLocationTracking,
  onRefreshWorkspace,
  onStartShift,
  session,
  setActiveTab,
  workspace,
}: {
  dateLabel: string;
  error: string;
  isLocationTracking: boolean;
  isLocationTrackingStarting: boolean;
  isLoading: boolean;
  isSubmitting: boolean;
  onEndShift: () => void;
  onEnableLocationTracking: () => void;
  onRefreshWorkspace: () => void;
  onStartShift: () => void;
  session: AuthSession;
  setActiveTab: (tab: Tab) => void;
  workspace: RiderWorkspace | null;
}) {
  const firstName = session.user.fullName.trim().split(/\s+/)[0] || 'Rider';

  return (
    <View style={styles.todayGlassCard}>
      <Text style={styles.todayDateLabel}>{dateLabel}</Text>
      <Text style={styles.todayGreeting}>Habari, {firstName}</Text>
      <Text style={styles.todaySubtitle}>Your rider workspace</Text>

      <View style={styles.welcomeCard}>
        <View style={styles.welcomeTop}>
          <View style={styles.statusPill}>
            <View style={styles.statusDot} />
            <Text style={styles.statusText}>ACCOUNT ACTIVE</Text>
          </View>
        </View>
        <Text style={styles.welcomeTitle}>Karibu kazini.</Text>
        <Text style={styles.welcomeBody}>
          {session.user.saccoName
            ? `You’re signed in to ${session.user.saccoName}.`
            : 'You’re signed in to your rider account.'}
        </Text>
      </View>

      <Text style={styles.todaySectionTitle}>Your workspace</Text>
      <Pressable onPress={() => setActiveTab('Trips')} style={styles.featureCard}>
        <View style={styles.featureIcon}>
          <Text style={styles.featureIconText}>↗</Text>
        </View>
        <View style={styles.featureCopy}>
          <Text style={styles.featureTitle}>Trips</Text>
          <Text style={styles.featureDescription}>Your trip history and daily activity</Text>
        </View>
        <Text style={styles.chevron}>›</Text>
      </Pressable>

      <View style={styles.workdayCard}>
        <Text style={styles.workdayTitle}>Your workday</Text>
        {isLoading ? (
          <View style={styles.workdayLoading}>
            <ActivityIndicator color={colors.primary} />
            <Text style={styles.workdayDescription}>Loading your rider assignment…</Text>
          </View>
        ) : workspace?.workSession ? (
          <>
            <Text style={styles.workdayVehicle}>
              {workspace.workSession.vehicle.registrationNumber} · {workspace.workSession.vehicle.type}
            </Text>
            <Text style={styles.workdayDescription}>
              Shift started {new Date(workspace.workSession.startedAt).toLocaleTimeString('en-KE', {
                hour: 'numeric',
                minute: '2-digit',
              })}
            </Text>
            <Text style={isLocationTracking ? styles.locationTrackingActive : styles.locationTrackingInactive}>
              {isLocationTracking
                ? 'Location recording is active for this shift. History is kept for 90 days.'
                : 'Location history is not active. Enable it to record this shift route.'}
            </Text>
            {!isLocationTracking && (
              <Pressable
                accessibilityRole="button"
                disabled={isLocationTrackingStarting}
                onPress={onEnableLocationTracking}
                style={({ pressed }) => [styles.refreshAssignmentButton, pressed && styles.buttonPressed]}
              >
                {isLocationTrackingStarting
                  ? <ActivityIndicator color="#9ae2ff" />
                  : <Text style={styles.refreshAssignmentText}>Enable shift location tracking</Text>}
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              disabled={isSubmitting}
              onPress={onEndShift}
              style={({ pressed }) => [styles.workdayButton, styles.endShiftButton, pressed && styles.buttonPressed]}
            >
              {isSubmitting
                ? <ActivityIndicator color={colors.red} />
                : <Text style={styles.endShiftButtonText}>End shift</Text>}
            </Pressable>
          </>
        ) : workspace?.assignment ? (
          <>
            <Text style={styles.workdayVehicle}>
              {workspace.assignment.vehicle.registrationNumber} · {workspace.assignment.vehicle.type}
            </Text>
            <Text style={styles.workdayDescription}>
              Starting your shift enables route location recording, including in the background. It stops when you end the shift; records are kept for 90 days.
            </Text>
            <Pressable
              accessibilityRole="button"
              disabled={isSubmitting}
              onPress={onStartShift}
              style={({ pressed }) => [styles.workdayButton, styles.startShiftButton, pressed && styles.buttonPressed]}
            >
              {isSubmitting
                ? <ActivityIndicator color={colors.white} />
                : <Text style={styles.startShiftButtonText}>Start shift</Text>}
            </Pressable>
          </>
        ) : (
          <>
            <Text style={styles.workdayDescription}>
              {workspace
                ? 'No vehicle is assigned to you yet. Ask your SACCO administrator to assign one before starting a shift.'
                : 'Your vehicle assignment could not be confirmed. Refresh to check again.'}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: true }}
              disabled
              style={[styles.workdayButton, styles.disabledShiftButton]}
            >
              <Text style={styles.disabledShiftButtonText}>Start shift</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={isLoading}
              onPress={onRefreshWorkspace}
              style={({ pressed }) => [styles.refreshAssignmentButton, pressed && styles.buttonPressed]}
            >
              {isLoading
                ? <ActivityIndicator color="#9ae2ff" />
                : <Text style={styles.refreshAssignmentText}>Refresh assignment</Text>}
            </Pressable>
          </>
        )}
      </View>

      <View style={styles.setupCard}>
        <Text style={styles.setupTitle}>Getting started</Text>
        <View style={styles.setupRow}>
          <View style={styles.setupCheck}><Text style={styles.setupCheckText}>✓</Text></View>
          <View style={styles.setupCopy}>
            <Text style={styles.setupStepTitle}>Rider account</Text>
            <Text style={styles.setupStepBody}>Your sign-in is active and secure</Text>
          </View>
          <Text style={styles.stepDone}>DONE</Text>
        </View>
        <View style={styles.setupDivider} />
        <View style={styles.setupRow}>
          <View style={workspace?.assignment ? styles.setupCheck : styles.setupPending}>
            <Text style={workspace?.assignment ? styles.setupCheckText : styles.setupPendingText}>
              {workspace?.assignment ? '✓' : '2'}
            </Text>
          </View>
          <View style={styles.setupCopy}>
            <Text style={styles.setupStepTitle}>Vehicle & shift</Text>
            <Text style={styles.setupStepBody}>
              {workspace?.workSession
                ? 'Your shift is active'
                : workspace?.assignment
                  ? 'Your vehicle is assigned and ready'
                  : 'Ask your SACCO admin to assign your vehicle'}
            </Text>
          </View>
          <Text style={workspace?.workSession || workspace?.assignment ? styles.stepDone : styles.stepWait}>
            {workspace?.workSession ? 'ACTIVE' : workspace?.assignment ? 'READY' : 'NEXT'}
          </Text>
        </View>
      </View>

      <Text style={styles.safeNote}>Your information is only visible to you and your SACCO.</Text>
      {error ? <Text accessibilityRole="alert" style={styles.expenseError}>{error}</Text> : null}
    </View>
  );
}

function TripsScreen({
  error,
  expenseAmount,
  expenseCategory,
  expenseDescription,
  expenses,
  isExpenseSubmitting,
  isExpensesLoading,
  fareAmount,
  isLoading,
  isShiftActive,
  isSubmitting,
  onCompleteTrip,
  onCreateExpense,
  onStartTrip,
  setExpenseAmount,
  setExpenseCategory,
  setExpenseDescription,
  setFareAmount,
  trips,
}: {
  error: string;
  expenseAmount: string;
  expenseCategory: ExpenseCategory;
  expenseDescription: string;
  expenses: RiderExpense[];
  isExpenseSubmitting: boolean;
  isExpensesLoading: boolean;
  fareAmount: string;
  isLoading: boolean;
  isShiftActive: boolean;
  isSubmitting: boolean;
  onCompleteTrip: (tripId: string) => void;
  onCreateExpense: () => void;
  onStartTrip: () => void;
  setExpenseAmount: (value: string) => void;
  setExpenseCategory: (value: ExpenseCategory) => void;
  setExpenseDescription: (value: string) => void;
  setFareAmount: (value: string) => void;
  trips: RiderTrip[];
}) {
  const activeTrip = trips.find((trip) => trip.status === 'IN_PROGRESS');
  const completedTrips = trips.filter((trip) => trip.status === 'COMPLETED');

  return (
    <View>
      <Text style={styles.dateLabel}>YOUR ACTIVITY</Text>
      <Text style={styles.greeting}>Trips</Text>
      <Text style={styles.pageSubtitle}>Record each trip and its fare</Text>

      <View style={styles.tripActionCard}>
        <Text style={styles.workdayTitle}>{activeTrip ? 'Trip in progress' : 'Record a trip'}</Text>
        {activeTrip ? (
          <>
            <Text style={styles.tripVehicle}>
              {activeTrip.vehicle.registrationNumber} · Started {formatTripTime(activeTrip.startedAt)}
            </Text>
            <Text style={styles.fieldLabel}>Fare collected (KES)</Text>
            <TextInput
              accessibilityLabel="Fare collected in Kenyan shillings"
              keyboardType="decimal-pad"
              onChangeText={setFareAmount}
              placeholder="e.g. 150.00"
              placeholderTextColor={colors.muted}
              style={styles.tripFareInput}
              value={fareAmount}
            />
            <Pressable
              accessibilityRole="button"
              disabled={isSubmitting || !fareAmount.trim()}
              onPress={() => onCompleteTrip(activeTrip.id)}
              style={({ pressed }) => [
                styles.tripPrimaryButton,
                (isSubmitting || !fareAmount.trim()) && styles.buttonDisabled,
                pressed && styles.buttonPressed,
              ]}
            >
              {isSubmitting
                ? <ActivityIndicator color={colors.white} />
                : <Text style={styles.primaryButtonText}>Save fare & complete trip</Text>}
            </Pressable>
          </>
        ) : (
          <>
            <Text style={styles.tripActionDescription}>
              {isShiftActive
                ? 'Start a trip when you pick up a passenger. You can enter the fare when the trip ends.'
                : 'Start your work shift before recording a trip.'}
            </Text>
            <Pressable
              accessibilityRole="button"
              disabled={isSubmitting || !isShiftActive || isLoading}
              onPress={onStartTrip}
              style={({ pressed }) => [
                styles.tripPrimaryButton,
                (!isShiftActive || isLoading) && styles.buttonDisabled,
                pressed && styles.buttonPressed,
              ]}
            >
              {isSubmitting
                ? <ActivityIndicator color={colors.white} />
                : <Text style={styles.primaryButtonText}>Start trip</Text>}
            </Pressable>
          </>
        )}
      </View>

      <Text style={styles.sectionTitle}>Recent trips</Text>
      {isLoading ? (
        <View style={styles.tripLoading}>
          <ActivityIndicator color={colors.primary} />
          <Text style={styles.tripActionDescription}>Loading your trip history…</Text>
        </View>
      ) : completedTrips.length ? (
        completedTrips.map((trip) => (
          <View key={trip.id} style={styles.tripHistoryCard}>
            <View style={styles.tripHistoryTop}>
              <Text style={styles.tripHistoryVehicle}>{trip.vehicle.registrationNumber}</Text>
              <Text style={styles.tripFareValue}>KES {formatFare(trip.fareAmount)}</Text>
            </View>
            <Text style={styles.tripHistoryDate}>{formatTripDate(trip.startedAt)}</Text>
          </View>
        ))
      ) : (
        <View style={styles.emptyCard}>
          <View style={styles.emptyIcon}><Text style={styles.emptyIconText}>↗</Text></View>
          <Text style={styles.emptyTitle}>No completed trips yet</Text>
          <Text style={styles.emptyBody}>Your recorded trips and fares will appear here.</Text>
        </View>
      )}

      <View style={styles.tripActionCard}>
        <Text style={styles.workdayTitle}>Record a shift expense</Text>
        <Text style={styles.tripActionDescription}>
          Add fuel, parking, maintenance, or other operating costs. Expenses are shown separately from trip fares.
        </Text>
        <Text style={styles.fieldLabel}>Amount (KES)</Text>
        <TextInput
          accessibilityLabel="Expense amount in Kenyan shillings"
          keyboardType="decimal-pad"
          onChangeText={setExpenseAmount}
          placeholder="e.g. 300.00"
          placeholderTextColor={colors.muted}
          style={styles.tripFareInput}
          value={expenseAmount}
        />
        <Text style={styles.fieldLabel}>Category</Text>
        <View style={styles.expenseCategoryList}>
          {(['FUEL', 'PARKING', 'MAINTENANCE', 'OTHER'] as const).map((category) => (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: expenseCategory === category }}
              key={category}
              onPress={() => setExpenseCategory(category)}
              style={[styles.expenseCategoryButton, expenseCategory === category && styles.expenseCategorySelected]}
            >
              <Text style={[styles.expenseCategoryText, expenseCategory === category && styles.expenseCategorySelectedText]}>
                {formatExpenseCategory(category)}
              </Text>
            </Pressable>
          ))}
        </View>
        <Text style={styles.fieldLabel}>Note (optional)</Text>
        <TextInput
          accessibilityLabel="Expense note"
          maxLength={240}
          onChangeText={setExpenseDescription}
          placeholder="Add a short note"
          placeholderTextColor={colors.muted}
          style={styles.tripFareInput}
          value={expenseDescription}
        />
        <Pressable
          accessibilityRole="button"
          disabled={isExpenseSubmitting || !expenseAmount.trim() || !isShiftActive}
          onPress={onCreateExpense}
          style={({ pressed }) => [
            styles.tripPrimaryButton,
            (isExpenseSubmitting || !expenseAmount.trim() || !isShiftActive) && styles.buttonDisabled,
            pressed && styles.buttonPressed,
          ]}
        >
          {isExpenseSubmitting
            ? <ActivityIndicator color={colors.white} />
            : <Text style={styles.primaryButtonText}>{isShiftActive ? 'Save expense' : 'Start a shift to record expenses'}</Text>}
        </Pressable>
        {error ? <Text accessibilityRole="alert" style={styles.todayError}>{error}</Text> : null}
      </View>

      <Text style={styles.sectionTitle}>Recent expenses</Text>
      {isExpensesLoading ? (
        <View style={styles.tripLoading}>
          <ActivityIndicator color={colors.primary} />
          <Text style={styles.tripActionDescription}>Loading your expense history…</Text>
        </View>
      ) : expenses.length ? (
        expenses.map((expense) => (
          <View key={expense.id} style={styles.tripHistoryCard}>
            <View style={styles.tripHistoryTop}>
              <Text style={styles.tripHistoryVehicle}>{formatExpenseCategory(expense.category)}</Text>
              <Text style={styles.tripFareValue}>KES {formatFare(expense.amount)}</Text>
            </View>
            <Text style={styles.tripHistoryDate}>
              {formatTripDate(expense.recordedAt)}{expense.description ? ` · ${expense.description}` : ''}
            </Text>
          </View>
        ))
      ) : (
        <View style={styles.emptyCard}>
          <View style={styles.emptyIcon}><Text style={styles.emptyIconText}>E</Text></View>
          <Text style={styles.emptyTitle}>No recorded expenses yet</Text>
          <Text style={styles.emptyBody}>Expenses you add during a shift will appear here.</Text>
        </View>
      )}
    </View>
  );
}

function MapsScreen({
  accessToken,
  activeTrip,
  isShiftActive,
  isStartingTrip,
  isTripStatusLoading,
  isVisible,
  onGoToToday,
  onStartTrip,
}: {
  accessToken: string;
  activeTrip: RiderTrip | null;
  isShiftActive: boolean;
  isStartingTrip: boolean;
  isTripStatusLoading: boolean;
  isVisible: boolean;
  onGoToToday: () => void;
  onStartTrip: () => void;
}) {
  const cameraRef = useRef<CameraRef>(null);
  const locationSubscriptionRef = useRef<Location.LocationSubscription | null>(null);
  const [currentLocation, setCurrentLocation] = useState<MapCoordinate | null>(null);
  const [destination, setDestination] = useState<PlaceDestination | null>(null);
  const [searchText, setSearchText] = useState('');
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [routes, setRoutes] = useState<RouteOption[]>([]);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [isLocationLoading, setIsLocationLoading] = useState(false);
  const [isLocationTracking, setIsLocationTracking] = useState(false);
  const [isRouteLoading, setIsRouteLoading] = useState(false);
  const [error, setError] = useState('');
  const { height: windowHeight } = useWindowDimensions();
  const mapHeight = Math.min(Math.max(windowHeight * 0.62, 420), 640);

  useEffect(() => {
    if (isVisible) return;
    locationSubscriptionRef.current?.remove();
    locationSubscriptionRef.current = null;
    setIsLocationTracking(false);
  }, [isVisible]);

  useEffect(() => () => {
    locationSubscriptionRef.current?.remove();
  }, []);

  useEffect(() => {
    const input = searchText.trim();
    if (input.length < 3) return undefined;

    let active = true;
    const timer = setTimeout(() => {
      void fetch(`${apiBaseUrl}/maps/places?input=${encodeURIComponent(input)}`, {
        headers: { authorization: ['Bearer', accessToken].join(' ') },
      }).then(async (response) => {
        const result = await response.json() as {
          data?: PlaceSuggestion[];
          error?: { message?: string };
        };
        if (!response.ok || !result.data) {
          throw new Error(result.error?.message ?? 'Could not search places. Try again.');
        }
        if (active) {
          setSuggestions(result.data);
          setError('');
        }
      }).catch((cause: unknown) => {
        if (active) {
          setError(cause instanceof Error ? cause.message : 'Could not search places. Check your connection.');
        }
      });
    }, 350);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [accessToken, searchText]);

  async function getCurrentLocation() {
    setError('');
    setIsLocationLoading(true);
    try {
      locationSubscriptionRef.current?.remove();
      locationSubscriptionRef.current = null;
      setIsLocationTracking(false);

      const permission = await Location.requestForegroundPermissionsAsync();
      if (!permission.granted) {
        setError('Location permission is needed to calculate a route from where you are.');
        return;
      }

      await new Promise<void>((resolve, reject) => {
        let receivedFirstFix = false;
        let timedOut = false;
        const timeout = setTimeout(() => {
          timedOut = true;
          locationSubscriptionRef.current?.remove();
          locationSubscriptionRef.current = null;
          reject(new Error('LOCATION_TIMEOUT'));
        }, 15_000);

        void Location.watchPositionAsync({
          accuracy: Location.Accuracy.Balanced,
          distanceInterval: 5,
          timeInterval: 2_000,
        }, (position) => {
          if (timedOut || Date.now() - position.timestamp > 60_000) return;

          const location = {
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
          };
          setCurrentLocation(location);

          if (!receivedFirstFix) {
            receivedFirstFix = true;
            clearTimeout(timeout);
            cameraRef.current?.easeTo({
              center: [location.longitude, location.latitude],
              zoom: 14,
              duration: 450,
            });
            setRoutes([]);
            setSelectedRouteId(null);
            setIsLocationTracking(true);
            resolve();
          }
        }).then((subscription) => {
          if (timedOut) {
            subscription.remove();
            return;
          }
          locationSubscriptionRef.current?.remove();
          locationSubscriptionRef.current = subscription;
        }, (cause: unknown) => {
          clearTimeout(timeout);
          if (!receivedFirstFix) reject(cause);
        });
      });
    } catch (cause) {
      setError(cause instanceof Error && cause.message === 'LOCATION_TIMEOUT'
        ? 'No live GPS fix arrived within 15 seconds. Check that the emulator has a fresh location and try again.'
        : 'Could not get your location. Check that location services are enabled and try again.');
    } finally {
      setIsLocationLoading(false);
    }
  }

  function chooseMapDestination(event: NativeSyntheticEvent<PressEvent>) {
    const [longitude, latitude] = event.nativeEvent.lngLat;
    setDestination({ latitude, longitude, name: 'Pinned map location' });
    setSearchText('');
    setSuggestions([]);
    setRoutes([]);
    setSelectedRouteId(null);
    setError('');
  }

  function choosePlace(suggestion: PlaceSuggestion) {
    setError('');
    const selectedDestination = {
      latitude: suggestion.latitude,
      longitude: suggestion.longitude,
      name: suggestion.description,
    };
    setDestination(selectedDestination);
    cameraRef.current?.easeTo({
      center: [suggestion.longitude, suggestion.latitude],
      zoom: 14,
      duration: 450,
    });
    setSearchText('');
    setSuggestions([]);
    setRoutes([]);
    setSelectedRouteId(null);
  }

  async function findRoutes() {
    if (!currentLocation || !destination) {
      setError('Choose a destination and allow access to your current location first.');
      return;
    }
    setError('');
    setIsRouteLoading(true);
    try {
      const response = await fetch(`${apiBaseUrl}/maps/routes`, {
        method: 'POST',
        headers: {
          authorization: ['Bearer', accessToken].join(' '),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ origin: currentLocation, destination }),
      });
      const result = await response.json() as {
        data?: RouteOption[];
        error?: { message?: string };
      };
      if (!response.ok || !result.data) {
        setError(result.error?.message ?? 'Could not calculate a preview route. Try again.');
        return;
      }
      if (!result.data.length) {
        setRoutes([]);
        setSelectedRouteId(null);
        setError('The public routing service could not find a route for these locations.');
        return;
      }
      setRoutes(result.data);
      setSelectedRouteId(result.data[0].id);
    } catch {
      setError('Could not calculate a route. Check your connection and try again.');
    } finally {
      setIsRouteLoading(false);
    }
  }

  const selectedRoute = routes.find((route) => route.id === selectedRouteId) ?? null;
  const routeCoordinates = useMemo(
    () => selectedRoute ? decodePolyline(selectedRoute.encodedPolyline) : [],
    [selectedRoute],
  );
  const destinationGeoJson = useMemo<FeatureCollection<Point>>(() => ({
    type: 'FeatureCollection',
    features: destination ? [{
      type: 'Feature',
      properties: { name: destination.name },
      geometry: {
        type: 'Point',
        coordinates: [destination.longitude, destination.latitude],
      },
    }] : [],
  }), [destination]);
  const currentLocationGeoJson = useMemo<FeatureCollection<Point>>(() => ({
    type: 'FeatureCollection',
    features: currentLocation ? [{
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'Point',
        coordinates: [currentLocation.longitude, currentLocation.latitude],
      },
    }] : [],
  }), [currentLocation]);
  const routeGeoJson = useMemo<FeatureCollection<LineString>>(() => ({
    type: 'FeatureCollection',
    features: routeCoordinates.length > 1 ? [{
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'LineString',
        coordinates: routeCoordinates.map(({ latitude, longitude }) => [longitude, latitude]),
      },
    }] : [],
  }), [routeCoordinates]);
  const visibleSuggestions = searchText.trim().length >= 3 ? suggestions : [];

  useEffect(() => {
    if (routeCoordinates.length < 2) return;
    const longitudes = routeCoordinates.map(({ longitude }) => longitude);
    const latitudes = routeCoordinates.map(({ latitude }) => latitude);
    cameraRef.current?.fitBounds(
      [
        Math.min(...longitudes),
        Math.min(...latitudes),
        Math.max(...longitudes),
        Math.max(...latitudes),
      ],
      {
        padding: { top: 45, right: 45, bottom: 45, left: 45 },
        duration: 500,
      },
    );
  }, [routeCoordinates]);

  return (
    <View>
      <Text style={styles.dateLabel}>RIDER NAVIGATION</Text>
      <Text style={styles.greeting}>Maps</Text>
      <Text style={styles.pageSubtitle}>Search for a place or tap the map, then calculate routes</Text>

      <View style={styles.mapNotice}>
        <Text style={styles.mapNoticeTitle}>
          {activeTrip
            ? `Trip in progress · ${activeTrip.vehicle.registrationNumber}`
            : isTripStatusLoading
              ? 'Checking your trip status'
              : isShiftActive
                ? 'Ready to start your trip?'
                : 'Plan a route'}
        </Text>
        <Text style={styles.mapNoticeBody}>
          {activeTrip
            ? 'Search for a destination or tap the map to pin one. You can compare route options below.'
            : isTripStatusLoading
              ? 'Loading your trip and workday status…'
              : isShiftActive
                ? 'Plan a route now. Start a trip when you pick up a passenger to record the ride.'
                : 'Route previews are available before a trip. Start a shift to record passenger rides.'}
        </Text>
        {!activeTrip && (
          <Pressable
            accessibilityRole="button"
            disabled={isTripStatusLoading || isStartingTrip}
            onPress={isShiftActive ? onStartTrip : onGoToToday}
            style={({ pressed }) => [
              styles.tripPrimaryButton,
              styles.mapStartTripButton,
              (isTripStatusLoading || isStartingTrip) && styles.buttonDisabled,
              pressed && styles.buttonPressed,
            ]}
          >
            {isTripStatusLoading || isStartingTrip
              ? <ActivityIndicator color={colors.white} />
              : <Text style={styles.primaryButtonText}>
                {isShiftActive ? 'Start trip' : 'Go to Today to start shift'}
              </Text>}
          </Pressable>
        )}
      </View>

      <TextInput
        accessibilityLabel="Search for a destination"
        onChangeText={(value) => { setSearchText(value); setSuggestions([]); }}
        placeholder="Search a place or address"
        placeholderTextColor={colors.muted}
        style={styles.tripFareInput}
        value={searchText}
      />
      {visibleSuggestions.map((suggestion) => (
        <Pressable
          accessibilityRole="button"
          key={suggestion.placeId}
          onPress={() => void choosePlace(suggestion)}
          style={({ pressed }) => [styles.placeSuggestion, pressed && styles.buttonPressed]}
        >
          <Text style={styles.placeSuggestionText}>{suggestion.description}</Text>
        </Pressable>
      ))}
      <Pressable
        accessibilityRole="button"
        disabled={isLocationLoading}
        onPress={() => {
          if (isLocationTracking) {
            locationSubscriptionRef.current?.remove();
            locationSubscriptionRef.current = null;
            setIsLocationTracking(false);
            return;
          }
          void getCurrentLocation();
        }}
        style={({ pressed }) => [styles.mapLocationButton, pressed && styles.buttonPressed]}
      >
        {isLocationLoading
          ? <ActivityIndicator color={colors.primary} />
          : <Text style={styles.mapLocationButtonText}>
            {isLocationTracking ? 'Stop live location' : currentLocation ? 'Resume live location' : 'Use my current location'}
          </Text>}
      </Pressable>
      {isLocationTracking && (
        <Text style={styles.mapLocationStatus}>Live location updates are on while this map is open.</Text>
      )}
      {error ? <Text accessibilityRole="alert" style={styles.loginError}>{error}</Text> : null}

      <View style={[styles.mapContainer, { height: mapHeight }]}>
        <MapLibreMap
          attribution={false}
          compass
          logo={false}
          mapStyle={osmMapStyle}
          onPress={chooseMapDestination}
          onDidFailLoadingMap={() => setError('Could not load OpenStreetMap tiles. Check your connection and try again.')}
          style={styles.mapView}
        >
          <Camera
            ref={cameraRef}
            initialViewState={{
              center: [nairobiCoordinate.longitude, nairobiCoordinate.latitude],
              zoom: 11,
            }}
          />
          <GeoJSONSource id="current-location-source" data={currentLocationGeoJson}>
            <Layer
              id="current-location-layer"
              type="circle"
              paint={{
                'circle-color': colors.primary,
                'circle-radius': 6,
                'circle-stroke-color': colors.white,
                'circle-stroke-width': 2,
              }}
            />
          </GeoJSONSource>
          <GeoJSONSource id="destination-source" data={destinationGeoJson}>
            <Layer
              id="destination-layer"
              type="circle"
              paint={{
                'circle-color': colors.red,
                'circle-radius': 9,
                'circle-stroke-color': colors.white,
                'circle-stroke-width': 2,
              }}
            />
          </GeoJSONSource>
          <GeoJSONSource id="route-source" data={routeGeoJson}>
            <Layer
              id="route-layer"
              type="line"
              paint={{
                'line-color': colors.accent,
                'line-width': 5,
                'line-opacity': 0.9,
              }}
            />
          </GeoJSONSource>
        </MapLibreMap>
        {!destination && (
          <View pointerEvents="none" style={styles.mapInstruction}>
            <Text style={styles.mapInstructionText}>Tap the map to set a destination</Text>
          </View>
        )}
        <Pressable
          accessibilityRole="link"
          onPress={() => {
            void Linking.openURL('https://www.openstreetmap.org/copyright')
              .catch(() => setError('Could not open OpenStreetMap attribution information.'));
          }}
          style={styles.mapAttribution}
        >
          <Text style={styles.mapAttributionText}>© OpenStreetMap contributors</Text>
        </Pressable>
      </View>

      {destination && (
        <View style={styles.destinationCard}>
          <View style={styles.destinationCopy}>
            <Text style={styles.destinationLabel}>DESTINATION</Text>
            <Text style={styles.destinationName}>{destination.name}</Text>
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setDestination(null);
              setRoutes([]);
              setSelectedRouteId(null);
              setError('');
            }}
            style={({ pressed }) => [styles.clearDestinationButton, pressed && styles.buttonPressed]}
          >
            <Text style={styles.clearDestinationText}>Clear</Text>
          </Pressable>
        </View>
      )}
      <Pressable
        accessibilityRole="button"
        disabled={!currentLocation || !destination || isRouteLoading}
        onPress={() => void findRoutes()}
        style={({ pressed }) => [
          styles.tripPrimaryButton,
          (!currentLocation || !destination || isRouteLoading) && styles.buttonDisabled,
          pressed && styles.buttonPressed,
        ]}
      >
        {isRouteLoading
          ? <ActivityIndicator color={colors.white} />
          : <Text style={styles.primaryButtonText}>Calculate routes</Text>}
      </Pressable>

      {routes.length > 0 && <Text style={styles.routeResultsTitle}>Route options</Text>}
      {routes.map((route, index) => (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: route.id === selectedRouteId }}
          key={route.id}
          onPress={() => setSelectedRouteId(route.id)}
          style={[
            styles.routeCard,
            route.id === selectedRouteId && styles.routeCardSelected,
          ]}
        >
          <View style={styles.tripHistoryTop}>
            <Text style={styles.tripHistoryVehicle}>{index === 0 ? 'Shortest returned option' : `Route option ${index + 1}`}</Text>
            <Text style={styles.tripFareValue}>{formatDistance(route.distanceMeters)}</Text>
          </View>
          <Text style={styles.tripHistoryDate}>About {formatDuration(route.durationSeconds)} · tap to show on map</Text>
        </Pressable>
      ))}

      <Text style={styles.mapDisclaimer}>
        Map tiles use OpenStreetMap; place search uses Photon; routes use OSRM’s public car profile, not motorcycle routing. Providers process these requests under their own policies; Boda-Tracker does not store them. Routes may be incomplete or unavailable. Follow road signs and never use the app while riding.
      </Text>
    </View>
  );
}

function AccountScreen({
  error,
  isSubmitting,
  isPasswordChangeRequested,
  passwordChangeCode,
  passwordChangePassword,
  passwordChangeNotice,
  emailUpdate,
  emailUpdateCode,
  emailUpdateNotice,
  isEmailUpdateCodeRequested,
  session,
  requestPasswordChangeCode,
  completePasswordChange,
  setPasswordChangeCode,
  setPasswordChangePassword,
  setEmailUpdate,
  setEmailUpdateCode,
  requestEmailConfirmation,
  confirmAccountEmail,
  cancelPasswordChange,
  signOut,
}: {
  error: string;
  isSubmitting: boolean;
  isPasswordChangeRequested: boolean;
  passwordChangeCode: string;
  passwordChangePassword: string;
  passwordChangeNotice: string;
  emailUpdate: string;
  emailUpdateCode: string;
  emailUpdateNotice: string;
  isEmailUpdateCodeRequested: boolean;
  session: AuthSession;
  requestPasswordChangeCode: () => void;
  completePasswordChange: () => void;
  setPasswordChangeCode: (value: string) => void;
  setPasswordChangePassword: (value: string) => void;
  setEmailUpdate: (value: string) => void;
  setEmailUpdateCode: (value: string) => void;
  requestEmailConfirmation: () => void;
  confirmAccountEmail: () => void;
  cancelPasswordChange: () => void;
  signOut: () => void;
}) {
  return (
    <View>
      <Text style={styles.dateLabel}>YOUR DETAILS</Text>
      <Text style={styles.greeting}>Account</Text>
      <Text style={styles.pageSubtitle}>Your Boda-Tracker profile</Text>
      <View style={styles.profileCard}>
        <View style={styles.profileAvatar}>
          <Text style={styles.profileInitials}>
            {session.user.fullName.split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('')}
          </Text>
        </View>
        <Text style={styles.profileName}>{session.user.fullName}</Text>
        <Text style={styles.profileRole}>RIDER ACCOUNT</Text>
      </View>
      <View style={styles.detailsCard}>
        <DetailRow label="Email" value={session.user.email ?? 'Not set'} />
        <View style={styles.detailDivider} />
        <DetailRow label="Phone number" value={session.user.phoneNumber} />
        <View style={styles.detailDivider} />
        <DetailRow label="SACCO" value={session.user.saccoName ?? 'Not linked'} />
        <View style={styles.detailDivider} />
        <DetailRow label="Account status" value="Active" />
      </View>
      <View style={styles.passwordChangeCard}>
        <Text style={styles.fieldLabel}>Email sign-in</Text>
        <Text style={styles.passwordChangeDescription}>
          {session.user.emailVerified
            ? 'Your email is confirmed. Use it as your preferred sign-in method.'
            : 'Confirm your email to use it as the preferred sign-in method.'}
        </Text>
        {emailUpdateNotice ? <Text style={styles.loginNotice}>{emailUpdateNotice}</Text> : null}
        {!session.user.email && !isEmailUpdateCodeRequested && (
          <TextInput
            accessibilityLabel="Email address"
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
            onChangeText={setEmailUpdate}
            placeholder="name@example.com"
            placeholderTextColor={colors.muted}
            style={styles.input}
            value={emailUpdate}
          />
        )}
        {isEmailUpdateCodeRequested && (
          <TextInput
            accessibilityLabel="Email confirmation code"
            autoComplete="one-time-code"
            keyboardType="number-pad"
            maxLength={6}
            onChangeText={setEmailUpdateCode}
            placeholder="Six-digit code"
            placeholderTextColor={colors.muted}
            style={styles.input}
            value={emailUpdateCode}
          />
        )}
        {!session.user.emailVerified && (
          <Pressable
            accessibilityRole="button"
            disabled={isSubmitting || (isEmailUpdateCodeRequested && emailUpdateCode.length !== 6) || (!session.user.email && !emailUpdate.trim())}
            onPress={isEmailUpdateCodeRequested ? confirmAccountEmail : requestEmailConfirmation}
            style={({ pressed }) => [styles.passwordChangeButton, pressed && styles.buttonPressed]}
          >
            {isSubmitting
              ? <ActivityIndicator color={colors.primary} />
              : <Text style={styles.passwordChangeButtonText}>
                {isEmailUpdateCodeRequested ? 'Confirm email' : session.user.email ? 'Send confirmation code' : 'Add email and send code'}
              </Text>}
          </Pressable>
        )}
        {isEmailUpdateCodeRequested && (
          <Pressable accessibilityRole="button" disabled={isSubmitting} onPress={requestEmailConfirmation} style={styles.loginSecondaryButton}>
            <Text style={styles.loginSecondaryText}>Resend code</Text>
          </Pressable>
        )}
      </View>
      <View style={styles.passwordChangeCard}>
        <Text style={styles.fieldLabel}>Password security</Text>
        <Text style={styles.passwordChangeDescription}>
          Confirm the code sent to your phone before changing your password.
        </Text>
        {passwordChangeNotice ? <Text style={styles.loginNotice}>{passwordChangeNotice}</Text> : null}
        {isPasswordChangeRequested ? (
          <>
            <TextInput
              accessibilityLabel="Password verification code"
              autoComplete="one-time-code"
              keyboardType="number-pad"
              maxLength={6}
              onChangeText={setPasswordChangeCode}
              placeholder="Six-digit code"
              placeholderTextColor={colors.muted}
              style={styles.input}
              value={passwordChangeCode}
            />
            <TextInput
              accessibilityLabel="New password"
              autoCapitalize="none"
              autoComplete="new-password"
              maxLength={128}
              onChangeText={setPasswordChangePassword}
              placeholder="New password (at least 14 characters)"
              placeholderTextColor={colors.muted}
              secureTextEntry
              style={styles.input}
              value={passwordChangePassword}
            />
            <Pressable
              accessibilityRole="button"
              disabled={isSubmitting || passwordChangeCode.length !== 6 || passwordChangePassword.length < 14}
              onPress={completePasswordChange}
              style={({ pressed }) => [
                styles.primaryButton,
                (isSubmitting || passwordChangeCode.length !== 6 || passwordChangePassword.length < 14) && styles.buttonDisabled,
                pressed && styles.buttonPressed,
              ]}
            >
              {isSubmitting
                ? <ActivityIndicator color={colors.white} />
                : <Text style={styles.primaryButtonText}>Update password</Text>}
            </Pressable>
            <Pressable accessibilityRole="button" disabled={isSubmitting} onPress={cancelPasswordChange} style={styles.loginSecondaryButton}>
              <Text style={styles.loginSecondaryText}>Cancel</Text>
            </Pressable>
          </>
        ) : (
          <Pressable
            accessibilityRole="button"
            disabled={isSubmitting}
            onPress={requestPasswordChangeCode}
            style={({ pressed }) => [styles.passwordChangeButton, pressed && styles.buttonPressed]}
          >
            {isSubmitting
              ? <ActivityIndicator color={colors.primary} />
              : <Text style={styles.passwordChangeButtonText}>Change password</Text>}
          </Pressable>
        )}
      </View>
      {error ? <Text accessibilityRole="alert" style={styles.loginError}>{error}</Text> : null}
      <Pressable
        accessibilityRole="button"
        disabled={isSubmitting}
        onPress={signOut}
        style={({ pressed }) => [styles.signOutButton, pressed && styles.buttonPressed]}
      >
        {isSubmitting
          ? <ActivityIndicator color={colors.red} />
          : <Text style={styles.signOutText}>Sign out</Text>}
      </Pressable>
    </View>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.detailRow}>
      <Text style={styles.detailLabel}>{label}</Text>
      <Text style={styles.detailValue}>{value}</Text>
    </View>
  );
}

async function restoreSession(): Promise<AuthSession | null> {
  try {
    const stored = await SecureStore.getItemAsync(sessionStorageKey);
    if (!stored) return null;
    const previous = JSON.parse(stored) as AuthSession;
    const response = await fetch(`${apiBaseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${previous.accessToken}` },
    });
    if (response.ok) {
      const result = await response.json() as { user: RiderUser };
      if (result.user.role !== 'RIDER') {
        await SecureStore.deleteItemAsync(sessionStorageKey);
        return null;
      }
      return { ...previous, user: result.user };
    }
    if (response.status !== 401) return null;

    const refreshed = await fetch(`${apiBaseUrl}/auth/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken: previous.refreshToken }),
    });
    if (!refreshed.ok) {
      await SecureStore.deleteItemAsync(sessionStorageKey);
      return null;
    }
    const next = await refreshed.json() as AuthSession;
    if (next.user.role !== 'RIDER') {
      await SecureStore.deleteItemAsync(sessionStorageKey);
      return null;
    }
    await SecureStore.setItemAsync(sessionStorageKey, JSON.stringify(next));
    return next;
  } catch {
    return null;
  }
}

async function fetchRiderWorkspace(accessToken: string): Promise<RiderWorkspace> {
  const response = await fetch(`${apiBaseUrl}/rider/workspace`, {
    headers: { authorization: ['Bearer', accessToken].join(' ') },
  });
  const result = await response.json() as {
    data?: RiderWorkspace;
    error?: { message?: string };
  };
  if (!response.ok || !result.data) {
    throw new Error(result.error?.message ?? 'Could not load your rider workday. Try again.');
  }
  return result.data;
}

async function fetchRiderTrips(accessToken: string): Promise<RiderTrip[]> {
  const response = await fetch(`${apiBaseUrl}/trips?limit=50`, {
    headers: { authorization: ['Bearer', accessToken].join(' ') },
  });
  const result = await response.json() as {
    data?: RiderTrip[];
    error?: { message?: string };
  };
  if (!response.ok || !result.data) {
    throw new Error(result.error?.message ?? 'Could not load your trip history. Try again.');
  }
  return result.data;
}

async function fetchRiderExpenses(accessToken: string): Promise<RiderExpense[]> {
  const response = await fetch(`${apiBaseUrl}/expenses?limit=50`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  const result = await response.json() as {
    data?: RiderExpense[];
    error?: { message?: string };
  };
  if (!response.ok || !result.data) {
    throw new Error(result.error?.message ?? 'Could not load your expense history. Try again.');
  }
  return result.data;
}

function createTripIdempotencyKey(): string {
  return `trip-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function decodePolyline(encoded: string): MapCoordinate[] {
  const coordinates: MapCoordinate[] = [];
  let index = 0;
  let latitude = 0;
  let longitude = 0;

  while (index < encoded.length) {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      if (index >= encoded.length) return [];
      byte = encoded.charCodeAt(index++) - 63;
      if (byte < 0 || byte > 63) return [];
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    latitude += (result & 1) ? ~(result >> 1) : result >> 1;

    result = 0;
    shift = 0;
    do {
      if (index >= encoded.length) return [];
      byte = encoded.charCodeAt(index++) - 63;
      if (byte < 0 || byte > 63) return [];
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    longitude += (result & 1) ? ~(result >> 1) : result >> 1;
    coordinates.push({ latitude: latitude / 1e5, longitude: longitude / 1e5 });
  }

  return coordinates;
}

function formatDistance(distanceMeters: number): string {
  return distanceMeters < 1000
    ? `${distanceMeters} m`
    : `${(distanceMeters / 1000).toFixed(1)} km`;
}

function formatDuration(durationSeconds: number): string {
  const minutes = Math.max(1, Math.round(durationSeconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes ? `${hours} hr ${remainingMinutes} min` : `${hours} hr`;
}

function formatTripTime(value: string): string {
  return new Date(value).toLocaleTimeString('en-KE', { hour: 'numeric', minute: '2-digit' });
}

function formatTripDate(value: string): string {
  return new Date(value).toLocaleString('en-KE', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatExpenseCategory(category: ExpenseCategory): string {
  switch (category) {
    case 'FUEL': return 'Fuel';
    case 'PARKING': return 'Parking';
    case 'MAINTENANCE': return 'Maintenance';
    case 'OTHER': return 'Other';
  }
}

function formatFare(value: string | null): string {
  return value === null
    ? '—'
    : Number(value).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

interface AuthResponse {
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
  user?: RiderUser;
  verificationRequired?: boolean;
  verificationChannel?: 'email' | 'phone';
  error?: { code: string; message: string };
}

function Text(props: TextProps) {
  return (
    <NativeText
      {...props}
      style={[{ fontFamily: Platform.OS === 'android' ? 'sans-serif' : undefined }, props.style]}
    />
  );
}

const styles = StyleSheet.create({
  app: { flex: 1, paddingTop: androidTopInset, backgroundColor: colors.canvas },
  loadingScreen: {
    flex: 1,
    paddingTop: androidTopInset,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 20,
    backgroundColor: colors.canvas,
  },
  loadingText: { color: colors.muted, fontSize: 14 },
  loginScreen: { flex: 1, paddingTop: androidTopInset, backgroundColor: '#0b2f4d' },
  loginKeyboard: { flex: 1 },
  loginContent: { flexGrow: 1, paddingHorizontal: 22, paddingTop: 28, paddingBottom: 20 },
  loginBrand: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  brandMark: {
    width: 44, height: 44, borderRadius: 6, alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.primary,
  },
  brandLetter: { color: colors.white, fontSize: 21, fontWeight: '800' },
  loginBrandName: { color: colors.ink, fontSize: 17, fontWeight: '800', letterSpacing: -0.3 },
  loginBrandNameOnMap: { color: colors.white },
  loginIntro: { marginTop: 42 },
  loginIntroOnMap: { marginTop: 42 },
  eyebrow: { color: colors.accent, fontSize: 11, fontWeight: '700', letterSpacing: 1.4 },
  loginTitle: { marginTop: 10, color: colors.ink, fontSize: 34, fontWeight: '700', letterSpacing: -1.1 },
  loginDescription: { maxWidth: 340, marginTop: 9, color: colors.muted, fontSize: 14, lineHeight: 21 },
  loginEyebrowOnMap: { color: '#9ae2ff' },
  loginTitleOnMap: { color: colors.white },
  loginDescriptionOnMap: { color: '#d0e3ef' },
  fullScreenMap: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    overflow: 'hidden',
    backgroundColor: '#0b2f4d',
  },
  fullMapPlane: {
    position: 'absolute',
    overflow: 'hidden',
    backgroundColor: '#426f70',
    transform: [{ perspective: 1000 }, { rotateX: '53deg' }, { rotateZ: '-29deg' }, { scale: 1.08 }],
  },
  fullMapPark: { position: 'absolute', borderRadius: 22, backgroundColor: '#4e9875' },
  fullMapParkOne: { left: '7%', top: '18%', width: '22%', height: '16%' },
  fullMapParkTwo: { left: '68%', top: '63%', width: '20%', height: '17%', backgroundColor: '#559c78' },
  fullMapParkThree: { left: '37%', top: '76%', width: '13%', height: '10%', backgroundColor: '#478b70' },
  fullMapStreetHorizontal: {
    position: 'absolute',
    left: '-5%',
    width: '110%',
    height: '2.5%',
    borderRadius: 18,
    backgroundColor: '#c4d2cb',
  },
  fullMapStreetHorizontalOne: { top: '20%' },
  fullMapStreetHorizontalTwo: { top: '43%', height: '3.2%' },
  fullMapStreetHorizontalThree: { top: '68%' },
  fullMapStreetHorizontalFour: { top: '88%', height: '2%' },
  fullMapStreetVertical: {
    position: 'absolute',
    top: '-5%',
    width: '2.4%',
    height: '110%',
    borderRadius: 18,
    backgroundColor: '#c4d2cb',
  },
  fullMapStreetVerticalOne: { left: '25%' },
  fullMapStreetVerticalTwo: { left: '51%', width: '3%' },
  fullMapStreetVerticalThree: { left: '77%' },
  fullMapBuilding: {
    position: 'absolute',
    width: '13%',
    height: '7%',
    borderBottomWidth: 8,
    borderBottomColor: '#5f8290',
    borderRadius: 7,
    backgroundColor: '#d8e2d9',
    elevation: 6,
    shadowColor: '#071c31',
    shadowOffset: { width: 2, height: 5 },
    shadowOpacity: 0.4,
    shadowRadius: 5,
  },
  fullMapBuildingOne: { left: '8%', top: '7%' },
  fullMapBuildingTwo: { left: '38%', top: '8%', backgroundColor: '#d2dedb', borderBottomColor: '#698c97' },
  fullMapBuildingThree: { left: '68%', top: '6%', height: '9%', backgroundColor: '#e0ded1', borderBottomColor: '#988f76' },
  fullMapBuildingFour: { left: '86%', top: '20%', width: '11%', backgroundColor: '#d2dedb', borderBottomColor: '#698c97' },
  fullMapBuildingFive: { left: '7%', top: '39%', height: '9%', backgroundColor: '#e0ded1', borderBottomColor: '#988f76' },
  fullMapBuildingSix: { left: '37%', top: '36%', width: '11%', backgroundColor: '#d5e3dd', borderBottomColor: '#658b86' },
  fullMapBuildingSeven: { left: '69%', top: '36%', height: '8%', backgroundColor: '#dce4dc', borderBottomColor: '#658b86' },
  fullMapBuildingEight: { left: '87%', top: '53%', width: '11%', backgroundColor: '#d6e0e1', borderBottomColor: '#638190' },
  fullMapBuildingNine: { left: '14%', top: '59%', height: '8%', backgroundColor: '#d7ded2', borderBottomColor: '#8b8b70' },
  fullMapBuildingTen: { left: '43%', top: '59%', width: '15%', backgroundColor: '#e0ded1', borderBottomColor: '#988f76' },
  fullMapBuildingEleven: { left: '9%', top: '79%', width: '16%', backgroundColor: '#d6e0e1', borderBottomColor: '#638190' },
  fullMapBuildingTwelve: { left: '56%', top: '81%', height: '8%', backgroundColor: '#d7ded2', borderBottomColor: '#8b8b70' },
  fullMapBuildingThirteen: { left: '77%', top: '75%', width: '15%', backgroundColor: '#d5e3dd', borderBottomColor: '#658b86' },
  fullMapBuildingFourteen: { left: '31%', top: '23%', width: '14%', backgroundColor: '#d6e0e1', borderBottomColor: '#638190' },
  fullMapRoute: {
    position: 'absolute',
    zIndex: 2,
    height: '1.2%',
    borderRadius: 20,
    backgroundColor: '#2fb8f3',
    elevation: 6,
  },
  fullMapRouteOne: { left: '13%', top: '56%', width: '36%' },
  fullMapRouteTwo: { left: '48%', top: '45%', width: '1.5%', height: '12%' },
  fullMapRouteThree: { left: '49%', top: '44%', width: '28%' },
  fullMapRouteFour: { left: '75%', top: '44%', width: '1.5%', height: '17%' },
  fullMapRouteMarker: {
    position: 'absolute',
    zIndex: 3,
    left: '72%',
    top: '40%',
    width: 30,
    height: 30,
    borderWidth: 5,
    borderColor: '#d4f3ff',
    borderRadius: 16,
    backgroundColor: '#ff805b',
    elevation: 8,
  },
  fullMapShade: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(3, 19, 34, 0.25)',
  },
  loginCard: {
    marginTop: 27, padding: 19, borderRadius: 7, borderWidth: 1, borderColor: colors.line,
    backgroundColor: colors.white, elevation: 1,
  },
  fieldLabel: { color: colors.ink, fontSize: 13, fontWeight: '600' },
  passwordLabel: { marginTop: 17 },
  input: {
    height: 51, marginTop: 8, paddingHorizontal: 13, borderRadius: 4,
    borderWidth: 1, borderColor: colors.line, color: colors.ink, fontSize: 15,
    backgroundColor: colors.white,
  },
  loginError: {
    marginTop: 13, padding: 11, borderRadius: 4, color: colors.red,
    backgroundColor: colors.dangerSoft, fontSize: 13, lineHeight: 19,
  },
  primaryButton: {
    height: 50, marginTop: 19, alignItems: 'center', justifyContent: 'center',
    borderRadius: 4, backgroundColor: colors.primary,
  },
  primaryButtonText: { color: colors.white, fontSize: 14, fontWeight: '700' },
  buttonDisabled: { opacity: 0.55 },
  buttonPressed: { opacity: 0.82 },
  loginHelp: { marginTop: 15, color: colors.muted, fontSize: 12, textAlign: 'center' },
  loginNotice: { marginTop: 12, color: colors.primaryDark, fontSize: 12, lineHeight: 18 },
  loginSecondaryButton: { minHeight: 40, marginTop: 8, alignItems: 'center', justifyContent: 'center' },
  loginSecondaryText: { color: colors.primaryDark, fontSize: 13, fontWeight: '600' },
  loginFooter: { marginTop: 'auto', paddingTop: 20, color: colors.muted, fontSize: 11, textAlign: 'center' },
  loginFooterOnMap: { color: '#d0e3ef' },
  topBar: {
    height: 62, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center',
    justifyContent: 'space-between', borderBottomWidth: 1, borderBottomColor: colors.line,
    backgroundColor: 'rgba(255,255,255,0.94)',
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  brandMarkSmall: {
    width: 31, height: 31, borderRadius: 4, alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.primary,
  },
  brandLetterSmall: { color: colors.white, fontSize: 16, fontWeight: '800' },
  brandName: { color: colors.ink, fontSize: 15, fontWeight: '800' },
  avatar: {
    width: 36, height: 36, borderRadius: 4, alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.primarySoft,
  },
  avatarText: { color: colors.primary, fontSize: 13, fontWeight: '800' },
  scrollContent: { paddingHorizontal: 20, paddingTop: 24, paddingBottom: 96 },
  dateLabel: { color: colors.accent, fontSize: 10, fontWeight: '700', letterSpacing: 1.4 },
  greeting: { marginTop: 7, color: colors.ink, fontSize: 30, fontWeight: '700', letterSpacing: -0.8 },
  pageSubtitle: { marginTop: 4, color: colors.muted, fontSize: 14 },
  todayGlassCard: {
    padding: 18, borderRadius: 18, borderWidth: 1,
    borderColor: 'rgba(230,246,255,0.3)', backgroundColor: 'rgba(7,35,56,0.78)',
    shadowColor: '#06243a', shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.22, shadowRadius: 18, elevation: 8,
  },
  todayDateLabel: { color: '#9ae2ff', fontSize: 10, fontWeight: '700', letterSpacing: 1.4 },
  todayGreeting: { marginTop: 7, color: colors.white, fontSize: 30, fontWeight: '700', letterSpacing: -0.8 },
  todaySubtitle: { marginTop: 4, color: '#d0e3ef', fontSize: 14 },
  todaySectionTitle: {
    marginTop: 24, marginBottom: 11, color: colors.white, fontSize: 16, fontWeight: '700',
  },
  welcomeCard: {
    marginTop: 19, paddingVertical: 5,
  },
  welcomeTop: { flexDirection: 'row', alignItems: 'center' },
  statusPill: {
    flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 10,
    paddingVertical: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.1)',
  },
  statusDot: { width: 7, height: 7, borderRadius: 1, backgroundColor: colors.accent },
  statusText: { color: '#d8f3ff', fontSize: 9, fontWeight: '700', letterSpacing: 0.8 },
  welcomeTitle: { marginTop: 14, color: colors.white, fontSize: 25, fontWeight: '700' },
  welcomeBody: { marginTop: 7, color: '#d0e3ef', fontSize: 13, lineHeight: 20 },
  sectionTitle: { marginTop: 24, marginBottom: 11, color: colors.ink, fontSize: 16, fontWeight: '700' },
  featureCard: {
    minHeight: 76, paddingVertical: 13, flexDirection: 'row', alignItems: 'center',
    gap: 12, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.16)',
  },
  featureIcon: {
    width: 43, height: 43, borderRadius: 4, alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.1)',
  },
  featureIconText: { color: '#9ae2ff', fontSize: 21, fontWeight: '800' },
  featureCopy: { flex: 1 },
  featureTitle: { color: colors.white, fontSize: 14, fontWeight: '800' },
  featureDescription: { marginTop: 4, color: '#c9dce8', fontSize: 11, lineHeight: 16 },
  chevron: { color: '#c9dce8', fontSize: 25 },
  workdayCard: {
    paddingTop: 16, paddingBottom: 5, borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.16)',
  },
  workdayTitle: { color: colors.white, fontSize: 15, fontWeight: '700' },
  workdayVehicle: { marginTop: 11, color: '#aee7ff', fontSize: 15, fontWeight: '700' },
  workdayDescription: { marginTop: 7, color: '#d0e3ef', fontSize: 12, lineHeight: 18 },
  locationTrackingActive: { marginTop: 9, color: '#82e2bd', fontSize: 11, lineHeight: 17 },
  locationTrackingInactive: { marginTop: 9, color: '#ffd27c', fontSize: 11, lineHeight: 17 },
  workdayLoading: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 12 },
  workdayButton: {
    minHeight: 44, marginTop: 14, alignItems: 'center', justifyContent: 'center',
    borderRadius: 5,
  },
  startShiftButton: { backgroundColor: colors.primary },
  startShiftButtonText: { color: colors.white, fontSize: 14, fontWeight: '700' },
  disabledShiftButton: {
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.14)', backgroundColor: 'rgba(33,111,153,0.35)',
  },
  disabledShiftButtonText: { color: '#c1d9e7', fontSize: 14, fontWeight: '700' },
  endShiftButton: { borderWidth: 1, borderColor: 'rgba(255,255,255,0.3)', backgroundColor: 'rgba(255,255,255,0.08)' },
  endShiftButtonText: { color: '#ffd0ca', fontSize: 14, fontWeight: '700' },
  refreshAssignmentButton: { minHeight: 38, marginTop: 5, alignItems: 'center', justifyContent: 'center' },
  refreshAssignmentText: { color: '#9ae2ff', fontSize: 12, fontWeight: '700' },
  tripActionCard: {
    marginTop: 20, padding: 16, borderRadius: 5, borderWidth: 1, borderColor: colors.line,
    backgroundColor: colors.white,
  },
  tripVehicle: { marginTop: 8, marginBottom: 18, color: colors.muted, fontSize: 12 },
  tripActionDescription: { marginTop: 8, color: colors.muted, fontSize: 12, lineHeight: 18 },
  tripFareInput: {
    height: 48, marginTop: 8, paddingHorizontal: 13, borderRadius: 4,
    borderWidth: 1, borderColor: colors.line, color: colors.ink, fontSize: 16,
    backgroundColor: colors.white,
  },
  expenseCategoryList: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginTop: 8 },
  expenseCategoryButton: {
    paddingHorizontal: 10, paddingVertical: 8, borderWidth: 1, borderColor: colors.line,
    borderRadius: 4, backgroundColor: colors.white,
  },
  expenseCategorySelected: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
  expenseCategoryText: { color: colors.muted, fontSize: 11, fontWeight: '700' },
  expenseCategorySelectedText: { color: colors.primaryDark },
  expenseError: { marginTop: 12, color: colors.red, fontSize: 12, lineHeight: 18 },
  tripPrimaryButton: {
    minHeight: 46, marginTop: 15, alignItems: 'center', justifyContent: 'center',
    borderRadius: 4, backgroundColor: colors.primary,
  },
  tripLoading: { minHeight: 78, flexDirection: 'row', alignItems: 'center', gap: 10 },
  tripHistoryCard: {
    marginBottom: 9, padding: 15, borderRadius: 5, borderWidth: 1,
    borderColor: colors.line, backgroundColor: colors.white,
  },
  tripHistoryTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  tripHistoryVehicle: { color: colors.ink, fontSize: 13, fontWeight: '800' },
  tripFareValue: { color: colors.primary, fontSize: 14, fontWeight: '800' },
  tripHistoryDate: { marginTop: 7, color: colors.muted, fontSize: 11 },
  mapNotice: {
    marginTop: 18, padding: 16, borderRadius: 5, backgroundColor: colors.primarySoft,
  },
  mapNoticeTitle: { color: colors.primaryDark, fontSize: 13, fontWeight: '800' },
  mapNoticeBody: { marginTop: 5, color: colors.primaryDark, fontSize: 11, lineHeight: 17 },
  mapStartTripButton: { marginTop: 12 },
  mapLocationButton: {
    minHeight: 44, marginTop: 12, alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: colors.line, borderRadius: 4, backgroundColor: colors.white,
  },
  mapLocationButtonText: { color: colors.primary, fontSize: 13, fontWeight: '800' },
  mapLocationStatus: { marginTop: 6, color: colors.muted, fontSize: 11, textAlign: 'center' },
  inputDisabled: { opacity: 0.6 },
  placeSuggestion: {
    padding: 13, borderBottomWidth: 1, borderColor: colors.line, backgroundColor: colors.white,
  },
  placeSuggestionText: { color: colors.ink, fontSize: 12, lineHeight: 18 },
  mapSpinner: { marginTop: 10 },
  mapContainer: {
    marginHorizontal: -20, marginTop: 14, overflow: 'hidden',
    borderWidth: 1, borderColor: colors.line, backgroundColor: colors.line,
  },
  mapView: { flex: 1 },
  mapInstruction: {
    position: 'absolute', top: 12, left: 12, paddingHorizontal: 12, paddingVertical: 8,
    borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.94)',
  },
  mapInstructionText: { color: colors.primaryDark, fontSize: 11, fontWeight: '700' },
  mapAttribution: {
    position: 'absolute', right: 6, bottom: 6, paddingHorizontal: 6, paddingVertical: 3,
    borderRadius: 4, backgroundColor: 'rgba(255,255,255,0.9)',
  },
  mapAttributionText: { color: colors.primaryDark, fontSize: 9, fontWeight: '700' },
  destinationCard: {
    marginTop: 12, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12,
    borderRadius: 5, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white,
  },
  destinationCopy: { flex: 1 },
  destinationLabel: { color: colors.accent, fontSize: 9, fontWeight: '700', letterSpacing: 1 },
  destinationName: { marginTop: 5, color: colors.ink, fontSize: 13, fontWeight: '700' },
  clearDestinationButton: { paddingHorizontal: 8, paddingVertical: 7 },
  clearDestinationText: { color: colors.primary, fontSize: 12, fontWeight: '700' },
  routeResultsTitle: { marginTop: 18, color: colors.ink, fontSize: 15, fontWeight: '800' },
  routeCard: {
    marginTop: 9, padding: 14, borderWidth: 1, borderColor: colors.line,
    borderRadius: 5, backgroundColor: colors.white,
  },
  routeCardSelected: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
  mapDisclaimer: { marginTop: 14, color: colors.muted, fontSize: 10, lineHeight: 15 },
  setupCard: {
    marginTop: 14, paddingTop: 16, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.16)',
  },
  setupTitle: { marginBottom: 15, color: colors.white, fontSize: 15, fontWeight: '800' },
  setupRow: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  setupCheck: { width: 26, height: 26, borderRadius: 3, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(83,210,165,0.16)' },
  setupCheckText: { color: '#82e2bd', fontSize: 14, fontWeight: '800' },
  setupPending: { width: 26, height: 26, borderRadius: 3, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,195,91,0.14)' },
  setupPendingText: { color: '#ffd27c', fontSize: 12, fontWeight: '700' },
  setupCopy: { flex: 1 },
  setupStepTitle: { color: colors.white, fontSize: 12, fontWeight: '700' },
  setupStepBody: { marginTop: 3, color: '#c9dce8', fontSize: 10, lineHeight: 15 },
  stepDone: { color: '#82e2bd', fontSize: 9, fontWeight: '700', letterSpacing: 0.7 },
  stepWait: { color: '#ffd27c', fontSize: 9, fontWeight: '700', letterSpacing: 0.7 },
  setupDivider: { height: 1, marginVertical: 13, marginLeft: 37, backgroundColor: 'rgba(255,255,255,0.12)' },
  safeNote: { marginTop: 19, color: '#c9dce8', fontSize: 11, textAlign: 'center' },
  todayError: { marginTop: 12, color: '#ffd0ca', fontSize: 12, lineHeight: 18 },
  emptyCard: {
    marginTop: 25, paddingHorizontal: 24, paddingVertical: 31, alignItems: 'center',
    borderWidth: 1, borderColor: colors.line, borderRadius: 5, backgroundColor: colors.white,
  },
  emptyIcon: { width: 57, height: 57, borderRadius: 4, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primarySoft },
  emptyIconText: { color: colors.primary, fontSize: 27, fontWeight: '700' },
  emptyTitle: { marginTop: 17, color: colors.ink, fontSize: 17, fontWeight: '800', textAlign: 'center' },
  emptyBody: { marginTop: 9, color: colors.muted, fontSize: 13, lineHeight: 20, textAlign: 'center' },
  infoCard: { marginTop: 15, padding: 17, borderRadius: 5, backgroundColor: colors.primarySoft },
  infoTitle: { marginBottom: 10, color: colors.primaryDark, fontSize: 13, fontWeight: '800' },
  infoLine: { marginTop: 5, color: colors.primaryDark, fontSize: 12 },
  profileCard: {
    marginTop: 20, paddingVertical: 22, alignItems: 'center', borderRadius: 5,
    borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white,
  },
  profileAvatar: { width: 68, height: 68, borderRadius: 5, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primarySoft },
  profileInitials: { color: colors.primary, fontSize: 23, fontWeight: '800' },
  profileName: { marginTop: 13, color: colors.ink, fontSize: 18, fontWeight: '800' },
  profileRole: { marginTop: 5, color: colors.accent, fontSize: 10, fontWeight: '700', letterSpacing: 1.1 },
  detailsCard: { marginTop: 13, paddingHorizontal: 16, borderRadius: 5, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white },
  passwordChangeCard: { marginTop: 13, padding: 16, borderRadius: 5, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white },
  passwordChangeDescription: { marginTop: 6, color: colors.muted, fontSize: 12, lineHeight: 18 },
  passwordChangeButton: { minHeight: 46, marginTop: 13, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.primary, borderRadius: 4 },
  passwordChangeButtonText: { color: colors.primaryDark, fontSize: 13, fontWeight: '700' },
  detailRow: { minHeight: 55, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  detailLabel: { color: colors.muted, fontSize: 12 },
  detailValue: { maxWidth: '58%', color: colors.ink, fontSize: 12, fontWeight: '700', textAlign: 'right' },
  detailDivider: { height: 1, backgroundColor: colors.line },
  signOutButton: {
    height: 51, marginTop: 19, alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: '#f1b8b2', borderRadius: 4, backgroundColor: colors.white,
  },
  signOutText: { color: colors.red, fontSize: 14, fontWeight: '800' },
  inlineError: { marginTop: 12, color: colors.red, fontSize: 12 },
  chatLauncherContainer: {
    position: 'absolute', right: 16, bottom: 80, zIndex: 2,
  },
  chatLauncher: {
    minHeight: 48, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 7,
    borderRadius: 24, backgroundColor: colors.primary,
    shadowColor: '#06243a', shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.24, shadowRadius: 10, elevation: 7,
  },
  chatLauncherIcon: { color: colors.white, fontSize: 15, fontWeight: '800' },
  chatLauncherText: { color: colors.white, fontSize: 12, fontWeight: '800' },
  tabBar: {
    height: 70, paddingHorizontal: 7, flexDirection: 'row', borderTopWidth: 1, borderTopColor: colors.line,
    backgroundColor: colors.white,
  },
  tab: { flex: 1, marginHorizontal: 4, marginVertical: 6, alignItems: 'center', justifyContent: 'center', gap: 2, borderRadius: 4 },
  tabActive: { backgroundColor: colors.primarySoft },
  tabIcon: { color: '#8a8886', fontSize: 20, lineHeight: 24 },
  tabIconActive: { color: colors.primary, fontWeight: '800' },
  tabLabel: { color: colors.muted, fontSize: 10, fontWeight: '600' },
  tabLabelActive: { color: colors.primary, fontWeight: '800' },
});
