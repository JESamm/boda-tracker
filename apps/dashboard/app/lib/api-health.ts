import { apiBaseUrl } from '../api/auth/login/route';

export async function checkApiReadiness(): Promise<boolean> {
  try {
    const response = await fetch(`${apiBaseUrl()}/health/ready`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      console.error(`Dashboard API readiness check returned HTTP ${response.status}.`);
      return false;
    }

    const result = await response.json() as { status?: string; database?: string };
    return result.status === 'ready' && result.database === 'connected';
  } catch (error) {
    console.error('Dashboard API readiness check failed.', error);
    return false;
  }
}
