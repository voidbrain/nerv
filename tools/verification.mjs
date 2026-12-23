#!/usr/bin/env node
// Optional change-aware verification planner. No tests, models, writes or workflows are launched.
import { readFileSync, appendFileSync, readlinkSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
export function matches(file, pattern) {
  if (typeof pattern !== 'string' || !pattern || pattern.startsWith('/') || pattern.includes('..'))
    throw Error('Invalid verification glob');
  const expression = pattern
    .split('**')
    .map((part) =>
      part
        .split('*')
        .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('[^/]*'),
    )
    .join('.*')
    .replace(/(?<=^|\/)\.\*\//g, '(?:.*/)?'); // B-213: **/ is any number of folders, none included
  return new RegExp('^' + expression + '$').test(file);
}
// F-164-T01: the "records" level, for every project: a PR that changes only records skips the heavy CI steps and any
// other change runs everything. No groups, freshness limit or marker job. `records` and `notRecords` are the project's;
// rule files are never records, whatever a project lists.
const RECORDS = ['docs/work/**', 'docs/archive/**', 'docs/audits/**', 'docs/BACKLOG.md'];
const RULES = [
  'docs/agents/**',
  'docs/backlog/**',
  'docs/style-guide/**',
  'docs/BACKLOG-RULES.md',
  'docs/STYLE-GUIDE.md',
];
export function recordsPolicy(value) {
  if (value?.enabled !== true || value.level !== 'records') return null;
  const { records = RECORDS, notRecords = [] } = value;
  for (const globs of [records, notRecords]) {
    if (!Array.isArray(globs)) throw Error('verification.records and notRecords are lists of globs');
    for (const glob of globs) matches('', glob);
  }
  if (!records.length || records.some((glob) => !glob.startsWith('docs/')))
    throw Error('verification.records lists paths under docs/');
  return { records, notRecords: [...notRecords, ...RULES] };
}
/**
 * Records only when every changed file is a record: a plain .md or .json file on the list. `odd` holds the changed files
 * that are not plain files or that a link reaches; `always` names why this run is full whatever it changes.
 */
export function planRecords(p, { files, odd = [], always = null }) {
  const other = files.filter(
    (file) =>
      !/\.(md|json)$/.test(file) ||
      odd.includes(file) ||
      !p.records.some((glob) => matches(file, glob)) ||
      p.notRecords.some((glob) => matches(file, glob)),
  );
  const reason =
    always ??
    (!files.length
      ? 'No changed file was found'
      : other.length
        ? `Not a record: ${other[0]}${other.length > 1 ? ` and ${other.length - 1} more` : ''}`
        : null);
  return {
    schemaVersion: 1,
    level: 'records',
    full: reason !== null,
    reasons: [reason ?? 'Only records changed; the heavy steps are skipped'],
    groups: [],
    files,
  };
}
export function policy(value) {
  if (!value || value.enabled !== true) return null;
  if (!['groups', undefined].includes(value.level)) throw Error('verification.level is records or groups');
  const p = { days: 7, prs: 10, historyLimit: 30, ...value };
  if (
    !Number.isInteger(p.days) ||
    p.days < 1 ||
    p.days > 365 ||
    !Number.isInteger(p.prs) ||
    p.prs < 1 ||
    p.prs > 1000 ||
    !Number.isInteger(p.historyLimit) ||
    p.historyLimit < 1 ||
    p.historyLimit > 100 ||
    typeof p.workflow !== 'string' ||
    !p.workflow.trim() ||
    typeof p.fullJob !== 'string' ||
    !p.fullJob.trim()
  )
    throw Error('Invalid verification freshness policy');
  const ids = new Set();
  for (const field of ['risk', 'sources', 'documentation']) {
    if (!Array.isArray(p[field])) throw Error('Missing verification ' + field);
    for (const glob of p[field]) matches('', glob);
  }
  if (!Array.isArray(p.groups) || !p.groups.length) throw Error('Missing verification groups');
  for (const group of p.groups) {
    if (
      !/^[a-z][a-z0-9-]*$/.test(group.id) ||
      ids.has(group.id) ||
      ['full', 'groups'].includes(group.id) ||
      !Array.isArray(group.paths) ||
      !group.paths.length
    )
      throw Error('Invalid verification group');
    ids.add(group.id);
    for (const glob of group.paths) matches('', glob);
  }
  return p;
}
/**
 * @param {unknown} settings the project's `verification` settings (.harness.json)
 * @param {{ files?: string[], baseline?: { run: number, commit: string, completed: string } | null,
 *   merges?: number | null, requested?: boolean, now?: number, unavailable?: string | null }} [input]
 */
export function plan(
  settings,
  {
    files = [],
    baseline = null,
    merges = null,
    requested = false,
    now = Date.now(),
    unavailable = null,
    unread = null,
  } = {},
) {
  const p = policy(settings);
  if (!p) return { schemaVersion: 1, full: true, reasons: ['Scoped verification is not enabled'], groups: [], files };
  const reasons = [],
    selected = new Set(),
    unique = [...new Set(files)].sort();
  if (requested) reasons.push('Full checks explicitly requested');
  if (unread) reasons.push('The change could not be read: ' + unread);
  if (
    !baseline ||
    !Number.isFinite(Date.parse(baseline.completed)) ||
    Date.parse(baseline.completed) > now ||
    !Number.isInteger(merges) ||
    merges < 0
  )
    reasons.push('No verified successful full-run baseline' + (unavailable ? ': ' + unavailable : ''));
  else {
    if (now - Date.parse(baseline.completed) >= p.days * 86400000)
      reasons.push(`Full run is at least ${p.days} days old`);
    if (merges >= p.prs) reasons.push(`At least ${p.prs} merged PRs since the full run`);
  }
  for (const file of unique) {
    const hit = p.groups.filter((group) => group.paths.some((glob) => matches(file, glob)));
    for (const group of hit) selected.add(group.id);
    if (
      file === '.harness.json' ||
      file.startsWith('.github/workflows/') ||
      file === 'tools/verification.mjs' ||
      p.risk.some((glob) => matches(file, glob))
    )
      reasons.push('Risk-sensitive change: ' + file);
    else if (
      !hit.length &&
      (p.sources.some((glob) => matches(file, glob)) || !p.documentation.some((glob) => matches(file, glob)))
    )
      reasons.push('Unmapped change: ' + file);
  }
  const full = reasons.length > 0;
  return {
    schemaVersion: 1,
    full,
    reasons: full ? [...new Set(reasons)] : ['Current full-run evidence; affected checks selected'],
    groups: p.groups.filter((g) => full || selected.has(g.id)).map((g) => g.id),
    files: unique,
    baseline: baseline
      ? { run: baseline.run, commit: baseline.commit, completed: baseline.completed, mergedPRs: merges }
      : null,
    limits: { days: p.days, prs: p.prs },
  };
}
/** GitHub metadata is trusted only after the full marker succeeds and its exact tested head reaches main. */
// B-023: without a fixed `now`, a completion time is compared with the clock when it is read, so a slow API cannot
// make a run that finished before the check look future-dated.
export async function history(p, { api, ancestor, countMerges, base, now }) {
  const runs = await api(
    `actions/workflows/${encodeURIComponent(p.workflow)}/runs?status=success&per_page=${p.historyLimit}`,
  );
  if (!Array.isArray(runs.workflow_runs)) throw Error('Invalid workflow history');
  for (const run of runs.workflow_runs) {
    if (
      run.conclusion !== 'success' ||
      run.status !== 'completed' ||
      !Number.isSafeInteger(run.id) ||
      typeof run.head_sha !== 'string' ||
      !/^[a-f0-9]{40,64}$/.test(run.head_sha)
    )
      continue;
    const jobs = await api(`actions/runs/${run.id}/jobs?per_page=100`);
    const marker = jobs.jobs?.find(
      (job) => job.name === p.fullJob && job.status === 'completed' && job.conclusion === 'success',
    );
    if (
      !marker ||
      !Number.isFinite(Date.parse(marker.completed_at)) ||
      Date.parse(marker.completed_at) > (now ?? Date.now())
    )
      continue;
    let commit = run.head_sha;
    if (run.event === 'pull_request') {
      let number = run.pull_requests?.[0]?.number;
      if (!Number.isSafeInteger(number)) {
        const linked = await api(`commits/${run.head_sha}/pulls`);
        if (!Array.isArray(linked)) throw Error('Invalid commit PR history');
        number = linked.find((pr) => pr.merged_at && pr.base?.ref === base && pr.head?.sha === run.head_sha)?.number;
      }
      if (!Number.isSafeInteger(number)) continue;
      const pr = await api(`pulls/${number}`);
      if (
        !pr.merged_at ||
        pr.base?.ref !== base ||
        pr.head?.sha !== run.head_sha ||
        typeof pr.merge_commit_sha !== 'string'
      )
        continue;
      commit = pr.merge_commit_sha;
    } else if (!['push', 'schedule', 'workflow_dispatch'].includes(run.event) || run.head_branch !== base) continue;
    if (!/^[a-f0-9]{40,64}$/.test(commit) || !ancestor(commit)) continue;
    const merges = countMerges(commit);
    if (!Number.isInteger(merges) || merges < 0) throw Error('Invalid merge count');
    return { baseline: { run: run.id, commit, completed: marker.completed_at }, merges };
  }
  return { baseline: null, merges: null };
}
// The changed files that are never records: a link, submodule or executable, before or after the change, and a file that a
// tracked link reaches (code may read it under another name).
function oddFiles(cwd, git, changes) {
  const links = git('ls-files', '-s', '-z')
    .split('\0')
    .filter((entry) => entry.startsWith('120000 '))
    .map((entry) => entry.slice(entry.indexOf('\t') + 1));
  const targets = links.flatMap((link) => {
    const path = resolve(cwd, link);
    const target = resolve(dirname(path), readlinkSync(path));
    try {
      return [target, resolve(cwd, relative(realpathSync(cwd), realpathSync(path)))];
    } catch {
      return [target]; // the link points at nothing now
    }
  });
  const reached = (file) => targets.some((target) => !relative(target, resolve(cwd, file)).startsWith('..'));
  return changes
    .filter(({ file, modes }) => modes.some((mode) => !['000000', '100644'].includes(mode)) || reached(file))
    .map(({ file }) => file);
}
export async function run(args = process.argv.slice(2), cwd = process.cwd(), env = process.env) {
  const options = { base: 'origin/main', full: false, githubOutput: false };
  const seen = new Set();
  for (const arg of args) {
    const key = arg.startsWith('--base=')
      ? 'base'
      : arg === '--full'
        ? 'full'
        : arg === '--github-output'
          ? 'githubOutput'
          : null;
    if (!key || seen.has(key)) throw Error('Use unique --base=REF, --full, --github-output');
    seen.add(key);
    options[key] = key === 'base' ? arg.slice(7) : true;
  }
  if (!/^[a-zA-Z0-9_./-]+$/.test(options.base) || options.base.startsWith('-')) throw Error('Invalid base ref');
  const config = JSON.parse(readFileSync(resolve(cwd, '.harness.json'), 'utf8')),
    records = recordsPolicy(config.verification),
    p = records ? null : policy(config.verification);
  const git = (...argv) =>
    execFileSync('git', argv, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 256 * 1024 * 1024,
    }).trim(); // B-188
  const contains = (commit, tip) => {
    try {
      git('merge-base', '--is-ancestor', commit, tip);
      return true;
    } catch {
      return false;
    }
  };
  // B-221-T01: after a push to main HEAD is in origin/main; the change to test is the one since the push's previous commit.
  const push = !records && !seen.has('base') && env.GITHUB_EVENT_NAME === 'push' && contains('HEAD', options.base);
  let unread = null;
  if (push) {
    let before;
    try {
      before = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).before;
    } catch {
      // no event payload: the previous commit is unknown
    }
    if (/^[a-f0-9]{40,64}$/.test(before ?? '') && !/^0+$/.test(before)) options.base = before;
    else unread = 'the push names no previous commit';
  }
  let base,
    paths,
    odd = [];
  try {
    if (unread) throw Error(unread);
    base = git('rev-parse', '--verify', `${options.base}^{commit}`);
    const mergeBase = git('merge-base', base, 'HEAD');
    // `:<old mode> <new mode> <old> <new> <status>`, then the path; a submodule counts whatever .gitmodules says
    const raw = git('diff', '--raw', '-z', '--no-renames', '--ignore-submodules=none', mergeBase, '--').split('\0');
    const changes = [];
    for (let i = 0; i + 1 < raw.length; i += 2)
      changes.push({ file: raw[i + 1], modes: raw[i].slice(1).split(' ').slice(0, 2) });
    const added = git('ls-files', '-z', '--others', '--exclude-standard').split('\0').filter(Boolean);
    if (records) odd = oddFiles(cwd, git, changes);
    paths = [...changes.map(({ file }) => file), ...added];
  } catch (error) {
    if (push) unread ??= 'the previous commit of the push could not be read';
    else if (!records) throw error;
  }
  if (records) {
    const ci = env.GITHUB_ACTIONS === 'true';
    const always = options.full
      ? 'Full checks explicitly requested'
      : ci && env.GITHUB_EVENT_NAME !== 'pull_request'
        ? `Not a pull request: ${env.GITHUB_EVENT_NAME ?? 'unknown event'}`
        : ci && (!env.GITHUB_HEAD_REF || env.GITHUB_HEAD_REF.startsWith('train/'))
          ? `A merge train or an unknown branch: ${env.GITHUB_HEAD_REF || 'none'}`
          : paths
            ? null
            : `The change against ${options.base} could not be read`;
    const result = planRecords(records, { files: [...new Set(paths ?? [])].sort(), odd, always });
    if (options.githubOutput) {
      if (!env.GITHUB_OUTPUT) throw Error('GITHUB_OUTPUT is required');
      if (env.GITHUB_STEP_SUMMARY)
        appendFileSync(
          env.GITHUB_STEP_SUMMARY,
          `### Verification\n\n${result.full ? `Everything runs. ${result.reasons[0]}.` : `Records only (${result.files.length} changed file(s)): the heavy steps are skipped.`}\n`,
        );
      appendFileSync(env.GITHUB_OUTPUT, `full=${result.full}\nrecords_only=${!result.full}\n`);
    }
    return result;
  }
  let evidence = {};
  if (p) {
    const tip = push ? 'HEAD' : base; // the merge just pushed counts too
    try {
      const repository =
        env.GITHUB_REPOSITORY ||
        git('remote', 'get-url', 'origin')
          .replace(/^.*github.com[:/]/, '')
          .replace(/\.git$/, '');
      if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw Error('Unknown GitHub repository');
      const api = async (path) =>
        JSON.parse(
          execFileSync('gh', ['api', `repos/${repository}/${path}`], {
            cwd,
            env,
            encoding: 'utf8',
            timeout: 15000,
            maxBuffer: 8 * 1024 * 1024,
            stdio: ['ignore', 'pipe', 'pipe'],
          }),
        );
      evidence = await history(p, {
        api,
        base: config.defaultBranch || 'main',
        ancestor: (commit) => contains(commit, tip),
        countMerges: (commit) => Number(git('rev-list', '--first-parent', '--count', `${commit}..${tip}`)),
      });
    } catch {
      evidence = { unavailable: 'GitHub full-run history could not be verified' };
    }
  }
  const result = plan(config.verification, { files: paths, ...evidence, requested: options.full, unread });
  if (options.githubOutput) {
    if (!env.GITHUB_OUTPUT) throw Error('GITHUB_OUTPUT is required');
    appendFileSync(env.GITHUB_OUTPUT, `full=${result.full}\ngroups=${result.groups.join(',')}\n`);
    for (const group of p?.groups ?? [])
      appendFileSync(env.GITHUB_OUTPUT, `${group.id}=${result.groups.includes(group.id)}\n`);
  }
  return result;
}
// One line for a session; --verbose prints the whole JSON plan.
export function summary(result) {
  if (result.level === 'records')
    return `Verification: ${result.full ? 'full' : 'records only'}, ${result.files.length} changed file(s). ${result.reasons[0]}. (--verbose for the plan)`;
  const groups = result.groups.length ? `groups ${result.groups.join(', ')}` : 'no affected groups';
  const base = result.baseline
    ? `; full-run evidence: run ${result.baseline.run} at ${result.baseline.commit.slice(0, 7)}`
    : '';
  return `Verification: ${result.full ? 'full' : 'scoped'}, ${groups}, ${result.files.length} changed file(s)${base}. ${result.reasons.join('; ')}. (--verbose for the plan)`;
}
const isMain = () => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
};
if (isMain()) {
  const verbose = process.argv.includes('--verbose');
  run(process.argv.slice(2).filter((arg) => arg !== '--verbose'))
    .then((value) => console.log(verbose ? JSON.stringify(value, null, 2) : summary(value)))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
