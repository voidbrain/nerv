import { STAYS_HERE } from './chosen-route.ts';
import { ClaudeSubscription } from './claude-subscription.ts';
import { subscriptionSeat } from './subscription-route.ts';
import type { MisatoRoute } from './misato-routes.ts';
import { plannedOn } from './subscription-config.ts';
import { fetchClaudeModels, readModelLists } from './model-discovery.ts';
import { readBrainArgs } from './brain-args.ts';
import { provideModelLists } from './runner-models.ts';
import { parseCodingJobRequest } from './coding-job-start.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { parsePrices, type Price, type UsageObservation } from './model-usage.ts';
import { cloudBudgetRefusal, type CloudSpend } from './cloud-budget.ts';
import { cloudAllows, cloudRefusal, cloudStepInput, cloudTurns } from './cloud-privacy.ts';
import { routed } from './route-decision.ts';
import { buildStepInput } from './misato-input.ts';
const accounting = new AsyncLocalStorage<{
  observation: UsageObservation | null;
  cloudSpend?: CloudSpend;
  codingLeases?: Record<string, number>;
  /** F-216-T13: the request, for a caller that follows its call. */
  call?: { id: string; signal: AbortSignal };
}>();
/** The tracked calls in flight, by request: the service can stop one. */
const calls = new Map<string, AbortController>();
// F-148-T02: who a model call thinks for (pilot, role, sortie); run() adds the model and marks the call in `thinking`.
const thinkingFor = new AsyncLocalStorage<Omit<ThinkingStart, 'model'>>();
import { connect } from 'node:net';
import { dispatchRpc, MAX_FRAME_BYTES, READY, RpcFault, SLOW } from './rpc.ts';
import { readConfig, readModelKey, readScrolls } from './config.ts';
import { defaultPersonas, type PersonaConfig } from './persona.ts';
import { resolvePilotInference, type Stage } from './pilots.ts';
import type { PieceModelAsk, PieceModelReply } from './orchestration-turns.ts';
import { defaultPolicy } from './policy.ts';
import {
  complete,
  describe,
  forRole,
  keepAliveOf,
  ModelError,
  MODEL_TIMEOUT_MS,
  selectRoute,
  type Ask,
  type Models,
  type Privacy,
  type Reply,
  type RouteName,
} from './model.ts';
import { RouteWatch, describeChange, type RouteChange } from './route-health.ts';
import { ModelBudget, ModelBusyError, routeConcurrency } from './model-budget.ts';
import { FirstTokenSeries, wasLoaded } from './first-token.ts';
import { warmModel, type WarmOutcome } from './model-warmup.ts';
import { casperAsk, parseCasper, type CasperInput } from './casper.ts';
import {
  consultantAsk,
  detectToolDomains,
  filterConsultantInput,
  filterToolsByIntent,
  parseConsult,
  misatoAsk,
  parseAdvice,
  parsePlan,
  remoteToolDoc,
  type RemoteOffer,
  type Step,
  type ToolDoc,
  type Turn,
} from './misato.ts';
import { toolDocs } from './executors.ts';
import type { AppliedSkill } from './skills.ts';
import { compactToolCatalogue } from './tool-index.ts';
import { builtinPackRegistry } from './packs.ts';
import { digestAsk, factLimit, parseDigest, type Exchange } from './instrumentality.ts';
import { measureMisatoPrompt } from './prompt-samples.ts';
import { ThinkingRegistry, type ThinkingStart } from './thinking.ts';
// Execution boundary: model routes, the Casper seat and Misato's planning step. It plans and reviews; it never executes a tool.
// The data home arrives as argv; the cloud key is read here from its private file, never passed in env or argv.
// F-259-T03: under the test runner only, a fake Models API's address.
// F-216-T18: under the test runner only, a fake cloud Messages API's address.
const { home, modelsApi, cloudApi } = readBrainArgs(process.argv);
if (home) provideModelLists(() => readModelLists(home)); // F-259-T03: which efforts a model takes
let models: Models = {};
let key: string | undefined;
let prices: Price[] = [];
let timeZone = 'Europe/Rome';
let language: 'it' | 'en' = 'en';
let personas: PersonaConfig = defaultPersonas;
let configError: string | undefined;
let loaded = false;
const modelBudget = new ModelBudget();
const firstTokens = new FirstTokenSeries();
/** F-144-T05: when each local model last answered here, to tell a cold call from a warm one. */
const lastLocalUse = new Map<string, number>();
let warming: Promise<WarmOutcome> | undefined;
const thinking = new ThinkingRegistry();
/** Every change goes to the service at once; the service keeps the list for the dashboard (a new brain starts empty). */
function announceThinking(): void {
  if (process.connected) process.send?.({ nerv: 'thinking', entries: thinking.snapshot() });
}
/** Reads the model settings and the cloud key. A failed reload keeps the settings that last worked, so a typo never takes the brain down. */
function load(): { error?: string; kept?: boolean } {
  if (!home) return {};
  try {
    const config = readConfig(home);
    const nextKey = readModelKey(home);
    models = config.models;
    modelBudget.configure(routeConcurrency(models));
    timeZone = config.timeZone;
    language = config.language;
    personas = config.personas ?? defaultPersonas;
    key = nextKey;
    try {
      prices = parsePrices(JSON.parse(readFileSync(join(home, 'model-prices.json'), 'utf8')));
    } catch {
      prices = []; // F-156: missing or invalid snapshots leave the cost unknown, so the cloud route refuses.
    }
    configError = undefined;
    loaded = true;
    return {};
  } catch (e) {
    const error = e instanceof Error ? e.message : 'Invalid model configuration.';
    if (!loaded) configError = error;
    return { error, kept: loaded };
  }
}
// Dummy Plug (F-030): each route's state from real calls and a probe of the local route; changes go to the service log.
const watch = new RouteWatch();
const note = (c: RouteChange | undefined) => {
  const line = c && describeChange(c);
  if (line) console.error(line);
};
const configured = () =>
  watch.configure({ local: !!models.local, cloud: !!models.cloud?.enabled && !!key }).forEach(note);
