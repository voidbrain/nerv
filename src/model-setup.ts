import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { localParamsOf, paramsText, validateModels, type CloudModel, type LocalParams, type Models } from './model.ts';
import type { CloudCategories } from './cloud-privacy.ts';
import type { RoleParams } from './model-catalogue-types.ts';
import { ollamaProvider } from './engine-provider.ts';
/**
 * Model setup (F-038): find Ollama on this machine and the models it has, and change which model Misato and Casper use,
 * from the CLI, `init` and the dashboard. Every change goes through validateModels before it is written, so a bad choice
 * never reaches config.json. The cloud key is never handled here: it is typed at a terminal prompt (`models key`).
 */
export const OLLAMA_URL = 'http://127.0.0.1:11434';
export interface LocalModel {
  name: string;
  digest?: string;
  size?: number;
  parameters?: string;
  family?: string;
  families?: string[];
  capabilities?: string[];
}
export interface Detected {
  reachable: boolean;
  url: string;
  models: LocalModel[];
  error?: string;
}
/** Ollama's own list of installed models (`/api/tags`); nothing is pulled or loaded. */
export async function detectOllama(url = OLLAMA_URL, fetchFn: typeof fetch = fetch): Promise<Detected> {
  const result = await ollamaProvider.probe(
    {
      id: 'ollama-default',
      provider: 'ollama',
      locality: 'local',
      baseUrl: url,
      model: '',
    },
    { fetch: fetchFn, timeoutMs: 3000 },
  );
  return {
    reachable: result.reachable,
    url: result.url,
    models: result.models,
    ...(result.error ? { error: result.error } : {}),
  };
}
/** The Ollama server a local route points at (its /v1 endpoint minus /v1), or the default one. */
export function ollamaUrlOf(models: Models): string {
  return models.local ? models.local.baseUrl.replace(/\/v1$/, '') : OLLAMA_URL;
}
/** F-126-T04, owner 2026-12-03 ("inkling + qwen3-coder"): the chat and planner model, and the code and review model
    (the F-126-T08 night and the 2026-11-26 night, docs/evaluations/2026-11-26-f126-t02-gemma4-26b-gauntlet.md). */
export const CHOSEN_MODELS = { planner: 'inkling-2-mini:26b-a5b-nvfp4', code: 'qwen3-coder:30b' } as const;
/** The largest installed model, by size on disk: a sensible first choice for both roles until the owner picks. */
export function defaultModel(found: LocalModel[]): string | undefined {
  return [...found].sort((a, b) => (b.size ?? 0) - (a.size ?? 0))[0]?.name;
}
/** F-154-T05: the evidence-based parameter defaults per known local model. A default changes only with a new report
    cited. gemma4:26b: the 2026-11-29 night (F-126-T06) — without thinking it solves coding 4/4 in 7 to 16 s where
    thinking runs out of reply; the 4,096 cap and 8,192 context are the night's profiles, so a long answer is not cut
    off. gemma4:12b: the F-126-T07 night ran it at its example profile (2,048 cap). inkling-2-mini: the F-126-T08 night
    ran it with thinking on at a 4,096 cap and 8,192 context. */
