/**
 * F-165-T01: the public status of outside services NERV depends on, read from each provider's Statuspage JSON
 * (`/api/v2/status.json`): no credentials, a timeout, a 10-minute cache. A page that fails, times out or answers
 * something else reads "unknown", never an error, so an outage elsewhere cannot break the reader.
 * Google, Alibaba Cloud, Hugging Face and Telegram publish no Statuspage JSON and are not read.
 */
export const STATUS_PROVIDERS = [
  { id: 'github', name: 'GitHub', url: 'https://www.githubstatus.com/api/v2/status.json' },
  { id: 'anthropic', name: 'Anthropic', url: 'https://status.claude.com/api/v2/status.json' },
  { id: 'openai', name: 'OpenAI', url: 'https://status.openai.com/api/v2/status.json' },
  { id: 'tailscale', name: 'Tailscale', url: 'https://status.tailscale.com/api/v2/status.json' },
  { id: 'npm', name: 'npm', url: 'https://status.npmjs.org/api/v2/status.json' },
] as const;

const STATUS_CACHE_MS = 10 * 60_000;
const TIMEOUT_MS = 5_000;

export interface ServiceStatus {
  id: string;
  name: string;
  state: 'ok' | 'minor' | 'major' | 'unknown';
  /** The page's own summary ("All Systems Operational"), or null when unknown. */
  description: string | null;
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
  const unknown: ServiceStatus = { id: provider.id, name: provider.name, state: 'unknown', description: null, checked };
  try {
    const res = await fetchFn(provider.url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
    if (!res.ok) return unknown;
    const body = (await res.json()) as { status?: { indicator?: unknown; description?: unknown } };
    const state = typeof body.status?.indicator === 'string' ? STATES[body.status.indicator] : undefined;
    const description = body.status?.description;
    if (!state || typeof description !== 'string') return unknown;
    return { ...unknown, state, description: description.slice(0, 120) };
  } catch {
    return unknown; // unreachable, timed out or not JSON
  }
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
