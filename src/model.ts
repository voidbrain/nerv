import { isIP } from 'node:net';
import { DEFAULT_OPUS, type CloudModel } from './cloud-models.ts';
import { claudeModels, claudeShaped, effortRefusal, listedModel } from './runner-models.ts';
import type { UsageObservation } from './model-usage.ts';
import { misatoModel, parseSubscription, type SubscriptionModels } from './subscription-config.ts';
import { CLOUD_CATEGORIES, type CloudCategories, type CloudCategory } from './cloud-privacy.ts';
import {
  completeAnthropicCompatible,
  completeOllamaNative,
  completeOpenAICompatible,
  validateEngineInstances,
  type EngineInstance,
} from './engine-provider.ts';
/**
 * Model routes (F-003). S² is a local OpenAI-compatible endpoint on this machine (Ollama, LM Studio).
 * Umbilical is the Claude cloud route, off until the owner enables it. There is no automatic fallback
 * between routes: local-only text never leaves the machine, and a failed route reports failure.
 */
export type Privacy = 'local-only' | 'owner-bases' | 'any';
export type RouteName = 'local' | 'cloud';
/** F-154-T05: the parameters a local Ollama route carries; unset means the engine default. */
export interface LocalParams {
  /** Thinking on or off (Ollama `think`). */
  think?: boolean;
  /** Reply cap (Ollama `num_predict`): whether a long answer is cut off. */
  numPredict?: number;
  /** Context size (Ollama `num_ctx`): bounds memory use and what fits in a prompt. */
  numCtx?: number;
  /** Sampling temperature, where the model honours it. */
  temperature?: number;
}
export interface LocalRoute extends LocalParams {
  baseUrl: string;
  model: string;
  /** F-144: how long Ollama keeps a role model loaded after its last use (default {@link DEFAULT_KEEP_ALIVE}). */
  keepAlive?: string;
  /** F-144-T04: keep the model loaded until Ollama stops (keep_alive -1); off unless set. */
  alwaysLoaded?: true;
}
/** F-144: Ollama unloads a model 5 minutes after its last use; NERV asks for 30 unless the owner sets another value. */
export const DEFAULT_KEEP_ALIVE = '30m';
/** A keep-alive duration NERV passes to Ollama: whole seconds, minutes or hours, from 1 minute to 24 hours. */
export function validKeepAlive(value: unknown): value is string {
  const m = typeof value === 'string' ? /^([1-9]\d{0,4})(s|m|h)$/.exec(value) : null;
  if (!m) return false;
  const seconds = Number(m[1]) * { s: 1, m: 60, h: 3600 }[m[2] as 's' | 'm' | 'h'];
  return seconds >= 60 && seconds <= 24 * 3600;
}
/** F-144: the keep_alive Ollama gets with each local call: -1 (never unload) when always loaded, else the duration. */
export function keepAliveOf(local: LocalRoute): string | -1 {
  return local.alwaysLoaded ? -1 : (local.keepAlive ?? DEFAULT_KEEP_ALIVE);
}
/** F-154-T05: the effort level a cloud Claude model trades answer depth for cost and latency. Current Claude models
    no longer accept temperature or top_p, so a cloud route carries only effort. */
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export const EFFORT_LEVELS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
export interface CloudRoute {
  provider: 'anthropic';
  model: string;
  enabled: boolean;
  /** F-156: the monthly limit in euros; without one every cloud call is refused. */
  monthlyLimitEur?: number;
  /** F-156: the owner's rate to turn USD price snapshots into euros. */
  eurPerUsd?: number;
  /** F-156-T02: the owner's allow or deny per data category; unset means deny, except the owner's question. */
  categories?: CloudCategories;
  /** F-154-T05: the effort level for this route's model; a role's own effort wins over it. */
  effort?: Effort;
}
export { CLOUD_MODELS, type CloudModel } from './cloud-models.ts';
/** F-154-T05: the evidence-based default effort per cloud model (Haiku 5.5 and Opus 5.5 medium, Sonnet 5.5 high).
    F-259-T01: Opus 5.6 medium, its documented API default. */
export const DEFAULT_EFFORT: Record<CloudModel, Effort> = {
  'claude-haiku-5-5': 'medium',
  'claude-sonnet-5-5': 'high',
  'claude-opus-5-5': 'medium',
  'claude-opus-5-6': 'medium',
};
/** The effort a cloud call uses: the owner's choice, else the model's default; null when the model takes none (F-259-T03). */
export function effortFor(model: string, configured?: Effort): Effort | null {
  if (!configured && listedModel('claude', model)?.effort?.length === 0) return null;
  return configured ?? DEFAULT_EFFORT[model as CloudModel] ?? 'medium';
}
export interface RemoteInferenceEndpoint {
  baseId: string;
  model: string;
}
export interface RemoteInferenceServe {
  enabled: boolean;
  bases: string[];
  models: string[];
}
export interface RemoteInferenceConfig {
  endpoints?: Record<string, RemoteInferenceEndpoint>;
  allowBases?: string[];
  serve?: RemoteInferenceServe;
}
/** Which route and model each role uses. Casper is local only: it sees the action's arguments, which may be private. */
export interface Roles {
  misato?: {
    route: RouteName | 'subscription';
    model?: string;
    privacy?: Privacy;
    effort?: Effort;
    /** F-155-T03: the optional cloud fallback on a measurable local failure (absent means off). Misato only. */
    fallback?: boolean;
  } & LocalParams;
  casper?: { model?: string };
  /** F-025 consultants: advice for Misato before it plans; off unless set. F-154: its own route (local by default)
      and model; on cloud it sends only what its rule allows (F-154-T02). */
  consultant?: { route?: RouteName; model: string; effort?: Effort } & LocalParams;
}
export interface ModelConcurrency {
  default?: number;
  perModel?: Record<string, number>;
}
export type ModelCategory = 'general' | 'coding' | 'vision' | 'embedding';
export const MODEL_CATEGORIES = ['general', 'coding', 'vision', 'embedding'] as const;
export interface Models extends SubscriptionModels {
  local?: LocalRoute;
  cloud?: CloudRoute;
  roles?: Roles;
  engines?: EngineInstance[];
  remote?: RemoteInferenceConfig;
  concurrency?: ModelConcurrency;
  /** F-161: owner category overrides by model name (general, coding, vision, embedding). */
  categories?: Record<string, ModelCategory>;
  /** F-259-T03: what the owner made a short name mean; an unset one means the model named in the code. */
  short?: ShortNames;
  /** F-259-T03: the newest model of the line when the owner last decided its short name: a newer one is not decided yet. */
  shortDecided?: ShortNames;
}
export type ShortNames = Partial<Record<'haiku' | 'sonnet' | 'opus', string>>;
export interface Ask {
  prompt: string;
  system?: string;
  /** F-154-T02: the length of the stable prefix of `system` (instructions, tool index, rules) that a cloud call caches;
      the volatile part (clock, language, topic check) follows it. Unset means the whole system is the stable prefix. */
  systemCacheChars?: number;
  privacy: Privacy;
  route?: RouteName;
  category?: CloudCategory;
  /** B-136: JSON schema sent as `response_format` on OpenAI-compatible routes; replies are always parsed strictly. */
  schema?: { name: string; schema: Record<string, unknown> };
  /** F-216-T13: false asks a local model to answer without thinking first, which takes it several times as long. */
  think?: false;
  /** F-142-T02: one picture as base64; only Ollama's own API on this computer takes it (src/picture-guard.ts). */
  picture?: string;
}
export interface Reply {
  text: string;
  route: RouteName;
  model: string;
  stop: string;
  truncated: boolean;
}
export const MAX_REPLY_BYTES = 16384;
export const WORKER_MAX_INFER_PROMPT_BYTES = 32768;
/** Room for a role's own system message: Misato's is about 18 KB (F-006-T27). These bound raw content: unescaped, prompt +
    system fit a 64 KiB frame, but heavy JSON escaping can exceed it, and WorkerLink then refuses that one request. */
