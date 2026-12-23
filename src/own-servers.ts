/**
 * B-585: the MCP servers the owner says are theirs, by `nerv tools mine ID` in a terminal. Text from such a server is
 * the owner's own data for one rule only: a change inside NERV after reading it needs no card (`Ledger.outsideText`).
 * It grants nothing and changes no other rule. A mark belongs to the server's address and is void when that changes.
 * Kept beside config.json, never in it: an older NERV refuses settings it does not know, and must still start after an
 * update rolls back.
 */
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { privateEnough, readConfig } from './config.ts';
import { isHttpServer, serverLabel, type McpServer } from './mcp.ts';

export const OWN_SERVERS_FILE = 'own-servers.json';
/** The server's address: its URL, or its command and arguments exactly. */
const address = (s: McpServer) => (isHttpServer(s) ? s.url : JSON.stringify([s.command, ...s.args]));

/** The stored marks, server id to address; a missing or unreadable file, or one others can write, marks nothing. */
function marks(home: string): Map<string, string> {
  const file = join(home, OWN_SERVERS_FILE);
  try {
    if (!privateEnough(file, 0o022)) return new Map();
    const entries = Object.entries(JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>);
    return new Map(entries.filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch {
    return new Map();
  }
}
function save(home: string, value: Map<string, string>): void {
  const file = join(home, OWN_SERVERS_FILE);
  if (!value.size) return rmSync(file, { force: true });
  // A write cut short leaves a file that marks nothing, so NERV asks again.
  writeFileSync(file, JSON.stringify(Object.fromEntries(value), null, 2) + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
}

/** The ids of the servers marked as the owner's whose address is still the marked one. */
export function ownServers(home: string, servers: McpServer[] = readConfig(home).tools?.mcp ?? []): Set<string> {
  const marked = marks(home);
  return new Set(servers.filter((s) => marked.get(s.id) === address(s)).map((s) => s.id));
}

/** Marks a server after the owner typed its name in a real terminal; anything else throws and changes nothing. */
export async function markOwnServer(
  home: string,
  id: string,
  io: { interactive: boolean; ask: (question: string) => Promise<string> },
): Promise<void> {
  const server = readConfig(home).tools?.mcp.find((s) => s.id === id);
  if (!server) throw new Error(`No MCP server ${id}: nerv tools lists them. Nothing was changed.`);
  if (!io.interactive) throw new Error('Only you can mark a server as yours, in a terminal. Nothing was changed.');
  const typed = await io.ask(
    `${id} · ${serverLabel(server)}\nAfter reading from it, NERV makes changes inside itself without asking you. Mark it only if you run it yourself.\nType ${id} to mark it as yours: `,
  );
  if (typed.trim() !== id) throw new Error('The name does not match: nothing was changed.');
  save(home, marks(home).set(id, address(server)));
}

/** Removes the mark; true when there was one. */
export function unmarkOwnServer(home: string, id: string): boolean {
  const kept = marks(home);
  const had = kept.delete(id);
  if (had) save(home, kept);
  return had;
}
