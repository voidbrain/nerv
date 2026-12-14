/**
 * F-229: the bearer token a url MCP server asks for (Grover's hub since its B-031), kept in NERV's private key store
 * (`mcp-tokens/`, mode 600), never in config.json or Git. A token belongs to the server id and the host it was set for:
 * a server re-pointed to another host has none until the owner sets one, so a token never travels to a new host.
 */
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { privateEnough } from './config.ts';
import { connect, isHttpServer, type McpConnection, type McpHttpServer, type McpServer } from './mcp.ts';

/** Printable ASCII with no space, so it fits a header and nothing can be smuggled after it. */
const TOKEN = /^[\x21-\x7e]{16,1000}$/;
const dir = (home: string) => join(home, 'mcp-tokens');
// Server ids are [a-z0-9]; the host is encoded reversibly, so no two hosts share a file.
const tokenPath = (home: string, s: McpHttpServer) =>
  join(dir(home), `${s.id}@${encodeURIComponent(new URL(s.url).host)}`);

export function writeMcpToken(home: string, server: McpHttpServer, token: string): void {
  const clean = token.trim();
  if (!TOKEN.test(clean))
    throw new Error('That does not look like a token (16 or more characters, no spaces): nothing was saved.');
  mkdirSync(dir(home), { recursive: true, mode: 0o700 });
  chmodSync(dir(home), 0o700);
  const file = tokenPath(home, server);
  // An existing file keeps its mode on write: make it private before the token goes in.
  if (existsSync(file)) chmodSync(file, 0o600);
  writeFileSync(file, clean + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
}

/** The token, or undefined; a file others can read, or one that holds no token, is an error that names the fix. */
export function readMcpToken(home: string, server: McpHttpServer): string | undefined {
  const file = tokenPath(home, server);
  if (!existsSync(file)) return undefined;
  if (!privateEnough(file, 0o077))
    throw new Error(`The token file for ${server.id} must be private: chmod 600 ${file}`);
  const token = readFileSync(file, 'utf8').trim();
  if (!TOKEN.test(token))
    throw new Error(`The token file for ${server.id} holds no token: set it again with nerv tools token ${server.id}`);
  return token;
}

/** `tools remove`: every token kept for this server id, whatever host it was set for. */
export function removeMcpTokens(home: string, id: string): void {
  if (!existsSync(dir(home))) return;
  for (const name of readdirSync(dir(home)))
    if (name.startsWith(`${id}@`)) rmSync(join(dir(home), name), { force: true });
}

/** When the token was last set ('' for none): the tools process opens a new connection when it changes. */
export function mcpTokenStamp(home: string, server: McpServer): string {
  if (!isHttpServer(server)) return '';
  const file = tokenPath(home, server);
  return existsSync(file) ? String(statSync(file).mtimeMs) : '';
}

/** Whether a token is set, never any part of it. */
export function mcpTokenStatus(home: string, server: McpHttpServer): string {
  return `${server.id} token: ${existsSync(tokenPath(home, server)) ? 'set' : 'not set'}`;
}

/** The client for a configured server, with its token when it is a url server that has one. */
export function connectWithToken(home: string, server: McpServer, timeoutMs?: number): McpConnection {
  return connect(server, timeoutMs, isHttpServer(server) ? readMcpToken(home, server) : undefined);
}