export const WORKER_MAX_INFER_SYSTEM_BYTES = 24576;
export const WORKER_MAX_INFER_REPLY_BYTES = MAX_REPLY_BYTES;
/** Coordinator wait for a brain model call; the route itself gives up 5 s earlier so the brain can answer. */
export const MODEL_TIMEOUT_MS = 120000;
/** F-216-T13: the same for a caller that can stop: its question may wait for its turn behind others. */
export const MODEL_TURN_MS = 15 * 60_000;
const loopback = new Set(['127.0.0.1', 'localhost', '[::1]']);
const BASE_ID = /^[A-Z0-9][A-Z0-9-]{1,15}$/;
const ENDPOINT_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/i;
const PRIVACY_CLASSES: readonly Privacy[] = ['local-only', 'owner-bases', 'any'];
export class ModelError extends Error {
  /** F-138-T02: the provider refused the credential (HTTP 401), as opposed to any other failure. */
  readonly credentialRefused: boolean;
  constructor(message: string, credentialRefused = false) {
    super(message);
    this.credentialRefused = credentialRefused;
  }
}
/** F-142-T02: a picture was about to leave this computer, or to reach a route that cannot read one; nothing was sent. */
export class PictureRefusedError extends ModelError {}

function extractHost(address: string): string {
  const trimmed = address.trim();
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    if (end > 1) return trimmed.slice(1, end);
  }
  const firstColon = trimmed.indexOf(':');
  if (firstColon > 0 && trimmed.indexOf(':', firstColon + 1) === -1) {
    return trimmed.slice(0, firstColon);
  }
  return trimmed;
}

function parseIpv6Hextets(host: string): number[] | null {
  const bare = host.split('%')[0] ?? host;
  const halves = bare.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const parts = [...left, ...Array<string>(Math.max(0, missing)).fill('0'), ...right];
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^[0-9a-f]{1,4}$/i.test(p)) return null;
    nums.push(parseInt(p, 16));
  }
  return nums.length === 8 ? nums : null;
}

/** True only for Tailscale CGNAT IPv4 (100.64.0.0/10) or Tailscale ULA IPv6 (fd7a:115c:a1e0::/48). */
export function isTailscaleAddress(address: string): boolean {
  const host = extractHost(address);
  const ipVersion = isIP(host);
  if (ipVersion === 4) {
    const octets = host.split('.').map(Number);
    return octets[0] === 100 && octets[1]! >= 64 && octets[1]! <= 127;
  }
  if (ipVersion === 6) {
    const hextets = parseIpv6Hextets(host);
    return hextets !== null && hextets[0] === 0xfd7a && hextets[1] === 0x115c && hextets[2] === 0xa1e0;
  }
  return false;
}

function validateBaseIdList(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length > 32)
    throw new Error(`Invalid ${label}: expected up to 32 enrolled base IDs.`);
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !BASE_ID.test(item))
      throw new Error(`Invalid ${label}: "${String(item)}" is not a valid base ID.`);
    if (!out.includes(item)) out.push(item);
  }
  return out;
}

function validateRemoteInference(value: unknown): RemoteInferenceConfig {
  const r = value as Record<string, unknown>;
  if (
    !r ||
    typeof r !== 'object' ||
    Array.isArray(r) ||
    Object.keys(r).length === 0 ||
    Object.keys(r).some((k) => !['endpoints', 'allowBases', 'serve'].includes(k))
  )
    throw new Error('Invalid models.remote: configure endpoints, allowBases and/or serve.');
  const out: RemoteInferenceConfig = {};
  if (r.endpoints !== undefined) {
    const e = r.endpoints as Record<string, unknown>;
    if (!e || typeof e !== 'object' || Array.isArray(e) || Object.keys(e).length > 20)
      throw new Error('Invalid models.remote.endpoints: map of endpoint name to { baseId, model }.');
    const endpoints: Record<string, RemoteInferenceEndpoint> = {};
    for (const [name, raw] of Object.entries(e)) {
      if (!ENDPOINT_NAME.test(name))
        throw new Error(`Invalid models.remote.endpoints.${name}: use letters, digits and dashes.`);
      const ep = raw as Record<string, unknown>;
      if (
        !ep ||
        typeof ep !== 'object' ||
        Array.isArray(ep) ||
        Object.keys(ep).some((k) => !['baseId', 'model'].includes(k)) ||
        typeof ep.baseId !== 'string' ||
        !BASE_ID.test(ep.baseId) ||
        typeof ep.model !== 'string' ||
        !ep.model ||
        ep.model.length > 200
      )
        throw new Error(
          `Invalid models.remote.endpoints.${name}: baseId (enrolled base ID, never a URL) and model are required.`,
        );
      endpoints[name] = { baseId: ep.baseId, model: ep.model };
    }
    out.endpoints = endpoints;
  }
  if (r.allowBases !== undefined) {
    out.allowBases = validateBaseIdList(r.allowBases, 'models.remote.allowBases');
  }
  if (r.serve !== undefined) {
    const s = r.serve as Record<string, unknown>;
    if (
      !s ||
      typeof s !== 'object' ||
      Array.isArray(s) ||
      Object.keys(s).some((k) => !['enabled', 'bases', 'models'].includes(k)) ||
      typeof s.enabled !== 'boolean'
    )
      throw new Error('Invalid models.remote.serve: enabled boolean is required.');
    const bases = s.bases !== undefined ? validateBaseIdList(s.bases, 'models.remote.serve.bases') : [];
    const models: string[] = [];
    if (s.models !== undefined) {
      if (!Array.isArray(s.models) || s.models.length > 32)
        throw new Error('Invalid models.remote.serve.models: expected up to 32 model names.');
      for (const m of s.models) {
        if (typeof m !== 'string' || !m || m.length > 200)
          throw new Error('Invalid models.remote.serve.models: non-empty model name up to 200 chars.');
        if (!models.includes(m)) models.push(m);
      }
    }
    out.serve = { enabled: s.enabled, bases, models };
  }
  return out;
}
/** F-154-T05: validates and extracts the parameters one role carries, only those its route's engine accepts.
    A cloud Claude model takes effort alone (current Claude models no longer accept temperature or top_p); a local
    Ollama model takes thinking, reply cap, context size and temperature, unset meaning the engine default. */