export const MODEL_PARAMETER_DEFAULTS: Record<string, LocalParams> = {
  'gemma4:26b': { think: false, numPredict: 4096, numCtx: 8192 },
  'gemma4:12b': { numPredict: 2048 },
  [CHOSEN_MODELS.planner]: { numPredict: 4096, numCtx: 8192 },
};
/** The parameters a role change carries (only the ones set; unset means the engine default or the model's default). */
function changeParams(p: RoleParams): RoleParams {
  return { ...localParamsOf(p), ...(p.effort !== undefined ? { effort: p.effort } : {}) };
}
/** A local role on a known model gets its evidence-based defaults for every parameter the owner did not set. */
function withDefaults<T extends { route?: 'local' | 'cloud'; model?: string } & RoleParams>(role: T): T {
  const defaults = (role.route ?? 'local') === 'local' && role.model ? MODEL_PARAMETER_DEFAULTS[role.model] : undefined;
  if (!defaults) return role;
  return {
    ...role,
    ...(role.think === undefined && defaults.think !== undefined ? { think: defaults.think } : {}),
    ...(role.numPredict === undefined && defaults.numPredict !== undefined ? { numPredict: defaults.numPredict } : {}),
    ...(role.numCtx === undefined && defaults.numCtx !== undefined ? { numCtx: defaults.numCtx } : {}),
    ...(role.temperature === undefined && defaults.temperature !== undefined
      ? { temperature: defaults.temperature }
      : {}),
  };
}
export interface ModelChange {
  misato?: { route: 'local' | 'cloud'; model?: string } & RoleParams;
  casper?: { model: string };
  consultant?: ({ route?: 'local' | 'cloud'; model: string } & RoleParams) | null;
  cloud?: {
    enabled: boolean;
    model?: string;
    monthlyLimitEur?: number;
    eurPerUsd?: number;
    categories?: CloudCategories;
  };
  localUrl?: string;
  /** F-144: how long the local model stays loaded after a call, or always (keep_alive -1). */
  warm?: { keepAlive?: string; alwaysLoaded?: boolean };
}
/** The models settings after a change, validated; a role on a local model that Ollama does not have is refused. */
export function planModels(current: Models, change: ModelChange, installed?: string[]): Models {
  const next: Models = JSON.parse(JSON.stringify(current)) as Models;
  const localModel = (m: string) => {
    if (installed && !installed.includes(m))
      throw new Error(
        installed.length
          ? `Ollama has no model "${m}". Installed: ${installed.join(', ')}.`
          : `Ollama has no models yet. Pull one first, for example: ollama pull qwen2.5:1.5b (small, for a test) or ollama pull gemma4:12b; then: models set misato qwen2.5:1.5b`,
      );
    return m;
  };
  if (change.localUrl !== undefined || ((change.misato?.route === 'local' || change.casper) && !next.local)) {
    const model =
      change.misato?.route === 'local' && change.misato.model
        ? change.misato.model
        : (change.casper?.model ?? next.local?.model);
    if (!model) throw new Error('Pick a local model first.');
    next.local = {
      baseUrl:
        (change.localUrl ?? (next.local ? next.local.baseUrl.replace(/\/v1$/, '') : OLLAMA_URL)).replace(/\/$/, '') +
        '/v1',
      model: next.local?.model ?? localModel(model),
      ...(next.local?.keepAlive ? { keepAlive: next.local.keepAlive } : {}),
    };
  }
  const roles = { ...(next.roles ?? {}) };
  if (change.misato) {
    if (change.misato.route === 'cloud' && !(change.cloud?.enabled ?? next.cloud?.enabled))
      throw new Error('Turn the cloud route on first (models cloud on), with its key in place (models key).');
    // F-155-T03: the optional fallback flag belongs to the role, not to one model choice: a model change keeps it.
    const keepFallback = roles.misato?.fallback;
    roles.misato = withDefaults({
      route: change.misato.route,
      ...(change.misato.model
        ? { model: change.misato.route === 'local' ? localModel(change.misato.model) : change.misato.model }
        : {}),
      ...(keepFallback === undefined ? {} : { fallback: keepFallback }),
      ...changeParams(change.misato),
    });
  }
  if (change.casper) roles.casper = { model: localModel(change.casper.model) };
  if (change.consultant === null) delete roles.consultant;
  else if (change.consultant) {
    const route = change.consultant.route ?? 'local';
    if (route === 'cloud') {
      if (!(change.cloud?.enabled ?? next.cloud?.enabled))
        throw new Error('Turn the cloud route on first (models cloud on), with its key in place (models key).');
      roles.consultant = { route, model: change.consultant.model, ...changeParams(change.consultant) };
    } else {
      if (!next.local) throw new Error('The consultant runs on the local route: set a local model first.');
      roles.consultant = withDefaults({
        route,
        model: localModel(change.consultant.model),
        ...changeParams(change.consultant),
      });
    }
  }
  if (Object.keys(roles).length) next.roles = roles;
  if (change.cloud) {
    next.cloud = {
      ...next.cloud,
      provider: 'anthropic',
      enabled: change.cloud.enabled,
      model: change.cloud.model ?? next.cloud?.model ?? 'claude-opus-5-5',
      ...(change.cloud.monthlyLimitEur !== undefined ? { monthlyLimitEur: change.cloud.monthlyLimitEur } : {}),
      ...(change.cloud.eurPerUsd !== undefined ? { eurPerUsd: change.cloud.eurPerUsd } : {}),
      ...(change.cloud.categories ? { categories: { ...next.cloud?.categories, ...change.cloud.categories } } : {}),
    };
    // F-156: the cloud route is turned on only with a monthly limit in place.
    if (next.cloud.enabled && next.cloud.monthlyLimitEur === undefined)
      throw new Error('Set a monthly limit first: models cloud limit EUROS (cloud calls stop when it is reached).');
  }
  if (change.warm) {
    if (!next.local) throw new Error('Keeping a model loaded needs the local route: set a local model first.');
    if (change.warm.keepAlive !== undefined) next.local.keepAlive = change.warm.keepAlive;
    if (change.warm.alwaysLoaded === true) next.local.alwaysLoaded = true;
    else if (change.warm.alwaysLoaded === false) delete next.local.alwaysLoaded;
  }
  if (next.roles?.misato?.route === 'cloud' && !next.cloud?.enabled)
    throw new Error('Misato is on the cloud route: move Misato to a local model before turning the cloud route off.');
  return validateModels(next);
}
/** F-154-T03: the short cloud names the CLI and the picker accept for the three current Claude models. */
export const CLOUD_MODEL_SHORT: Record<string, CloudModel> = {
  haiku: 'claude-haiku-5-5',
  sonnet: 'claude-sonnet-5-5',
  opus: 'claude-opus-5-5',
};
const ROLE_SET_USAGE =
  'Usage: models set misato|consultant local MODEL | cloud [haiku|sonnet|opus] | models set casper MODEL | models set consultant off';
