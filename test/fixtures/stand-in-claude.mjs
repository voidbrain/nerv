#!/usr/bin/env node
// @ts-check
// F-154-T08: a stand-in for the claude program, never the real one. `mode.json` beside it says how it behaves; it writes
// what it was given to `log.jsonl` there.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const mode = () => (existsSync(join(here, 'mode.json')) ? JSON.parse(readFileSync(join(here, 'mode.json'), 'utf8')) : {});
const log = (/** @type {object} */ entry) => appendFileSync(join(here, 'log.jsonl'), JSON.stringify({ pid: process.pid, ...entry }) + '\n');
const say = (/** @type {object} */ line) => process.stdout.write(JSON.stringify(line) + '\n');
log({ start: process.argv.slice(2), env: process.env, cwd: process.cwd() });
process.on('exit', () => log({ end: true }));
process.on('SIGTERM', () => process.exit(143));
if (mode().oldProgram) {
  process.stderr.write("error: unknown option '--safe-mode'\n");
  process.exit(1);
}
const init = () =>
  say({ type: 'system', subtype: 'init', tools: [], mcp_servers: [], plugins: [], apiKeySource: 'none', ...mode().init });
const usage = { input_tokens: 2, output_tokens: 7, cache_read_input_tokens: 0, cache_creation_input_tokens: 90 };

for await (const text of createInterface({ input: process.stdin })) {
  const { uuid, message, request, request_id } = JSON.parse(text);
  const m = mode();
  if (request) {
    log({ request });
    if (m.usage === 'silent') continue;
    // The real program (2.1.358) keeps its limits to itself when all traffic but the question is off.
    const told = !process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC;
    const said = m.usage ? { subtype: 'success', response: { rate_limits: told ? m.usage : null } } : { subtype: 'error', error: 'unknown' };
    say({ type: 'control_response', response: { request_id, ...said } });
    continue;
  }
  log({ heard: message.content });
  if (message.content === '/clear') {
    if (m.neverReady) continue;
    if (m.hook) say({ type: 'system', subtype: 'hook_started' });
    if (!m.keeps) say({ type: 'conversation_reset' });
    init();
    say({ type: 'result', subtype: 'success', is_error: false, duration_api_ms: 0, result: '' });
    if (m.uninvited) setTimeout(() => say({ type: 'assistant', message: { content: [] } }), 20);
    continue;
  }
  init();
  if (m.crash === true || (m.crash === 'once' && readFileSync(join(here, 'log.jsonl'), 'utf8').split('"start"').length === 2))
    process.exit(1);
  // A helper of its own that outlives it, with the same output; it ends by itself.
  if (m.helper) spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { stdio: 'inherit' });
  if (m.silent) continue;
  if (m.limit) say({ type: 'rate_limit_event', rate_limit_info: m.limit });
  if (m.error) {
    say({ type: 'result', subtype: 'success', is_error: true, duration_api_ms: 1, result: m.error });
    continue;
  }
  await new Promise((done) => setTimeout(done, m.waitMs ?? 0));
  say({ type: 'stream_event', event: { delta: { type: 'text_delta', text: 'x' } } });
  say({ type: 'assistant', message: { model: 'claude-opus-5-6', content: [] } });
  const result = m.answer ?? JSON.stringify({ reply: 'From the subscription.' });
  say({ type: 'result', subtype: 'success', is_error: false, duration_api_ms: 5, result, usage, user_message_uuids: [uuid] });
}