function roleParams(role: string, m: Record<string, unknown>, route: RouteName): { effort?: Effort } & LocalParams {
  const label = `Invalid models.roles.${role}`;
  if (m.topP !== undefined || m.top_p !== undefined)
    throw new Error(`${label}: top_p is not a parameter NERV sets; current Claude models no longer accept it.`);
  if (route === 'cloud') {
    for (const k of ['think', 'numPredict', 'numCtx', 'temperature'] as const)
      if (m[k] !== undefined)
        throw new Error(
          `${label}: a cloud route carries only effort; current Claude models do not accept temperature, top_p or Ollama parameters (${k}).`,
        );
    if (m.effort !== undefined && !EFFORT_LEVELS.includes(m.effort as Effort))
      throw new Error(`${label}: effort is one of ${EFFORT_LEVELS.join(', ')}.`);
    return m.effort !== undefined ? { effort: m.effort as Effort } : {};
  }
  if (m.effort !== undefined)
    throw new Error(
      `${label}: effort is a cloud parameter; a local route takes think, numPredict, numCtx, temperature.`,
    );
  const out: LocalParams = {};
  if (m.think !== undefined) {
    if (typeof m.think !== 'boolean') throw new Error(`${label}: think is true or false.`);
    out.think = m.think;
  }
  const whole = (v: unknown, min: number, max: number) =>
    typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
  if (m.numPredict !== undefined) {
    if (!whole(m.numPredict, 1, 16384))
      throw new Error(`${label}: numPredict (the reply cap) is an integer from 1 to 16384.`);
    out.numPredict = m.numPredict as number;
  }
  if (m.numCtx !== undefined) {
    if (!whole(m.numCtx, 512, 131072))
      throw new Error(`${label}: numCtx (the context size) is an integer from 512 to 131072.`);
    out.numCtx = m.numCtx as number;
  }
  if (m.temperature !== undefined) {
    if (typeof m.temperature !== 'number' || !Number.isFinite(m.temperature) || m.temperature < 0 || m.temperature > 2)
      throw new Error(`${label}: temperature is a number from 0 to 2.`);
    out.temperature = m.temperature;
  }
  return out;
}
/** The parameters a role or route carries, as plain words for the reports (unset parameters stay out). */
export function paramsText(p: { effort?: Effort } & LocalParams): string {
  return [
    ...(p.effort !== undefined ? [`effort ${p.effort}`] : []),
    ...(p.think !== undefined ? [`thinking ${p.think ? 'on' : 'off'}`] : []),
    ...(p.numPredict !== undefined ? [`reply cap ${p.numPredict}`] : []),
    ...(p.numCtx !== undefined ? [`context ${p.numCtx}`] : []),
    ...(p.temperature !== undefined ? [`temperature ${p.temperature}`] : []),
  ].join(', ');
}
const MODEL_PARTS = 'local cloud subscription roles engines remote concurrency categories short shortDecided'.split(
  ' ',
);
/**
 * Checks the models settings. `saved` (F-259-T03) is for settings read back from config.json: a cloud role's Claude
 * model that is no longer listed still reads, so a lost or changed list never stops NERV; a new choice is checked
 * against the list by planModels.
 */
