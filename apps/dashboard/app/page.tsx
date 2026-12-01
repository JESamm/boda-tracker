import Link from 'next/link';
import { DashboardShell } from './components/dashboard-shell';
import { checkApiReadiness } from './lib/api-health';
import { requireDashboardSession } from './lib/require-session';

const overviewMetrics = [
  { label: 'Active riders', value: '—', detail: 'Overview metrics not yet available', tone: 'green' },
  { label: 'Vehicles in fleet', value: '—', detail: 'Overview metrics not yet available', tone: 'blue' },
  { label: 'Trips today', value: '—', detail: 'Overview metrics not yet available', tone: 'amber' },
  { label: 'Reported expenses', value: '—', detail: 'Overview metrics not yet available', tone: 'violet' },
] as const;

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
        <span className="preview-badge"><span /> Preview workspace</span>
      </section>

      <section className="connection-banner" aria-label="Workspace connection status">
        <span className="connection-icon" aria-hidden="true">i</span>
        <div>
          <strong>
            {apiReady ? 'API and live database are connected' : 'API/database connection could not be confirmed'}
          </strong>
          <p>
            {apiReady
              ? 'The API and database are healthy. Overview totals and activity summaries are not yet connected to live operational records.'
              : 'The dashboard could not confirm API and database health. Refresh the page; if this continues, contact support.'}
          </p>
        </div>
        <span className="connection-status">{apiReady ? 'Connected' : 'Unavailable'}</span>
      </section>

      <section className="metrics-grid" aria-label="Operations summary">
        {overviewMetrics.map((metric) => (
          <article className="metric-card" key={metric.label}>
            <div className="metric-topline">
              <span>{metric.label}</span>
              <span className={`metric-icon ${metric.tone}`} aria-hidden="true">{metric.label.slice(0, 1)}</span>
            </div>
            <strong className="metric-value">{metric.value}</strong>
            <span className="metric-detail">{metric.detail}</span>
          </article>
        ))}
      </section>

      <section className="overview-grid">
        <article className="panel activity-panel">
          <div className="panel-heading">
            <div>
              <h2>Today&apos;s activity</h2>
              <p>Work sessions and trips recorded today</p>
            </div>
            <Link className="text-link" href="/trips">View trips <span aria-hidden="true">→</span></Link>
          </div>
          <div className="empty-activity">
            <div className="empty-illustration" aria-hidden="true">
              <span className="empty-road" />
              <span className="empty-pin">•</span>
            </div>
            <strong>No activity to show yet</strong>
            <p>
              {apiReady
                ? 'The API and database are connected; live activity summaries are not yet available on this overview.'
                : 'Activity summaries are unavailable until the API and database connection is restored.'}
            </p>
          </div>
        </article>

        <article className="panel setup-panel">
          <div className="panel-heading">
            <div>
              <h2>Getting started</h2>
              <p>What this workspace needs before operations begin</p>
            </div>
          </div>
          <ol className="setup-list">
            <li>
              <span className="setup-step">1</span>
              <div><strong>API and database health</strong><p>Live readiness is checked against the API.</p></div>
              <span className="step-status">{apiReady ? 'Connected' : 'Unavailable'}</span>
            </li>
            <li>
              <span className="setup-step">2</span>
              <div><strong>Set up your SACCO</strong><p>Provision an organisation and its administrators.</p></div>
              <span className="step-status">Needed</span>
            </li>
            <li>
              <span className="setup-step pending">3</span>
              <div><strong>Add riders and vehicles</strong><p>Build your fleet records and rider assignments.</p></div>
              <span className="step-status pending">Next</span>
            </li>
          </ol>
        </article>
      </section>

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
