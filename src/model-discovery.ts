import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readModelKey } from './config.ts';
import { newInLine, type ListedEffort, type ListedModel, type ModelLists } from './runner-models.ts';
import { underTestRunner } from './slicer.ts';

/**
 * F-259-T03: asks the Models API which Claude models exist (GET /v1/models, with the cloud key NERV holds; it uses
 * no tokens and sends no data), about once a day, and keeps the answer in the data home.
 */
const MODELS_URL = 'https://api.anthropic.com/v1/models';
const FILE = 'model-lists.json';
const DAY_MS = 86_400_000;
const MAX_PAGES = 20;
const EFFORTS: readonly ListedEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const SHORT_LINES = ['haiku', 'sonnet', 'opus'];

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const textOrNull = (v: unknown): v is string | null => v === null || (typeof v === 'string' && v.length <= 200);

function effortOf(capabilities: unknown): ListedEffort[] | null {
  const effort = object(capabilities) ? capabilities.effort : undefined;
  if (!object(effort)) return null;
  if (effort.supported !== true) return [];
  return EFFORTS.filter((level) => object(effort[level]) && effort[level].supported === true);
}

/** One model as the API describes it; undefined when it is not one. */
function parseModel(raw: unknown): ListedModel | undefined {
  if (!object(raw) || typeof raw.id !== 'string' || !/^[a-z0-9][\w.:-]{0,99}$/i.test(raw.id)) return undefined;
  const { lifecycle, line = null, retires_at: retiresAt = null, created_at: createdAt } = raw;
  if (lifecycle !== 'active' && lifecycle !== 'deprecated' && lifecycle !== 'retired') return undefined;
  if (!textOrNull(line) || !textOrNull(retiresAt) || typeof createdAt !== 'string') return undefined;
  return {
    id: raw.id,
    name: typeof raw.display_name === 'string' ? raw.display_name.slice(0, 200) : raw.id,
    line,
    lifecycle,
    retiresAt,
    createdAt,
    effort: effortOf(raw.capabilities),
    maxInputTokens: count(raw.max_input_tokens),
    maxTokens: count(raw.max_tokens),
  };
}

const realFetch: typeof fetch = (input, init) => {
  if (underTestRunner()) throw new Error('A test must inject the Models API: this asks the real one.');
  return fetch(input, init);
};

/** Every Claude model the key may see, retired ones included; it throws when the answer is not a whole list. */
export async function fetchClaudeModels(key: string, fetchFn: typeof fetch = realFetch): Promise<ListedModel[]> {
  const models: ListedModel[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(MODELS_URL);
    url.searchParams.set('limit', '100');
    for (const stage of ['active', 'deprecated', 'retired']) url.searchParams.append('lifecycle[]', stage);
    if (after) url.searchParams.set('after_id', after);
    const res = await fetchFn(url, {
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    });
    if (!res.ok) throw new Error(`The Models API answered HTTP ${res.status}.`);
    const body = (await res.json()) as { data?: unknown; has_more?: unknown; last_id?: unknown };
    if (!Array.isArray(body?.data)) throw new Error('The Models API gave an unknown answer.');
    models.push(...body.data.map(parseModel).filter((m): m is ListedModel => !!m));
    if (body.has_more !== true) {
      if (!models.length) throw new Error('The Models API gave an answer with no models.');
      return models;
    }
    if (typeof body.last_id !== 'string' || body.last_id === after) break;
    after = body.last_id;
  }
  throw new Error('The Models API pages do not end.');
}

const isListed = (m: unknown): m is ListedModel =>
  object(m) &&
  typeof m.id === 'string' &&
  typeof m.name === 'string' &&
  textOrNull(m.line) &&
  textOrNull(m.retiresAt) &&
  typeof m.createdAt === 'string' &&
  ['active', 'deprecated', 'retired'].includes(m.lifecycle as string) &&
  (m.effort === null || (Array.isArray(m.effort) && m.effort.every((e) => EFFORTS.includes(e as ListedEffort))));

let cached: { path: string; stamp: string; lists: ModelLists } | undefined;
/** The lists kept in the data home, read again when the file changes; none when it is missing or damaged. */
export function readModelLists(home: string): ModelLists {
  const path = join(home, FILE);
  try {
    const { mtimeMs, ino } = statSync(path);
    const stamp = `${mtimeMs}:${ino}`;
    if (cached?.path === path && cached.stamp === stamp) return cached.lists;
    const claude = (JSON.parse(readFileSync(path, 'utf8')) as { claude?: { at?: unknown; models?: unknown } }).claude;
    const ok = typeof claude?.at === 'string' && Array.isArray(claude.models) && claude.models.every(isListed);
    const lists: ModelLists = ok ? { claude: { at: claude.at as string, models: claude.models as ListedModel[] } } : {};
    cached = { path, stamp, lists };
    return lists;
  } catch {
    return {};
  }
}

function newModelNotice(models: readonly ListedModel[], language: 'it' | 'en'): string {
  const it = language === 'it';
  return [
    it
      ? 'Nuovo modello Claude. Non è cambiato nulla: ora è solo negli elenchi da cui scegliere.'
      : 'New Claude model. Nothing changed: it is only in the lists to pick from now.',
    ...models.map((m) => {
      const what = `- ${m.name} (${m.id}).`;
      if (!SHORT_LINES.includes(m.line!)) return what;
      return it
        ? `${what} Perché "${m.line}" significhi questo: nerv models short ${m.line} ${m.id}`
        : `${what} To make "${m.line}" mean it: nerv models short ${m.line} ${m.id}`;
    }),
    it
      ? 'Senza il suo prezzo in model-prices.json il cloud lo rifiuta.'
      : 'Without its price in model-prices.json the cloud route refuses it.',
  ].join('\n');
}

export interface RefreshOptions {
  home: string;
  now: Date;
  language: 'it' | 'en';
  notice(message: string): Promise<void>;
  fetch?: typeof fetch;
}

/** Asks again when the kept list is a day old. A failure throws and leaves the kept list as it was. */
export async function refreshClaudeModels(options: RefreshOptions): Promise<'no-key' | 'fresh' | 'saved'> {
  const { home, now } = options;
  const before = readModelLists(home).claude;
  if (before && Math.abs(now.getTime() - Date.parse(before.at)) < DAY_MS) return 'fresh';
  const key = readModelKey(home);
  if (!key) return 'no-key';
  const models = await fetchClaudeModels(key, options.fetch);
  // Told before it is kept: a notice that fails is tried again at the next read.
  const news = newInLine(before, models);
  if (news.length) await options.notice(newModelNotice(news, options.language));
  const temporary = join(home, `.tmp-${randomBytes(8).toString('hex')}-${FILE}`);
  try {
    writeFileSync(temporary, JSON.stringify({ claude: { at: now.toISOString(), models } }) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
    renameSync(temporary, join(home, FILE));
  } finally {
    rmSync(temporary, { force: true });
  }
  return 'saved';
}
