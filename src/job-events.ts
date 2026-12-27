import { redactOutput, SplitSecrets } from './coding-job-output.ts';
/**
 * F-216-T01: one typed list of agent actions per coding job, parsed from a runner's own event stream: Claude Code
 * `--output-format stream-json` lines and the Agent SDK's messages (the same message shape). Stored bounded and
 * redacted beside the job's output. Pure logic, no framework imports.
 */

export type JobEventKind =
  'read' | 'edit' | 'write' | 'search' | 'command' | 'test' | 'git' | 'pr' | 'message' | 'waiting' | 'error';

export interface JobEvent {
  kind: JobEventKind;
  title: string;
  result?: {
    exitCode?: number;
    testsPassed?: number;
    testsFailed?: number;
    failing?: { name: string; message: string }[];
    pr?: number;
    /** How many files a search found. */
    files?: number;
  };
  details?: { command?: string; outputTail?: string; diff?: string; files?: string[] };
  start: string;
  end?: string;
  /** Events with the same key fold together in the job view (the tool and its target). */
  foldKey: string;
}

/** F-216-T02: a stored action as the page reads it: its number in the job, the same while it runs and once it ended. */
export type JobAction = JobEvent & { seq: number };

/** F-216-T02: the actions that are new or changed since a cursor, a part at a time. */
export interface JobActionsRead {
  actions: JobAction[];
  /** Where the next read starts. */
  cursor: number;
  /** The actions numbered up to this one were dropped by the bound. */
  earlier: number;
  /** More is waiting: read again from the cursor. */
  more: boolean;
  /** Why there are none, for a runner whose stream is not parsed. */
  reason?: string;
}

export const NOT_PARSED_REASON = 'actions not parsed for this runner';
const TAIL = 1000;
const TITLE = 300;
/** Files and failing tests listed per action. */
const LISTED = 20;
/** One part of a read, in bytes: within what the processes pass on (64 KB) and what the page holds (readOutputEvents). */
export const ACTIONS_PART = 32 * 1024;
const TEST_COMMAND = /\b(?:npm (?:run )?test|node --test|pytest|jest|vitest|cargo test|go test)\b/;
const SEARCH_TOOLS = new Set(['Grep', 'Glob']);

type Block = { type?: string; id?: string; name?: string; input?: Record<string, unknown>; text?: string } & {
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
};

interface Pending {
  name: string;
  input: Record<string, unknown>;
  start: string;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const resultText = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((c) => str((c as { text?: unknown } | null)?.text)).join('\n')
      : '';

/**
 * Test counts and failing tests (with the message that follows) from TAP, Node's own report ("ℹ pass 1") or NERV's
 * quiet one ("✖ tests 2, pass 1, fail 1"). A report with no count of these has none here: it is not "0 passed".
 */
function testResult(output: string): NonNullable<JobEvent['result']> {
  const count = (label: string) => {
    const m = new RegExp(`^(?:# |ℹ |[✖✔] tests \\d+, .*?\\b)${label} (\\d+)`, 'm').exec(output);
    return m ? Number(m[1]) : undefined;
  };
  const [passed, failed] = [count('pass'), count('fail')];
  const lines = output.split('\n');
  // Node names each failure twice: as it happens, and with its error in the list at the end.
  const list = lines.lastIndexOf('✖ failing tests:') + 1;
  const failing: { name: string; message: string }[] = [];
  lines.forEach((line, i) => {
    const after = lines[i + 1] ?? '';
    const tap = /^not ok \d+ - (.+)$/.exec(line.trim());
    const own = i >= list ? /^✖ (?!tests \d)(.+?)(?: \([\d.]+ms\))?$/.exec(line) : null;
    if (tap) failing.push({ name: tap[1]!, message: /^\s*(?:error|message):\s*'?(.*?)'?\s*$/.exec(after)?.[1] ?? '' });
    else if (own) failing.push({ name: own[1]!, message: /^\s+(.+)$/.exec(after)?.[1] ?? '' });
  });
  return {
    ...(passed === undefined ? {} : { testsPassed: passed }),
    ...(failed === undefined ? {} : { testsFailed: failed }),
    failing,
  };
}

/** The counts of a claude message that make its tokens, as the job's end adds them up (`parseAgentOutput`). */
const COUNTED = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'];

/** B-591-T02: one claude assistant message's usage, keyed by its id so later blocks replace, never add. */
export function claudeMessageUsage(
  message: unknown,
): { id: string; usage: Record<string, unknown>; tokens: number } | undefined {
  const m = message as { type?: unknown; message?: { id?: unknown; usage?: unknown } } | null;
  const id = str(m?.message?.id);
  const usage = m?.type === 'assistant' && id ? m.message?.usage : undefined;
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return undefined;
  const u = usage as Record<string, unknown>;
  const counts = COUNTED.map((name) => u[name]).filter(
    (n): n is number => Number.isSafeInteger(n) && (n as number) >= 0,
  );
  if (!counts.length) return undefined;
  return { id, usage: u, tokens: counts.reduce((a, b) => a + b, 0) };
}

export class JobEventParser {
  /** Lines that were not a valid event stream line. */
  skipped = 0;
  private pending = new Map<string, Pending>();
  private readonly now: () => string;
  /** The job's folder, from the stream's first message: paths inside it are shown from there. */
  private folder = '';
  /** F-216-T02: told each action, a tool call once when it starts and again when it ends, by its id. */
  private readonly told: ((event: JobEvent, id?: string) => void) | undefined;
  private readonly split = new SplitSecrets();
  /** F-216-T03: what each claude message reported as used; a message comes once a block, with the count so far. */
  private readonly used = new Map<string, number>();
  constructor(now: () => string = () => new Date().toISOString(), told?: (event: JobEvent, id?: string) => void) {
    this.now = now;
    this.told = told;
  }

