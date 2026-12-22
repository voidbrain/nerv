// @ts-check
// F-264-T01: has the tree of this push to main already passed CI complete? Read from the jobs of the run that went with
// its pull request or train, never assumed. Any doubt (no run, another tree, a job missing, skipped or red, or a run that
// was not the complete suite) answers "no" and main runs everything.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * The jobs a push to main would run for this plan, by name.
 * @param {{ full: boolean, unit: boolean, frontend: boolean }} plan
 */
export function requiredJobs(plan) {
  const names = ['plan', 'checks', 'validate', 'windows', 'windows-1'];
  if (plan.full || plan.unit) names.push('tests', 'tests-1');
  if (plan.full) names.push('tests-2', 'tests-3', 'tests-4', 'windows-2', 'windows-3');
  if (plan.frontend) names.push('browser-extended', 'browser-extended-1', 'browser-extended-2');
  return names;
}

/**
 * @param {{
 *   tree: string,
 *   plan: { full: boolean, unit: boolean, frontend: boolean },
 *   candidates: { sha: string, tree: string, jobs: { name: string, conclusion: string | null }[] }[],
 * }} input
 */
export function decideReuse({ tree, plan, candidates }) {
  const needed = [...requiredJobs(plan), 'full-suite'];
  for (const candidate of candidates) {
    if (candidate.tree !== tree) continue;
    const green = new Set(candidate.jobs.filter((job) => job.conclusion === 'success').map((job) => job.name));
    if (needed.every((name) => green.has(name))) return { reuse: true, reason: `tree passed complete in ${candidate.sha}` };
  }
  return { reuse: false, reason: 'no run of this tree passed every job main would run' };
}

/** @param {string[]} args */
const run = (args) => execFileSync(args[0], args.slice(1), { encoding: 'utf8' }).trim();

function main() {
  const sha = process.env.GITHUB_SHA ?? '';
  const repo = process.env.GITHUB_REPOSITORY ?? '';
  const plan = {
    full: process.env.PLAN_FULL === 'true',
    unit: process.env.PLAN_UNIT === 'true',
    frontend: process.env.PLAN_FRONTEND === 'true',
  };
  let result;
  try {
    const tree = run(['git', 'rev-parse', `${sha}^{tree}`]);
    /** @type {string[]} */
    const shas = [];
    try {
      shas.push(run(['git', 'rev-parse', `${sha}^2`]));
    } catch {
      // A squash or fast-forward has no second parent: the pull request run is looked up by the commit itself.
    }
    shas.push(sha);
    const candidates = [];
    for (const head of shas) {
      const runs = JSON.parse(run(['gh', 'api', `repos/${repo}/actions/runs?head_sha=${head}&per_page=100`])).workflow_runs;
      for (const found of runs) {
        if (found.path !== '.github/workflows/ci.yml' || found.status !== 'completed' || found.conclusion !== 'success') continue;
        if (found.event === 'push') continue;
        const lines = run(['gh', 'api', '--paginate', `repos/${repo}/actions/runs/${found.id}/jobs?per_page=100`, '--jq', '.jobs[] | {name, conclusion}']);
        const jobs = lines.split('\n').filter(Boolean).map((line) => JSON.parse(line));
        candidates.push({ sha: head, tree: run(['git', 'rev-parse', `${head}^{tree}`]), jobs });
      }
    }
    result = decideReuse({ tree, plan, candidates });
  } catch (error) {
    result = { reuse: false, reason: `no answer: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}` };
  }
  console.log(`Reuse of a passed tree: ${result.reuse} (${result.reason})`);
  if (process.argv.includes('--github-output') && process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `reused=${result.reuse}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
