import { cookies } from 'next/headers';
import { NextResponse, type NextRequest } from 'next/server';
import { apiBaseUrl } from '../../auth/login/route';

const resources = {
  trips: 'sacco/trips',
  expenses: 'sacco/expenses',
  locations: 'sacco/location-updates',
  summary: 'sacco/operations-summary',
} as const;

type OperationsResource = keyof typeof resources;

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ resource: string }> },
) {
  const { resource } = await context.params;
  if (!isOperationsResource(resource)) {
    return NextResponse.json(
      { error: { code: 'NOT_FOUND', message: 'The requested operations resource was not found.' } },
      { status: 404 },
    );
  }

  const accessToken = (await cookies()).get('boda_access')?.value;
  if (!accessToken) {
    return NextResponse.json(
      { error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' } },
      { status: 401 },
    );
  }

  const upstreamUrl = new URL(`${apiBaseUrl()}/${resources[resource]}`);
  const query = new URL(request.url).searchParams;
  const limit = query.get('limit');
  const cursor = query.get('cursor');
  if (limit) upstreamUrl.searchParams.set('limit', limit);
  if (cursor) upstreamUrl.searchParams.set('cursor', cursor);

  const upstream = await fetch(upstreamUrl, {
    headers: { authorization: `Bearer ${accessToken}` },
    cache: 'no-store',
  }).catch((error: unknown) => {
    console.error('Operations request could not reach the API.', error);
    return null;
  });
  if (!upstream) {
    return NextResponse.json(
      { error: { code: 'API_UNAVAILABLE', message: 'The operations service is unavailable. Try again shortly.' } },
      { status: 503 },
    );
  }

  const payload = await upstream.json().catch(() => null);
  if (!payload) {
    return NextResponse.json(
      { error: { code: 'INVALID_API_RESPONSE', message: 'The API returned an invalid response.' } },
      { status: 502 },
    );
  }
  return NextResponse.json(payload, { status: upstream.status });
}

function isOperationsResource(resource: string): resource is OperationsResource {
  return Object.hasOwn(resources, resource);
}
