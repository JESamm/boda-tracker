'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

type Section = 'trips' | 'expenses' | 'reports' | 'locations';
type ExpenseCategory = 'FUEL' | 'PARKING' | 'MAINTENANCE' | 'OTHER';

interface TripRecord {
  id: string;
  startedAt: string;
  endedAt: string | null;
  fareAmount: string | null;
  status: 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
  rider: { id: string; fullName: string };
  vehicle: { registrationNumber: string; type: 'MOTORCYCLE' | 'MATATU' };
}

interface ExpenseRecord {
  id: string;
  category: ExpenseCategory;
  amount: string;
  description: string | null;
  recordedAt: string;
  rider: { id: string; fullName: string };
  vehicleRegistrationNumber: string | null;
}

interface LocationRecord {
  id: string;
  workSessionId: string | null;
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  recordedAt: string;
  rider: { id: string; fullName: string };
  vehicle: { registrationNumber: string; type: 'MOTORCYCLE' | 'MATATU' };
}

interface OperationsSummary {
  completedTrips: number;
  grossFares: string;
  expenses: number;
  expenseTotal: string;
  netAfterExpenses: string;
  activeShifts: number;
}

interface ApiResult<T> {
  data?: T;
  error?: { message?: string };
}

export function OperationsManagement({ section }: { section: Section }) {
  const router = useRouter();
  const [trips, setTrips] = useState<TripRecord[]>([]);
  const [expenses, setExpenses] = useState<ExpenseRecord[]>([]);
  const [locations, setLocations] = useState<LocationRecord[]>([]);
  const [locationsNextCursor, setLocationsNextCursor] = useState<string | null>(null);
  const [summary, setSummary] = useState<OperationsSummary | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');

  const loadData = useCallback(async (locationCursor?: string) => {
    try {
      const locationQuery = new URLSearchParams({ limit: '100' });
      if (locationCursor) locationQuery.set('cursor', locationCursor);
      const responses = await Promise.all([
        fetch('/api/operations/trips?limit=100', { cache: 'no-store' }),
        fetch('/api/operations/expenses?limit=100', { cache: 'no-store' }),
        fetch(`/api/operations/locations?${locationQuery.toString()}`, { cache: 'no-store' }),
        fetch('/api/operations/summary', { cache: 'no-store' }),
      ]);
      if (responses.some((response) => response.status === 401)) {
        router.replace('/login');
        return;
      }

      const [tripResult, expenseResult, locationResult, summaryResult] = await Promise.all([
        responses[0].json() as Promise<ApiResult<TripRecord[]>>,
        responses[1].json() as Promise<ApiResult<ExpenseRecord[]>>,
        responses[2].json() as Promise<ApiResult<{ data: LocationRecord[]; nextCursor: string | null }>>,
        responses[3].json() as Promise<ApiResult<OperationsSummary>>,
      ]);
      const failedIndex = responses.findIndex((response) => !response.ok);
      if (failedIndex !== -1) {
        const results = [tripResult, expenseResult, locationResult, summaryResult];
        setError(results[failedIndex]?.error?.message ?? 'Could not load SACCO operations.');
        return;
      }
      if (!tripResult.data || !expenseResult.data || !locationResult.data || !summaryResult.data) {
        setError('The operations service returned incomplete data. Refresh to try again.');
        return;
      }
      const locationPage = locationResult.data;
      setTrips(tripResult.data);
      setExpenses(expenseResult.data);
      setLocations((current) => locationCursor
        ? [...current, ...locationPage.data.filter((item) => !current.some((existing) => existing.id === item.id))]
        : locationPage.data);
      setLocationsNextCursor(locationPage.nextCursor);
      setSummary(summaryResult.data);
      setError('');
    } catch {
      setError('The operations service is unavailable. Check the API connection and try again.');
    } finally {
      setIsLoading(false);
    }
  }, [router]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  function refreshData(locationCursor?: string) {
    setIsLoading(true);
    void loadData(locationCursor);
  }

  return (
    <div className="operations-management">
      <section className="directory-status">
        <span className="directory-icon">{section === 'locations' ? 'L' : 'O'}</span>
        <div>
          <strong>{error ? 'Operations data unavailable' : 'Live SACCO operations'}</strong>
          <span>
            {section === 'locations'
              ? 'Location points are collected only during active shifts and retained for 90 days.'
              : 'Trip fares are rider-entered amounts from completed trips. Expenses are shown separately.'}
          </span>
        </div>
        <button className="load-more-button" disabled={isLoading} onClick={() => refreshData()} type="button">
          {isLoading ? 'Loading…' : 'Refresh'}
        </button>
      </section>

      {error && <p className="sacco-form-error" role="alert">{error}</p>}
      {summary && section !== 'locations' && <SummaryCards summary={summary} />}

      {section === 'trips' && <TripList isLoading={isLoading} trips={trips} />}
      {section === 'expenses' && <ExpenseList expenses={expenses} isLoading={isLoading} />}
      {section === 'reports' && (
        <section className="operations-report-grid">
          <TripList compact isLoading={isLoading} trips={trips.slice(0, 10)} />
          <ExpenseList compact expenses={expenses.slice(0, 10)} isLoading={isLoading} />
        </section>
      )}
      {section === 'locations' && (
        <LocationList
          isLoading={isLoading}
          locations={locations}
          nextCursor={locationsNextCursor}
          onLoadMore={() => refreshData(locationsNextCursor ?? undefined)}
        />
      )}
    </div>
  );
}

function SummaryCards({ summary }: { summary: OperationsSummary }) {
  return (
    <section className="operations-metrics" aria-label="SACCO financial summary">
      <Metric label="Gross fares received" value={formatKES(summary.grossFares)} detail={`${summary.completedTrips} completed trips`} />
      <Metric label="Recorded expenses" value={formatKES(summary.expenseTotal)} detail={`${summary.expenses} entries`} />
      <Metric label="Net after expenses" value={formatKES(summary.netAfterExpenses)} detail="Gross fares minus recorded expenses" />
      <Metric label="Active shifts" value={String(summary.activeShifts)} detail="Riders currently on shift" />
    </section>
  );
}

function Metric({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <article className="panel operations-metric">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </article>
  );
}

function TripList({ isLoading, trips, compact = false }: { isLoading: boolean; trips: TripRecord[]; compact?: boolean }) {
  return (
    <section className="panel operations-table-panel">
      <div className="directory-panel-heading">
        <div><h2>{compact ? 'Recent trips' : 'Trip and fare register'}</h2><p>Completed fares contribute to gross fare totals.</p></div>
        <span className="record-count">{isLoading ? 'Loading' : `${trips.length}${trips.length === 100 ? '+' : ''} records`}</span>
      </div>
      {isLoading ? <div className="directory-record-empty">Loading trip records…</div>
        : trips.length === 0 ? <div className="directory-record-empty"><strong>No trip records yet</strong><span>Trips appear after riders start and complete them in the app.</span></div>
          : <div className="operations-table-scroll"><table className="operations-table">
            <thead><tr><th>Rider</th><th>Vehicle</th><th>Started</th><th>Status</th><th>Fare received</th></tr></thead>
            <tbody>{trips.map((trip) => (
              <tr key={trip.id}>
                <td>{trip.rider.fullName}</td>
                <td>{trip.vehicle.registrationNumber}</td>
                <td>{formatDate(trip.startedAt)}</td>
                <td><span className={`operations-status ${trip.status.toLowerCase()}`}>{formatStatus(trip.status)}</span></td>
                <td>{trip.fareAmount === null ? '—' : formatKES(trip.fareAmount)}</td>
              </tr>
            ))}</tbody>
          </table></div>}
    </section>
  );
}

function ExpenseList({ expenses, isLoading, compact = false }: { expenses: ExpenseRecord[]; isLoading: boolean; compact?: boolean }) {
  return (
    <section className="panel operations-table-panel">
      <div className="directory-panel-heading">
        <div><h2>{compact ? 'Recent expenses' : 'Expense register'}</h2><p>Rider-submitted operating costs, separate from fares.</p></div>
        <span className="record-count">{isLoading ? 'Loading' : `${expenses.length}${expenses.length === 100 ? '+' : ''} records`}</span>
      </div>
      {isLoading ? <div className="directory-record-empty">Loading expense records…</div>
        : expenses.length === 0 ? <div className="directory-record-empty"><strong>No expense records yet</strong><span>Riders can add expenses in the Trips area while on shift.</span></div>
          : <div className="operations-table-scroll"><table className="operations-table">
            <thead><tr><th>Rider</th><th>Category</th><th>Vehicle</th><th>Date</th><th>Amount</th><th>Note</th></tr></thead>
            <tbody>{expenses.map((expense) => (
              <tr key={expense.id}>
                <td>{expense.rider.fullName}</td>
                <td>{formatExpenseCategory(expense.category)}</td>
                <td>{expense.vehicleRegistrationNumber ?? '—'}</td>
                <td>{formatDate(expense.recordedAt)}</td>
                <td>{formatKES(expense.amount)}</td>
                <td>{expense.description || '—'}</td>
              </tr>
            ))}</tbody>
          </table></div>}
    </section>
  );
}

function LocationList({
  isLoading,
  locations,
  nextCursor,
  onLoadMore,
}: {
  isLoading: boolean;
  locations: LocationRecord[];
  nextCursor: string | null;
  onLoadMore: () => void;
}) {
  const groupedLocations = new Map<string, LocationRecord[]>();
  for (const location of locations) {
    const key = location.workSessionId ?? location.id;
    const records = groupedLocations.get(key) ?? [];
    records.push(location);
    groupedLocations.set(key, records);
  }

  return (
    <section className="panel operations-table-panel">
      <div className="directory-panel-heading">
        <div><h2>Shift location history</h2><p>GPS points are recorded only during shifts and retained for 90 days.</p></div>
        <span className="record-count">{isLoading ? 'Loading' : `${locations.length} points`}</span>
      </div>
      {isLoading ? <div className="directory-record-empty">Loading location history…</div>
        : locations.length === 0 ? <div className="directory-record-empty"><strong>No location history yet</strong><span>Points appear after a rider enables location tracking and starts a shift.</span></div>
          : <div className="location-history-list">
            {[...groupedLocations.entries()].map(([workSessionId, sessionLocations]) => (
              <LocationRoute key={workSessionId} locations={sessionLocations} />
            ))}
            {nextCursor && (
              <button className="load-more-button" disabled={isLoading} onClick={onLoadMore} type="button">
                {isLoading ? 'Loading…' : 'Load older location points'}
              </button>
            )}
          </div>}
    </section>
  );
}

function LocationRoute({ locations }: { locations: LocationRecord[] }) {
  const ordered = [...locations].sort((first, second) =>
    new Date(first.recordedAt).getTime() - new Date(second.recordedAt).getTime()
  );
  const first = ordered[0];
  if (!first) return null;

  const routePoints = getRoutePoints(ordered);
  return (
    <article className="location-route-card">
      <div className="location-route-heading">
        <strong>{first.rider.fullName}</strong>
        <span>{first.vehicle.registrationNumber} · {formatDate(first.recordedAt)}</span>
      </div>
      <svg aria-label={`Shift GPS route with ${ordered.length} recorded points`} className="location-route-svg" role="img" viewBox="0 0 320 150">
        <polyline points={routePoints} />
        {ordered.length === 1 && <circle cx="160" cy="75" r="5" />}
      </svg>
      <div className="location-points">
        {ordered.map((location) => {
          const mapUrl = `https://www.openstreetmap.org/?mlat=${location.latitude}&mlon=${location.longitude}#map=16/${location.latitude}/${location.longitude}`;
          return (
            <a href={mapUrl} key={location.id} rel="noreferrer" target="_blank">
              {formatDate(location.recordedAt)} · {location.latitude.toFixed(5)}, {location.longitude.toFixed(5)}
            </a>
          );
        })}
      </div>
    </article>
  );
}

function getRoutePoints(locations: LocationRecord[]): string {
  if (locations.length < 2) return '160,75';
  const longitudes = locations.map((location) => location.longitude);
  const latitudes = locations.map((location) => location.latitude);
  const minLongitude = Math.min(...longitudes);
  const maxLongitude = Math.max(...longitudes);
  const minLatitude = Math.min(...latitudes);
  const maxLatitude = Math.max(...latitudes);
  const longitudeRange = Math.max(maxLongitude - minLongitude, 0.00001);
  const latitudeRange = Math.max(maxLatitude - minLatitude, 0.00001);
  return locations.map((location) => {
    const x = 12 + ((location.longitude - minLongitude) / longitudeRange) * 296;
    const y = 12 + ((maxLatitude - location.latitude) / latitudeRange) * 126;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
}

function formatKES(amount: string): string {
  const value = Number(amount);
  if (!Number.isFinite(value)) return 'KES —';
  return new Intl.NumberFormat('en-KE', {
    style: 'currency',
    currency: 'KES',
    minimumFractionDigits: 2,
  }).format(value);
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('en-KE', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

function formatStatus(status: TripRecord['status']): string {
  return status.replace('_', ' ').toLowerCase().replace(/^\w/, (value) => value.toUpperCase());
}

function formatExpenseCategory(category: ExpenseCategory): string {
  return category.charAt(0) + category.slice(1).toLowerCase();
}