/** F-154-T03: parses `models set <role> ...` into a validated-shape change; a bare model name stays local (old wording). */
export function parseRoleSet(role: 'misato' | 'casper' | 'consultant', rest: string[]): ModelChange {
  const usage = (): never => {
    throw new Error(ROLE_SET_USAGE);
  };
  const nameTheModel = (): never => {
    throw new Error(`Name the model: models set ${role} local MODEL, or cloud haiku|sonnet|opus.`);
  };
  if (!rest.length) usage();
  if (role === 'casper') {
    if (rest[0] === 'cloud')
      throw new Error('Casper stays on the local route always: it sees the action arguments, which may be private.');
    const local = rest[0] === 'local';
    const model = local ? rest[1] : rest[0];
    if (!model) nameTheModel();
    if (rest.length > (local ? 2 : 1)) usage();
    return { casper: { model } };
  }
  if (role === 'consultant' && rest[0] === 'off') {
    if (rest.length > 1) usage();
    return { consultant: null };
  }
  if (rest[0] === 'cloud') {
    if (rest.length > 2) usage();
    const named = rest[1] ? (CLOUD_MODEL_SHORT[rest[1]] ?? rest[1]) : undefined;
    if (role === 'consultant' && !named) nameTheModel();
    return role === 'misato'
      ? { misato: { route: 'cloud', ...(named ? { model: named } : {}) } }
      : { consultant: { route: 'cloud', model: named! } };
  }
  const local = rest[0] === 'local';
  const model = local ? rest[1] : rest[0];
  if (!model) nameTheModel();
  if (rest.length > (local ? 2 : 1)) usage();
  return role === 'misato' ? { misato: { route: 'local', model } } : { consultant: { route: 'local', model } };
}
/** Writes models into config.json, keeping every other setting; validated before anything is written. */
export function writeModels(home: string, models: Models): void {
  const valid = validateModels(models);
  const path = join(home, 'config.json');
  const current = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>) : {};
  writeFileSync(path, JSON.stringify({ ...current, models: valid }, null, 2) + '\n', { mode: 0o600 });
  chmodSync(path, 0o600);
}
/** What the CLI and the dashboard show: the settings (never the key, only whether it is there) and what Ollama has. */
export interface ModelSetup {
  models: Models;
  cloudKey: boolean;
  ollama: Detected;
}
/** Which route and model each role really uses, after defaults: what the owner sees and picks from.
    F-154-T05: the parameters the role carries come with it (only the ones set). */