/** F-138-T02: the cloud key's outcome goes to the service, which records it and tells the owner of a refusal once. */
function reportCloudKey(ok: boolean): void {
  if (process.connected) process.send?.({ nerv: 'auth', credential: 'cloud', ok });
}
/** complete() with the outcome recorded against the route it used; a configuration error (no route) is not an outage. */
async function run(ask: Ask, m: Models, signal?: AbortSignal): Promise<Reply> {
  let route;
  try {
    route = selectRoute(ask, m, !!key);
  } catch {
    return complete(ask, m, key, {
      timeoutMs: MODEL_TIMEOUT_MS - 5000,
      observe: (o) => {
        const active = accounting.getStore();
        if (active) active.observation = o;
      },
    });
  }
  // F-156: the monthly limit is checked before each cloud call; a refusal is a failure, never another route.
  const refusal =
    route === 'cloud' && m.cloud && cloudBudgetRefusal(m.cloud, accounting.getStore()?.cloudSpend, prices);
  if (refusal) throw new ModelError(refusal);
  const modelName = route === 'local' ? m.local?.model : m.cloud?.model;
  const call = accounting.getStore()?.call;
  // A plan piece gives its call up (F-193-T13); the owner stops one, or it is too slow (F-216-T13).
  const stop = signal && call ? AbortSignal.any([signal, call.signal]) : (signal ?? call?.signal);
  // F-090-T14: slots of a local model held by coding jobs are taken; all of them held tells the caller at once.
  const held = route === 'local' && modelName ? (accounting.getStore()?.codingLeases?.[modelName] ?? 0) : 0;
  let lease;
  try {
    lease = modelName ? await modelBudget.acquire(modelName, stop, held) : undefined;
  } catch (e) {
    if (e instanceof ModelBusyError) throw new ModelError(e.message);
    throw e;
  }
  if (call && process.connected) process.send?.({ nerv: 'began', id: call.id });
  // Marked once the model's turn comes (waiting for a free slot is not thinking); the finally clears it however it ends.
  const who = thinkingFor.getStore();
  const mark = who ? thinking.begin({ ...who, model: (modelName ?? '').slice(0, 100) }) : undefined;
  if (mark) announceThinking();
  // F-144-T05: a local call's time to first token, cold or warm by whether the model should still be loaded.
  const warm =
    route === 'local' && m.local && modelName
      ? wasLoaded(lastLocalUse.get(modelName), keepAliveOf(m.local), Date.now())
      : undefined;
  const started = performance.now();
  try {
    const reply = await complete(ask, m, key, {
      ...(warm !== undefined && modelName
        ? { onFirstToken: () => firstTokens.record(modelName, warm, performance.now() - started) }
        : {}),
      ...(stop ? { signal: stop } : {}),
      ...(cloudApi ? { cloudBaseUrl: cloudApi } : {}),
      timeoutMs: MODEL_TIMEOUT_MS - 5000,
      observe: (o) => {
        const active = accounting.getStore();
        if (active) active.observation = o;
      },
    });
    note(watch.record(route, true));
    if (route === 'local' && modelName) lastLocalUse.set(modelName, Date.now());
    if (route === 'cloud') reportCloudKey(true);
    return reply;
  } catch (e) {
    // A call its caller stopped says nothing about the route, unless the model took too long.
    if (e instanceof ModelError && (!stop?.aborted || stop.reason === SLOW))
      note(watch.record(route, false, e.message));
    if (route === 'cloud' && e instanceof ModelError && e.credentialRefused) reportCloudKey(false);
    throw e;
  } finally {
    lease?.release();
    if (mark) {
      mark.end();
      announceThinking();
    }
  }
}
/** F-154-T08: the owner's own Claude subscription; one program at most, running between questions. */
const subscription = new ClaudeSubscription();
const bySubscription = subscriptionSeat(subscription, () => ({ models, home: home!, language, timeZone }), {
  ...{ accounting, thinkingFor, thinking, changed: announceThinking },
});
/** F-193-T13: the piece calls in flight, and those given up before they arrived here. */
const pieceCalls = new Map<string, AbortController>();
const gaveUp = new Set<string>();
/**
 * One call of a plan piece's coder or reviewer, on the piece's pilot. A pilot on the cloud route passes the same checks
 * as Misato's own calls: its stage, no text from outside, the owner's categories and rules for each tool whose result is
 * in the prompt, and the monthly limit. A refusal is an answer, never another route.
 */
