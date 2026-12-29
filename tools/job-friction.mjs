// @ts-check
// F-258-T06: what NERV's queue jobs try in vain and what they repeat by hand, from their Claude Code transcripts.
// A refused call costs a whole turn; a command that most jobs run is one NERV can run itself. Read-only. Privacy: tool,
// program and script names only, never arguments, paths or text (as job-tokens.mjs).
// Usage: npm run job:friction -- [--days N] [--check]   (--check fails on a finding; default: the last 7 days)
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandName, findTranscripts } from './job-tokens.mjs';

/** The owner's rule, 2026-12-29: what a script can do is not done by hand. Above these a person or a keeper acts. */
export const LIMITS = { refusedPercent: 5, reasonJobsPercent: 10, byHandJobsPercent: 50, minimumJobs: 10 };
/** Commands that answer a question or are the work itself: every job may run them. */
const ASKED = /^(git .*|node|node --test|npm test|npm run (code:map|new))$/;

/** @typedef {{ tool: string, name: string, error?: string }} Call */

/** @param {string} file @returns {Call[]} */
export function readCalls(file) {
  /** @type {Call[]} */
  const calls = [];
  /** @type {Map<string, Call>} */
  const byId = new Map();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.includes('"tool_use')  && !line.includes('"tool_result')) continue;
    let content;
    try {
      content = JSON.parse(line)?.message?.content;
    } catch {
      continue; // a line cut off by a stopped job
    }
    for (const b of Array.isArray(content) ? content : []) {
      if (b.type === 'tool_use') {
        const call = { tool: String(b.name), name: b.name === 'Bash' ? commandName(b.input?.command ?? '') : '' };
        calls.push(call);
        byId.set(b.id, call);
      } else if (b.type === 'tool_result' && b.is_error) {
        const call = byId.get(b.tool_use_id);
        if (call) call.error = typeof b.content === 'string' ? b.content : JSON.stringify(b.content);
      }
    }
  }
  return calls;
}

/** @param {Call} call @returns {string | undefined} why the call never ran; undefined when it ran */
function refusal({ tool, name, error }) {
  if (!error) return undefined;
  const program = name.split(' ')[0] || 'none';
  if (/No such tool available/.test(error)) return `${tool}: no such tool`;
  if (/haven't granted it/.test(error)) return `${tool}: not allowed`;
  if (!/hook error/.test(error)) return undefined;
  if (/one simple command/.test(error)) return `${tool}: more than one simple command`;
  if (/not on a job's command list/.test(error)) return `${tool}: not on the command list (${program})`;
  if (/no node_modules yet/.test(error)) return `${tool}: packages not installed yet`;
  if (/outside the job's worktree/.test(error)) return `${tool}: outside the worktree`;
  return `${tool}: refused (${program})`;
}

/** @param {Call[][]} jobs */
export function report(jobs) {
  /** @type {Map<string, { calls: number, jobs: Set<number> }>} */
  const reasons = new Map();
  /** @type {Map<string, number>} jobs that ran a command, by its name */
  const rows = new Map();
  let calls = 0;
  let refused = 0;
  let failed = 0;
  jobs.forEach((job, i) => {
    calls += job.length;
    for (const call of job) {
      const why = refusal(call);
      if (!why) {
        if (call.error) failed += 1;
        continue;
      }
      refused += 1;
      const r = reasons.get(why) ?? { calls: 0, jobs: new Set() };
      r.calls += 1;
      r.jobs.add(i);
      reasons.set(why, r);
    }
    for (const name of new Set(job.filter((c) => c.tool === 'Bash' && !refusal(c)).map((c) => c.name)))
      if (name && !ASKED.test(name)) rows.set(name, (rows.get(name) ?? 0) + 1);
  });
  const byHand = [...rows]
    .filter(([, n]) => (100 * n) / jobs.length >= LIMITS.byHandJobsPercent)
    .sort((a, b) => b[1] - a[1])
    .map(([command, n]) => ({ command, jobs: n }));
  return {
    jobs: jobs.length,
    calls,
    refused,
    failed,
    reasons: [...reasons]
      .map(([reason, r]) => ({ reason, calls: r.calls, jobs: r.jobs.size }))
      .sort((a, b) => b.calls - a.calls),
    byHand,
  };
}

/** @param {ReturnType<typeof report>} r @returns {string[]} */
export function findings(r) {
  if (r.jobs < LIMITS.minimumJobs) throw Error(`Only ${r.jobs} job(s) in the window: no job count to judge by`);
  const percent = (/** @type {number} */ part, /** @type {number} */ all) => (all ? Math.round((100 * part) / all) : 0);
  const out = [];
  if (percent(r.refused, r.calls) > LIMITS.refusedPercent)
    out.push(`${percent(r.refused, r.calls)}% of the calls were refused (limit ${LIMITS.refusedPercent}%)`);
  for (const x of r.reasons)
    if (percent(x.jobs, r.jobs) > LIMITS.reasonJobsPercent)
      out.push(`${x.reason}: ${x.jobs} of ${r.jobs} jobs, ${x.calls} calls: give the job what it needs, or tell it`);
  for (const x of r.byHand)
    out.push(`by hand in ${x.jobs} of ${r.jobs} jobs: ${x.command}: NERV can run it before or after the job`);
  return out;
}

/** @param {string[]} args */
function main(args) {
  const at = args.indexOf('--days');
  const days = at < 0 ? 7 : Number(args[at + 1]);
  if (!(days > 0)) throw Error('--days takes a number of days');
  const files = findTranscripts(join(homedir(), '.claude', 'projects'), days);
  const r = report(files.map((f) => readCalls(typeof f === 'string' ? f : f.file)));
  console.log(`${r.jobs} jobs in ${days} day(s): ${r.calls} calls, ${r.refused} refused, ${r.failed} ran and failed`);
  const found = findings(r);
  for (const f of found) console.log(`- ${f}`);
  if (args.includes('--check') && found.length) process.exitCode = 1;
}

const isMain = () => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
};
if (isMain()) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
}