export function validateModels(value: unknown, saved = false): Models {
  if (value === undefined) return {};
  const v = value as Record<string, unknown>;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => !MODEL_PARTS.includes(k)))
    throw new Error(`Invalid models: use ${MODEL_PARTS.join(', ')}.`);
  const out: Models = {};
  if (v.local !== undefined) {
    const l = v.local as Record<string, unknown>;
    if (
      !l ||
      typeof l !== 'object' ||
      Object.keys(l).some((k) => !['baseUrl', 'model', 'keepAlive', 'alwaysLoaded'].includes(k)) ||
      typeof l.baseUrl !== 'string' ||
      typeof l.model !== 'string' ||
      !l.model ||
      l.model.length > 200
    )
      throw new Error('Invalid models.local: baseUrl and model are required.');
    let url: URL;
    try {
      url = new URL(l.baseUrl);
    } catch {
      throw new Error('Invalid models.local.baseUrl.');
    }
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      !loopback.has(url.hostname) ||
      url.username ||
      url.password
    ) {
      if (isTailscaleAddress(url.hostname)) {
        throw new Error(
          'models.local.baseUrl must be a loopback address on this machine; use models.remote with an enrolled baseId for Tailscale bases.',
        );
      }
      throw new Error('models.local.baseUrl must be a loopback address on this machine.');
    }
    if ('alwaysLoaded' in l && typeof l.alwaysLoaded !== 'boolean')
      throw new Error('Invalid models.local.alwaysLoaded: true or false.');
    if ('keepAlive' in l && !validKeepAlive(l.keepAlive))
      throw new Error('Invalid models.local.keepAlive: a duration such as 30m or 2h, from 1 minute to 24 hours.');
    out.local = {
      baseUrl: url.href.replace(/\/$/, ''),
      model: l.model,
      ...(typeof l.keepAlive === 'string' ? { keepAlive: l.keepAlive } : {}),
      ...(l.alwaysLoaded === true ? { alwaysLoaded: true as const } : {}),
    };
  }
  if (v.cloud !== undefined) {
    const c = v.cloud as Record<string, unknown>;
    if (
      !c ||
      typeof c !== 'object' ||
      Object.keys(c).some(
        (k) => !['provider', 'model', 'enabled', 'monthlyLimitEur', 'eurPerUsd', 'categories', 'effort'].includes(k),
      ) ||
      c.provider !== 'anthropic' ||
      typeof c.enabled !== 'boolean' ||
      (c.model !== undefined && (typeof c.model !== 'string' || !c.model || c.model.length > 200))
    )
      throw new Error('Invalid models.cloud: provider "anthropic" and enabled are required.');
    const amount = (x: unknown, max: number) => typeof x === 'number' && Number.isFinite(x) && x > 0 && x <= max;
    if (c.monthlyLimitEur !== undefined && !amount(c.monthlyLimitEur, 100000))
      throw new Error('Invalid models.cloud.monthlyLimitEur: euros, more than 0 and at most 100000.');
    if (c.eurPerUsd !== undefined && !amount(c.eurPerUsd, 100))
      throw new Error('Invalid models.cloud.eurPerUsd: euros per US dollar, more than 0 and at most 100.');
    if (c.effort !== undefined && !EFFORT_LEVELS.includes(c.effort as Effort))
      throw new Error(`Invalid models.cloud.effort: one of ${EFFORT_LEVELS.join(', ')}.`);
    out.cloud = {
      provider: 'anthropic',
      model: (c.model as string | undefined) ?? DEFAULT_OPUS,
      enabled: c.enabled,
      ...(c.monthlyLimitEur !== undefined ? { monthlyLimitEur: c.monthlyLimitEur as number } : {}),
      ...(c.eurPerUsd !== undefined ? { eurPerUsd: c.eurPerUsd as number } : {}),
      ...(c.effort !== undefined ? { effort: c.effort as Effort } : {}),
    };
    if (c.categories !== undefined) {
      const k = c.categories as Record<string, unknown>;
      if (
        !k ||
        typeof k !== 'object' ||
        Array.isArray(k) ||
        Object.entries(k).some(
          ([name, v]) => !(CLOUD_CATEGORIES as readonly string[]).includes(name) || (v !== 'allow' && v !== 'deny'),
        )
      )
        throw new Error(`Invalid models.cloud.categories: allow or deny for ${CLOUD_CATEGORIES.join(', ')}.`);
      out.cloud.categories = { ...(k as CloudCategories) };
    }
  }
  if (v.subscription !== undefined) out.subscription = parseSubscription(v.subscription, claudeShaped);
  if (v.roles !== undefined) {
    const r = v.roles as Record<string, unknown>;
    const model = (x: unknown) => x === undefined || (typeof x === 'string' && x.length > 0 && x.length <= 200);
    if (
      !r ||
      typeof r !== 'object' ||
      Array.isArray(r) ||
      Object.keys(r).some((k) => !['misato', 'casper', 'consultant'].includes(k))
    )
      throw new Error('Invalid models.roles: use misato, casper and/or consultant.');
    const roles: Roles = {};
    // F-154: a cloud role picks a Claude model by name; a local role keeps any local name.
    const cloudModel = (role: string, m: Record<string, unknown>) => {
      if (
        (m.route === 'cloud' || m.route === 'subscription') &&
        m.model !== undefined &&
        !claudeModels().includes(m.model as string) &&
        !(saved && claudeShaped(m.model as string))
      )
        throw new Error(
          `Invalid models.roles.${role}: a cloud model is one of ${claudeModels().join(', ')}; got "${String(m.model)}".`,
        );
    };
    const ROLE_PARAM_KEYS = ['effort', 'think', 'numPredict', 'numCtx', 'temperature', 'topP', 'top_p'];
    if (r.misato !== undefined) {
      const m = r.misato as Record<string, unknown>;
      if (
        !m ||
        typeof m !== 'object' ||
        Object.keys(m).some((k) => !['route', 'model', 'privacy', 'fallback', ...ROLE_PARAM_KEYS].includes(k)) ||
        !['local', 'cloud', 'subscription'].includes(m.route as string) ||
        !model(m.model) ||
        (m.privacy !== undefined && !PRIVACY_CLASSES.includes(m.privacy as Privacy)) ||
        (m.fallback !== undefined && typeof m.fallback !== 'boolean')
      )
        throw new Error(
          'Invalid models.roles.misato: route local, cloud or subscription, optional model, privacy and fallback (a boolean).',
        );
      cloudModel('misato', m);
      roles.misato = {
        route: m.route as RouteName | 'subscription',
        ...(m.model ? { model: m.model as string } : {}),
        ...(m.privacy ? { privacy: m.privacy as Privacy } : {}),
        ...(m.fallback !== undefined ? { fallback: m.fallback as boolean } : {}),
        ...roleParams('misato', m, m.route === 'local' ? 'local' : 'cloud'),
      };
    }
    if (r.casper !== undefined) {
      const c = r.casper as Record<string, unknown>;
      if (!c || typeof c !== 'object' || Object.keys(c).some((k) => k !== 'model') || !model(c.model))
        throw new Error(
          'Invalid models.roles.casper: Casper stays on the local route always, because it sees the action arguments, which may be private; only a local model is allowed.',
        );
      roles.casper = { ...(c.model ? { model: c.model as string } : {}) };
    }
    if (r.consultant !== undefined) {
      const c = r.consultant as Record<string, unknown>;
      if (
        !c ||
        typeof c !== 'object' ||
        Object.keys(c).some((k) => !['route', 'model', ...ROLE_PARAM_KEYS].includes(k)) ||
        (c.route !== undefined && !['local', 'cloud'].includes(c.route as string)) ||
        typeof c.model !== 'string' ||
        !c.model ||
        c.model.length > 200
      )
        throw new Error('Invalid models.roles.consultant: a model, and a route local or cloud (local by default).');
      cloudModel('consultant', c);
      const route = (c.route as RouteName | undefined) ?? 'local';
      roles.consultant = { route, model: c.model, ...roleParams('consultant', c, route) };
    }
    out.roles = roles;
  }
  for (const key of ['short', 'shortDecided'] as const) {
    if (v[key] === undefined) continue;
    const s = v[key] as Record<string, unknown>;
    if (
      !s ||
      typeof s !== 'object' ||
      Array.isArray(s) ||
      Object.entries(s).some(
        ([k, m]) => !['haiku', 'sonnet', 'opus'].includes(k) || typeof m !== 'string' || !claudeShaped(m),
      )
    )
      throw new Error(`Invalid models.${key}: haiku, sonnet and opus, each a Claude model by its full name.`);
    out[key] = { ...s } as ShortNames;
  }
  if (v.engines !== undefined) out.engines = validateEngineInstances(v.engines);
  if (v.remote !== undefined) out.remote = validateRemoteInference(v.remote);
  if (v.concurrency !== undefined) {
    const c = v.concurrency as Record<string, unknown>;
    const validLimit = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 64;
    if (
      !c ||
      typeof c !== 'object' ||
      Array.isArray(c) ||
      Object.keys(c).some((k) => !['default', 'perModel'].includes(k)) ||
      (c.default !== undefined && !validLimit(c.default))
    )
      throw new Error('Invalid models.concurrency: default and perModel limits must be integers 1..64.');
    const concurrency: ModelConcurrency = {};
    if (c.default !== undefined) concurrency.default = c.default;
    if (c.perModel !== undefined) {
      const pm = c.perModel as Record<string, unknown>;
      if (!pm || typeof pm !== 'object' || Array.isArray(pm))
        throw new Error('Invalid models.concurrency.perModel: expected an object mapping model name to integer 1..64.');
      const validated: Record<string, number> = {};
      for (const [modelName, limit] of Object.entries(pm)) {
        if (!modelName || modelName.length > 200 || !validLimit(limit))
          throw new Error('Invalid models.concurrency.perModel: model names <= 200 chars, limits integers 1..64.');
        validated[modelName] = limit;
      }
      concurrency.perModel = validated;
    }
    out.concurrency = concurrency;
  }
  if (v.categories !== undefined) {
    const raw = v.categories as Record<string, unknown>;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new Error(
        `Invalid models.categories: expected an object mapping model name to ${MODEL_CATEGORIES.join(', ')}.`,
      );
    const categories: Record<string, ModelCategory> = {};
    for (const [modelName, cat] of Object.entries(raw)) {
      if (
        !modelName ||
        modelName.length > 200 ||
        typeof cat !== 'string' ||
        !MODEL_CATEGORIES.includes(cat as ModelCategory)
      )
        throw new Error(
          `Invalid models.categories: model names <= 200 chars and category one of ${MODEL_CATEGORIES.join(', ')}.`,
        );
      categories[modelName] = cat as ModelCategory;
    }
    out.categories = categories;
  }
  return out;
}
export const PI_CAPABILITY_PREFIXES = ['peripheral.', 'voice.', 'sensor.', 'gpio.', 'audio.', 'camera.'] as const;

