/**
 * F-165-T01: the public status of outside services NERV depends on, read from each provider's Statuspage JSON
 * (`/api/v2/summary.json`): no credentials, a timeout, a 10-minute cache. A page that fails, times out or answers
 * something else reads "unknown", never an error, so an outage elsewhere cannot break the reader.
 * F-165-T02: the summary also names the newest open incident and its link, and each entry links its status page.
 * Google, Alibaba Cloud, Hugging Face and Telegram publish no Statuspage JSON and are not read (NO_STATUS_PAGE).
 */
export const STATUS_PROVIDERS = [
  {
    id: 'github',
    name: 'GitHub',
    url: 'https://www.githubstatus.com/api/v2/summary.json',
    page: 'https://www.githubstatus.com/',
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    url: 'https://status.claude.com/api/v2/summary.json',
    page: 'https://status.claude.com/',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    url: 'https://status.openai.com/api/v2/summary.json',
    page: 'https://status.openai.com/',
  },
  {
    id: 'tailscale',
    name: 'Tailscale',
    url: 'https://status.tailscale.com/api/v2/summary.json',
    page: 'https://status.tailscale.com/',
  },
  { id: 'npm', name: 'npm', url: 'https://status.npmjs.org/api/v2/summary.json', page: 'https://status.npmjs.org/' },
] as const;

/** F-165-T02: the services NERV depends on that publish no Statuspage JSON; the card and doctor name them as such. */
export const NO_STATUS_PAGE = ['Google', 'Alibaba Cloud', 'Hugging Face', 'Telegram'] as const;

const STATUS_CACHE_MS = 10 * 60_000;
const TIMEOUT_MS = 5_000;

export interface ServiceStatus {
  id: string;
  name: string;
  state: 'ok' | 'minor' | 'major' | 'unknown';
  /** The page's own summary ("All Systems Operational"), or null when unknown. */
  description: string | null;
  /** F-165-T02: the newest open incident on the page, its title and link; null when none or unknown. */
  incident: { title: string; url: string } | null;
  /** The provider's status page, for a person to open. */
  page: string;
  checked: string;
}

const STATES: Record<string, ServiceStatus['state']> = {
  none: 'ok',
  minor: 'minor',
  major: 'major',
  critical: 'major',
};

async function readOne(
  provider: (typeof STATUS_PROVIDERS)[number],
  fetchFn: typeof fetch,
  checked: string,
): Promise<ServiceStatus> {
  const unknown: ServiceStatus = {
    id: provider.id,
    name: provider.name,
    state: 'unknown',
    description: null,
    incident: null,
    page: provider.page,
    checked,
  };
  try {
    const res = await fetchFn(provider.url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
    if (!res.ok) return unknown;
    const body = (await res.json()) as {
      status?: { indicator?: unknown; description?: unknown };
      incidents?: unknown;
    };
    const state = typeof body.status?.indicator === 'string' ? STATES[body.status.indicator] : undefined;
    const description = body.status?.description;
    if (!state || typeof description !== 'string') return unknown;
    return {
      ...unknown,
      state,
      description: description.slice(0, 120),
      incident: incident(body.incidents, provider.page),
    };
  } catch {
    return unknown; // unreachable, timed out or not JSON
  }
}

/** The first open incident with a name; its shortlink only when it is an https link, else the status page. */
function incident(list: unknown, page: string): ServiceStatus['incident'] {
  const first = (Array.isArray(list) ? list : []).find(
    (i): i is { name: string; shortlink?: unknown; status?: unknown } =>
      !!i &&
      typeof i === 'object' &&
      typeof (i as { name?: unknown }).name === 'string' &&
      (i as { status?: unknown }).status !== 'resolved',
  );
  if (!first) return null;
  const link =
    typeof first.shortlink === 'string' && /^https:\/\/[^\s]+$/.test(first.shortlink) ? first.shortlink : page;
  return { title: first.name.slice(0, 160), url: link };
}

export function createStatusReader(options: { fetch?: typeof fetch; now?: () => number } = {}) {
  const fetchFn = options.fetch ?? fetch,
    now = options.now ?? Date.now;
  let cached: { at: number; value: Promise<ServiceStatus[]> } | undefined;
  return {
    read(): Promise<ServiceStatus[]> {
      const at = now();
      if (!cached || at - cached.at >= STATUS_CACHE_MS) {
        const checked = new Date(at).toISOString();
        cached = { at, value: Promise.all(STATUS_PROVIDERS.map((p) => readOne(p, fetchFn, checked))) };
      }
      return cached.value;
    },
  };
}
