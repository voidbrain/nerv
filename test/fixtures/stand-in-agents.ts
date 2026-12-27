/**
 * F-174-T51: a stand-in for the terminal host and for the agents in it. No program runs: each terminal shows a prompt,
 * and a command typed there with an Enter is answered as the real program answered on 2026-12-27, when each was tried
 * once in an empty folder. A conversation exists once its program was started with its ID. `end()` ends the host and
 * every terminal with it, as an update does where the terminals live in the service.
 */
import type { HostEvent, HostLink, HostRequest } from '../../src/terminals.ts';

/** A shell that reads a line asks for paste marks (mode 2004). */
const PROMPT = '\x1b[?2004hready> ';

export class StandInAgents {
  /** The conversations there are, by ID. */
  readonly known = new Set<string>();
  /** Every command typed, with `\r` when it was run. */
  readonly typed: string[] = [];
  readonly opened: string[] = [];
  private hear: (e: HostEvent) => void = () => {};
  readonly start = (hear: (e: HostEvent) => void): HostLink => {
    this.hear = hear;
    return {
      send: (m) => this.take(m),
      stop: async () => this.say({ type: 'gone' }),
    };
  };
  end(): void {
    this.say({ type: 'gone' });
  }
  /** What a terminal shows. */
  print(id: string, text: string): void {
    this.say({ type: 'data', id, data: Buffer.from(text) });
  }
  private say(e: HostEvent): void {
    queueMicrotask(() => this.hear(e));
  }
  private take(m: HostRequest): void {
    if (m.type === 'close') this.say({ type: 'exit', id: m.id, code: 0 });
    if (m.type === 'open') {
      this.opened.push(m.id);
      this.say({ type: 'opened', id: m.id });
      this.print(m.id, PROMPT);
    }
    if (m.type !== 'input') return;
    const line = m.data.toString();
    if (!/^[a-z]+( |\r|$)/.test(line)) return;
    this.typed.push(line);
    this.print(m.id, line.replaceAll('\r', '\r\n'));
    if (line.endsWith('\r')) this.run(m.id, line.trim());
  }
  private run(id: string, line: string): void {
    const program = line.split(' ')[0]!;
    const start = / --session-id (\S+)$/.exec(line)?.[1];
    const again = / --resume (\S+)$/.exec(line)?.[1];
    const either = / --session (\S+)$/.exec(line)?.[1];
    const made = start ?? either;
    if (made) this.known.add(made);
    if (!again || this.known.has(again)) {
      this.say({ type: 'front', id, name: program });
      this.print(id, `${again ? 'Continuing' : 'Started'} ${again ?? made ?? program}\r\n`);
    } else if (program === 'qwen')
      // Its own list of conversations, with none in it; drawn in colour and broken at the window's width.
      this.print(id, `\x1b[1mChat Sessions (0)\x1b[0m\r\n No sessions found \x1b[33mmatching '${again.slice(0, 9)}\r\n ${again.slice(9)}'\x1b[0m`);
    else this.print(id, `No conversation found with session ID: ${again}\r\n${PROMPT}`);
  }
}