/** True when a tool is a peripheral, voice, or sensor capability offered by a capability worker (such as a Pi). */
export function isPiCapability(tool: string): boolean {
  return PI_CAPABILITY_PREFIXES.some((prefix) => tool.startsWith(prefix));
}

export type InferenceTarget =
  | { kind: 'local'; baseUrl: string; model: string }
  | { kind: 'cloud'; model: string }
  | { kind: 'remote'; endpoint: string; baseId: string; model: string };
export type WorkerTarget = { kind: 'local'; baseId: string } | { kind: 'remote'; baseId: string; tool?: string };
export interface EnrolledBaseCandidate {
  baseId: string;
  status: string;
  address: string;
  online: boolean;
  offers?: readonly string[];
}
export interface OrchestrationRequest {
  privacy: Privacy;
  route?: RouteName;
  endpoint?: string;
  workerBaseId?: string;
  tool?: string;
  trust?: 'trusted' | 'tainted';
  effect?: 'read' | 'write' | 'external' | 'system';
  waitBudgetMs?: number;
  maxAttempts?: number;
  maxOutputTokens?: number;
  maxTotalTokens?: number;
  delegationDepth?: number;
  maxDelegations?: number;
}
export interface OrchestrationContext {
  selfBaseId: string;
  models: Models;
  hasCloudKey: boolean;
  bases: readonly EnrolledBaseCandidate[];
  localTools?: readonly string[];
  policy?: {
    localOnly?: readonly string[];
    deny?: readonly string[];
  };
}
export interface OrchestrationSelection {
  inference: InferenceTarget;
  worker: WorkerTarget;
}

function validateOrchestrationBudgets(
  req: Pick<
    OrchestrationRequest,
    'waitBudgetMs' | 'maxAttempts' | 'maxOutputTokens' | 'maxTotalTokens' | 'delegationDepth' | 'maxDelegations'
  >,
): void {
  if (req.waitBudgetMs !== undefined) {
    if (
      typeof req.waitBudgetMs !== 'number' ||
      !Number.isSafeInteger(req.waitBudgetMs) ||
      req.waitBudgetMs < 0 ||
      req.waitBudgetMs > MODEL_TIMEOUT_MS
    ) {
      throw new ModelError(`Orchestration waitBudgetMs must be an integer between 0 and ${MODEL_TIMEOUT_MS}.`);
    }
  }
  if (req.maxAttempts !== undefined) {
    if (
      typeof req.maxAttempts !== 'number' ||
      !Number.isSafeInteger(req.maxAttempts) ||
      req.maxAttempts < 1 ||
      req.maxAttempts > 3
    ) {
      throw new ModelError('Orchestration maxAttempts must be an integer between 1 and 3.');
    }
  }
  if (req.maxOutputTokens !== undefined) {
    if (
      typeof req.maxOutputTokens !== 'number' ||
      !Number.isSafeInteger(req.maxOutputTokens) ||
      req.maxOutputTokens < 1 ||
      req.maxOutputTokens > 16384
    ) {
      throw new ModelError('Orchestration maxOutputTokens must be an integer between 1 and 16384.');
    }
  }
  if (req.maxTotalTokens !== undefined) {
    if (
      typeof req.maxTotalTokens !== 'number' ||
      !Number.isSafeInteger(req.maxTotalTokens) ||
      req.maxTotalTokens < 1 ||
      req.maxTotalTokens > 65536
    ) {
      throw new ModelError('Orchestration maxTotalTokens must be an integer between 1 and 65536.');
    }
    if (req.maxOutputTokens !== undefined && req.maxOutputTokens > req.maxTotalTokens) {
      throw new ModelError('Orchestration maxOutputTokens cannot exceed maxTotalTokens.');
    }
  }
  if (req.maxDelegations !== undefined) {
    if (
      typeof req.maxDelegations !== 'number' ||
      !Number.isSafeInteger(req.maxDelegations) ||
      req.maxDelegations < 0 ||
      req.maxDelegations > 4
    ) {
      throw new ModelError('Orchestration maxDelegations must be an integer between 0 and 4.');
    }
  }
  if (req.delegationDepth !== undefined) {
    const limit = req.maxDelegations ?? 1;
    if (
      typeof req.delegationDepth !== 'number' ||
      !Number.isSafeInteger(req.delegationDepth) ||
      req.delegationDepth < 0
    ) {
      throw new ModelError('Orchestration delegationDepth must be a non-negative integer.');
    }
    if (req.delegationDepth > limit) {
      throw new ModelError(`Orchestration delegation depth ${req.delegationDepth} exceeds limit ${limit}.`);
    }
  }
}

/**
 * Picks the inference endpoint without side effects (F-006-T02, F-006-T08).
 * Never substitutes one route/endpoint for another when the selected target is unavailable or disallowed.
 */