async function pieceTurn(ask: Omit<PieceModelAsk, 'sortieId'>, signal: AbortSignal): Promise<PieceModelReply> {
  if (configError) return { error: configError };
  try {
    signal.throwIfAborted();
    const policy = home ? readScrolls(home).policy : defaultPolicy;
    const pilot = { ...ask.pilot, model: ask.pilot.model || models.local?.model || '' };
    const trust = ask.tainted ? 'tainted' : 'trusted';
    const route = (used: { tool?: string }) =>
      resolvePilotInference(pilot, models, policy, { trust, privacy: 'any', hasCloudKey: Boolean(key), ...used });
    const resolved = route({});
    if (!resolved.allowed || !resolved.models) return { error: resolved.reason ?? 'Pilot route disallowed.' };
    if (resolved.route === 'cloud') {
      for (const { tool } of ask.used) {
        const kept = route({ tool });
        if (!kept.allowed) return { error: kept.reason ?? 'Pilot route disallowed.' };
      }
      cloudStepInput({ history: ask.used.map((u) => ({ ...u, args: {} })) }, resolved.models.cloud);
      const refusal = cloudBudgetRefusal(resolved.models.cloud!, accounting.getStore()?.cloudSpend, prices);
      if (refusal) return { error: refusal, cloudLimit: true };
    }
    const { system, prompt } = ask;
    const privacy: Privacy = resolved.route === 'cloud' ? 'any' : 'local-only';
    const reply = await run({ system, prompt, route: resolved.route, privacy }, resolved.models, signal);
    return { text: reply.text };
  } catch (e) {
    if (signal.aborted) return { error: 'The model call was aborted.' };
    return { error: e instanceof ModelError ? e.message : 'Model route failed.' };
  }
}
/** A cheap reachability check of the local route: a TCP connection opened and closed, no request and no model call.
 A reachable server that answers badly is caught by the next real call. */
