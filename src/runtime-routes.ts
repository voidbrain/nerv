import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ExplainCost, Explanation } from './change-explain.ts';
import { channelIsFresh, type ChannelState } from './channel-state.ts';
import { cloudAllows } from './cloud-privacy.ts';
import { checkCoordinatorLiveness, type CoordinatorLiveness } from './coordinator-liveness.ts';
import { readConfig, readModelKey } from './config.ts';
import { parsePrices, usageCost, type Price, type UsageObservation } from './model-usage.ts';
import { MODEL_TIMEOUT_MS, MODEL_TURN_MS, type Ask, type Reply, type RouteName } from './model.ts';
import { buildModelCatalogue, type ModelCatalogue } from './model-catalogue.ts';
import { detectOllama, ollamaUrlOf, planModels, type ModelChange, type ModelSetup } from './model-setup.ts';
import { writeModels } from './model-setup-store.ts';
import type { ProcessClient } from './process-client.ts';
import type { McpHealth } from './runtime-tools.ts';
import { FAILURES_FILE, failingReasons } from './failure-tracker.ts';
import { readGhVersion, type GhVersionReport } from './gh-version.ts';
import { githubLimit } from './github-limit.ts';
import { GithubSpend } from './github-spend.ts';
import { degradedReasons, type RouteHealth } from './route-health.ts';
import type { Method, ModelCall } from './rpc.ts';
import type { RuntimeInstrumentality } from './runtime-instrumentality.ts';

export interface RuntimeRoutesHost {
  readonly home?: string;
  readonly nervous: ProcessClient;
  readonly brain: ProcessClient;
  modelCall(
    method: Method,
    params: Record<string, unknown>,
    timeoutMs: number,
    onUsage?: (observation: UsageObservation | null) => void,
    model?: ModelCall,
  ): Promise<unknown>;
  scheduledHealth(): ReturnType<RuntimeInstrumentality['scheduledHealth']>;
  remoteEndpointDegraded(): string[];
  channelState(): ChannelState;
  /** F-110-T04: the Telegram freshness window, from the saved setting. */
  channelFreshMs(): number;
  /** B-148: each configured MCP server's tool count or why it cannot start. */
  mcpHealth(): Promise<McpHealth[]>;
  /** B-516-T14: reads which gh NERV starts and whether a newer one sits elsewhere; tests pass a fake. */
  readGh?: () => Promise<GhVersionReport>;
}

/**
 * Model setup/reloading, direct model ask, route health, and doctor diagnostics
 * extracted from Runtime (F-095-T03).
 */
export class RuntimeRoutes {
  private readonly host: RuntimeRoutesHost;
  private gh?: Promise<GhVersionReport>;

  constructor(host: RuntimeRoutesHost) {
    this.host = host;
  }

  async modelSetup(): Promise<ModelSetup> {
    if (!this.host.home) throw new Error('Model setup needs the data home.');
    const models = readConfig(this.host.home).models;
    let cloudKey: boolean;
    try {
      cloudKey = !!readModelKey(this.host.home);
    } catch {
      cloudKey = false;
    }
    return { models, cloudKey, ollama: await detectOllama(ollamaUrlOf(models)) };
  }

  async modelCatalogue(): Promise<ModelCatalogue> {
    if (!this.host.home) throw new Error('Model catalogue needs the data home.');
    const models = readConfig(this.host.home).models;
    let cloudKey: boolean;
    try {
      cloudKey = !!readModelKey(this.host.home);
    } catch {
      cloudKey = false;
    }
    // F-154-T03: the picker shows each cloud model's price only from the owner's snapshots; missing or invalid leaves it out.
    let prices: Price[];
    try {
      prices = parsePrices(JSON.parse(readFileSync(join(this.host.home, 'model-prices.json'), 'utf8')));
    } catch {
      prices = [];
    }
    return buildModelCatalogue(models, cloudKey, { prices });
  }

  async changeModels(change: ModelChange) {
    if (!this.host.home) throw new Error('Model setup needs the data home.');
    const current = readConfig(this.host.home).models;
    const ollama = await detectOllama(change.localUrl ?? ollamaUrlOf(current));
    writeModels(
      this.host.home,
      planModels(current, change, ollama.reachable ? ollama.models.map((m) => m.name) : undefined),
    );
    const result = await this.reloadModels();
    const code = change.cloud?.categories?.code;
    if (code) {
      const sortieId = await this.host.nervous.call('sorties.open', { title: `Cloud privacy: code ${code}` });
      await this.host.nervous.call('sorties.finish', { sortieId, status: result.error ? 'failed' : 'done' });
    }
    return result;
  }

  async reloadModels() {
    return (await this.host.brain.call('models.reload')) as { error?: string; kept?: boolean; models: unknown };
  }

  /** With `call` the caller waits for its turn at the model as long as it wants: it can stop. */
  async ask(ask: Ask, call?: ModelCall) {
    const timeoutMs = call ? MODEL_TURN_MS : MODEL_TIMEOUT_MS;
    return (await this.host.modelCall('model.complete', { ...ask }, timeoutMs, undefined, call)) as Reply;
  }

