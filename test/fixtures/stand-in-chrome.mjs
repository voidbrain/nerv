#!/usr/bin/env node
// @ts-check
// B-606: a stand-in for Chrome that leaves a process behind: it answers the browser helper's calls with nothing, ends
// when asked to, and starts a process that goes on for a minute with Chrome's stderr. Its pid is written to HELD_PID.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { WebSocketServer } from 'ws';

const held = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
  detached: true,
  stdio: ['ignore', 'ignore', 'inherit'],
});
held.unref();
writeFileSync(String(process.env.HELD_PID), String(held.pid));
const server = new WebSocketServer({ host: '127.0.0.1', port: 0 }, () => {
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  process.stderr.write(`DevTools listening on ws://127.0.0.1:${port}/devtools\n`);
});
server.on('connection', (socket) => {
  socket.on('message', (raw) => {
    const { id } = JSON.parse(String(raw));
    socket.send(JSON.stringify({ id, result: { targetId: 't', sessionId: 's', result: { value: 'ok' } } }));
  });
});
process.once('SIGTERM', () => process.exit(0));