export function selectInferenceTarget(
  req: Pick<
    OrchestrationRequest,
    | 'privacy'
    | 'route'
    | 'endpoint'
    | 'tool'
    | 'trust'
    | 'effect'
    | 'waitBudgetMs'
    | 'maxAttempts'
    | 'maxOutputTokens'
    | 'maxTotalTokens'
  >,
  ctx: Pick<OrchestrationContext, 'models' | 'hasCloudKey' | 'bases' | 'policy'>,
): InferenceTarget {
  validateOrchestrationBudgets(req);
  if (req.tool && ctx.policy?.deny?.includes(req.tool)) {
    throw new ModelError(`Policy denies tool "${req.tool}".`);
  }
  if (req.endpoint !== undefined) {
    if (req.route !== undefined) throw new ModelError('Specify either route or remote endpoint, not both.');
    if (req.privacy === 'local-only') {
      throw new ModelError('Local-only input never goes to a remote inference endpoint.');
    }
    if (req.trust === 'tainted') {
      throw new ModelError('Tainted input never leaves this machine for a remote inference endpoint.');
    }
    if (
      ctx.policy?.localOnly?.some(
        (entry) =>
          entry === '*' ||
          (req.tool !== undefined && entry === req.tool) ||
          (req.effect !== undefined && entry === req.effect),
      )
    ) {
      throw new ModelError('Policy localOnly forbids leaving this machine for a remote inference endpoint.');
    }
    const ep = ctx.models.remote?.endpoints?.[req.endpoint];
    if (!ep) throw new ModelError(`Remote inference endpoint "${req.endpoint}" is not configured.`);
    if (!ctx.models.remote?.allowBases?.includes(ep.baseId)) {
      throw new ModelError(`Base ${ep.baseId} is not granted for remote inference in models.remote.allowBases.`);
    }
    const base = ctx.bases.find((b) => b.baseId === ep.baseId && b.status === 'enrolled');
    if (!base) throw new ModelError(`Remote inference base ${ep.baseId} is not enrolled.`);
    if (!isTailscaleAddress(base.address)) {
      throw new ModelError(`Remote inference base ${ep.baseId} address is not in a Tailscale range.`);
    }
    return { kind: 'remote', endpoint: req.endpoint, baseId: ep.baseId, model: ep.model };
  }
  const cloudReady = !!ctx.models.cloud?.enabled && ctx.hasCloudKey;
  const wanted = req.route ?? (ctx.models.local || req.privacy !== 'any' ? 'local' : 'cloud');
  if (wanted === 'cloud') {
    if (req.privacy === 'local-only') throw new ModelError('Local-only input never goes to the cloud route.');
    if (req.privacy === 'owner-bases') throw new ModelError('Owner-bases input never goes to the cloud route.');
    if (req.trust === 'tainted') throw new ModelError('Tainted input never goes to the cloud route.');
    if (
      ctx.policy?.localOnly?.some(
        (entry) =>
          entry === '*' ||
          entry === 'cloud' ||
          entry === 'umbilical' ||
          (req.tool !== undefined && entry === req.tool) ||
          (req.effect !== undefined && entry === req.effect),
      )
    ) {
      throw new ModelError('Policy localOnly forbids leaving the machine on the cloud route.');
    }
    if (!ctx.models.cloud?.enabled) throw new ModelError('Cloud route (Umbilical) is disabled.');
    if (!cloudReady) throw new ModelError('Cloud route (Umbilical) has no API key.');
    return { kind: 'cloud', model: ctx.models.cloud.model };
  }
  if (!ctx.models.local) throw new ModelError('Local route (S²) is not configured.');
  return { kind: 'local', baseUrl: ctx.models.local.baseUrl, model: ctx.models.local.model };
}
/**
 * Picks the execution worker independently of the inference endpoint (F-006-T02, F-006-T08).
 * Never falls back to the local base or another base if the requested worker or capability is unavailable.
 */
export function selectExecutionWorker(
  req: Pick<OrchestrationRequest, 'workerBaseId' | 'tool' | 'delegationDepth' | 'maxDelegations'>,
  ctx: Pick<OrchestrationContext, 'selfBaseId' | 'bases' | 'localTools' | 'policy'>,
): WorkerTarget {
  validateOrchestrationBudgets(req);
  if (req.tool === 'kaji.run') {
    throw new ModelError('Recursive kaji.run delegation is not allowed.');
  }
  if (req.tool && ctx.policy?.deny?.includes(req.tool)) {
    throw new ModelError(`Policy denies tool "${req.tool}".`);
  }
  if (!req.workerBaseId || req.workerBaseId === ctx.selfBaseId) {
    if (req.tool && ctx.localTools && !ctx.localTools.includes(req.tool)) {
      throw new ModelError(`Local base ${ctx.selfBaseId} does not offer capability "${req.tool}".`);
    }
    if (req.tool && isPiCapability(req.tool) && !ctx.localTools?.includes(req.tool)) {
      throw new ModelError(
        `Local base ${ctx.selfBaseId} does not offer peripheral/voice/sensor capability "${req.tool}".`,
      );
    }
    return { kind: 'local', baseId: ctx.selfBaseId };
  }
  const depth = req.delegationDepth ?? 1;
  const maxDelegations = req.maxDelegations ?? 1;
  if (depth > maxDelegations) {
    throw new ModelError(`Orchestration delegation depth ${depth} exceeds limit ${maxDelegations}.`);
  }
  const base = ctx.bases.find((b) => b.baseId === req.workerBaseId && b.status === 'enrolled');
  if (!base) throw new ModelError(`Execution worker ${req.workerBaseId} is not enrolled.`);
  if (req.tool && !base.offers?.includes(req.tool)) {
    throw new ModelError(`Execution worker ${req.workerBaseId} does not offer capability "${req.tool}".`);
  }
  return { kind: 'remote', baseId: base.baseId, ...(req.tool ? { tool: req.tool } : {}) };
}
export interface WorkerInferRequest {
  requestId?: string;
  callerBaseId: string;
  targetBaseId: string;
  endpoint?: string;
  model: string;
  privacy: 'owner-bases' | 'any';
  prompt: string;
  system?: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}
export interface WorkerInferReply {
  model: string;
  text: string;
  stop: string;
  truncated: boolean;
  usage: { inputTokens: number | null; outputTokens: number | null };
  durationMs: number;
}
export interface OrchestratedProvenance {
  executionBaseId: string;
  executionKind: 'local' | 'remote';
  inferenceBaseId: string;
  inferenceKind: 'local' | 'remote' | 'cloud';
  inferenceModel: string;
  endpoint?: string;
  privacy: Privacy;
  attempts?: number;
  waitedMs?: number;
}
export interface RemoteInferenceAuthorizeContext {
  selfBaseId: string;
  remote?: RemoteInferenceConfig;
  offers?: readonly string[];
  bases: readonly EnrolledBaseCandidate[];
}

const INFER_REQUEST_KEYS = [
  'requestId',
  'callerBaseId',
  'targetBaseId',
  'endpoint',
  'model',
  'privacy',
  'prompt',
  'system',
  'maxTokens',
  'temperature',
  'timeoutMs',
];
const INFER_REPLY_KEYS = ['model', 'text', 'stop', 'truncated', 'usage', 'durationMs'];

function asPlainRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ModelError(`${label} must be an object.`);
  return value as Record<string, unknown>;
}

