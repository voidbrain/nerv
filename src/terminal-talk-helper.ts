/** F-174-T41: what src/nerv-talk runs: one request to this window's own socket (src/terminal-talk.ts), and its answer. */
import { connect } from 'node:net';
import { readFileSync } from 'node:fs';
import { USE, tooLong } from './terminal-talk-usage.ts';

const { NERV_TALK_AT: at, NERV_TALK_WINDOW: window } = process.env;
const [act, ...rest] = process.argv.slice(2);
const end = (code: number, text: string) => {
  (code ? process.stderr : process.stdout).write(`${text}\n`);
  process.exitCode = code;
};

if (!act || !['list', 'ask', 'wait', 'answer', 'connect'].includes(act)) end(act && act !== 'help' ? 1 : 0, USE);
else if (!at || !window) end(1, 'This terminal has no channel to another agent.');
else if (tooLong(act, rest)) end(1, tooLong(act, rest)!);
else {
  const timed = rest[0] === '--for';
  const words = (timed ? rest.slice(2) : rest).join(' ');
  const seconds = timed ? rest[1] : act === 'wait' ? words : undefined;
  const text = words === '-' ? readFileSync(0, 'utf8').trimEnd() : words;
  const socket = connect(at);
  let reply = '';
  socket.setEncoding('utf8');
  socket.on('connect', () => socket.write(`${JSON.stringify({ window, do: act, text, seconds })}\n`));
  socket.on('data', (data: string) => (reply += data));
  socket.on('error', () => {});
  socket.on('close', () => {
    if (!reply)
      return end(1, 'NERV does not answer: this window has ended, NERV is starting again, or the text is too long.');
    const { ok, text: said } = JSON.parse(reply) as { ok: boolean; text: string };
    end(ok ? 0 : 1, said);
  });
}
