/**
 * F-229: the bearer token a url MCP server asks for (Grover's hub since its B-031), kept in NERV's private key store
 * (`seat-keys/`, mode 600), never in config.json or Git. A token belongs to the server id and the host it was set for:
 * a server re-pointed to another host has none until the owner sets one, so a token never travels to a new host.
 */
import { existsSync } from 'node:fs';
import { readSeatKey, seatKeyPath, writeSeatKey } from './config.ts';
import { connect, isHttpServer, type McpConnection, type McpHttpServer, type McpServer } from './mcp.ts';

const keyId = (s: McpHttpServer) => `mcp-${s.id}@${new URL(s.url).host}`;

/** Printable ASCII with no space, so it fits a header and nothing can be smuggled after it. */
export function writeMcpToken(home: string, server: McpHttpServer, token: string): void {
  const clean = token.trim();
  if (!/^[\x21-\x7e]{16,1000}$/.test(clean))
    throw new Error('That does not look like a token (16 or more characters, no spaces): nothing was saved.');
  writeSeatKey(home, keyId(server), clean);
}

export function readMcpToken(home: string, server: McpHttpServer): string | undefined {
  return readSeatKey(home, keyId(server));
}

/** Whether a token is set, never any part of it. */
export function mcpTokenStatus(home: string, server: McpHttpServer): string {
  return `${server.id} token: ${existsSync(seatKeyPath(home, keyId(server))) ? 'set' : 'not set'}`;
}

/** The client for a configured server, with its token when it is a url server that has one. */
export function connectWithToken(home: string, server: McpServer, timeoutMs?: number): McpConnection {
  return connect(server, timeoutMs, isHttpServer(server) ? readMcpToken(home, server) : undefined);
}
