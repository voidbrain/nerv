/**
 * F-131-T01: the owner's quick commands, `quickCommands` in config.json: a label for a button and the granted MCP read
 * it runs with fixed arguments. Pure shape validation; the grant checks and the run are in src/quick-command-run.ts
 * (docs/reviews/F-131-design-review.md, option B).
 */
import { MAX_ARGS_BYTES } from './ledger.ts';

export interface QuickCommand {
  id: string;
  label: string;
  server: string;
  tool: string;
  args: Record<string, unknown>;
}

export const QUICK_COMMAND_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_COMMANDS = 20;
const KEYS = ['id', 'label', 'server', 'tool', 'args'];

export function validateQuickCommands(value: unknown): QuickCommand[] {
  const fail = (why = ''): never => {
    throw new Error(
      `Invalid quick commands${why}: up to ${MAX_COMMANDS} of {"id": "shelf", "label": "Show shelf", "server": "notes", "tool": "show_shelf", "args": {}}.`,
    );
  };
  if (!Array.isArray(value) || value.length > MAX_COMMANDS) fail();
  const list = (value as unknown[]).map((v): QuickCommand => {
    const c = v as Record<string, unknown>;
    if (
      !c ||
      typeof c !== 'object' ||
      Array.isArray(c) ||
      Object.keys(c).some((k) => !KEYS.includes(k)) ||
      typeof c.id !== 'string' ||
      !QUICK_COMMAND_ID.test(c.id) ||
      typeof c.label !== 'string' ||
      !c.label.trim() ||
      c.label.length > 40 ||
      /[\u0000-\u001f<>]/.test(c.label) ||
      typeof c.server !== 'string' ||
      !NAME.test(c.server) ||
      typeof c.tool !== 'string' ||
      !NAME.test(c.tool) ||
      !c.args ||
      typeof c.args !== 'object' ||
      Array.isArray(c.args)
    )
      fail();
    // The Ledger's own bound on an action's arguments, so a saved command can always reach the gate.
    if (Buffer.byteLength(JSON.stringify(c.args)) > MAX_ARGS_BYTES)
      fail(`: ${c.id as string}'s args are over ${MAX_ARGS_BYTES} bytes`);
    return {
      id: c.id as string,
      label: (c.label as string).trim(),
      server: c.server as string,
      tool: c.tool as string,
      args: c.args as Record<string, unknown>,
    };
  });
  if (new Set(list.map((c) => c.id)).size !== list.length) fail(': each id once');
  return list;
}
