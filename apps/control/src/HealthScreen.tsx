import { labelOf, stateWords, verdictOf } from './platformHealth';
import type { EnvironmentHealth, PlatformHealth, ServiceHealth } from './platformHealth';

const CHIP = { ok: 'ok-chip', warn: 'warn-chip', danger: 'danger-chip' } as const;

const troubled = (service: ServiceHealth): boolean => service.state === 'down' || service.state === 'degraded';

interface HealthScreenProps {
  /** null = not answered yet */
  platform: PlatformHealth | null;
  /** the last question got no answer: what stands below is older */
  failed: boolean;
  asking: boolean;
  onRefresh: () => void;
}

/** every environment of the platform with its own services, then what they share */
export function HealthScreen({ platform, failed, asking, onRefresh }: Readonly<HealthScreenProps>) {
  const trouble = (platform?.environments ?? [])
    .flatMap((e) => e.services.filter(troubled).map((s) => ({ environment: labelOf(e), service: s })))
    .sort((a, b) => Number(b.service.state === 'down') - Number(a.service.state === 'down'));
  return (
    <>
      <div className="card-head">
        <h1>Health</h1>
        <span className="sub" data-testid="health-checked">
          {platform && `checked at ${new Date(platform.checkedAt).toLocaleTimeString()} `}
          <button className="btn" data-testid="health-refresh" disabled={asking} onClick={onRefresh}>
            {asking ? 'checking…' : 'Check again'}
          </button>
        </span>
      </div>

      {failed && (
        <p className="denied" data-testid="health-failed">
          The check itself did not answer{platform ? ' — what you see is from the time above.' : '.'}
        </p>
      )}
      {!platform && !failed && <p className="muted">Asking every service of every environment…</p>}

      {platform && platform.environments.length === 0 && (
        <section className="card" data-testid="health-none">
          <p className="hint">This cockpit&apos;s API was deployed without the list of environments. Deploy its environment once more.</p>
        </section>
      )}
      {platform && platform.environments.length > 0 && (
        <section className={`card health-summary ${trouble.length > 0 ? 'has-trouble' : ''}`} data-testid="health-summary">
          {trouble.length === 0 ? (
            <p>Every service that can be checked works, in every environment.</p>
          ) : (
            <ul>
              {trouble.map(({ environment, service }) => (
                <li key={`${environment}-${service.key}`}>
                  <b>{environment}</b> — {service.name}: {stateWords(service)}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <div className="environments">
        {(platform?.environments ?? []).map((e) => (
          <EnvironmentCard key={e.env ?? 'shared'} environment={e} />
        ))}
      </div>

      <section className="card about" data-testid="control-about">
        <h2>What this cockpit is</h2>
        <p>
          The operator&apos;s view across the environments. It only reads. What changes something stays with the environment it changes:
          its lab (the parties&apos; kill switch, the agents, revoking a consent) and its admin portal (users, invitations, bank
          connections) — both open from its card above.
        </p>
      </section>
    </>
  );
}

function EnvironmentCard({ environment }: Readonly<{ environment: EnvironmentHealth }>) {
  const verdict = verdictOf(environment.services);
  const id = environment.env ?? 'shared';
  return (
    <section className="card environment" data-testid={`env-${id}`}>
      <div className="card-head">
        <h3>{labelOf(environment)}</h3>
        <span className={`chip ${CHIP[verdict.tone]}`} data-testid={`env-verdict-${id}`}>
          {verdict.words}
        </span>
      </div>
      {environment.home && <p className="hint">You are signed in to this cockpit through this environment.</p>}
      <ul className="services">
        {environment.services.map((s) => (
          <li key={s.key} data-testid={`service-${id}-${s.key}`}>
            <span className={`dot-state ${s.state}`} aria-hidden="true" />
            <div className="service-name">
              <a href={s.url} target="_blank" rel="noreferrer">
                {s.name} ↗
              </a>
              <div className={`service-state ${troubled(s) ? s.state : ''}`}>{stateWords(s)}</div>
            </div>
            <div className="service-facts">
              {s.version && <div>version {s.version}</div>}
              {s.ms != null && <div>{s.ms} ms</div>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
