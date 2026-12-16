import { readConfig, saveTools } from './config.ts';
import {
  fingerprint as toolFingerprint,
  grantRefusal,
  isHttpServer,
  type ToolGrant,
  type McpServer,
  type McpTool,
} from './mcp.ts';

/** Parses `server/tool` or `server.tool` into `{ server, tool }`; returns null if malformed. */
export function parseServerTool(target: string | undefined): { server: string; tool: string } | null {
  if (!target) return null;
  const sep = target.includes('/') ? '/' : target.includes('.') ? '.' : '';
  if (!sep) return null;
  const at = target.indexOf(sep);
  const server = target.slice(0, at);
  const tool = target.slice(at + 1);
  if (!server || !tool || tool.includes('/')) return null;
  return { server, tool };
}

/** Formats the changed-description error with the exact pasteable `nerv tools grant` command. */
export function formatChangedGrantError(server: string, tool: string, effect = 'read', eva = '00'): string {
  return `${server}.${tool} description changed since it was granted: run nerv tools grant ${server}/${tool} --effect ${effect} --eva ${eva} (or nerv tools regrant).`;
}

export interface RegrantItem {
  server: string;
  tool: string;
  effect: ToolGrant['effect'];
  eva: ToolGrant['eva'];
}

export interface RegrantRefusal {
  server: string;
  tool: string;
  reason: string;
}

export interface RegrantResult {
  regranted: RegrantItem[];
  refused: RegrantRefusal[];
  missing: { server: string; tool: string }[];
  errors: { server: string; error: string }[];
}

/**
 * Regrants only the MCP tools whose description fingerprint changed since their grant, keeping each
 * grant's existing effect and EVA. Off servers and unchanged tools are left untouched.
 */
export async function regrantChangedTools(options: {
  home: string;
  listTools: (server: McpServer) => Promise<McpTool[]>;
}): Promise<RegrantResult> {
  const config = readConfig(options.home);
  const tools = config.tools ?? { mcp: [], grants: [] };
  const result: RegrantResult = { regranted: [], refused: [], missing: [], errors: [] };
  if (!tools.grants.length) return result;

  const byServer = new Map<string, ToolGrant[]>();
  for (const g of tools.grants) {
    const list = byServer.get(g.server) ?? [];
    list.push(g);
    byServer.set(g.server, list);
  }

  const updated = new Map<string, string>();
  for (const [serverId, grants] of byServer) {
    const srv = tools.mcp.find((s) => s.id === serverId);
    if (!srv || srv.off) continue;
    let current: McpTool[];
    try {
      current = await options.listTools(srv);
    } catch (e) {
      result.errors.push({ server: serverId, error: e instanceof Error ? e.message : 'could not list tools' });
      continue;
    }
    for (const g of grants) {
      const t = current.find((x) => x.name === g.tool);
      if (!t) {
        result.missing.push({ server: serverId, tool: g.tool });
        continue;
      }
      const fp = toolFingerprint(t);
      if (fp === g.fingerprint) continue;
      const no = grantRefusal(t, g.effect, g.eva, isHttpServer(srv), serverId);
      if (no) {
        result.refused.push({ server: serverId, tool: g.tool, reason: no });
        continue;
      }
      updated.set(`${serverId}/${g.tool}`, fp);
      result.regranted.push({ server: serverId, tool: g.tool, effect: g.effect, eva: g.eva });
    }
  }

  if (updated.size) {
    saveTools(options.home, {
      ...tools,
      grants: tools.grants.map((g) => {
        const nextFp = updated.get(`${g.server}/${g.tool}`);
        return nextFp ? { ...g, fingerprint: nextFp } : g;
      }),
    });
  }
  return result;
}

/** One-line-per-tool summary printed by `nerv tools regrant`. */
export function formatRegrantLines(result: RegrantResult): string[] {
  const lines: string[] = [];
  for (const r of result.regranted) {
    lines.push(`${r.server}/${r.tool} regranted (${r.effect} · EVA-${r.eva}).`);
  }
  for (const r of result.refused) {
    lines.push(`${r.server}/${r.tool} not regranted: ${r.reason}.`);
  }
  for (const e of result.errors) {
    lines.push(`${e.server}: could not list tools (${e.error}).`);
  }
  if (!lines.length) lines.push('No tool grants need regranting.');
  return lines;
}
