// Is the backlog behind the default branch, are merged branches left over, does this branch change harness files or files
// the impact map names, do declared evaluation dependencies have pending cases, is the last audit too old, and is the harness template newer? Prints what to do first (AGENTS: session start). What is due fails (due.mjs), and so do required maintenance and invalid/enforced audit evidence; the rest are warnings. --github formats reminders for GitHub Actions.
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join, posix, sep } from 'node:path';
import { architectureProblems, architectureTouched, couplingsTouched, describe, plan } from './impact-map.mjs';
import { byChange, due, elsewhere, noRunSince, unnamed, unsettled } from './due.mjs';

const github = process.argv.includes('--github');
// Quiet by default: findings, then one line for the maintenance evidence; --verbose prints its full JSON.
const verbose = process.argv.includes('--verbose');
// B-188: a long history passes Node's 1 MiB default; a read that still overflows fails, never reads as missing
const git = (...args) => {
  try {
    return execFileSync('git', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 256 * 1024 * 1024,
    }).trim();
  } catch (e) {
    if (e.code === 'ENOBUFS') throw Error(`git ${args.join(' ')}: the output is over 256 MiB, too large to read`);
    return null;
  }
};
const notes = [],
  errors = [],
  infos = [];
const warn = (text) => notes.push(text);
let stamp = {};
try {
  if (existsSync(new URL('../.harness.json', import.meta.url)))
    stamp = JSON.parse(readFileSync(new URL('../.harness.json', import.meta.url), 'utf8'));
} catch (e) {
  warn(`.harness.json is not valid JSON (${e.message}): defaults used.`);
}
const MAX_AUDIT_DAYS = stamp.freshness?.auditDays ?? 7;
// Reconciliation is folded into working PRs; one of its own is due only at these limits (AGENTS: session start).
const limit = (value, fallback) => (Number.isFinite(value) && value >= 0 ? value : fallback);
const BACKLOG_PRS = limit(stamp.freshness?.backlogPRs, 10);
const BACKLOG_DAYS = limit(stamp.freshness?.backlogDays, 1);

// Compare with the published default branch, never the local checkout: a local branch that is behind (or a feature
// branch) would hide merged PRs. The branch is .harness.json defaultBranch, else the remote's HEAD, else main.
// A failed fetch (offline, no access) never fails the check, but the cached refs may be old: say so instead of "Fresh".
if (git('remote')?.split('\n').includes('origin') && git('fetch', '--prune', '--quiet', 'origin') === null)
  warn(
    'Could not fetch origin (offline or no access): compared with origin as last fetched, so anything merged since is not seen.',
  );
const branch =
  stamp.defaultBranch ?? git('symbolic-ref', '--short', 'refs/remotes/origin/HEAD')?.replace(/^origin\//, '') ?? 'main';
const tip = git('rev-parse', '--verify', '--quiet', `origin/${branch}`) ? `origin/${branch}` : branch;
if (tip === branch) warn(`No origin/${branch}: comparing with the local ${branch}, which may be behind GitHub.`);

// B-207: a checkout behind origin with no commits of its own has old records: what is due is read from origin's files.
const here = new URL('..', import.meta.url);
const lag =
  tip !== branch && git('merge-base', '--is-ancestor', 'HEAD', tip) !== null
    ? Number(git('rev-list', '--count', `HEAD..${tip}`))
    : 0;
let records = here;
if (lag) {
  let from = `the backlog, audit and review findings below are read from ${tip}`;
  try {
    records = publishedRecords();
  } catch (e) {
    from = `the backlog, audit and review findings below describe this old checkout, not ${tip}, whose files could not be read (${e.message})`;
  }
  notes.unshift(
    `This checkout is ${lag} commit(s) behind ${tip}: ${from}. Bring it up to date: git merge --ff-only ${tip}.`,
  );
}
/** The Markdown and JSON files of tip in a temporary folder that git reads as this repository; removed on exit. */
function publishedRecords() {
  const dir = mkdtempSync(join(tmpdir(), 'freshness-'));
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, '.index') }; // this checkout's own index stays as it is
  const read = (args, input) =>
    execFileSync('git', args, {
      cwd: fileURLToPath(here),
      env,
      input,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 256 * 1024 * 1024,
    });
  read(['read-tree', tip]);
  const files = read(['ls-files', '-z'])
    .split('\0')
    .filter((f) => /(\.md|\.json|(^|\/)\.gitignore)$/.test(f));
  read(['checkout-index', '-z', '--stdin', `--prefix=${dir}/`], files.join('\0'));
  writeFileSync(join(dir, '.git'), `gitdir: ${read(['rev-parse', '--absolute-git-dir']).trim()}\n`);
  return pathToFileURL(dir + sep);
}

// B-188: a merged-PR or run list passes Node's 1 MiB default; an overflow fails, never reads as "no PRs"
const gh = (...args) => {
  try {
    return (
      execFileSync('gh', args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 15_000,
        maxBuffer: 256 * 1024 * 1024,
      }).trim() || null
    );
  } catch (e) {
    if (e.code === 'ENOBUFS') throw Error(`gh ${args.join(' ')}: the output is over 256 MiB, too large to read`);
    return null;
  }
};
// 1. the backlog header names the default-branch commit it was last reconciled against
const backlog = new URL('docs/BACKLOG.md', records);
// F-123-T02: with workItems.views "live" there is no header: a merged PR is matched to the step that names it
const live = stamp.workItems?.enabled && stamp.workItems.views === 'live';
// F-096-T04: with workItems.views "built" the header is read from a fresh build, never from an earlier one on disk.
// Session start never stops on it: a source or git-ignore problem is reported and the other findings still follow.
if (stamp.workItems?.enabled && (stamp.workItems.views ?? 'built') === 'built')
  // F-140-T01: unset means built
  try {
    (await import('./work-items.mjs')).buildView(fileURLToPath(records));
  } catch (e) {
    warn(
      `Could not build the backlog view (workItems.views "built"): ${e.message}. The header below is read from what is on disk.`,
    );
  }
const header = live
  ? undefined
  : existsSync(backlog)
    ? readFileSync(backlog, 'utf8')
        .split('\n')
        .find((l) => l.startsWith('Current work ledger'))
    : undefined;
