/** GET /control/health: the designated environment's API asks every service of the platform and answers with what each said */
export interface ServiceHealth {
  key: string;
  name: string;
  url: string;
  state: 'up' | 'degraded' | 'down' | 'unchecked';
  reason?: string | null;
  status?: number | null;
  ms?: number | null;
  version?: string | null;
}
export interface EnvironmentHealth {
  /** null = what every environment of the platform shares */
  env: string | null;
  label: string;
  /** the environment this cockpit signs in through */
  home: boolean;
  services: ServiceHealth[];
}
export interface PlatformHealth {
  checkedAt: string;
  environments: EnvironmentHealth[];
}

const REASONS: Record<string, string> = {
  'agents-offline': 'runs, but no browser agent is online — bank and shop syncs wait',
  database: 'its database does not answer',
  certificate: 'its certificate is not accepted',
  address: 'its address is not known',
  timeout: 'no answer in time',
  'no-answer': 'does not answer',
};

export function stateWords(service: Pick<ServiceHealth, 'state' | 'reason' | 'status'>): string {
  if (service.state === 'up') return 'works';
  if (service.state === 'unchecked') return 'not checked from here';
  if (service.reason === 'status') return `answers with an error (${service.status ?? '?'})`;
  return REASONS[service.reason ?? ''] ?? 'does not answer';
}

export type Verdict = { tone: 'ok' | 'warn' | 'danger'; words: string };

export function verdictOf(services: readonly ServiceHealth[]): Verdict {
  const down = services.filter((s) => s.state === 'down').length;
  if (down > 0) return { tone: 'danger', words: `${down} of ${services.length} down` };
  const degraded = services.filter((s) => s.state === 'degraded').length;
  if (degraded > 0) return { tone: 'warn', words: 'needs a look' };
  return { tone: 'ok', words: 'all working' };
}

export const labelOf = (environment: EnvironmentHealth): string => (environment.env === null ? 'Shared by every environment' : environment.label);

const serviceUrl = (environment: EnvironmentHealth, key: string): string | null => environment.services.find((s) => s.key === key)?.url ?? null;

export interface LabLink {
  label: string;
  url: string;
}

const labOf = (environment: EnvironmentHealth | undefined): LabLink | null => {
  const url = environment && serviceUrl(environment, 'lab');
  return url ? { label: environment.label, url } : null;
};

export const labs = (platform: PlatformHealth | null): LabLink[] =>
  (platform?.environments ?? []).map(labOf).filter((lab): lab is LabLink => lab !== null);

export const homeOf = (platform: PlatformHealth | null): EnvironmentHealth | null => platform?.environments.find((e) => e.home) ?? null;

/** the lab of the environment a consent was started from; one of nowhere we run goes to the cockpit's own — the aggregator account is shared */
export function labFor(origin: string | null | undefined, platform: PlatformHealth | null): LabLink | null {
  const from = platform?.environments.find((e) => e.env !== null && origin && sameOrigin(serviceUrl(e, 'web'), origin));
  return labOf(from) ?? labOf(homeOf(platform) ?? undefined);
}

function sameOrigin(a: string | null, b: string): boolean {
  try {
    return a !== null && new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}
