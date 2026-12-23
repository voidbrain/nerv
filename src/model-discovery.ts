import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ModelError } from './model.ts';
import {
  claudeShaped,
  newInLine,
  type ListedEffort,
  type ListedModel,
  type ModelList,
  type ModelLists,
} from './runner-models.ts';
import { underTestRunner } from './slicer.ts';

/**
 * F-259-T03: which Claude models exist, from the Models API (GET /v1/models; it uses no tokens and sends no data). The
 * brain asks it, since only the brain uses the cloud key; the service asks the brain about once a day and keeps the
 * answer in the data home.
 */
const MODELS_URL = 'https://api.anthropic.com/v1/models';
const FILE = 'model-lists.json';
const DAY_MS = 86_400_000;
const MAX_PAGES = 20;
/** The answer crosses a process frame of 64 KB; retired models go first when there are ever more than this. */
const MAX_MODELS = 100;
const NAME_MAX = 60;
/** A notice names this many models, so it stays under the inbox's 4,000 characters. */
const NOTICE_MODELS = 8;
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

/** The provider's display name as one short line: it stands beside a command the owner pastes. */
const oneLine = (name: string): string =>
  [...name.replace(/[\p{C}\p{Zl}\p{Zp}\s]+/gu, ' ').trim()].slice(0, NAME_MAX).join('');

/** One model as the API describes it; undefined when it is not one. */
function parseModel(raw: unknown): ListedModel | undefined {
  if (!object(raw) || typeof raw.id !== 'string' || !claudeShaped(raw.id)) return undefined;
  const { lifecycle, line = null, retires_at: retiresAt = null, created_at: createdAt } = raw;
  if (lifecycle !== 'active' && lifecycle !== 'deprecated' && lifecycle !== 'retired') return undefined;
  if (!textOrNull(line) || !textOrNull(retiresAt) || typeof createdAt !== 'string') return undefined;
  return {
    id: raw.id,
    name: (typeof raw.display_name === 'string' && oneLine(raw.display_name)) || raw.id,
    line,
    lifecycle,
    retiresAt,
    createdAt,
    effort: effortOf(raw.capabilities),
    maxInputTokens: count(raw.max_input_tokens),
    maxTokens: count(raw.max_tokens),
  };
}

/**
 * Every Claude model the key may see, retired ones included; it throws, in fixed words, when the answer is not a whole
 * list. `url` is another address only in a test.
 */
export async function fetchClaudeModels(
  key: string,
  fetchFn: typeof fetch = fetch,
  url = MODELS_URL,
): Promise<ListedModel[]> {
  if (underTestRunner() && fetchFn === fetch && url === MODELS_URL)
    throw new Error('A test must inject the Models API: this asks the real one.');
  const signal = AbortSignal.timeout(30_000);
  const models: ListedModel[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const at = new URL(url);
    at.searchParams.set('limit', '100');
    for (const stage of ['active', 'deprecated', 'retired']) at.searchParams.append('lifecycle[]', stage);
    if (after) at.searchParams.set('after_id', after);
    const res = await fetchFn(at, {
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      signal,
      redirect: 'error',
    }).catch(() => {
      throw new ModelError('The Models API did not answer.');
    });
    if (!res.ok) throw new ModelError(`The Models API answered HTTP ${res.status}.`);
    const body = (await res.json().catch(() => null)) as {
      data?: unknown;
      has_more?: unknown;
      last_id?: unknown;
    } | null;
    if (!Array.isArray(body?.data)) throw new ModelError('The Models API gave an unknown answer.');
    models.push(...body.data.map(parseModel).filter((m): m is ListedModel => !!m));
    if (body.has_more !== true) {
      if (!models.length) throw new ModelError('The Models API gave an answer with no models.');
      const current = models.filter((m) => m.lifecycle !== 'retired');
      return models.length <= MAX_MODELS
        ? models
        : [...current, ...models.filter((m) => m.lifecycle === 'retired')].slice(0, MAX_MODELS);
    }
    if (typeof body.last_id !== 'string' || body.last_id === after) break;
    after = body.last_id;
  }
  throw new ModelError('The Models API pages do not end.');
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
    const claude = (JSON.parse(readFileSync(path, 'utf8')) as { claude?: Record<string, unknown> }).claude;
    const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
    const ok =
      typeof claude?.at === 'string' &&
      Array.isArray(claude.models) &&
      claude.models.every(isListed) &&
      strings(claude.seen);
    const lists = ok ? { claude: claude as unknown as ModelList } : {};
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
    ...models.slice(0, NOTICE_MODELS).map((m) => {
      const what = `- ${m.name} (${m.id}).`;
      if (!SHORT_LINES.includes(m.line!)) return what;
      return it
        ? `${what} Perché "${m.line}" significhi questo: nerv models short ${m.line} ${m.id}`
        : `${what} To make "${m.line}" mean it: nerv models short ${m.line} ${m.id}`;
    }),
    ...(models.length > NOTICE_MODELS
      ? [
          it
            ? `- e altri ${models.length - NOTICE_MODELS}: nerv models`
            : `- and ${models.length - NOTICE_MODELS} more: nerv models`,
        ]
      : []),
    it
      ? 'Per tenere quello di ora, dai lo stesso comando con il suo nome. nerv models elenca quelli ancora da decidere.'
      : 'To keep the present one, give the same command with its name. nerv models lists the ones not decided yet.',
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
  /** The brain's answer; null when there is no key. */
  list(): Promise<ListedModel[] | null>;
}

/** Asks again when the kept list is a day old. A failure throws and leaves the kept list as it was. */
export async function refreshClaudeModels(options: RefreshOptions): Promise<'no-key' | 'fresh' | 'saved'> {
  const { home, now } = options;
  const before = readModelLists(home).claude;
  if (before && Math.abs(now.getTime() - Date.parse(before.at)) < DAY_MS) return 'fresh';
  const models = await options.list();
  if (!models) return 'no-key';
  if (!models.every(isListed)) throw new Error('The brain gave an unknown model list.');
  const news = newInLine(before?.seen ?? [], models);
  const seen = [...new Set([...(before?.seen ?? []), ...models.map((m) => m.id)])];
  const temporary = join(home, `.tmp-${randomBytes(8).toString('hex')}-${FILE}`);
  try {
    writeFileSync(temporary, JSON.stringify({ claude: { at: now.toISOString(), models, seen } }) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
    renameSync(temporary, join(home, FILE));
  } finally {
    rmSync(temporary, { force: true });
  }
  // Told only once the list is kept: a disk that refuses it would repeat the notice every hour. One that is lost here is
  // still in `nerv models`, which lists the models not decided yet.
  if (news.length) await options.notice(newModelNotice(news, options.language));
  return 'saved';
}