export function effectiveRoles(m: Models): {
  misato: { route: 'local' | 'cloud'; model: string; params?: RoleParams } | null;
  casper: { model: string } | null;
  consultant: { route: 'local' | 'cloud'; model: string; params?: RoleParams } | null;
} {
  const route = m.roles?.misato?.route ?? (m.local ? 'local' : m.cloud?.enabled ? 'cloud' : undefined);
  const misatoModel = m.roles?.misato?.model ?? (route === 'cloud' ? m.cloud?.model : m.local?.model);
  const casperModel = m.local ? (m.roles?.casper?.model ?? m.local.model) : undefined;
  const paramsOf = (p?: RoleParams): RoleParams | undefined => {
    if (!p) return undefined;
    const set = { ...localParamsOf(p), ...(p.effort !== undefined ? { effort: p.effort } : {}) };
    return Object.keys(set).length ? set : undefined;
  };
  const misatoParams = paramsOf(m.roles?.misato);
  const consultantParams = paramsOf(m.roles?.consultant);
  const consultantRoute = m.roles?.consultant?.route ?? 'local';
  return {
    misato:
      route && misatoModel ? { route, model: misatoModel, ...(misatoParams ? { params: misatoParams } : {}) } : null,
    casper: casperModel ? { model: casperModel } : null,
    consultant:
      m.roles?.consultant && (consultantRoute === 'cloud' ? m.cloud : m.local)
        ? {
            route: consultantRoute,
            model: m.roles.consultant.model,
            ...(consultantParams ? { params: consultantParams } : {}),
          }
        : null,
  };
}
/** The `models` report: each role, each route, what Ollama has, and the commands to change them. */
export function modelsReport(m: Models, cloudKey: boolean, found: Detected, spendLine?: string): string {
  const r = effectiveRoles(m);
  return [
    `Misato (planner): ${r.misato ? `${r.misato.route} · ${r.misato.model}${paramsText(m.roles?.misato ?? {}) ? ` · ${paramsText(m.roles?.misato ?? {})}` : ''}` : 'not set'}`,
    `Casper (intent seat, always local: it sees the action arguments, which may be private): ${r.casper ? r.casper.model : 'not set (no local route): the owner decides every non-Green action'}`,
    `Consultant (advice before Misato plans): ${r.consultant ? `${r.consultant.route} · ${r.consultant.model}${paramsText(m.roles?.consultant ?? {}) ? ` · ${paramsText(m.roles?.consultant ?? {})}` : ''}` : 'off'}`,
    `Local route (S²): ${m.local ? m.local.baseUrl : 'not configured'}`,
    `Cloud route (Umbilical): ${m.cloud?.enabled ? 'on' : 'off'} · ${m.cloud?.model ?? 'claude-opus-5-5'} · key ${cloudKey ? 'saved' : 'missing (models key)'}`,
    ...(spendLine ? [spendLine] : []),
    found.reachable
      ? `Ollama at ${found.url}: ${found.models.length ? found.models.map((x) => x.name + (x.parameters ? ` (${x.parameters})` : '')).join(', ') : `no models yet (ollama pull ${CHOSEN_MODELS.planner})`}`
      : `Ollama: ${found.error ?? 'not found'}`,
    '',
    'Change: models set misato|consultant local MODEL | cloud [haiku|sonnet|opus] | models set casper MODEL | models set consultant off | models cloud on|off [MODEL] | models cloud limit EUROS | models cloud rate EUR_PER_USD | models cloud categories | models cloud allow|deny CATEGORY | models key',
  ].join('\n');
}
/** The model step of `init` (F-038): when nothing is set yet and Ollama is running, both roles start on its largest model. */
export async function setupAtInit(
  home: string,
  current: Models,
  url = OLLAMA_URL,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  if (current.local || current.cloud) return 'Model routes: already set (see them with: models).';
  const found = await detectOllama(url, fetchFn);
  if (!found.reachable) return `Model routes: none yet. ${found.error} Then run: models`;
  const pick = defaultModel(found.models);
  if (!pick)
    return `Ollama is running at ${found.url} but has no models yet: ollama pull ${CHOSEN_MODELS.planner}, then: models set misato ${CHOSEN_MODELS.planner}`;
  // F-126-T04: the chosen models when installed, else the largest one.
  const installed = (name: string) => (found.models.some((x) => x.name === name) ? name : pick);
  const misato = installed(CHOSEN_MODELS.planner),
    casper = installed(CHOSEN_MODELS.code);
  writeModels(
    home,
    planModels(
      current,
      { misato: { route: 'local', model: misato }, casper: { model: casper } },
      found.models.map((x) => x.name),
    ),
  );
  const uses = misato === casper ? `Misato and Casper use ${misato}` : `Misato uses ${misato}, Casper ${casper}`;
  return `Model routes: Ollama at ${found.url} with ${found.models.length} model(s); ${uses}. Change with: models set misato MODEL, models set casper MODEL (or the dashboard's Models panel).`;
}
