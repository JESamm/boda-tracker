import * as SecureStore from 'expo-secure-store';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';

const apiBaseUrl = (process.env.EXPO_PUBLIC_API_BASE_URL ?? 'http://127.0.0.1:3001/api/v1')
  .replace(/\/+$/, '');
const sessionStorageKey = 'boda-rider-session';
const activeWorkSessionStorageKey = 'boda-active-work-session';
const locationTaskName = 'boda-active-shift-location';

interface StoredRiderSession {
  accessToken: string;
  refreshToken: string;
  user?: { role?: string };
}

interface LocationTaskData {
  locations: Location.LocationObject[];
}

TaskManager.defineTask<LocationTaskData>(locationTaskName, async ({ data, error }) => {
  if (error) {
    console.error('Background shift location task failed.', error);
    return;
  }

  const [storedSession, workSessionId] = await Promise.all([
    SecureStore.getItemAsync(sessionStorageKey),
    SecureStore.getItemAsync(activeWorkSessionStorageKey),
  ]);
  if (!storedSession || !workSessionId || !Array.isArray(data?.locations) || data.locations.length === 0) return;

  let session: StoredRiderSession;
  try {
    const parsed: unknown = JSON.parse(storedSession);
    if (!isStoredRiderSession(parsed)) return;
    session = parsed;
  } catch (cause) {
    console.error('Could not read the saved rider session for location updates.', cause);
    return;
  }

  const updates = data.locations.map((location) => ({
    latitude: location.coords.latitude,
    longitude: location.coords.longitude,
    accuracyMeters: location.coords.accuracy,
    recordedAt: new Date(location.timestamp).toISOString(),
    idempotencyKey: makeLocationIdempotencyKey(location),
  }));
  for (let index = 0; index < updates.length; index += 50) {
    if (!await uploadLocationBatch(session, updates.slice(index, index + 50))) return;
  }
});

export async function startShiftLocationTracking(workSessionId: string): Promise<void> {
  const foregroundPermission = await Location.requestForegroundPermissionsAsync();
  if (foregroundPermission.status !== 'granted') {
    throw new Error('Allow location while using the app to record your active shift route.');
  }
  const backgroundPermission = await Location.requestBackgroundPermissionsAsync();
  if (backgroundPermission.status !== 'granted') {
    throw new Error('Allow background location to keep recording while the app is not open.');
  }

  await SecureStore.setItemAsync(activeWorkSessionStorageKey, workSessionId);
  try {
    await startLocationTask();
  } catch (cause) {
    await SecureStore.deleteItemAsync(activeWorkSessionStorageKey);
    throw cause;
  }
}

export async function resumeShiftLocationTracking(workSessionId: string): Promise<boolean> {
  const [foregroundPermission, backgroundPermission] = await Promise.all([
    Location.getForegroundPermissionsAsync(),
    Location.getBackgroundPermissionsAsync(),
  ]);
  if (foregroundPermission.status !== 'granted' || backgroundPermission.status !== 'granted') return false;
  const storedSession = await SecureStore.getItemAsync(sessionStorageKey);
  if (!storedSession) return false;
  try {
    const parsed: unknown = JSON.parse(storedSession);
    if (!isStoredRiderSession(parsed)) return false;
  } catch {
    return false;
  }
  await SecureStore.setItemAsync(activeWorkSessionStorageKey, workSessionId);
  try {
    await startLocationTask();
  } catch (cause) {
    await SecureStore.deleteItemAsync(activeWorkSessionStorageKey);
    throw cause;
  }
  return true;
}

export async function stopShiftLocationTracking(): Promise<void> {
  try {
    if (await Location.hasStartedLocationUpdatesAsync(locationTaskName)) {
      await Location.stopLocationUpdatesAsync(locationTaskName);
    }
  } finally {
    await SecureStore.deleteItemAsync(activeWorkSessionStorageKey);
  }
}