function probe(): Promise<void> {
  const local = models.local;
  if (!local) return Promise.resolve();
  const url = new URL(local.baseUrl);
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  return new Promise((done) => {
    const socket = connect({ host: url.hostname.replace(/^\[|\]$/g, ''), port });
    let settled = false;
    const end = (ok: boolean, error?: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      note(watch.record('local', ok, error));
      done();
    };
    socket.setTimeout(3000, () => end(false, 'Local route (S²) timed out.'));
    socket.once('connect', () => end(true));
    socket.once('error', () => end(false, 'Local route (S²) unreachable.'));
  });
}
load();
configured();
void probe();
setInterval(() => {
  void probe();
}, 60_000).unref();
process.on('message', (value: unknown) => {
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_FRAME_BYTES) return;
  const message = value as { nerv?: unknown; id?: unknown; reason?: unknown } | null;
  if (message?.nerv === 'cancel') {
    calls.get(String(message.id))?.abort(message.reason);
    return;
  }
  void dispatchRpc(value, async (method, params) => {
    const tracked = [
      'model.complete',
      'misato.step',
      'casper.verdict',
      'consultant.advise',
      'instrumentality.digest',
      'orchestration.turn',
    ].includes(method);
    const context: {
      observation: UsageObservation | null;
      cloudSpend?: CloudSpend;
      codingLeases?: Record<string, number>;
      call?: { id: string; signal: AbortSignal };
    } = { observation: null };
    if ('cloudSpend' in params) {
      context.cloudSpend = params.cloudSpend as CloudSpend;
      delete params.cloudSpend;
    }
    if ('codingLeases' in params) {
      context.codingLeases = params.codingLeases as Record<string, number>;
      delete params.codingLeases;
    }
    const execute = async () => {
      if (method === 'runtime.ping')
        return {
          role: 'brain',
          pid: process.pid,
          models: configError ? { error: configError } : describe(models, !!key),
          routes: watch.snapshot(),
          firstToken: firstTokens.summary(),
          agentLoop: 'not implemented',
        };
      if (method === 'model.warm') {
        // F-144-T03: one warm-up at a time; a second request while one runs gets the same outcome.
        warming ??= warmModel(models.local && { ...models.local, keepAlive: keepAliveOf(models.local) }, (model) => {
          const budget = modelBudget.snapshot();
          return !!budget.active[model] || !!budget.queued[model];
        }).finally(() => (warming = undefined));
        return { outcome: await warming };
      }
      if (method === 'models.discover') {
        // F-259-T03: which Claude models exist; the key stays here. Null: no key, so nothing was asked.
        if (!key) return { models: null };
        try {
          return { models: await fetchClaudeModels(key, fetch, modelsApi) };
        } catch (e) {
          throw new RpcFault(-32010, e instanceof ModelError ? e.message : 'The Models API could not be asked.');
        }
      }
      if (method === 'models.reload') {
        const result = load();
        if (!models.subscription?.enabled) subscription.release();
        configured();
        void probe();
        return { ...result, models: configError ? { error: configError } : describe(models, !!key) };
      }
      if (method === 'model.complete') {
        if (configError) throw new RpcFault(-32010, configError);
        try {
          const ask = params as unknown as Ask;
          const why = selectRoute(ask, models, !!key) === 'cloud' && cloudRefusal(models.cloud, ask.category);
          if (why) throw new ModelError(why);
          return await run(ask, models);
        } catch (e) {
          throw new RpcFault(-32010, e instanceof ModelError ? e.message : 'Model route failed.');
        }
      }
      if (method === 'misato.step') {
        // One planning turn. The route is the owner's choice for Misato; without one, local when configured.
        if (configError) return { error: configError };
        const proactive = params.watch as { readOnly: boolean; model?: string } | undefined;
        // F-155-T03: the runtime's one cloud re-ask after a measurable local failure; every F-156 check below still
        // runs on it (the categories filter here, the monthly limit in run), and watch work stays local.
        const chosen = params.route as MisatoRoute | undefined; // F-011-T20: for this one request
        const { route, subscribed } = plannedOn(models, params);
        if (!route)
          return {
            error:
              'No model route for Misato: add models.local (or enable models.cloud) in config.json, then run nerv reload. See docs/INSTALL.md, section "Model routes".',
          };
        // F-146-T03: an applied skill limits the catalogue to its own tools, so the planner can ask for nothing else.
        const skill = params.skill as AppliedSkill | undefined;
        const remote = !skill && Array.isArray(params.remote) ? (params.remote as RemoteOffer[]) : [];
        // F-090-T08: "fai F-153-T06 con opencode" / "start F-153-T06 with codex" is read without a model and becomes the
        // coding.start_job card (or one question for what is missing); the card and the service do the rest.
        if (!skill && !proactive && !(params.history as Step[]).length) {
          const repos = (readConfig(home!).codingRepos ?? []).map((r) => r.id);
          const job = repos.length ? parseCodingJobRequest(params.request as string, repos, models.local?.model) : null;
          if (job)
            return {
              plan:
                job.kind === 'start' ? { action: { tool: 'coding.start_job', args: job.args } } : { ask: job.question },
              model: 'coding-job-phrase',
            };
        }
        const domains = detectToolDomains({
          request: params.request as string,
          history: params.history as Step[],
          // F-250-T02: the last three, whatever the history's length: an old subject does not bring its tools back.
          context: (params.context as Turn[] | undefined)?.slice(-3),
        });
        const catalogue = [
          ...builtinPackRegistry
            .filterToolDocs(toolDocs, readConfig(home!).packs)
            .filter((t) => !proactive?.readOnly || t.effect === 'read'),
          ...((params.external as ToolDoc[] | undefined) ?? []),
          ...(remote.length ? [remoteToolDoc(remote)] : []),
        ];
        // A skill's own tools are offered even when the request names none of their domain words.
        const offered = skill
          ? catalogue.filter((t) => skill.tools.includes(t.name))
          : filterToolsByIntent(catalogue, domains);
        // F-113-T02: subjects the planner has not read yet go in as one line each; tools.read returns their docs.
        const { tools, index: subjects } = compactToolCatalogue(offered, params.history as Step[]);
        const stepInput = await buildStepInput({
          params,
          tools,
          subjects,
          ...(skill ? { skill } : {}),
          timeZone,
          personaName: personas.enabled ? personas.names.misato : null,
          route,
          models,
          proactive: !!proactive,
          local: async (a, stop) =>
            (await run({ ...a, route: 'local', privacy: 'local-only', think: false }, models, stop)).text,
        });
        // F-156-T02: on the cloud route only the categories the owner allows; a needed denied one refuses the call.
        let ask = misatoAsk(stepInput, route);
        // F-011-T20: a step that must stay here is refused when the owner chose another route, never answered here instead.
        if (chosen && ask.route !== route) return { error: STAYS_HERE };
        if (ask.route === 'cloud') {
          try {
            ask = misatoAsk(cloudStepInput(stepInput, models.cloud), route);
          } catch (e) {
            return { error: e instanceof ModelError ? e.message : 'Model route failed.' };
          }
        }
        const promptMetrics = measureMisatoPrompt(ask, tools, subjects);
        try {
          const on =
            proactive && proactive.model && models.local
              ? { ...models, local: { ...models.local, model: proactive.model } }
              : forRole(models, 'misato');
          const reply = subscribed && ask.route === 'cloud' ? await bySubscription(ask, params) : await run(ask, on);
          const plan = parsePlan(reply.text);
          return plan
            ? { plan, model: reply.model, promptMetrics }
            : { invalid: true, model: reply.model, promptMetrics };
        } catch (e) {
          return { error: e instanceof ModelError ? e.message : 'Model route failed.', promptMetrics };
        }
      }
      if (method === 'consultant.advise') {
        // F-025: advice before Misato plans, on the consultant's local model; none when no consultant is set.
        // F-045: a specialist pilot chosen by the coordinator advises on its own model; cloud/other-provider only when Scrolls and stage allow.
        const pilot = params.pilot as
          | {
              id?: string;
              name: string;
              domain: string;
              model: string;
              route?: RouteName;
              provider?: string;
              stage?: Stage;
            }
          | undefined;
        const pick = models.roles?.consultant;
        if (configError || (!pilot && !pick)) return { advice: null };
        let on: Models;
        let askRoute: RouteName = 'local';
        let askPrivacy: Privacy = 'local-only';
        let req = params.request as string;
        let ctx = (params.context as Turn[] | undefined) ?? [];
        let tools = (params.tools as { name: string; about: string }[] | undefined) ?? [];
        let prev = params.previousAdvice as string | undefined;
        if (pilot) {
          const policy = home ? readScrolls(home).policy : defaultPolicy;
          const trust = params.tainted ? 'tainted' : 'trusted';
          const privacy = (params.privacy as Privacy | undefined) ?? 'local-only';
          const resolved = resolvePilotInference(
            {
              id: pilot.id ?? 'specialist',
              stage: pilot.stage ?? 'prototype',
              model: pilot.model,
              ...(pilot.route ? { route: pilot.route } : {}),
              ...(pilot.provider ? { provider: pilot.provider } : {}),
            },
            models,
            policy,
            { trust, privacy, hasCloudKey: Boolean(key) },
          );
          if (!resolved.allowed || !resolved.models)
            return { advice: null, error: resolved.reason ?? 'Pilot route disallowed.' };
          on = resolved.models;
          askRoute = resolved.route;
          if (askRoute === 'cloud') askPrivacy = 'any';
        } else {
          const consultantRoute = pick?.route ?? 'local';
          if (consultantRoute === 'local' && !models.local) return { advice: null };
          on = forRole(models, 'consultant');
          if (consultantRoute === 'cloud') {
            // F-154-T02: a cloud consultant receives the owner's question and Misato's plan context only: no tool
            // results marked private or local-only, no memory facts, no Grover data until F-156 lets the owner allow a
            // category by name. Tainted input never leaves the machine; a refused or failed route never falls back.
            const policy = home ? readScrolls(home).policy : defaultPolicy;
            const filtered = filterConsultantInput(
              { request: req, tainted: params.tainted === true, previousAdvice: prev, context: ctx, tools },
              policy,
              true,
            );
            if (!filtered.allowed) return { advice: null, error: 'Tainted input never goes to the cloud consultant.' };
            req = filtered.request;
            ctx = filtered.context;
            tools = filtered.tools;
            prev = filtered.previousAdvice;
            askRoute = 'cloud';
            askPrivacy = 'any';
          }
        }
        if (askRoute === 'cloud' && !cloudAllows(models.cloud, 'question'))
          return { advice: null, error: "Cloud route refused: the owner's question may not be sent to the cloud." };
        // F-154-T02 filters the consultant input (Scrolls); F-156-T02 then keeps only the categories the owner allows.
        const baseAsk = consultantAsk(
          req,
          askRoute === 'cloud' ? cloudTurns(ctx, models.cloud) : ctx,
          pilot,
          (params.bases as { id: string; name: string }[] | undefined) ?? [],
          tools,
          prev,
        );
        try {
          const reply = await run({ ...baseAsk, route: askRoute, privacy: askPrivacy }, on);
          if (pilot) {
            const advice = parseAdvice(reply.text);
            return advice ? { advice, model: reply.model } : { advice: null };
          }
          const c = parseConsult(reply.text);
          return {
            advice: c.advice ?? null,
            ...(c.advice ? { model: reply.model } : {}),
            ...(c.domain ? { domain: c.domain } : {}),
          };
        } catch (e) {
          return { advice: null, error: e instanceof ModelError ? e.message : 'Consultant failed.' };
        }
      }
      if (method === 'instrumentality.digest') {
        // Same route and model as Misato: the digest reads the owner's own conversations.
        if (configError) return { error: configError };
        const { route, subscribed } = plannedOn(models);
        if (!route) return { error: "No model route for Instrumentality (it uses Misato's)." };
        // F-156-T02: the digest reads whole conversations; on the cloud route only when the owner allows them.
        if (route === 'cloud' && !cloudAllows(models.cloud, 'conversation'))
          return {
            error:
              'Cloud route refused: conversations may not be sent to the cloud (nerv models cloud allow conversation).',
          };
        try {
          const asked = digestAsk(params.exchanges as Exchange[], language, route);
          const reply = subscribed ? await bySubscription(asked) : await run(asked, forRole(models, 'misato'));
          const digest = parseDigest(reply.text, factLimit((params.exchanges as Exchange[]).length));
          return digest ? { digest } : { error: 'The digest reply was not readable.' };
        } catch (e) {
          return { error: e instanceof ModelError ? e.message : 'Model route failed.' };
        }
      }
      if (method === 'orchestration.abort') {
        const callId = params.callId as string;
        const live = pieceCalls.get(callId);
        if (live) live.abort();
        else gaveUp.add(callId);
        // Only a call still on its way here can be missing: a few names are enough.
        if (gaveUp.size > 50) gaveUp.delete(gaveUp.values().next().value!);
        return {};
      }
      if (method === 'orchestration.turn') {
        const { callId, ...ask } = params as unknown as PieceModelAsk & { callId: string };
        const stop = new AbortController();
        if (gaveUp.delete(callId)) stop.abort();
        pieceCalls.set(callId, stop);
        try {
          return await pieceTurn(ask, stop.signal);
        } finally {
          pieceCalls.delete(callId);
        }
      }
      if (method === 'casper.verdict') {
        // No verdict is a valid answer: the gate then asks the owner. The reason says why, for the approval card.
        if (configError) return { verdict: null, error: configError };
        try {
          const reply = await run(casperAsk(params as unknown as CasperInput), forRole(models, 'casper'));
          const verdict = parseCasper(reply.text);
          return verdict ? { verdict } : { verdict: null, error: 'Casper reply was not a readable verdict.' };
        } catch (e) {
          return { verdict: null, error: e instanceof ModelError ? e.message : 'Model route failed.' };
        }
      }
      throw new RpcFault(-32601, 'Method not found.');
    };
    if (!tracked) return execute();
    const id = String(message?.id);
    const stop = new AbortController();
    calls.set(id, stop);
    context.call = { id, signal: stop.signal };
    const sortieId = typeof params.sortieId === 'string' ? { sortieId: params.sortieId } : {};
    const pilot = params.pilot as { name?: unknown } | undefined;
    const who: Omit<ThinkingStart, 'model'> | undefined =
      method === 'misato.step'
        ? { pilot: personas.names.misato, role: 'planner', ...sortieId }
        : method === 'consultant.advise' || method === 'orchestration.turn'
          ? { pilot: typeof pilot?.name === 'string' ? pilot.name : 'Generic pilot', role: 'consultant', ...sortieId }
          : method === 'casper.verdict'
            ? { pilot: 'Casper', role: 'casper', ...sortieId }
            : method === 'model.complete'
              ? { pilot: 'Ask', role: 'ask' }
              : undefined;
    const marked = <T>(fn: () => Promise<T>) => (who ? thinkingFor.run(who, fn) : fn());
    return marked(() =>
      accounting.run(context, async () => {
        try {
          return { value: await execute(), ...routed(method, who, params, context) };
        } catch (e) {
          return {
            failure: e instanceof RpcFault ? e.message : 'Model route failed.',
            ...routed(method, who, params, context),
          };
        } finally {
          calls.delete(id);
        }
      }),
    );
  }).then((reply) => {
    if (reply && process.connected) process.send?.(reply);
  });
});
function stop() {
  if (process.connected) process.disconnect();
}
process.on('disconnect', () => {
  void subscription.close();
  process.exitCode = 0;
});
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
process.send?.(READY);
