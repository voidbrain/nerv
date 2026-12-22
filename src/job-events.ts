import { redactOutput } from './coding-job-output.ts';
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
  };
  details?: { command?: string; outputTail?: string; diff?: string; files?: string[] };
  start: string;
  end?: string;
  /** Events with the same key fold together in the job view (the tool and its target). */
  foldKey: string;
}

export const NOT_PARSED_REASON = 'actions not parsed for this runner';
const TAIL = 1000;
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
      ? content.map((c) => str((c as { text?: unknown }).text)).join('\n')
      : '';

/** Test counts and failing tests (with the message that follows) from TAP-style output. */
function testResult(output: string): NonNullable<JobEvent['result']> {
  const count = (label: string) => {
    const m = new RegExp(`^# ${label} (\\d+)`, 'm').exec(output);
    return m ? Number(m[1]) : 0;
  };
  const lines = output.split('\n');
  const failing: { name: string; message: string }[] = [];
  lines.forEach((line, i) => {
    const m = /^not ok \d+ - (.+)$/.exec(line.trim());
    if (!m) return;
    const next = /^\s*(?:error|message):\s*'?(.*?)'?\s*$/.exec(lines[i + 1] ?? '');
    failing.push({ name: m[1]!, message: next?.[1] ?? '' });
  });
  return { testsPassed: count('pass'), testsFailed: count('fail'), failing };
}

export class JobEventParser {
  /** Lines that were not a valid event stream line. */
  skipped = 0;
  private pending = new Map<string, Pending>();
  private readonly now: () => string;
  constructor(now: () => string = () => new Date().toISOString()) {
    this.now = now;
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
    const m = message as { type?: string; message?: { content?: unknown } } | null;
    const content = m?.message?.content;
    if (!Array.isArray(content) || (m?.type !== 'assistant' && m?.type !== 'user')) return [];
    const out: JobEvent[] = [];
    for (const block of content as Block[]) {
      if (block.type === 'text' && m?.type === 'assistant' && block.text?.trim()) {
        const at = this.now();
        const title = redactOutput(block.text.trim()).slice(0, 200);
        out.push({ kind: 'message', title, start: at, end: at, foldKey: 'message' });
      } else if (block.type === 'tool_use' && block.id) {
        this.pending.set(block.id, { name: str(block.name), input: block.input ?? {}, start: this.now() });
        if (block.name === 'AskUserQuestion') {
          const at = this.now();
          out.push({ kind: 'waiting', title: 'Waiting for an answer', start: at, end: at, foldKey: 'waiting' });
        }
      } else if (block.type === 'tool_result' && block.tool_use_id) {
        const call = this.pending.get(block.tool_use_id);
        if (!call) continue;
        this.pending.delete(block.tool_use_id);
        out.push(this.action(call, resultText(block.content), block.is_error === true));
      }
    }
    return out;
  }

  /** Calls that never got a result (the job ended first) become error actions. */
  finish(): JobEvent[] {
    const out = [...this.pending.values()].map((call) => ({
      kind: 'error' as const,
      title: `${call.name}: no result`,
      start: call.start,
      end: this.now(),
      foldKey: `${call.name}:error`,
    }));
    this.pending.clear();
    return out;
  }

  private action(call: Pending, output: string, isError: boolean): JobEvent {
    const base = { start: call.start, end: this.now() };
    // B-550-T02: hidden before the cut, which could leave half a secret no pattern knows.
    const tail = redactOutput(output).slice(-TAIL);
    const file = str(call.input.file_path) || str(call.input.path);
    const files = file ? [file] : undefined;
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
              details: { outputTail: tail },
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
    const command = str(call.input.command);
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

/** A job's events, bounded by a count and a byte cap (oldest folded), redacted like the job's output. */
export class JobEvents {
  private kept: { event: JobEvent; bytes: number }[] = [];
  private earlier = 0;
  private bytes = 0;
  private readonly maxCount: number;
  private readonly maxBytes: number;
  constructor(bounds: { maxCount?: number; maxBytes?: number } = {}) {
    this.maxCount = bounds.maxCount ?? 500;
    this.maxBytes = bounds.maxBytes ?? 256 * 1024;
  }

  add(event: JobEvent): void {
    const clean = redactEvent(event);
    const bytes = JSON.stringify(clean).length;
    this.kept.push({ event: clean, bytes });
    this.bytes += bytes;
    while (this.kept.length > 1 && (this.kept.length > this.maxCount || this.bytes > this.maxBytes)) {
      this.bytes -= this.kept.shift()!.bytes;
      this.earlier++;
    }
  }

  read(): JobEventsView {
    return {
      events: this.kept.map((k) => k.event),
      earlier: this.earlier,
      ...(this.earlier ? { marker: `${this.earlier} earlier actions` } : {}),
    };
  }
}

function redactEvent(e: JobEvent): JobEvent {
  const d = e.details;
  const r = e.result;
  return {
    ...e,
    title: redactOutput(e.title),
    ...(d
      ? {
          details: {
            ...(d.command !== undefined ? { command: redactOutput(d.command) } : {}),
            ...(d.outputTail !== undefined ? { outputTail: redactOutput(d.outputTail) } : {}),
            ...(d.diff !== undefined ? { diff: redactOutput(d.diff) } : {}),
            ...(d.files ? { files: d.files.map(redactOutput) } : {}),
          },
        }
      : {}),
    ...(r?.failing
      ? {
          result: {
            ...r,
            failing: r.failing.map((f) => ({ name: redactOutput(f.name), message: redactOutput(f.message) })),
          },
        }
      : {}),
  };
}