async function startLocationTask(): Promise<void> {
  if (await Location.hasStartedLocationUpdatesAsync(locationTaskName)) return;
  await Location.startLocationUpdatesAsync(locationTaskName, {
    accuracy: Location.Accuracy.Balanced,
    timeInterval: 60_000,
    distanceInterval: 100,
    foregroundService: {
      notificationTitle: 'Boda-Tracker shift location is active',
      notificationBody: 'Location is recorded only during your active shift and kept for 90 days.',
      notificationColor: '#0f6cbd',
      killServiceOnDestroy: false,
    },
  });
}

async function uploadLocationBatch(
  initialSession: StoredRiderSession,
  updates: ReturnType<typeof mapLocation>[],
): Promise<boolean> {
  try {
    let session = initialSession;
    let response = await postLocationUpdates(session, updates);
    if (response.status === 401) {
      const refreshedSession = await refreshStoredSession(session);
      if (!refreshedSession) {
        await stopLocationTaskAfterRejection();
        console.error('Background location stopped because the rider session could not be refreshed.');
        return false;
      }
      session = refreshedSession;
      response = await postLocationUpdates(session, updates);
    }
    if (response.ok) return true;

    const responseBody = await response.text();
    console.error('Could not save background shift location updates.', response.status, responseBody);
    if (response.status === 401 || response.status === 403 || response.status === 409) {
      await stopLocationTaskAfterRejection();
    }
    return false;
  } catch (cause) {
    console.error('Background shift location update could not be uploaded.', cause);
    return false;
  }
}

async function postLocationUpdates(
  session: StoredRiderSession,
  updates: ReturnType<typeof mapLocation>[],
): Promise<Response> {
  return fetch(`${apiBaseUrl}/location-updates`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${session.accessToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ updates }),
  });
}

function mapLocation(location: Location.LocationObject) {
  return {
    latitude: location.coords.latitude,
    longitude: location.coords.longitude,
    accuracyMeters: location.coords.accuracy,
    recordedAt: new Date(location.timestamp).toISOString(),
    idempotencyKey: makeLocationIdempotencyKey(location),
  };
}

async function refreshStoredSession(session: StoredRiderSession): Promise<StoredRiderSession | null> {
  const savedSession = await readStoredSession();
  if (!savedSession) return null;
  if (savedSession.accessToken !== session.accessToken) return savedSession;

  const response = await fetch(`${apiBaseUrl}/auth/refresh`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refreshToken: savedSession.refreshToken }),
  });
  if (!response.ok) {
    const latestSession = await readStoredSession();
    return latestSession && latestSession.accessToken !== savedSession.accessToken ? latestSession : null;
  }

  const refreshed: unknown = await response.json();
  if (!isStoredRiderSession(refreshed) || refreshed.user?.role !== 'RIDER') return null;
  await SecureStore.setItemAsync(sessionStorageKey, JSON.stringify(refreshed));
  return refreshed;
}

async function readStoredSession(): Promise<StoredRiderSession | null> {
  const storedSession = await SecureStore.getItemAsync(sessionStorageKey);
  if (!storedSession) return null;
  try {
    const parsed: unknown = JSON.parse(storedSession);
    return isStoredRiderSession(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function stopLocationTaskAfterRejection(): Promise<void> {
  try {
    if (await Location.hasStartedLocationUpdatesAsync(locationTaskName)) {
      await Location.stopLocationUpdatesAsync(locationTaskName);
    }
  } catch (cause) {
    console.error('Could not stop the rejected background location task.', cause);
  } finally {
    await SecureStore.deleteItemAsync(activeWorkSessionStorageKey);
  }
}

function isStoredRiderSession(value: unknown): value is StoredRiderSession {
  return typeof value === 'object'
    && value !== null
    && 'accessToken' in value
    && typeof value.accessToken === 'string'
    && 'refreshToken' in value
    && typeof value.refreshToken === 'string';
}

function makeLocationIdempotencyKey(location: Location.LocationObject): string {
  return `location-${Math.trunc(location.timestamp)}-${Math.round(location.coords.latitude * 100000)}-${Math.round(location.coords.longitude * 100000)}`;
}