  /** The tokens reported so far; 0 when none were. */
  get tokens(): number {
    return [...this.used.values()].reduce((a, b) => a + b, 0);
  }

  /** One stream-json line. A malformed line is skipped and counted. */
  feed(line: string): JobEvent[] {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.skipped++;
      return [];
    }
    return this.feedMessage(message);
  }

  /** One Agent SDK message, or a parsed stream-json line. */
  feedMessage(message: unknown): JobEvent[] {
    const m = message as {
      type?: string;
      cwd?: unknown;
      message?: { id?: unknown; usage?: Record<string, unknown> | null; content?: unknown };
    } | null;
    const report = claudeMessageUsage(message);
    if (report) this.used.set(report.id, report.tokens);
    if (m?.type === 'system' && str(m.cwd)) this.folder = `${str(m.cwd)}/`;
    const content = m?.message?.content;
    if (!Array.isArray(content) || (m?.type !== 'assistant' && m?.type !== 'user')) return [];
    const out: JobEvent[] = [];
    const add = (event: JobEvent, id?: string) => {
      out.push(event);
      this.told?.(event, id);
    };
    for (const block of content as (Block | null)[]) {
      if (!block) continue;
      if (block.type === 'text' && m?.type === 'assistant' && str(block.text).trim()) {
        const at = this.now();
        const title = redactOutput(this.split.next(str(block.text)).trim()).slice(0, 200);
        add({ kind: 'message', title, start: at, end: at, foldKey: 'message' });
      } else if (block.type === 'tool_use' && block.id) {
        const call = { name: str(block.name), input: block.input ?? {}, start: this.now() };
        this.pending.set(block.id, call);
        if (block.name === 'AskUserQuestion') {
          const at = this.now();
          add({ kind: 'waiting', title: 'Waiting for an answer', start: at, end: at, foldKey: 'waiting' });
        } else if (this.told) this.told(running(this.action(call, '', false)), block.id);
      } else if (block.type === 'tool_result' && block.tool_use_id) {
        const call = this.pending.get(block.tool_use_id);
        if (!call) continue;
        this.pending.delete(block.tool_use_id);
        add(this.action(call, resultText(block.content), block.is_error === true), block.tool_use_id);
      }
    }
    return out;
  }

  /** Calls that never got a result (the job ended first) become error actions. */
  finish(): JobEvent[] {
    const out = [...this.pending].map(([id, call]) => {
      const event: JobEvent = {
        kind: 'error',
        title: `${call.name}: no result`,
        start: call.start,
        end: this.now(),
        foldKey: `${call.name}:error`,
      };
      this.told?.(event, id);
      return event;
    });
    this.pending.clear();
    return out;
  }