/** Validates and normalizes a worker.infer payload before wire dispatch or serving execution. */
export function validateWorkerInferRequest(value: unknown): WorkerInferRequest {
  const obj = asPlainRecord(value, 'Remote inference request');
  if (!Object.keys(obj).every((k) => INFER_REQUEST_KEYS.includes(k))) {
    throw new ModelError('Remote inference request contains unknown properties.');
  }
  if (typeof obj.callerBaseId !== 'string' || !BASE_ID.test(obj.callerBaseId)) {
    throw new ModelError('Remote inference request requires a valid callerBaseId.');
  }
  if (typeof obj.targetBaseId !== 'string' || !BASE_ID.test(obj.targetBaseId)) {
    throw new ModelError('Remote inference request requires a valid targetBaseId.');
  }
  if (obj.endpoint !== undefined && (typeof obj.endpoint !== 'string' || !ENDPOINT_NAME.test(obj.endpoint))) {
    throw new ModelError('Remote inference request endpoint name is invalid.');
  }
  if (obj.requestId !== undefined) {
    if (typeof obj.requestId !== 'string' || !obj.requestId.trim() || obj.requestId.trim().length > 128) {
      throw new ModelError('Remote inference requestId must be a non-empty string up to 128 characters.');
    }
  }
  if (typeof obj.model !== 'string' || !obj.model.trim() || obj.model.trim().length > 120) {
    throw new ModelError('Remote inference request requires a valid model name.');
  }
  if (obj.privacy !== 'owner-bases' && obj.privacy !== 'any') {
    throw new ModelError("Remote inference refuses 'local-only' or unknown privacy classes.");
  }
  if (typeof obj.prompt !== 'string' || !obj.prompt.trim()) {
    throw new ModelError('Remote inference request requires a non-empty prompt.');
  }
  if (Buffer.byteLength(obj.prompt, 'utf8') > WORKER_MAX_INFER_PROMPT_BYTES) {
    throw new ModelError(`Remote inference prompt exceeds ${WORKER_MAX_INFER_PROMPT_BYTES} bytes.`);
  }
  if (obj.system !== undefined) {
    if (typeof obj.system !== 'string') throw new ModelError('Remote inference system prompt must be a string.');
    if (Buffer.byteLength(obj.system, 'utf8') > WORKER_MAX_INFER_SYSTEM_BYTES) {
      throw new ModelError(`Remote inference system prompt exceeds ${WORKER_MAX_INFER_SYSTEM_BYTES} bytes.`);
    }
  }
  if (obj.maxTokens !== undefined) {
    if (
      typeof obj.maxTokens !== 'number' ||
      !Number.isSafeInteger(obj.maxTokens) ||
      obj.maxTokens < 1 ||
      obj.maxTokens > 16384
    ) {
      throw new ModelError('Remote inference maxTokens must be an integer between 1 and 16384.');
    }
  }
  if (obj.temperature !== undefined) {
    if (
      typeof obj.temperature !== 'number' ||
      !Number.isFinite(obj.temperature) ||
      obj.temperature < 0 ||
      obj.temperature > 2
    ) {
      throw new ModelError('Remote inference temperature must be between 0 and 2.');
    }
  }
  if (obj.timeoutMs !== undefined) {
    if (
      typeof obj.timeoutMs !== 'number' ||
      !Number.isSafeInteger(obj.timeoutMs) ||
      obj.timeoutMs < 1000 ||
      obj.timeoutMs > MODEL_TIMEOUT_MS * 2
    ) {
      throw new ModelError(`Remote inference timeoutMs must be an integer between 1000 and ${MODEL_TIMEOUT_MS * 2}.`);
    }
  }
  return {
    ...(obj.requestId !== undefined ? { requestId: obj.requestId.trim() } : {}),
    callerBaseId: obj.callerBaseId,
    targetBaseId: obj.targetBaseId,
    ...(obj.endpoint !== undefined ? { endpoint: obj.endpoint } : {}),
    model: obj.model.trim(),
    privacy: obj.privacy,
    prompt: obj.prompt,
    ...(obj.system !== undefined ? { system: obj.system } : {}),
    ...(obj.maxTokens !== undefined ? { maxTokens: obj.maxTokens } : {}),
    ...(obj.temperature !== undefined ? { temperature: obj.temperature } : {}),
    ...(obj.timeoutMs !== undefined ? { timeoutMs: obj.timeoutMs } : {}),
  };
}

/** Verifies serving capability, mutual Tailscale enrolment, caller grant, and offered model; fails closed. */
export function authorizeRemoteInferenceRequest(req: WorkerInferRequest, ctx: RemoteInferenceAuthorizeContext): void {
  if (req.targetBaseId !== ctx.selfBaseId) {
    throw new ModelError(`Remote inference target mismatch: expected ${ctx.selfBaseId}, got ${req.targetBaseId}.`);
  }
  if (req.callerBaseId === ctx.selfBaseId) {
    throw new ModelError('Remote inference caller base cannot equal serving base.');
  }
  if (ctx.offers !== undefined && !ctx.offers.includes('model.infer')) {
    throw new ModelError(`Base ${ctx.selfBaseId} does not offer 'model.infer'.`);
  }
  if (!ctx.remote?.serve?.enabled) {
    throw new ModelError(`Remote inference serving is disabled on ${ctx.selfBaseId}.`);
  }
  if (!ctx.remote.serve.bases.includes(req.callerBaseId)) {
    throw new ModelError(`Caller ${req.callerBaseId} is not allowed to use remote inference on ${ctx.selfBaseId}.`);
  }
  if (!ctx.remote.serve.models.includes(req.model)) {
    throw new ModelError(`Model ${req.model} is not offered for remote inference on ${ctx.selfBaseId}.`);
  }
  const caller = ctx.bases.find((b) => b.baseId === req.callerBaseId && b.status === 'enrolled');
  if (!caller || !isTailscaleAddress(caller.address)) {
    throw new ModelError(`Caller ${req.callerBaseId} is not an enrolled Tailscale base.`);
  }
  const target = ctx.bases.find((b) => b.baseId === ctx.selfBaseId && b.status === 'enrolled');
  if (!target || !isTailscaleAddress(target.address)) {
    throw new ModelError(`Serving base ${ctx.selfBaseId} is not an enrolled Tailscale base.`);
  }
}