const sha = header?.match(/against [^\s`]+ `([0-9a-f]{7,40})`/)?.[1];
if (live && git('rev-parse', '--is-shallow-repository') === 'true')
  warn(
    `Shallow clone: the PRs merged in the last ${limit(stamp.freshness?.days, 14)} day(s) cannot be read; fetch the full history (git fetch --unshallow).`,
  );
else if (live) {
  // Merged PRs of the last freshness.days days (default 14) on the default branch's first-parent line. A PR that
  // only records evidence (records, steps, archive, audits) is exempt. The reconciliation log records a failed check
  // or a commit without a PR once reviewed, as the built path's reconciliation does.
  const days = limit(stamp.freshness?.days, 14);
  infos.push(
    `Live views read the last ${days} day(s) of history (freshness.days): a finding older than that is not reported.`,
  );
  const now = process.env.FRESHNESS_TODAY ? Date.parse(process.env.FRESHNESS_TODAY) : Date.now();
  const since = Math.floor((now - days * 86_400_000) / 1000);
  const dir = (k, fallback) => fileURLToPath(new URL(`${stamp.workItems[k] ?? fallback}/`, records));
  const files = (d) => (existsSync(d) ? readdirSync(d).map((f) => join(d, f)) : []);
  const steps = files(dir('tasks', 'docs/work/tasks'))
    .filter((f) => f.endsWith('.json'))
    .flatMap((f) => {
      try {
        return [JSON.parse(readFileSync(f, 'utf8'))];
      } catch {
        return [];
      }
    });
  // F-155-T03: a step's history records them too: a train; a failed check once read (an entry with its PR and no train,
  // since a landing says nothing about the check); a commit once reviewed
  const history = steps.flatMap((t) => (Array.isArray(t.history) ? t.history : []));
  const archive = files(fileURLToPath(new URL('docs/archive/', records))).filter((f) => f.endsWith('.md'));
  const log = archive
    .filter((f) => /reconciliation-\d{4}\.md$/.test(f))
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n');
  // B-189-T03: a record's note fragments (docs/work/notes/<ID>/*.md, beside the records folder) name PRs as its prose does
  const notes = files(join(dir('records', 'docs/work/records'), '..', 'notes'))
    .filter((d) => statSync(d).isDirectory())
    .flatMap(files);
  const recordText = [...files(dir('records', 'docs/work/records')), ...notes, ...archive]
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n');
  const names = (text, pr) => new RegExp(`(?<![\\w/])#${pr}\\b|/pull/${pr}\\b`).test(text);
  // a merged PR that only changes records or steps is exempt; a commit with no PR is exempt only when it records
  // evidence (backlog, archive, audits), as under built views: a step closed by a direct push is due
  const touched = (merge) => git('diff', '--name-only', `${merge}^1`, merge)?.split('\n').filter(Boolean) ?? ['?'];
  const evidenceOnly = (merge, folders) =>
    touched(merge).every((f) => new RegExp(`^docs/(BACKLOG\\.md|archive/|audits/${folders})`).test(f));
  const merged = [],
    commits = [];
  for (const line of git('log', '--first-parent', '--format=%H %ct %s', tip)?.split('\n').filter(Boolean) ?? []) {
    const [hash, time] = line.split(' ');
    if (Number(time) < since) break;
    // the root commit creates the repository: no PR could have reviewed it
    if (git('rev-parse', '--verify', '--quiet', `${hash}^1`) === null) continue;
    const pr =
      line.match(/^\S+ \d+ Merge pull request #(\d+)/)?.[1] ??
      line.match(/\(#(\d+)\)$/)?.[1] ??
      gh('api', `repos/{owner}/{repo}/commits/${hash}/pulls`, '--jq', '.[0].number // empty');
    if (!pr) {
      const reviewed = log.includes(hash.slice(0, 7)) || history.some((e) => e?.commit && hash.startsWith(e.commit));
      if (!evidenceOnly(hash, '') && !reviewed) commits.push(hash.slice(0, 7));
      continue;
    }
    if (evidenceOnly(hash, '|work/')) continue;
    merged.push(pr);
    const naming = steps.filter((t) => (t.prs ?? []).some((p) => String(p.pr) === pr));
    const open = unsettled(naming, pr);
    if (open.length)
      warn(
        `Merged #${pr} names open step ${open.join(', ')}: mark ${open.length > 1 ? 'each' : 'it'} implemented, or say why it stays open in its history ({ date, text, pr: ${pr} }).`,
      );
    else if (!naming.length && !history.some((e) => String(e?.train) === pr) && !names(recordText, pr))
      warn(`Merged #${pr} is named by no step or record: name it in the step it implements.`);
  }
  // each merged PR's CI, in one gh call; a failed one is due until the reconciliation log names it
  const date = new Date(since * 1000).toISOString().slice(0, 10);
  const listed = gh(
    'pr',
    'list',
    '--state',
    'merged',
    '--base',
    branch,
    '--search',
    `merged:>=${date}`,
    '--limit',
    '500',
    '--json',
    'number,statusCheckRollup',
  );
  const failed = new Set(
    (listed ? JSON.parse(listed) : [])
      .filter((p) =>
        (p.statusCheckRollup ?? []).some((c) =>
          ['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'ERROR', 'STARTUP_FAILURE'].includes(
            String(c.conclusion || c.state || '').toUpperCase(),
          ),
        ),
      )
      .map((p) => String(p.number)),
  );
  const read = (p) => names(log, p) || history.some((e) => String(e?.pr) === p && !e.train);
  for (const pr of merged.filter((p) => failed.has(p) && !read(p)))
    warn(
      `Merged #${pr} failed CI: read it (npm run ci:status -- ${pr}), then record the outcome in docs/archive/reconciliation-<year>.md.`,
    );
  if (!listed && merged.length)
    infos.push(
      'The CI of the merged PRs could not be read (gh unavailable): read it with npm run ci:status -- <number>.',
    );
  if (commits.length)
    warn(
      `${commits.length} commit(s) with no PR found (${commits.join(', ')}): review them (git show <hash>), then record the review in docs/archive/reconciliation-<year>.md.`,
    );
} else if (!sha)
  warn(`The backlog header names no ${branch} commit ("against ${branch} \`<sha>\`"): reconcile it against ${branch}.`);
else if (git('cat-file', '-e', `${sha}^{commit}`) === null)
  warn(
    `The backlog's commit ${sha} is not in this checkout (shallow clone or rewritten history): fetch ${branch} or reconcile by hand.`,
  );
else {
  // a PR that only records evidence (backlog, archive, audits) needs no reconciling of its own: otherwise every
  // reconciliation would leave the backlog one PR behind forever
  const recordsOnly = (merge) =>
    (git('diff', '--name-only', `${merge}^1`, merge)?.split('\n').filter(Boolean) ?? ['?']).every((f) =>
      /^docs\/(BACKLOG\.md|archive\/|audits\/)/.test(f),
    );
  // every commit on the branch's first-parent line changed the default branch, whatever its message says: a merge
  // commit ("Merge pull request #N"), a squash merge ("Title (#N)"), or a rebase merge or direct push with no number,
  // which gh looks up when it can; a commit no PR is found for is listed by its hash
  const landed =
    git('log', '--first-parent', '--format=%H %ct %s', `${sha}..${tip}`)?.split('\n').filter(Boolean) ?? [];
  const prs = new Set(),
    commits = [];
  let oldest = Infinity;
  for (const line of landed) {
    const [hash, time] = line.split(' ');
    if (recordsOnly(hash)) continue;
    oldest = Math.min(oldest, Number(time) * 1000);
    const pr =
      line.match(/^\S+ \d+ Merge pull request #(\d+)/)?.[1] ??
      line.match(/\(#(\d+)\)$/)?.[1] ??
      gh('api', `repos/{owner}/{repo}/commits/${hash}/pulls`, '--jq', '.[0].number // empty');
    if (pr) prs.add(pr);
    else commits.push(hash.slice(0, 7));
  }
  const n = [...prs];
  if (n.length || commits.length) {
    const behind = `The backlog is behind ${branch} by ${[n.length && `${n.length} merged PR(s) (#${n.join(', #')})`, commits.length && `${commits.length} commit(s) with no PR found (${commits.join(', ')})`].filter(Boolean).join(' and ')}: ${n.length ? `read their CI (npm run ci:status -- ${n.join(' ')}), ` : ''}${commits.length ? 'review the commits without a PR (git show <hash>), ' : ''}update or close the records, archive closed ones, move the header to the current ${branch}.`;
    const now = process.env.FRESHNESS_TODAY ? Date.parse(process.env.FRESHNESS_TODAY) : Date.now();
    const age = Math.floor((now - oldest) / 86_400_000);
    // a commit that reached the default branch without a PR had no review: it is always due
    if (commits.length || n.length >= BACKLOG_PRS || !(age < BACKLOG_DAYS)) warn(behind);
    else
      infos.push(
        `${behind} Not due yet: do it in your next working PR; a reconciliation-only PR is due at ${BACKLOG_PRS} merged PR(s) or ${BACKLOG_DAYS} day(s) behind (freshness.backlogPRs, freshness.backlogDays in .harness.json).`,
      );
  }
}

// 2. branches already merged into the default branch but still on the remote
const merged =
  git('branch', '-r', '--merged', tip)
    ?.split('\n')
    .map((b) => b.trim())
    .filter((b) => b && b !== `origin/${branch}` && !/^origin\/HEAD\b/.test(b)) ?? [];
if (merged.length)
  warn(
    `Merged branches are still on the remote (${merged.join(', ')}): delete only those you made (git push origin --delete <branch>) with their local branches and worktrees; ask about the others.`,
  );
// B-163: worktrees (never the primary one) with nothing uncommitted whose branch is merged into the default branch,
// not on its first-parent line (a fresh worktree from main is), or whose upstream is gone from origin. Removing a
// worktree keeps its branch, so no commit is lost.
const mainLine = new Set(git('rev-list', '--first-parent', tip)?.split('\n') ?? []);
const leftTrees = (git('worktree', 'list', '--porcelain') ?? '')
  .split('\n\n')
  .slice(1)
  .map((entry) => Object.fromEntries(entry.split('\n').map((l) => [l.split(' ')[0], l.slice(l.indexOf(' ') + 1)])))
  .filter((w) => w.branch && w.HEAD && !('prunable' in w))
  .filter((w) => {
    // gone from origin with every commit still on a remote branch: nothing unpushed (a squash-merged branch is not)
    const gone =
      git('for-each-ref', '--format=%(upstream:track)', w.branch) === '[gone]' &&
      git('rev-list', '--max-count=1', w.HEAD, '--not', '--remotes') === '';
    const merged = !mainLine.has(w.HEAD) && git('merge-base', '--is-ancestor', w.HEAD, tip) !== null;
    return (gone || merged) && git('-C', w.worktree, 'status', '--porcelain') === '';
  });
if (leftTrees.length)
  warn(
    `Worktrees of merged or deleted branches, with nothing uncommitted: ${leftTrees.map((w) => `${w.worktree} (${w.branch.replace(/^refs\/heads\//, '')})`).join(', ')}: remove only those you made, ask about the others (git worktree remove <path>, then git branch -d <branch>; ignored files such as node_modules go with the worktree).`,
  );

// 3. what this branch changes, against the default branch (committed or not): harness files and the impact map
const base = git('merge-base', tip, 'HEAD');
const changed = base
  ? [git('diff', '--name-only', base), git('ls-files', '--others', '--exclude-standard')]
      .join('\n')
      .split('\n')
      .filter(Boolean)
  : [];
const isTemplate = existsSync(new URL('../core/tools/', import.meta.url));

// 3a. harness files: each change is either this project's (its content, a setting, a line marked <!-- project -->, an
// override) or every project's (the template first). Asking is the rule when that is unclear (AGENTS, "Changing a
// harness file"). Files that hold project content by design are not listed (README, backlog records, area notes); nor
// is anything in the template repository itself, whose tools/ are release copies of core/.
const PROJECT_CONTENT = new Set(['README.md', 'docs/BACKLOG.md', 'docs/agents/areas.md']);
const kind = (f) =>
  stamp.copied?.[f]
    ? 'copied'
    : stamp.forked?.[f]
      ? 'forked'
      : f === '.harness.json'
        ? 'settings'
        : stamp.adapted?.[f] && !PROJECT_CONTENT.has(f)
          ? 'adapted'
          : null;
const touched = isTemplate ? [] : changed.filter((f) => kind(f));
if (touched.length)
  warn(
    `This branch changes harness files: ${touched.map((f) => `${f} (${kind(f)})`).join(', ')}. Decide for each change: this project only (its content, a setting, a line marked <!-- project -->, an override) or every project (the template first). If unsure, ask before going on (AGENTS, "Changing a harness file"). Before it merges, the change gets a review in a fresh context (pull requests, "Independent review").`,
  );

// 3b. the impact map (tools/impact-map.mjs): the rows this branch sets off, directly or because a row they follow runs
// again, in the order to run them
const steps = plan(stamp.impact, changed);
steps.forEach((s, i) => warn(`Impact ${i + 1}/${steps.length} (${s.id}): ${describe(s)}.`));
for (const { coupling: c, files } of couplingsTouched(stamp.couplings, changed))
  warn(
    `Coupled value "${c.value}": ${files.join(', ')} changed; it also lives in ${(c.places ?? []).map((p) => `${p.file}${p.what ? ` (${p.what})` : ''}`).join(', ')}: keep them equal${c.kept ? ` (kept by ${c.kept})` : ' (nothing keeps them equal)'}.`,
  );

// the architecture sections a changed boundary file feeds (.harness.json "architecture"): the exact section, not only the
// broad row; a generated one is left to its generator; an entry without file, heading or boundary is named (F-156-T02)
for (const p of architectureProblems(stamp.architecture)) warn(`${p}.`);
for (const { section: s, files } of architectureTouched(stamp.architecture, changed)) {
  const shown = `${files.slice(0, 3).join(', ')}${files.length > 3 ? ` (+${files.length - 3})` : ''}`;
  warn(
    `Architecture section "${s.heading}" (${s.file}): ${shown} changed; ${
      s.generated?.command
        ? `generated: run ${s.generated.command}${s.generated.checked ? ` (checked by ${s.generated.checked})` : ' (nothing checks it)'}`
        : 'reconcile that section with the change, or record why it stands'
    }.`,
  );
}

// 3c. evaluation dependencies (.harness.json "evaluations"): each names a project-owned command that exits 0 when every
// case has a covering run, and 1 listing the pending cases. A failing or slow command is reported, never fatal.
if (stamp.evaluations !== undefined && !Array.isArray(stamp.evaluations))
  warn('"evaluations" in .harness.json must be an array of { name, pending, timeoutMs? }; ignored.');
for (const e of Array.isArray(stamp.evaluations) ? stamp.evaluations : []) {
  const name = typeof e?.name === 'string' && e.name ? e.name : 'unnamed';
  if (!Array.isArray(e?.pending) || !e.pending.length || e.pending.some((a) => typeof a !== 'string')) {
    warn(
      `Evaluation ${name}: "pending" must be a command as an array of strings, e.g. ["npm", "run", "-s", "check:runs"].`,
    );
    continue;
  }
  const validTimeout = Number.isSafeInteger(e.timeoutMs) && e.timeoutMs > 0;
  if (e.timeoutMs !== undefined && !validTimeout)
    warn(`Evaluation ${name}: "timeoutMs" must be a whole number of milliseconds above 0; using 60000.`);
  let r;
  try {
    r = spawnSync(e.pending[0], e.pending.slice(1), {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      encoding: 'utf8',
      timeout: validTimeout ? e.timeoutMs : 60000,
      killSignal: 'SIGKILL',
    });
  } catch (error) {
    r = { status: null, stdout: '', stderr: '', error };
  }
  if (r.status === 0) continue;
  const why = (r.stderr ?? '')
    .split('\n')
    .find((l) => l.trim())
    ?.trim();
  const cases = (r.stdout ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (r.status === 1 && cases.length) {
    const some = (l) => l.slice(0, 10).join(', ') + (l.length > 10 ? `, and ${l.length - 10} more` : '');
    const left = unnamed(fileURLToPath(records), cases);
    warn(
      `Evaluation ${name}: ${cases.length} pending case(s) with no covering run: ${some(cases)}. Keep an open backlog record naming them until a run covers them; running real models needs the owner's approval (BACKLOG-RULES, "Evaluation dependencies").${left.length ? ` No open record or step names ${some(left)}.` : ''}`,
    );
  } else
    warn(
      `Evaluation ${name}: its pending command (${e.pending.join(' ')}) ${r.error ? `could not run: ${r.error.code ?? r.error.message}` : r.status === 1 ? 'exited 1 but listed no cases' : `exited ${r.status ?? r.signal}`}${why ? ` (${why})` : ''}; pending cases unknown.`,
    );
}

// 3d. estimate drift (workItems.estimation, F-054): closed steps whose actual effort keeps differing from their
// baseline ask for a re-estimation of the open steps. Read-only; projects without work items or the helper skip it.
const workItemsHelper = new URL('./work-items.mjs', import.meta.url);
if (
  stamp.workItems?.enabled &&
  stamp.workItems.featurePlans &&
  stamp.workItems.estimation !== false &&
  existsSync(workItemsHelper)
) {
  try {
    const { settings, taskCatalog, calibrate } = await import(workItemsHelper.href);
    if (typeof calibrate === 'function') {
      const root = fileURLToPath(records),
        config = settings(root),
        result = calibrate(taskCatalog(root, config).tasks, config.estimation);
      if (result.due)
        warn(
          `Estimates drift from actual effort: ${result.reasons.join('; ')}. Re-estimate the open steps (effort.agentHours, or days for steps not yet in hours, with a dated basis citing \`node tools/work-items.mjs calibrate\`; keep every baseline; a material increase goes to the owner), then set workItems.estimation.since to today. Open steps: ${result.reestimate.slice(0, 10).join(', ')}${result.reestimate.length > 10 ? ` and ${result.reestimate.length - 10} more` : ''}.`,
        );
    }
  } catch (e) {
    warn(`Estimate calibration could not run: ${e.message}`);
  }
}

// 3d. dates that have come (F-126-T01): the ledger never reads the clock, so an open step whose notBefore is today or
// earlier still reads as waiting there until notBefore is removed.
if (stamp.workItems?.enabled) {
  const tasksDir = fileURLToPath(new URL(`${stamp.workItems.tasks ?? 'docs/work/tasks'}/`, records));
  const at = process.env.FRESHNESS_TODAY ? Date.parse(process.env.FRESHNESS_TODAY) : Date.now();
  const today = Number.isFinite(at) ? new Date(at).toISOString().slice(0, 10) : null;
  for (const f of today && existsSync(tasksDir)
    ? readdirSync(tasksDir)
        .filter((f) => f.endsWith('.json'))
        .sort()
    : []) {
    let t;
    try {
      t = JSON.parse(readFileSync(join(tasksDir, f), 'utf8'));
    } catch {
      continue; // check:work reports an unreadable step
    }
    if (['planned', 'ready'].includes(t?.status) && typeof t.notBefore === 'string' && t.notBefore <= today)
      warn(
        `The date of ${t.id} has come (notBefore ${t.notBefore}): remove notBefore so the ledger offers it, then rebuild the views.`,
      );
  }
}

// 3e. empty backlog and no area (F-082, F-107-T05)
function hasOpenBacklogRecord(markdown) {
  const sections = markdown.split(/^### /m).slice(1);
  for (const section of sections) {
    const firstLine = section.split('\n', 1)[0] ?? '';
    if (!/(?<![A-Za-z0-9_/:.-])[BF]-\d{3,}\b/.test(firstLine)) continue;
    const statusMatch = section.match(
      /^\|\s*(?:(?:[🔴🟠🟡🟢🟣🔵⚪]\s*)?(Closed|Open|Investigate|Implemented|Verified|Blocked)|[^|]+\|\s*[^|]+\|\s*(Closed|Open|Investigate|Implemented|Verified|Blocked))\s*\|/imu,
    );
    const status = (statusMatch?.[1] ?? statusMatch?.[2] ?? '').toLowerCase();
    if (status !== 'closed') return true;
  }
  return false;
}

function hasOpenRoadmapMilestone(markdown) {
  let fence = null,
    columns = null;
  for (const line of markdown.split('\n')) {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      columns = null;
      continue;
    }
    if (fence) continue;
    if (!line.startsWith('|')) {
      columns = null;
      continue;
    }
    const row = line
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (row.includes('Records') && (row.includes('Milestone') || row.includes('Scope') || row.includes('Acceptance'))) {
      columns = { status: row.indexOf('Status') };
      continue;
    }
    if (!columns || row.every((c) => /^:?-+:?$/.test(c))) continue;
    if (row.every((c) => !c)) continue;
    if (columns.status >= 0 && /\b(done|closed|completed|shipped)\b/i.test(row[columns.status] ?? '')) continue;
    return true;
  }
  return false;
}

{
  // F-107-T05: projects plan by area (docs/areas.json); a roadmap is read only under the legacy workQueue.roadmap setting.
  // F-123-T02: with live views the record sources are the backlog
  const recordsDir = fileURLToPath(new URL(`${stamp.workItems?.records ?? 'docs/work/records'}/`, records));
  const backlogText = live
    ? existsSync(recordsDir)
      ? readdirSync(recordsDir)
          // F-125-T03: a record kept as JSON is active until work:close archives it, so it counts as open.
          .map((f) => (f.endsWith('.json') ? `### ${f.slice(0, -5)}\n` : readFileSync(join(recordsDir, f), 'utf8')))
          .join('\n')
      : ''
    : existsSync(backlog)
      ? readFileSync(backlog, 'utf8')
      : '';
  const roadmapRel =
    typeof stamp.workQueue?.roadmap === 'string' && stamp.workQueue.roadmap ? stamp.workQueue.roadmap : '';
  if (!hasOpenBacklogRecord(backlogText))
    if (roadmapRel) {
      const roadmapUrl = new URL(roadmapRel, records);
      const roadmapText = existsSync(roadmapUrl) ? readFileSync(roadmapUrl, 'utf8') : '';
      if (!hasOpenRoadmapMilestone(roadmapText))
        warn(
          `🤔 Owner decision: no backlog record and no roadmap milestone is open (or ${roadmapRel} is missing); agree on the next milestone with the owner before creating planned records (docs/backlog/feature-plans.md).`,
        );
    } else {
      const areasUrl = new URL('docs/areas.json', records);
      let areas;
      try {
        areas = existsSync(areasUrl) ? (JSON.parse(readFileSync(areasUrl, 'utf8')).areas ?? []) : [];
      } catch {
        areas = [];
      }
      if (!Array.isArray(areas) || !areas.length)
        warn(
          '🤔 Owner decision: no backlog record is open and docs/areas.json lists no area (or is missing or unreadable); agree on the next area with the owner before creating planned records (docs/backlog/feature-plans.md).',
        );
    }
}

// 4. audit coverage per declared area (legacy date-only fallback)
const auditHelper = new URL('./check-audits.mjs', import.meta.url);
let last, days;
if (existsSync(auditHelper)) {
  try {
    const { auditStatus } = await import(auditHelper.href);
    const status = auditStatus(fileURLToPath(records));
    last = status.lastFull?.reviewed.slice(0, 10);
    days = last ? Math.floor((Date.now() - Date.parse(last)) / 86400000) : Infinity;
    if (status.due.length) {
      const due = `Audit areas due (${status.days}-day interval): ${status.due.join(', ')}. Last complete full report: ${status.lastFull?.report ?? 'unknown'}; scoped/blocked reviews refresh no unrelated area.`;
      if (stamp.audit?.enforce && !byChange()) {
        // B-146: an enforced due audit fails the check, so it names itself as the error.
        const text = `${due} audit.enforce is on, so this check fails until a full audit covers them: write docs/audits/<date>.md with npm run new -- audit (docs/agents/audit.md), then npm run check:audits.`;
        console.error(github ? `::error title=Audit due::${text}` : `✗ ${text}`);
        errors.push(text);
        process.exitCode = 1;
      } else warn(due);
    }
  } catch (e) {
    warn(`Audit evidence invalid: ${e.message}`);
    process.exitCode = 1;
  }
} else {
  // Legacy adopters without the scope-aware helper retain their existing date-only reminder.
  const auditDir = new URL('docs/audits/', records);
  const audits = (existsSync(auditDir) ? readdirSync(auditDir) : [])
    .map((f) => f.match(/^(\d{4}-\d{2}-\d{2})/)?.[1])
    .filter(Boolean)
    .sort();
  last = audits.at(-1);
  const today = new Date(process.env.FRESHNESS_TODAY ?? Date.now());
  days = last ? Math.floor((today - new Date(`${last}T00:00:00Z`)) / 86400000) : Infinity;
  if (days > MAX_AUDIT_DAYS)
    warn(
      `The last audit (docs/audits/${last ?? 'none'}) is ${Number.isFinite(days) ? `${days} days` : 'missing'} old (limit ${MAX_AUDIT_DAYS}, freshness.auditDays in .harness.json): audit what changed since (docs, tests, style guide, accessibility, privacy) and write docs/audits/<date>.md.`,
    );
}

// 4b. periodic reviews (F-083: stamp.reviews.<name>.days). F-173-T06: also due after `changes` landed changes (300
// unless set), and with audit.enforce an overdue one fails, as an overdue audit does.
const REVIEW_CHANGES = 300;
if (stamp.reviews !== undefined) {
  if (!stamp.reviews || typeof stamp.reviews !== 'object' || Array.isArray(stamp.reviews)) {
    warn('"reviews" in .harness.json must be an object mapping review names to { days, dir? }; ignored.');
  } else {
    const today = new Date(process.env.FRESHNESS_TODAY ?? Date.now());
    for (const [name, cfg] of Object.entries(stamp.reviews)) {
      if (
        !cfg ||
        typeof cfg !== 'object' ||
        typeof cfg.days !== 'number' ||
        !Number.isFinite(cfg.days) ||
        cfg.days <= 0
      ) {
        warn(`Review "${name}" in .harness.json must set a positive "days" number; ignored.`);
        continue;
      }
      const relDir = String(cfg.dir ?? 'docs/reviews').replace(/\/+$/, '') || 'docs/reviews';
      const baseDir = new URL(`${relDir}/`, records);
      const subDir = new URL(`${relDir}/${name}/`, records);
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const subRe = /^(\d{4}-\d{2}-\d{2})\.md$/i;
      const flatRe = new RegExp(`^(\\d{4}-\\d{2}-\\d{2})-${escaped}\\.md$`, 'i');
      const candidates = [];
      const inspectReport = (dateStr, path) => {
        const parsed = new Date(`${dateStr}T00:00:00Z`);
        if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== dateStr) {
          warn(`Review "${name}" (${path}) has an invalid date (${dateStr}); ignored.`);
          return;
        }
        const age = Math.floor((today - parsed) / 86400000); // -1: past midnight here, not yet in UTC
        if (age < -1) {
          warn(`Review "${name}" (${path}) has a future date (${dateStr}); ignored.`);
          return;
        }
        candidates.push({ date: dateStr, path, age: Math.max(age, 0) });
      };
      if (existsSync(subDir)) {
        for (const entry of readdirSync(subDir, { withFileTypes: true })) {
          if (!entry.isFile()) continue;
          const m = entry.name.match(subRe);
          if (m) inspectReport(m[1], `${relDir}/${name}/${entry.name}`);
        }
      }
      if (existsSync(baseDir)) {
        for (const entry of readdirSync(baseDir, { withFileTypes: true })) {
          if (!entry.isFile()) continue;
          const m = entry.name.match(flatRe);
          if (m) inspectReport(m[1], `${relDir}/${entry.name}`);
        }
      }
      candidates.sort((a, b) => a.date.localeCompare(b.date) || a.path.localeCompare(b.path));
      const latest = candidates.at(-1);
      const most = limit(cfg.changes, REVIEW_CHANGES);
      const landed = latest
        ? Number(git('rev-list', '--count', '--first-parent', `--since=${latest.date}T23:59:59Z`, tip) ?? 0)
        : 0;
      if (!latest || latest.age > cfg.days || landed > most) {
        const docHint =
          cfg.doc ??
          (name === 'token'
            ? 'docs/agents/rule-review.md'
            : name === 'architecture'
              ? 'docs/agents/architecture-review.md'
              : name === 'skills'
                ? 'docs/agents/skills.md'
                : 'docs/agents/maintenance.md');
        const status = !latest
          ? `missing (limit ${cfg.days}, reviews.${name}.days`
          : latest.age > cfg.days
            ? `${latest.age} days old (limit ${cfg.days}, reviews.${name}.days`
            : `${landed} changes old (limit ${most}, reviews.${name}.changes`;
        const text = `Review "${name}" (${latest?.path ?? 'none'}) is ${status} in .harness.json): follow ${docHint} and write ${relDir}/${name}/<date>.md.`;
        if (stamp.audit?.enforce && !byChange()) {
          console.error(github ? `::error title=Review due::${text}` : `✗ ${text}`);
          errors.push(text);
          process.exitCode = 1;
        } else warn(text);
      }
    }
  }
}

// 4c. F-131-T01: a project's own procedure page that names a run interval is declared in reviews.<name>.doc, so it
// comes due like the other reviews. Pages copied from the template are skipped (their reviews are opt-in settings);
// a page that only mentions an interval says so with `<!-- harness: not a periodic procedure -->`.
{
  const agentsDir = new URL('../docs/agents/', import.meta.url);
  if (existsSync(agentsDir)) {
    const fromTemplate = new Set(
      ['copied', 'forked', 'adapted'].flatMap((k) => {
        const v = stamp[k];
        return Array.isArray(v) ? v : v && typeof v === 'object' ? Object.keys(v) : [];
      }),
    );
    const declared = new Set(
      stamp.reviews && typeof stamp.reviews === 'object' && !Array.isArray(stamp.reviews)
        ? Object.values(stamp.reviews).flatMap((c) => (c && typeof c.doc === 'string' ? [c.doc] : []))
        : [],
    );
    const interval =
      /\bevery \d+ days?\b|\b\d+[- ]day (?:review|run|check|audit|cadence)\b|\bevery (?:day|week|month)\b|\b(?:runs?|run it|once a) (?:daily|weekly|monthly|day|week|month)\b/i;
    for (const entry of readdirSync(agentsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const path = `docs/agents/${entry.name}`;
      if (fromTemplate.has(path) || declared.has(path)) continue;
      const text = readFileSync(new URL(entry.name, agentsDir), 'utf8');
      if (text.includes('<!-- harness: not a periodic procedure -->') || !interval.test(text)) continue;
      warn(
        `${path} names a run interval but no reviews.<name> in .harness.json has "doc": "${path}": declare it ({ "days": N, "doc": "${path}" }) so it comes due (docs/agents/maintenance.md, periodic reviews), or mark the page <!-- harness: not a periodic procedure -->.`,
      );
    }
  }
}

// 4d. F-139-T04: hand-built UI goes down at every reconcile. A project with docs/ui-baseline.json (check:conventions)
// records each reconcile in conventions.uiReconciled { version, total, previous?, reason? }: the stamped version, the
// baseline's total then and the previous reconcile's (none at the first). It fails until the stamped version is
// recorded, while the baseline is above the recorded total, and when the total did not go down and is not zero, until
// the owner accepts a reason (docs/apply/reconcile.md). Lowering the baseline between reconciles keeps it valid.
if (existsSync(new URL('../docs/ui-baseline.json', import.meta.url))) {
  let total;
  try {
    total = JSON.parse(readFileSync(new URL('../docs/ui-baseline.json', import.meta.url), 'utf8')).total;
  } catch {
    // named below
  }
  const ui = stamp.conventions?.uiReconciled;
  const text = !Number.isInteger(total)
    ? 'docs/ui-baseline.json has no total: run node tools/check-conventions.mjs --baseline.'
    : ui?.version !== stamp.version ||
        !Number.isInteger(ui?.total) ||
        total > ui.total ||
        (ui.previous !== undefined && !Number.isInteger(ui.previous))
      ? `record this reconcile's hand-built UI in conventions.uiReconciled in .harness.json: { "version": "${stamp.version}", "total": ${total}, "previous": <the last reconcile's total; none at the first> } (docs/apply/reconcile.md).`
      : ui.previous !== undefined && ui.total > 0 && ui.total >= ui.previous && !String(ui.reason ?? '').trim()
        ? `hand-built UI did not go down at the ${stamp.version} reconcile (${ui.total}, previous ${ui.previous}): lower it, or add the reason the owner accepted as conventions.uiReconciled.reason. A lower count is asked at every upgrade of the harness, also when the shared library has no new version, because what it has already still stands built by hand here; markup that is only joined lowers nothing.`
        : null;
  if (text) {
    console.error(github ? `::error title=Hand-built UI::${text}` : `✗ ${text}`);
    errors.push(text);
    process.exitCode = 1;
  }
}

{
  // F-164-T01: the verification planner is on in every project, or the project says why not; on, a workflow runs it.
  const { enabled, reason } = stamp.verification ?? {};
  const flows = new URL('../.github/workflows/', import.meta.url);
  const planned = () =>
    existsSync(flows) &&
    readdirSync(flows).some((f) => /^[^#\n]*verification\.mjs/m.test(readFileSync(new URL(f, flows), 'utf8')));
  if (enabled !== true) {
    if (!String(reason ?? '').trim())
      warn(
        'The verification planner is off without a recorded reason, so a PR that changes only records runs every test: set verification to { "enabled": true, "level": "records" } in .harness.json, or add verification.reason (docs/agents/verification.md).',
      );
  } else if (!planned())
    warn(
      'The verification planner is on, but no workflow runs it, so every PR still runs every test: add its step to CI (docs/agents/verification.md, "The records level").',
    );
}

// 4g. F-167-T02: a README.md that went out of date. A commit that only adds or updates the line
// `<!-- README checked YYYY-MM-DD: nothing to change -->` starts its age again (docs/agents/session-start.md).
const readmeFile = new URL('README.md', records);
if (existsSync(readmeFile)) {
  const root = fileURLToPath(here);
  const ref = records === here ? 'HEAD' : tip;
  const json = (path) => {
    try {
      return JSON.parse(readFileSync(new URL(path, records), 'utf8'));
    } catch {
      return {}; // missing, or named by the tool that owns it
    }
  };
  const list = (values) => {
    const all = [...new Set(values)];
    return all.slice(0, 10).join(', ') + (all.length > 10 ? ` and ${all.length - 10} more` : '');
  };
  // the text outside comments; one that never closes runs to the end
  const readme = readFileSync(readmeFile, 'utf8');
  const shown = [];
  for (let at = 0; at < readme.length;) {
    const open = readme.indexOf('<!--', at);
    shown.push(readme.slice(at, open < 0 ? readme.length : open));
    const close = open < 0 ? -1 : readme.indexOf('-->', open + 4);
    at = close < 0 ? readme.length : close + 3;
  }
  const prose = shown.join('').replace(/^ {0,3}(`{3,}|~{3,})[\s\S]*?^ {0,3}\1.*$/gm, '');

  // versions: only a number written right after this package's name, "Version" at the start of a
  // paragraph, heading or list item, or project-harness
  const text = prose.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '');
  const versions = (before) =>
    [
      ...text.matchAll(
        new RegExp(
          `${before}v?(\\d+\\.\\d+\\.\\d+)(?![\\w.]*\\d|\\s*\\+|\\s+(?:of|or (?:newer|later|above))\\b)`,
          'gim',
        ),
      ),
    ].map((m) => m[1]);
  const { name, version } = json('package.json');
  const own = String(version ?? '').match(/^\d+\.\d+\.\d+/)?.[0];
  if (own && own !== '0.0.0') {
    const escaped = String(name ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const listed = versions('(?:(?<![^\\n]\\n)^|^[ \\t]*[>#-]+[ \\t]+)(?:current |latest )?version:?[ \\t]+'); // may be a list of releases
    const named = escaped ? versions(`(?<![\\w@/.-])${escaped}(?:@|[ \\t]+(?:version[ \\t]+)?)`) : [];
    const old = [...(listed.includes(own) ? [] : listed), ...named.filter((v) => v !== own)];
    if (old.length)
      warn(`README.md names version ${list(old)} of this project; package.json says ${version}: correct the README.`);
  }
  const harnessVersion = json('.harness.json').version;
  const old = versions(
    '(?<!\\b(?:since|from|until|before|after)\\s+)(?<![\\w/.-])project[- ]harness[ \\t,:(]+(?:(?:version|release|template)[ \\t]+)?',
  ).filter((v) => v !== harnessVersion);
  if (harnessVersion && old.length)
    warn(
      `README.md names project-harness ${list(old)}; .harness.json says ${harnessVersion}: correct the README, or link to .harness.json instead of naming a number.`,
    );

  // relative links: the target is a file or folder that git has
  const links = prose.replace(/(?<!`)(`+)(?!`)(?:(?!\n\s*\n)[\s\S])*?(?<!`)\1(?!`)/g, '');
  const files = (
    records === here ? git('-C', root, 'ls-files', '-z') : git('-C', root, 'ls-tree', '-r', '-z', '--name-only', tip)
  )?.split('\0');
  const targets = [
    ...links.matchAll(/\]\(\s*(?:<([^>\n]+)>|([^\s)]+))/g),
    ...links.matchAll(/^ {0,3}\[[^\]]+\]:\s*(?:<([^>\n]+)>|(\S+))/gm),
    ...links.matchAll(/<(?:a|img)\b[^>]*?\b(?:href|src)="([^"]+)"/gi),
  ]
    .map((m) => m[1] ?? m[2])
    .filter((l) => !/^([a-z][a-z\d+.-]*:|[/#?])/i.test(l))
    .map((l) => {
      const path = l.replace(/[?#].*$/, '');
      try {
        return posix.normalize(decodeURIComponent(path)).replace(/\/$/, '');
      } catch {
        return posix.normalize(path).replace(/\/$/, '');
      }
    })
    .filter((l) => l !== '.' && l !== '..' && !l.startsWith('../')); // ../../issues is a GitHub page
  const missing = files ? targets.filter((l) => !files.some((f) => f === l || f.startsWith(`${l}/`))) : [];
  const local = missing.filter((l) => existsSync(join(root, l)));
  const dead = missing.filter((l) => !local.includes(l));
  if (dead.length) warn(`README.md links to files that do not exist (${list(dead)}): correct or remove the links.`);
  if (local.length)
    warn(
      `README.md links to files that are not on ${branch} (${list(local)}): only this checkout has them (generated or not committed); link what readers can open.`,
    );

  // age: feature steps closed in the tree now and not yet when the README last changed
  const [changedAt, time] = git('-C', root, 'log', '-1', '--format=%H %ct', ref, '--', 'README.md')?.split(' ') ?? [];
  const now = process.env.FRESHNESS_TODAY ? Date.parse(process.env.FRESHNESS_TODAY) : Date.now();
  const age = Math.floor((now - Number(time) * 1000) / 86_400_000);
  if (stamp.workItems && age > 14) {
    const closed = (at) =>
      git(
        '-C',
        root,
        'grep',
        '-lE',
        '"status": *"closed"',
        at,
        '--',
        `${stamp.workItems.tasks ?? 'docs/work/tasks'}/F-*.json`,
      )
        ?.split('\n')
        .map((l) => l.slice(at.length + 1)) ?? [];
    const before = new Set(closed(changedAt));
    const since = closed(ref).filter((f) => !before.has(f)).length;
    if (since >= 10)
      warn(
        `README.md is unchanged for ${age} days while ${since} feature steps closed: compare it with what the project does now and correct it; when nothing changes, add or update its line <!-- README checked YYYY-MM-DD: nothing to change -->.`,
      );
  }
}

// 4e. F-146-T01: workflows that run on the default branch after a merge or on a schedule (mainWorkflows in
// .harness.json, file names). Listed when the last finished run there is red, or none ran since its schedule asked (or in a day).
const mainWorkflows = stamp.mainWorkflows;
const mainListValid = Array.isArray(mainWorkflows) && mainWorkflows.every((w) => typeof w === 'string' && w.trim());
if (mainWorkflows !== undefined && !mainListValid)
  warn('mainWorkflows in .harness.json must be a list of workflow file names; ignored.');
if (mainListValid) {
  for (const workflow of mainWorkflows) {
    const listed = gh(
      'run',
      'list',
      '--workflow',
      workflow,
      '--branch',
      branch,
      '--limit',
      '20',
      '--json',
      'status,conclusion,createdAt,url',
    );
    if (listed === null) {
      warn(
        `${workflow}'s runs on ${branch} could not be read (gh unavailable or no such workflow): check the name in mainWorkflows, then npm run ci:status.`,
      );
      continue;
    }
    const runs = JSON.parse(listed);
    const done = runs.find((r) => r.status === 'completed');
    if (done && !['success', 'skipped', 'neutral'].includes(done.conclusion))
      warn(
        `${workflow}'s last run on ${branch} failed (${done.createdAt}): read ${done.url}, then fix it or record why.`,
      );
    const missed = noRunSince(`.github/workflows/${workflow}`, runs[0]?.createdAt);
    if (missed)
      warn(
        `${workflow} has no run on ${branch} ${missed} (last: ${runs[0]?.createdAt ?? 'none'}): check its trigger and its runs (gh run list --workflow ${workflow}).`,
      );
  }
}

// 4f. F-147-T03: the other worktrees that hold installs or build output (tools/worktree-sweep.mjs, when copied): idle
// lanes filled a disk on 2026-12-15. The primary checkout and the one this runs in are not counted; no du here (it
// took 11 s on 94 worktrees): the sweep gives the sizes.
const sweepTool = new URL('./worktree-sweep.mjs', import.meta.url);
if (existsSync(sweepTool))
  try {
    const { list } = await import(sweepTool);
    const here = realpathSync(git('rev-parse', '--show-toplevel') ?? '.');
    const held = list('.', { sizes: false }).filter((w) => !w.primary && w.path !== here && w.installs.length);
    if (held.length)
      warn(
        `${held.length} other worktree(s) hold installs or build output: ${held.map((w) => w.path).join(', ')}. Their sizes, and freeing the idle ones: npm run worktree:sweep (a dry run), then npm run worktree:sweep -- --apply.`,
      );
  } catch (e) {
    warn(`Worktree installs could not be listed: ${e.message}`);
  }

for (const i of infos) console.log(i);
if (!notes.length && !infos.length && !errors.length)
  console.log(
    live
      ? `Fresh: every PR merged lately names its step; last audit ${last} (${days} day(s) ago).`
      : `Fresh: backlog reconciled against current ${branch}; last audit ${last} (${days} day(s) ago).`,
  );
for (const n of notes) console.log(github ? `::warning title=Backlog freshness::${n}` : `! ${n}`);
if (due(notes, process.env, { linked: elsewhere(git, branch) }).length) process.exitCode = 1;
if ((notes.length || errors.length) && !verbose)
  console.log(
    `Freshness: ${notes.length + errors.length} finding(s) above; act on each (--verbose also prints the maintenance JSON).`,
  );

// 5. the harness template this project was applied from (tools/check-harness.mjs; skipped without a local template)
const harness = fileURLToPath(new URL('./check-harness.mjs', import.meta.url));
if (existsSync(harness))
  if (spawnSync(process.execPath, [harness, ...(github ? ['--github'] : [])], { stdio: 'inherit' }).status)
    if (!byChange()) process.exitCode = 1; // a safety release waits

// 3.0: ordinary freshness findings remain warnings; required maintenance evidence is a gate.
if (stamp.maintenance?.enabled || Number(String(stamp.version ?? '0').split('.')[0]) >= 3) {
  const maintenance = fileURLToPath(new URL('./maintenance.mjs', import.meta.url));
  if (!existsSync(maintenance)) {
    console.error('Required maintenance helper missing');
    process.exitCode = 1;
  } else
    try {
      if (verbose) execFileSync(process.execPath, [maintenance, 'check'], { stdio: 'inherit' });
      else {
        const r = JSON.parse(
          execFileSync(process.execPath, [maintenance, 'check'], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'inherit'],
          }),
        );
        console.log(
          r.enabled === false
            ? 'Maintenance evidence: not enabled.'
            : `Maintenance evidence: current, reviewed ${String(r.reviewed).slice(0, 10)}; ${r.outcomes?.length ?? 0} outcome(s).`,
        );
      }
    } catch (e) {
      if (e.stdout) process.stdout.write(e.stdout);
      console.error('Required maintenance review failed; resolve its evidence before proceeding.');
      process.exitCode = e.status || 1;
    }
}