  private inside(text: string): string {
    return this.folder ? text.replaceAll(this.folder, '') : text;
  }

  private action(call: Pending, output: string, isError: boolean): JobEvent {
    const base = { start: call.start, end: this.now() };
    // B-550-T02: hidden before the cut, which could leave half a secret no pattern knows.
    const tail = redactOutput(output).slice(-TAIL);
    const file = this.inside(str(call.input.file_path) || str(call.input.path));
    const files = file ? [file] : undefined;
    // A search: where it looked, unless that is the whole folder, and the count claude's Grep says itself: its first
    // words, its last line, or all it says. Between them stand the files' own words.
    const where = file && `${file}/` !== this.folder ? file : str(call.input.glob);
    const found =
      /^Found (\d+) files?\b|\nFound \d+ total occurrences? across (\d+) files?\.?\s*$|^No files found\s*$/.exec(
        output,
      );
    switch (call.name) {
      case 'Read':
        return { ...base, kind: 'read', title: `Read ${file}`, details: { files }, foldKey: `read:${file}` };
      case 'Edit':
      case 'MultiEdit':
        return {
          ...base,
          kind: 'edit',
          title: `Edit ${file}`,
          details: {
            files,
            diff: redactOutput(`-${str(call.input.old_string)}\n+${str(call.input.new_string)}`).slice(0, TAIL),
          },
          foldKey: `edit:${file}`,
        };
      case 'Write':
        return { ...base, kind: 'write', title: `Write ${file}`, details: { files }, foldKey: `write:${file}` };
      case 'Bash':
        return this.command(call, base, output, tail, isError);
      default:
        return SEARCH_TOOLS.has(call.name)
          ? {
              ...base,
              kind: 'search',
              title: `${call.name} ${str(call.input.pattern)}`,
              ...(found ? { result: { files: Number(found[1] ?? found[2] ?? 0) } } : {}),
              details: { ...(where ? { files: [where] } : {}), outputTail: tail },
              foldKey: `search:${call.name}`,
            }
          : {
              ...base,
              kind: isError ? 'error' : 'command',
              title: call.name,
              details: { outputTail: tail },
              foldKey: `${call.name}:tool`,
            };
    }
  }

  private command(
    call: Pending,
    base: { start: string; end: string },
    output: string,
    tail: string,
    isError: boolean,
  ): JobEvent {
    const command = this.inside(str(call.input.command));
    const details = { command, outputTail: tail };
    const exitCode = isError ? 1 : 0;
    const pr = /\/pull\/(\d+)/.exec(output);
    if (/^\s*gh pr\b/.test(command))
      return {
        ...base,
        kind: 'pr',
        title: command,
        result: { exitCode, ...(pr ? { pr: Number(pr[1]) } : {}) },
        details,
        foldKey: 'pr',
      };
    if (TEST_COMMAND.test(command))
      return {
        ...base,
        kind: 'test',
        title: command,
        result: { exitCode, ...testResult(output) },
        details,
        foldKey: 'test',
      };
    return {
      ...base,
      kind: /^\s*git\b/.test(command) ? 'git' : 'command',
      title: command,
      result: { exitCode },
      details,
      foldKey: /^\s*git\b/.test(command) ? 'git' : 'command',
    };
  }
}

/** An action whose call has not answered yet: no end, no result, no output. */
function running({ end: _end, result: _result, details, ...event }: JobEvent): JobEvent {
  const { outputTail: _tail, ...known } = details ?? {};
  return { ...event, ...(Object.keys(known).length ? { details: known } : {}) };
}

/** Events of one runner's stream lines; runners with no parsed stream keep their raw output, with the reason. */
export function parseRunnerEvents(
  agent: string,
  lines: string[],
  now?: () => string,
): { events: JobEvent[]; skipped: number; reason?: string } {
  if (agent !== 'claude' && agent !== 'claude-sdk') return { events: [], skipped: 0, reason: NOT_PARSED_REASON };
  const parser = new JobEventParser(now);
  const events = lines.flatMap((l) => parser.feed(l));
  events.push(...parser.finish());
  return { events, skipped: parser.skipped };
}