/** Verifies exact returned model match, bounded reply size, and structured metadata with zero fallback. */
export function verifyRemoteInferenceReply(expectedModel: string, value: unknown): WorkerInferReply {
  const obj = asPlainRecord(value, 'Remote inference reply');
  if (!Object.keys(obj).every((k) => INFER_REPLY_KEYS.includes(k))) {
    throw new ModelError('Remote inference reply contains unknown properties.');
  }
  if (typeof obj.model !== 'string' || obj.model !== expectedModel) {
    throw new ModelError(`Remote inference model mismatch: expected ${expectedModel}, got ${String(obj.model)}.`);
  }
  if (typeof obj.text !== 'string') {
    throw new ModelError('Remote inference reply requires text.');
  }
  if (obj.truncated === true || Buffer.byteLength(obj.text, 'utf8') > WORKER_MAX_INFER_REPLY_BYTES) {
    throw new ModelError(`Remote inference reply exceeds ${WORKER_MAX_INFER_REPLY_BYTES} bytes.`);
  }
  if (typeof obj.stop !== 'string') {
    throw new ModelError('Remote inference reply requires stop reason.');
  }
  if (typeof obj.truncated !== 'boolean') {
    throw new ModelError('Remote inference reply requires truncated boolean.');
  }
  const usage = asPlainRecord(obj.usage, 'Remote inference usage');
  if (!Object.keys(usage).every((k) => k === 'inputTokens' || k === 'outputTokens')) {
    throw new ModelError('Remote inference usage contains unknown properties.');
  }
  const validCount = (v: unknown): v is number | null =>
    v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0);
  if (!validCount(usage.inputTokens) || !validCount(usage.outputTokens)) {
    throw new ModelError('Remote inference usage counts must be non-negative numbers or null.');
  }
  if (typeof obj.durationMs !== 'number' || !Number.isFinite(obj.durationMs) || obj.durationMs < 0) {
    throw new ModelError('Remote inference durationMs must be a non-negative number.');
  }
  return {
    model: obj.model,
    text: obj.text,
    stop: obj.stop,
    truncated: obj.truncated,
    usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens },
    durationMs: obj.durationMs,
  };
}

/** Selects inference endpoint and execution worker independently; neither falls back. */
export function selectOrchestration(req: OrchestrationRequest, ctx: OrchestrationContext): OrchestrationSelection {
  return {
    inference: selectInferenceTarget(req, ctx),
    worker: selectExecutionWorker(req, ctx),
  };
}
/** Picks the route without side effects. Never substitutes one route for another. */
export function selectRoute(ask: Ask, models: Models, hasKey: boolean): RouteName {
  const picked = selectInferenceTarget(
    { privacy: ask.privacy, ...(ask.route ? { route: ask.route } : {}) },
    { models, hasCloudKey: hasKey, bases: [] },
  );
  return picked.kind === 'cloud' ? 'cloud' : 'local';
}
export interface RouteOptions {
  timeoutMs: number;
  /** The caller gives the call up. */
  signal?: AbortSignal;
  fetch?: typeof fetch;
  cloudBaseUrl?: string;
  observe?: (observation: UsageObservation) => void;
  onFirstToken?: () => void;
}
export async function complete(
  ask: Ask,
  models: Models,
  key: string | undefined,
  options: RouteOptions,
): Promise<Reply> {
  const route = selectRoute(ask, models, !!key);
  const started = performance.now();
  let observation: UsageObservation = {
    route,
    requestedModel: route === 'local' ? models.local!.model : models.cloud!.model,
    returnedModel: null,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    durationMs: 0,
    outcome: 'error',
  };
  const observed = { ...options, observe: (o: UsageObservation) => void (observation = o) };
  try {
    if (route === 'local') {
      const local = { ...models.local!, keepAlive: keepAliveOf(models.local!) };
      // F-154-T05: a parameterized local role calls Ollama's own /api/chat (think and options); without parameters
      // the OpenAI-compatible endpoint keeps the engine defaults.
      if (ask.picture !== undefined || Object.keys(localParamsOf(local)).length)
        return await completeOllamaNative(ask, ask.think === false ? { ...local, think: false } : local, {
          ...observed,
          route: 'local',
          routeLabel: 'Local route (S²)',
        });
      return await completeOpenAICompatible(ask, local, {
        ...observed,
        route: 'local',
        routeLabel: 'Local route (S²)',
      });
    }
    // F-259-T03: an effort the model does not take is refused by name before the request.
    const refused = models.cloud!.effort && effortRefusal(models.cloud!.model, models.cloud!.effort);
    if (refused) throw new ModelError(`Cloud route refused: ${refused}`);
    return await completeAnthropicCompatible(
      ask,
      {
        model: models.cloud!.model,
        effort: effortFor(models.cloud!.model, models.cloud!.effort),
        ...(options.cloudBaseUrl ? { baseUrl: options.cloudBaseUrl } : {}),
      },
      key!,
      { ...observed, route: 'cloud', routeLabel: 'Cloud route (Umbilical)' },
    );
  } finally {
    options.observe?.({ ...observation, durationMs: Math.max(0, Math.round(performance.now() - started)) });
  }
}
/** The local parameters actually set on a role or route (unset means the engine default and stays out). */
export function localParamsOf(p: LocalParams): LocalParams {
  return {
    ...(p.think !== undefined ? { think: p.think } : {}),
    ...(p.numPredict !== undefined ? { numPredict: p.numPredict } : {}),
    ...(p.numCtx !== undefined ? { numCtx: p.numCtx } : {}),
    ...(p.temperature !== undefined ? { temperature: p.temperature } : {}),
  };
}
/** The routes as one role sees them: its model and parameters replace the route's defaults. F-154: the consultant has
    its own route too (local by default); Casper never leaves the local route. */
export function forRole(models: Models, role: keyof Roles): Models {
  const pick = models.roles?.[role] as ({ model?: string; effort?: Effort } & LocalParams) | undefined;
  const route =
    role === 'misato'
      ? models.roles?.misato?.route
      : role === 'consultant'
        ? (models.roles?.consultant?.route ?? 'local')
        : 'local';
  if (!pick || route === 'subscription') return models;
  if (route === 'cloud') {
    if (!models.cloud) return models;
    const effort = pick.effort ?? models.cloud.effort;
    return {
      ...models,
      cloud: {
        ...models.cloud,
        ...(pick.model ? { model: pick.model } : {}),
        ...(effort !== undefined ? { effort } : {}),
      },
    };
  }
  if (!models.local) return models;
  return {
    ...models,
    local: { ...models.local, ...(pick.model ? { model: pick.model } : {}), ...localParamsOf(pick) },
  };
}
export function describe(
  models: Models,
  hasKey: boolean,
): Record<RouteName, string> & { roles: Record<keyof Roles, string> } {
  const misato = models.roles?.misato;
  const consultant = models.roles?.consultant;
  const casperModel = models.roles?.casper?.model ?? models.local?.model;
  return {
    roles: {
      misato: misato
        ? `${misato.route} (${misatoModel(models, misato.route) ?? 'route not configured'}${paramsText(misato) ? `; ${paramsText(misato)}` : ''})`
        : 'not set',
      casper: models.local
        ? `local (${casperModel})`
        : 'local route not configured: the owner decides every non-Green action',
      consultant:
        consultant && (consultant.route === 'cloud' || models.local)
          ? `${consultant.route ?? 'local'} (${consultant.model}${paramsText(consultant) ? `; ${paramsText(consultant)}` : ''})`
          : 'off',
    },
    local: models.local ? `configured (${models.local.model})` : 'not configured',
    cloud: !models.cloud
      ? 'not configured'
      : !models.cloud.enabled
        ? 'disabled'
        : hasKey
          ? `enabled (${models.cloud.model})`
          : 'enabled, API key missing',
  };
}
