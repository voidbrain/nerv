/**
 * F-131-T01: a quick command runs as an owner action through the gate, reads only (docs/reviews/F-131-design-review.md,
 * option B): checks at save and at every run (registered server, granted, a read, not EVA-03, module on, tool listed
 * as granted), then a sortie, `actions.preview` (refused before `propose` unless Green with no intent check, so a
 * button never creates an approval card), the gate (ballot, single-use grant) and `callGrantedMcp`; the run closes
 * its own sortie. The answer comes back as the tool gave it; NERV builds no view of it.
 */
import { readConfig, saveQuickCommands as writeQuickCommands } from './config.ts';
import { toolName, type ToolsConfig } from './mcp.ts';
import type { Pattern } from './policy.ts';
import type { ProcessClient } from './process-client.ts';
import { validateQuickCommands, type QuickCommand } from './quick-commands.ts';
import type { ActReply, ExternalTools, OwnerAction } from './runtime-api.ts';
import { callGrantedMcp } from './runtime-tools.ts';

/** As long as the live index card waits for its reads. */
export const QUICK_RUN_TIMEOUT_MS = 20_000;

export type QuickCommandView = QuickCommand & { available: boolean; reason?: string };

/** What a run did: refused before any call (`ran` false, with why), or ran and answered or failed. */
export interface QuickRunReply {
  ran: boolean;
  sortieId?: string;
  reason?: string;
  result?: { text: string; structured?: unknown };
  error?: string;
}

export class UnknownQuickCommand extends Error {}

/** Why a command cannot run now, or undefined when it can. Never guessed: each reason names what is missing. */
export function unavailable(cmd: QuickCommand, tools: ToolsConfig | undefined, ext: ExternalTools): string | undefined {
  const name = toolName(cmd.server, cmd.tool);
  const server = tools?.mcp.find((s) => s.id === cmd.server);
  if (!server) return `no MCP server ${cmd.server} is registered`;
  const grant = tools!.grants.find((g) => g.server === cmd.server && g.tool === cmd.tool);
  if (!grant) return `${name} is not granted`;
  if (grant.effect !== 'read') return `${name} is granted as ${grant.effect}; a quick command runs only a read`;
  if (grant.eva === '03') return `${name} is granted for EVA-03, which needs a sandbox NERV does not have yet`;
  // An off module is suspended in `ext` with how to turn it on (pinned in test/modules.test.ts).
  if (!ext.byName.has(name))
    return ext.suspended.find((x) => x.name === name)?.why ?? `${cmd.server} does not offer ${cmd.tool} now`;
  return undefined;
}

export async function listQuickCommands(
  home: string,
  externalTools: (force: boolean) => Promise<ExternalTools>,
): Promise<QuickCommandView[]> {
  const config = readConfig(home);
  if (!config.quickCommands?.length) return [];
  const ext = await externalTools(true);
  return config.quickCommands.map((c) => {
    const reason = unavailable(c, config.tools, ext);
    return reason ? { ...c, available: false, reason } : { ...c, available: true };
  });
}

/**
 * Any admin (a dashboard session or a paired phone) may edit the list: acceptable only because it holds granted reads
 * alone. A new or changed command must be runnable now; one saved before and left as it was is kept, shown unavailable.
 */
export async function saveQuickCommands(
  home: string,
  value: unknown,
  externalTools: (force: boolean) => Promise<ExternalTools>,
): Promise<QuickCommandView[]> {
  const list = validateQuickCommands(value);
  const config = readConfig(home);
  const saved = new Set((config.quickCommands ?? []).map((c) => JSON.stringify(c)));
  const fresh = list.filter((c) => !saved.has(JSON.stringify(c)));
  if (fresh.length) {
    const ext = await externalTools(true);
    for (const c of fresh) {
      const why = unavailable(c, config.tools, ext);
      if (why) throw new Error(`Quick command ${c.id}: ${why}.`);
    }
  }
  writeQuickCommands(home, list);
  return listQuickCommands(home, externalTools);
}

export async function runQuickCommand(
  deps: {
    home: string;
    nervous: ProcessClient;
    toolsProcess: () => ProcessClient;
    externalTools: (force: boolean) => Promise<ExternalTools>;
    gate: (sortieId: string, action: OwnerAction) => Promise<ActReply>;
  },
  id: string,
  timeoutMs = QUICK_RUN_TIMEOUT_MS,
): Promise<QuickRunReply> {
  const config = readConfig(deps.home);
  const cmd = config.quickCommands?.find((c) => c.id === id);
  if (!cmd) throw new UnknownQuickCommand(`No quick command ${id}.`);
  const ext = await deps.externalTools(true);
  const why = unavailable(cmd, config.tools, ext);
  if (why) return { ran: false, reason: why };
  const name = toolName(cmd.server, cmd.tool);
  const request = `Quick command: ${cmd.label}`;
  const sortieId = (await deps.nervous.call('sorties.open', { title: request })) as string;
  const finish = (status: 'done' | 'failed', reply?: string) =>
    deps.nervous.call('sorties.finish', { sortieId, status, ...(reply ? { reply: reply.slice(0, 4000) } : {}) });
  try {
    const preview = (await deps.nervous.call('actions.preview', { sortieId, tool: name })) as {
      pattern: Pattern;
      effect: string;
      intent?: boolean;
    };
    if (preview.pattern !== 'green' || preview.intent || preview.effect !== 'read') {
      const reason = `${name} is Pattern ${preview.pattern}${preview.intent ? ' with an intent check' : ''}; a quick command runs only a Green read and never asks for an approval`;
      await finish('failed', reason);
      return { ran: false, sortieId, reason };
    }
    const acted = await deps.gate(sortieId, { request, tool: name, args: cmd.args, stage: 'production' });
    const granted = ext.byName.get(name);
    if (acted.outcome !== 'grant' || !acted.external || !granted) {
      const reason = acted.reason || `${name} was not granted`;
      // Scrolls or grants changed after the preview: a card or a grant the run will not use is stood down with the sortie.
      if (acted.outcome === 'approval' || acted.outcome === 'grant')
        await deps.nervous.call('sorties.spear', { id: sortieId, reason: reason.slice(0, 500) });
      else await finish('failed', reason);
      return { ran: false, sortieId, reason };
    }
    const out = await callGrantedMcp({
      nervous: deps.nervous,
      toolsProcess: deps.toolsProcess,
      sortieId,
      actionId: acted.actionId,
      tool: name,
      granted,
      args: cmd.args,
      timeoutMs,
    });
    if (out.error) {
      await finish('failed', out.error);
      return { ran: true, sortieId, error: out.error };
    }
    await finish('done');
    return {
      ran: true,
      sortieId,
      result: { text: out.text ?? '', ...(out.structured !== undefined ? { structured: out.structured } : {}) },
    };
  } catch (e) {
    await finish('failed', e instanceof Error ? e.message : 'The quick command failed.').catch(() => undefined);
    throw e;
  }
}
