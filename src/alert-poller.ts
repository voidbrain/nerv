import type { AlertProducer } from './alerts.ts';
import { toolName } from './mcp.ts';
import type { ProcessClient } from './process-client.ts';
import type { ExternalTools } from './runtime-api.ts';

/** What reading one producer's alerts tool gave: its text, or why it could not be read. */
export type AlertToolRead = { text: string } | { error: string };

export interface AlertPollerHost {
  /** The producers to read now (config.json `alerts`, read on every tick so a change applies without a restart). */
  producers(): AlertProducer[];
  /** Calls the producer's granted tool through the MCP registry; an ungranted or suspended tool is an error. */
  read(producer: AlertProducer): Promise<AlertToolRead>;
  /** Hands the read to the ledger (src/store-alerts.ts), which diffs and delivers. */
  ingest(server: string, read: AlertToolRead): Promise<unknown>;
  now?(): number;
}

/**
 * F-122-T04: reads each producer at its own `pollSeconds`, whatever happens to delivery: quiet hours, a failing push or
 * Telegram never stop or slow a read, so a producer never mistakes a delivery problem for NERV not reading
 * (🚦 Coordinator SOLUTION.md, "Heartbeat and producer fallback"). Deterministic: no model reads an alert.
 */
export class AlertPoller {
  private readonly host: AlertPollerHost;
  private readonly next = new Map<string, number>();
  private readonly busy = new Set<string>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(host: AlertPollerHost) {
    this.host = host;
  }

  /** One pass: reads every producer whose time has come. Resolves when those reads are handed to the ledger. */
  async tick(): Promise<void> {
    const now = this.host.now?.() ?? Date.now();
    let producers: AlertProducer[];
    try {
      producers = this.host.producers();
    } catch {
      return;
    }
    await Promise.all(
      producers.map(async (p) => {
        if (this.busy.has(p.server) || (this.next.get(p.server) ?? 0) > now) return;
        this.busy.add(p.server);
        this.next.set(p.server, now + p.pollSeconds * 1000);
        try {
          const read = await this.host
            .read(p)
            .catch((e: unknown) => ({ error: e instanceof Error ? e.message : 'read failed' }));
          await this.host.ingest(p.server, read);
        } catch (e) {
          console.error(`Alerts: ${p.server} not recorded (${e instanceof Error ? e.message : 'failed'}).`);
        } finally {
          this.busy.delete(p.server);
        }
      }),
    );
  }

  start(everyMs = 5_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), everyMs);
    this.timer.unref?.();
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}

/**
 * Reads a producer's alerts tool as Misato's reads go: only a granted tool whose description still matches its grant
 * (F-123), through the tools process. Not granted, suspended or unreachable is a failed read, with F-123's reason.
 */
export async function readGrantedAlerts(
  p: AlertProducer,
  deps: { externalTools(): Promise<ExternalTools>; toolsProcess(): ProcessClient },
): Promise<AlertToolRead> {
  const name = toolName(p.server, p.tool);
  const tools = await deps.externalTools();
  const granted = tools.byName.get(name);
  if (!granted)
    return { error: tools.suspended.find((s) => s.name === name)?.why ?? `${name} is not granted: nerv tools grant` };
  const out = (await deps
    .toolsProcess()
    .call('tools.call', { server: p.server, tool: p.tool, args: {}, fingerprint: granted.fingerprint }, 30_000)
    .catch((e: unknown) => ({ error: e instanceof Error ? e.message : 'The tools process did not answer.' }))) as {
    text?: string;
    error?: string;
  };
  return out.error !== undefined ? { error: out.error.slice(0, 1000) } : { text: out.text ?? '' };
}