  /** F-216-T18: change-explanation model wiring: cloud permission check and counted cloud cost from usage + prices. */
  explainModel(): { cloudAllowed: () => boolean; ask: (ask: Ask, call?: ModelCall) => Promise<Explanation> } {
    const cloudConfig = () => {
      if (!this.host.home) return undefined;
      try {
        return readConfig(this.host.home).models.cloud;
      } catch {
        return undefined;
      }
    };
    const readPrices = (): Price[] => {
      if (!this.host.home) return [];
      try {
        return parsePrices(JSON.parse(readFileSync(join(this.host.home, 'model-prices.json'), 'utf8')));
      } catch {
        return [];
      }
    };
    return {
      cloudAllowed: () => {
        const cloud = cloudConfig();
        return Boolean(cloud?.enabled && cloudAllows(cloud, 'code'));
      },
      ask: async (ask: Ask, call?: ModelCall): Promise<Explanation> => {
        if (ask.route === 'cloud' && ask.category !== 'code')
          throw new Error('Cloud explanation requires category "code".');
        let observed: UsageObservation | null = null;
        const timeoutMs = call ? MODEL_TURN_MS : MODEL_TIMEOUT_MS;
        const reply = (await this.host.modelCall(
          'model.complete',
          { ...ask },
          timeoutMs,
          (o) => {
            observed = o;
          },
          call,
        )) as Reply;
        if (reply.route !== 'cloud') return { text: reply.text, model: reply.model };
        const priced = usageCost(observed, readPrices());
        let cost: ExplainCost | null = null;
        if (priced.status === 'estimated') {
          const rate = cloudConfig()?.eurPerUsd;
          cost =
            priced.price.currency === 'USD' && rate !== undefined
              ? { amount: priced.amount * rate, currency: 'EUR' }
              : { amount: priced.amount, currency: priced.price.currency };
        }
        return { text: reply.text, model: reply.model, cloud: true, cost };
      },
    };
  }

  /** The brain's view of the model routes (F-030); a brain that does not answer is itself the degraded reason. */
  async routes(): Promise<{ routes?: Record<RouteName, RouteHealth>; degraded: string[] }> {
    try {
      const p = (await this.host.brain.call('runtime.ping', {}, 2000)) as { routes?: Record<RouteName, RouteHealth> };
      return { ...(p.routes ? { routes: p.routes } : {}), degraded: p.routes ? degradedReasons(p.routes) : [] };
    } catch {
      return { degraded: ['brain process not answering: model-needing requests fail until it is back'] };
    }
  }

  async health() {
    await this.host.nervous.call('runtime.ping');
    const [r, s] = await Promise.all([this.routes(), this.host.scheduledHealth()]);
    return {
      integrityCheck: 'not-run',
      processes: {
        nervous: this.host.nervous.child.pid,
        brain: this.host.brain.child.pid,
        brainAlive: this.host.brain.child.connected,
      },
      ...r,
      ...s,
      degraded: [...r.degraded, ...s.degraded, ...this.host.remoteEndpointDegraded()],
    };
  }

  async doctor(options: { refresh?: boolean } = {}) {
    const channel = this.host.channelState();
    const [r, s, mcp, gh] = await Promise.all([
      this.routes(),
      this.host.scheduledHealth(),
      this.host.mcpHealth(),
      this.ghVersion(options.refresh === true),
    ]);
    return {
      channel,
      channelFresh: channelIsFresh(channel, Date.now(), this.host.channelFreshMs()),
      ...((await this.host.nervous.call('runtime.doctor')) as object),
      processes: {
        nervous: this.host.nervous.child.pid,
        brain: this.host.brain.child.pid,
        brainAlive: this.host.brain.child.connected,
      },
      ...(await this.host.brain.call('runtime.ping').then(
        (p) => {
          const ping = p as { models: unknown; firstToken: unknown };
          return { models: ping.models, firstToken: ping.firstToken };
        },
        () => ({ models: 'brain unavailable', firstToken: 'brain unavailable' }),
      )),
      ...r,
      ...s,
      degraded: [
        ...r.degraded,
        ...s.degraded,
        ...this.host.remoteEndpointDegraded(),
        ...mcp.flatMap((m) => ('error' in m ? [`MCP server ${m.server}: ${m.error}`] : [])),
        ...this.failing(),
      ],
      mcp,
      github: githubLimit.short(),
      githubSpend: new GithubSpend().report(),
      gh,
      localModels: await this.localModels(),
      ...(await this.coordinator()),
      agentLoop: 'not implemented',
    };
  }

  /** B-516-T14: read with the first report and again at Run doctor, never in each status read. */
  private ghVersion(refresh: boolean): Promise<GhVersionReport> {
    if (refresh || !this.gh) this.gh = (this.host.readGh ?? readGhVersion)();
    return this.gh;
  }

  /** F-204-T01: the Coordinator's checkout against its origin/main (fetched now), when config.json names it. */
  private async coordinator(): Promise<{ coordinator?: CoordinatorLiveness }> {
    let checkout: string | undefined;
    try {
      checkout = this.host.home ? readConfig(this.host.home).solution?.checkout : undefined;
    } catch {
      return {};
    }
    return checkout ? { coordinator: await checkCoordinatorLiveness(checkout, { fetch: true }) } : {};
  }

  /** B-161-T03: each repeat-failure class failing now (backup, push, update check), with its first failure time. */
  private failing(): string[] {
    if (!this.host.home) return [];
    let timeZone: string | undefined;
    try {
      timeZone = readConfig(this.host.home).timeZone;
    } catch {
      timeZone = undefined;
    }
    return failingReasons(join(this.host.home, FAILURES_FILE), timeZone);
  }

  /** F-037: the models this base can use on its local route (Ollama's list), for doctor; unknown without a data home. */
  private async localModels(): Promise<{ reachable: boolean; url: string; models: string[] } | undefined> {
    if (!this.host.home) return undefined;
    let url;
    try {
      url = ollamaUrlOf(readConfig(this.host.home).models);
    } catch {
      return undefined;
    }
    const found = await detectOllama(url);
    return { reachable: found.reachable, url: found.url, models: found.models.map((m) => m.name) };
  }
}
