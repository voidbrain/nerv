#!/usr/bin/env node
// F-165-T01: may this push to main skip the heavy CI steps, because its exact tree already passed them? Writes
// `tree_passed` (true or false) to GITHUB_OUTPUT and the reason to the run's summary. Only a push to main whose merge is
// the tree its pull request or train run passed in full gives true; an error, a missing answer or any doubt gives false,
// and everything runs. The rule is bricks:B-084-T07's (voidbrain/bricks#608).
// The heavy steps are those whose `if` reads tree_passed in the workflow file. A skipped step leaves its job green, so
// the run's own steps are read, never only its result. Where a run may be partial (a matrix, a selection of tests, a
// called workflow), the full-suite job of the settings must have passed too.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The workflow's lines without comments, those outside every step, and its heavy steps with their lines and name. */
function readWorkflow(workflow) {
  const lines = workflow.split('\n').filter((line) => line.trim() && !/^\s*#/.test(line));
  const steps = [],
    outside = [];
  let step = null;
  for (const line of lines) {
    const dash = line.match(/^\s*(?=- )/)?.[0].length ?? null;
    const indent = line.match(/^\s*/)[0].length;
    // a list inside a step belongs to it; a line that is not deeper than its dash ends it
    if (step && indent <= step.dash) step = null;
    if (!step && dash !== null) steps.push((step = { dash, lines: [], name: null, if: '' }));
    if (!step) {
      outside.push(line);
      continue;
    }
    step.lines.push(line);
    const text = step.lines.length === 1 ? line.replace('- ', '  ') : line;
    const [, spaces, key, value] = text.match(/^(\s*)([\w-]+):\s*(.*)$/) ?? [];
    if (spaces?.length !== step.dash + 2) continue;
    if (key === 'name') step.name = value.replace(/\s+#.*$/, '').replace(/^(['"])(.*)\1$/, '$2');
    if (key === 'if') step.if = value;
  }
  return { lines, outside, heavy: steps.filter((s) => /tree_passed/.test(s.if)) };
}

/** The names of the steps whose `if` reads tree_passed. Throws on a use it cannot tie to a named step. */
export function heavySteps(workflow) {
  const { lines, heavy } = readWorkflow(workflow);
  let parent = '';
  const uses = lines.filter((line) => {
    if (/^ {0,4}\S/.test(line)) parent = line.trim();
    // only a job that publishes it may name it elsewhere: an input with this name goes to steps this tool cannot see
    return /tree_passed/.test(line) && !(parent === 'outputs:' && /^ {6}tree_passed: /.test(line));
  }).length;
  if (heavy.length !== uses || heavy.some(({ name }) => !name || name.includes('${{')))
    throw Error('tree_passed is read only in the one-line `if` of a step with a plain name');
  return heavy.map(({ name }) => name);
}

/** Why a green run of this workflow may have run only a part, or null. A step's name does not say how much it ran. */
export function mayBePartial(workflow, verification) {
  if (verification?.enabled !== true || verification.level !== 'records')
    return 'verification.level is not records, so a run may select its tests';
  const { lines, outside, heavy } = readWorkflow(workflow);
  if (lines.some((line) => /\b(strategy|matrix)["']?:/.test(line))) return 'the workflow has a matrix';
  if (lines.some((line) => /\buses:.*\.ya?ml\b/.test(line))) return 'the workflow calls another one';
  const other = [...outside, ...heavy.flatMap((step) => step.lines)].find((line) =>
    /\boutputs(\.(?!(records_only|tree_passed)\b)|\[)/.test(line),
  );
  if (other) return `a job or a heavy step reads another output (${other.trim()})`;
  // a pull request and a push differ in these; a job's own `if` only decides whether it runs, which the run itself shows
  let env = null;
  const inEnv = outside.filter((line) => {
    const indent = line.match(/^\s*/)[0].length;
    if (env !== null && indent <= env) env = null;
    if (env === null && /^\s*env:/.test(line)) env = indent;
    return env !== null;
  });
  const event = [...inEnv, ...heavy.flatMap((step) => step.lines)].find((line) =>
    /\bgithub(\.|\[\s*['"]|_)(event|base_ref|head_ref|ref)/i.test(line),
  );
  return event ? `a heavy step may run less for some events (${event.trim()})` : null;
}

/** The merged head when the checked-out merge has exactly its tree and landed on a main it already held, else null.
 * Without the second, the run may have tested the head with a change main has taken back since. */
export function testedHead(cwd = process.cwd()) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
  const [, main, head, ...more] = git('rev-list', '--parents', '-1', 'HEAD').split(' ');
  if (!head || more.length) return null;
  if (git('rev-parse', 'HEAD^{tree}') !== git('rev-parse', `${head}^{tree}`)) return null;
  return git('merge-base', main, head) === main ? head : null;
}

/** Whether this pull request run passed on `head` with every job and every heavy step run, none skipped, and with the
 * full-suite job when the settings name one. */
export function passedInFull(run, { total_count: total, jobs }, { head, repo, path, heavy, fullJob }) {
  const steps = jobs.flatMap((job) => job.steps ?? []);
  return (
    run.event === 'pull_request' &&
    run.status === 'completed' &&
    run.conclusion === 'success' &&
    run.head_sha === head &&
    run.path === path &&
    run.head_repository?.full_name === repo &&
    jobs.length > 0 &&
    jobs.length === total &&
    jobs.every((job) => job.conclusion === 'success') &&
    (!fullJob || jobs.some((job) => job.name === fullJob)) &&
    heavy.length > 0 &&
    heavy.every((name) => {
      const found = steps.filter((step) => step.name === name);
      return (
        found.length >= heavy.filter((other) => other === name).length &&
        found.every((step) => step.conclusion === 'success')
      );
    })
  );
}

/** The full run that passed this push's tree, or the reason there is none. */
export function passedRun(env = process.env, cwd = process.cwd()) {
  if (env.GITHUB_EVENT_NAME !== 'push' || env.GITHUB_REF !== 'refs/heads/main') return { reason: 'not a push to main' };
  const repo = env.GITHUB_REPOSITORY;
  const path = env.GITHUB_WORKFLOW_REF?.match(/\/(\.github\/workflows\/[\w.-]+)@/)?.[1];
  if (!repo || !path) return { reason: 'the repository or the workflow is not known' };
  const workflow = readFileSync(join(cwd, path), 'utf8');
  const { verification } = JSON.parse(readFileSync(join(cwd, '.harness.json'), 'utf8'));
  const heavy = heavySteps(workflow);
  const fullJob = verification?.fullJob;
  const partial = mayBePartial(workflow, verification);
  if (partial && !fullJob) return { reason: `${partial}, and verification.fullJob names no full-suite job` };
  const head = testedHead(cwd);
  if (!head) return { reason: 'the tree is not the one a pull request tested' };
  const api = (query) =>
    JSON.parse(
      execFileSync('gh', ['api', `repos/${repo}/actions/${query}`], {
        cwd,
        env,
        encoding: 'utf8',
        timeout: 30_000,
        maxBuffer: 64 * 1024 * 1024,
      }),
    );
  const file = path.split('/').at(-1);
  const { workflow_runs: runs } = api(`workflows/${file}/runs?event=pull_request&status=success&head_sha=${head}`);
  const run = runs.find((r) =>
    passedInFull(r, api(`runs/${r.id}/jobs?per_page=100`), { head, repo, path, heavy, fullJob }),
  );
  return run ? { run: run.id } : { reason: `no run passed ${head.slice(0, 8)} in full` };
}

const isMain = () => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
};
if (isMain()) {
  let result;
  try {
    result = passedRun();
  } catch (error) {
    result = { reason: `the check failed: ${String(error.stderr || error.message).trim()}` };
  }
  const line = result.run
    ? `This tree already passed: the heavy steps are skipped. Run ${result.run} passed every one of them on it.`
    : `Tree not known to have passed: ${result.reason}.`;
  console.log(line);
  const { GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: page } = process.env;
  if (output) appendFileSync(output, `tree_passed=${Boolean(result.run)}\n`);
  if (page && process.env.GITHUB_EVENT_NAME === 'push') appendFileSync(page, `\n${line}\n`);
}
