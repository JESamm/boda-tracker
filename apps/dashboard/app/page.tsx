import Link from 'next/link';
import { DashboardShell } from './components/dashboard-shell';
import { checkApiReadiness } from './lib/api-health';
import { requireDashboardSession } from './lib/require-session';
import { OperationsManagement } from './operations-management';

const modules = [
  { title: 'Rider management', description: 'Manage rider profiles and SACCO membership.', href: '/riders', icon: 'R' },
  { title: 'Fleet management', description: 'Keep vehicle records and assignments organised.', href: '/fleet', icon: 'F' },
  { title: 'Daily operations', description: 'Review trips, work sessions, and reported expenses.', href: '/trips', icon: 'O' },
] as const;

export default async function HomePage() {
  await requireDashboardSession();
  const apiReady = await checkApiReadiness();

  return (
    <DashboardShell activeSection="overview">
      <section className="page-heading">
        <div>
          <p className="eyebrow">DAILY OVERVIEW</p>
          <h1>Operations overview</h1>
          <p className="page-description">A clear view of your SACCO&apos;s daily operations.</p>
        </div>
      </section>

      <section className="connection-banner" aria-label="Workspace connection status">
        <span className="connection-icon" aria-hidden="true">i</span>
        <div>
          <strong>
            {apiReady ? 'API and live database are connected' : 'API/database connection could not be confirmed'}
          </strong>
          <p>
            {apiReady
              ? 'The API and database are healthy. Trip fares, expenses, and shift activity are shown from recorded operations below.'
              : 'The dashboard could not confirm API and database health. Refresh the page; if this continues, contact support.'}
          </p>
        </div>
        <span className="connection-status">{apiReady ? 'Connected' : 'Unavailable'}</span>
      </section>

      <OperationsManagement section="reports" />

      <section className="modules-section" aria-labelledby="modules-title">
        <div className="section-heading">
          <div>
            <h2 id="modules-title">Your workspace</h2>
            <p>Explore the areas designed for SACCO administration.</p>
          </div>
        </div>
        <div className="module-grid">
          {modules.map((module) => (
            <Link className="module-card" href={module.href} key={module.title}>
              <span className="module-icon" aria-hidden="true">{module.icon}</span>
              <span className="module-copy">
                <strong>{module.title}</strong>
                <span>{module.description}</span>
              </span>
              <span className="module-arrow" aria-hidden="true">↗</span>
            </Link>
          ))}
        </div>
      </section>
    </DashboardShell>
  );
}