export interface JobEventsView {
  events: JobEvent[];
  /** How many older actions were folded away by the bound. */
  earlier: number;
  marker?: string;
}

/** A job's events, bounded by a count and a byte cap (oldest folded), each cut to size, redacted like the job's output. */
export class JobEvents {
  private kept: { seq: number; change: number; id?: string; event: JobEvent; bytes: number }[] = [];
  /** The last action's number, and the last change's: both only grow. */
  private seq = 0;
  private change = 0;
  private earlier = 0;
  private bytes = 0;
  private readonly maxCount: number;
  private readonly maxBytes: number;
  constructor(bounds: { maxCount?: number; maxBytes?: number } = {}) {
    this.maxCount = bounds.maxCount ?? 500;
    this.maxBytes = bounds.maxBytes ?? 256 * 1024;
  }

  /** `id`: the call the action belongs to; told again with the same one, the action changes in its place. */
  add(event: JobEvent, id?: string): void {
    let listed = LISTED;
    let clean = redactEvent(event, listed);
    // A part holds at least one action whole: one too large for it, with its odd characters, lists fewer.
    while (size(clean) > ACTIONS_PART && listed) clean = redactEvent(event, (listed >>= 1));
    const bytes = size(clean);
    const known = id === undefined ? undefined : this.kept.find((k) => k.id === id);
    if (known) {
      this.bytes += bytes - known.bytes;
      Object.assign(known, { event: clean, bytes, change: ++this.change });
    } else {
      this.kept.push({
        seq: ++this.seq,
        change: ++this.change,
        ...(id === undefined ? {} : { id }),
        event: clean,
        bytes,
      });
      this.bytes += bytes;
    }
    while (this.kept.length > 1 && (this.kept.length > this.maxCount || this.bytes > this.maxBytes)) {
      this.bytes -= this.kept.shift()!.bytes;
      this.earlier++;
    }
  }

  /** F-216-T02: what is new or changed after `cursor`, oldest change first, up to one part. */
  since(cursor: number): JobActionsRead {
    const { changes: _, ...read } = this.changesSince(cursor);
    return read;
  }

  /** `since`, with the number of each action's last change, for the store: a reader's cursor goes on from it. */
  changesSince(cursor: number): JobActionsRead & { changes: number[] } {
    const changed = this.kept.filter((k) => k.change > cursor).sort((a, b) => a.change - b.change);
    let total = 0;
    const part = changed.filter((k) => (total += k.bytes) <= ACTIONS_PART);
    return {
      actions: part.map((k) => ({ seq: k.seq, ...k.event })),
      changes: part.map((k) => k.change),
      cursor: part.at(-1)?.change ?? cursor,
      earlier: this.earlier,
      more: part.length < changed.length,
    };
  }

  read(): JobEventsView {
    return {
      events: this.kept.map((k) => k.event),
      earlier: this.earlier,
      ...(this.earlier ? { marker: `${this.earlier} earlier actions` } : {}),
    };
  }
}

const size = (e: JobEvent): number => Buffer.byteLength(JSON.stringify(e));

function redactEvent(e: JobEvent, listed: number): JobEvent {
  const d = e.details;
  const r = e.result;
  return {
    ...e,
    title: redactOutput(e.title).slice(0, TITLE),
    foldKey: redactOutput(e.foldKey).slice(0, TITLE),
    ...(d
      ? {
          details: {
            ...(d.command !== undefined ? { command: redactOutput(d.command).slice(0, TAIL) } : {}),
            ...(d.outputTail !== undefined ? { outputTail: redactOutput(d.outputTail).slice(-TAIL) } : {}),
            ...(d.diff !== undefined ? { diff: redactOutput(d.diff).slice(0, TAIL) } : {}),
            ...(d.files ? { files: d.files.slice(0, listed).map((f) => redactOutput(f).slice(0, TITLE)) } : {}),
          },
        }
      : {}),
    ...(r?.failing
      ? {
          result: {
            ...r,
            failing: r.failing.slice(0, listed).map((f) => ({
              name: redactOutput(f.name).slice(0, TITLE),
              message: redactOutput(f.message).slice(0, TITLE),
            })),
          },
        }
      : {}),
  };
}
