// @ts-check
// F-258-T10: the weekly run over invented projects: it makes a proposal that code can check again, opens one pull
// request with the numbers where nothing is in doubt, and writes nothing where a person has to look first.
import { test as run } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { CodingJobHistory } from '../src/coding-job-history.ts';
import { reviewClass } from '../src/review-class.ts';

/** The run is made on the owner's Mac; the stand-in for the GitHub CLI is a script, which Windows does not start. */
const posix = { skip: process.platform === 'win32' && 'the stand-in for the GitHub CLI is a script' };
/** @param {string} name @param {(t: import('node:test').TestContext) => void} check */
const test = (name, check) => void run(name, posix, check);
const file = (/** @type {string} */ name) => fileURLToPath(new URL(`../tools/${name}`, import.meta.url));
/** Hours of a step that were counted anew before. */
const COUNTED =
  'Invented. New hours from closed steps 2030-03-01: 5 bug steps of this project, medium; 4 h before, checked by Ada.';

/**
 * relay: five closed bugs of 2 h that took half an hour each; one open bug, first 2 h, and one feature nobody can compare.
 * The open bug had `before` hours until a person's first write counted them anew.
 * @param {import('node:test').TestContext} t
 * @param {{ basis?: string, before?: number, hours?: number, feature?: number, started?: boolean }} [o]
 */
function world(t, { basis = COUNTED, before = 4, hours = 0.6, feature = 5, started = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-weekly-'));
  const clones = join(root, 'clones');
  const work = join(root, 'relay');
  const github = join(root, 'github.git');
  const clone = join(clones, 'relay.git');
  mkdirSync(join(work, 'docs/work/tasks'), { recursive: true });
  mkdirSync(join(work, 'docs/archive'), { recursive: true });
  mkdirSync(clones);
  /** @param {string} cwd @param {string[]} args */
  const git = (cwd, ...args) =>
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], {
      cwd,
      stdio: 'pipe',
      encoding: 'utf8',
    });
  /** @param {string} id @param {string} status @param {number} agentHours @param {object} [more] @param {object[]} [prs] */
  const put = (id, status, agentHours, more = {}, prs = []) =>
    writeFileSync(
      join(work, 'docs/work/tasks', `${id}.json`),
      `${JSON.stringify({ id, status, category: 'code', effort: { size: 'medium', estimate: 'x', basis: 'Invented.', reviewed: '2030-03-10', agentHours, ...more }, prs }, null, 2)}\n`,
    );
  git(root, 'init', '-q', '--bare', '-b', 'main', github);
  git(root, 'init', '-q', '--bare', '-b', 'main', clone);
  git(clone, 'remote', 'add', 'origin', github);
  git(work, 'init', '-q', '-b', 'main');
  const publish = () => {
    git(work, 'add', '-A');
    git(work, 'commit', '-qm', 'x');
    for (const to of [github, clone]) git(work, 'push', '-q', to, 'main');
  };
  const nerv = join(root, 'nerv.sqlite');
  const index = join(root, 'index.sqlite');
  const db = new DatabaseSync(nerv);
  const ix = new DatabaseSync(index);
  new CodingJobHistory(db);
  db.exec(`CREATE TABLE queue_jobs(queue, batch, step, job_id);
    CREATE TABLE queue_steps(queue, batch, step, state, pr);
    CREATE TABLE queue_step_briefs(queue, batch, step, brief)`);
  ix.exec('CREATE TABLE merged_prs(repo, number, merged_at, created_at)');
  ix.exec('CREATE TABLE step_hours(repo, id, baseline_agent_hours, hours_before)');
  ix.exec('CREATE TABLE fetches(repo PRIMARY KEY, fetched_at, error)');
  ix.prepare('INSERT INTO fetches VALUES(?,?,NULL)').run('relay', new Date().toISOString());
  t.after(() => {
    db.close();
    ix.close();
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(join(work, 'docs/archive/reconciliation-2026.md'), '# Reconciliation log 2026\n');
  put('B-002-T01', 'planned', before, { baselineAgentHours: 2 });
  publish();
  // What a person's first write leaves in the project, in one commit with the new hours.
  if (started) {
    mkdirSync(join(work, 'docs/work/hours-reviews'));
    const kept = {
      proposal: 'd',
      reader: 'Ada',
      verdict: 'agree',
      findings: ['x'],
      project: 'relay',
      before: 9,
      after: 8,
    };
    writeFileSync(join(work, 'docs/work/hours-reviews/d.json'), JSON.stringify(kept));
  }
  const ids = [1, 2, 3, 4, 5].map((n) => `B-001-T0${n}`);
  for (const id of ids) put(id, 'planned', 2);
  put('B-002-T01', 'planned', hours, { baselineAgentHours: 2, basis });
  put('F-001-T01', 'planned', feature);
  publish();
  ids.forEach((id, n) => {
    put(id, 'closed', 0, {}, [{ pr: n + 1 }]);
    db.prepare(
      "INSERT INTO coding_runs(run_id,job_id,repo_id,agent,step_id,started,ended,state,result,pr) VALUES(?,?,'relay','claude',?,'2020-03-10T10:00:00.000Z','2020-03-10T10:30:00.000Z','completed','finished',?)",
    ).run(id, id, id, n + 1);
    db.prepare('INSERT INTO queue_jobs VALUES(1,?,?,?)').run(n, `relay:${id}`, id);
    ix.prepare("INSERT INTO merged_prs VALUES('relay',?,'2020-03-10T12:00:00Z',NULL)").run(n + 1);
  });
  publish();
  // A stand-in for the GitHub CLI: it keeps what it was asked and answers from two files.
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const asked = join(root, 'asked.json');
  const open = join(root, 'open.json');
  const report = join(root, 'report.json');
  writeFileSync(open, '[]');
  writeFileSync(
    join(bin, 'gh'),
    `#!${process.execPath}
const fs = require('node:fs'), a = process.argv.slice(2), open = ${JSON.stringify(open)};
const does = (what) => fs.existsSync(open + '.' + what);
/** The switch goes off while this is asked. */
const off = (when) => does('off-' + when) && fs.writeFileSync(${JSON.stringify(join(root, 'config.json'))}, '{"autoEstimate":false}');
if (a[0] === 'api') {
  if (a[1].includes('.harness-claims.json') && does('claims')) process.stdout.write(fs.readFileSync(open + '.claims', 'utf8'));
  else { process.stderr.write('gh: Not Found (HTTP 404)'); process.exit(1); }
} else if (a[1] === 'list') {
  if (a.includes('--head') && does('unread')) { process.stderr.write('no answer'); process.exit(1); }
  if (a.includes('--head') && does('add')) fs.readFileSync(open + '.add', 'utf8') && require('node:child_process').execFileSync('sh', [open + '.add']);
  const head = a.includes('--head') && a[a.indexOf('--head') + 1];
  const none = { title: '', body: '', files: [], changedFiles: 0, isCrossRepository: false };
  const list = JSON.parse(fs.readFileSync(open, 'utf8')).map((p) => ({ ...none, ...p }));
  if (head && does('full'))
    for (let n = 0; n < Number(a[a.indexOf('--limit') + 1]); n++) list.push({ ...none, number: 900 + n, headRefName: head, isCrossRepository: true });
  if (a.includes('--repo')) off('read');
  process.stdout.write(JSON.stringify(list.filter((p) => !head || p.headRefName === head)));
}
else if (does('opens')) {
  // GitHub opened it, and its answer did not come back.
  fs.writeFileSync(open, JSON.stringify([{ number: 41, headRefName: a[a.indexOf('--head') + 1] }]));
  process.stderr.write('timed out'); process.exit(1);
}
else if (does('down')) { process.stderr.write('no network'); process.exit(1); }
else { if (does('keep-report')) fs.copyFileSync(${JSON.stringify(report)}, ${JSON.stringify(`${report}.during`)}); fs.writeFileSync(${JSON.stringify(asked)}, JSON.stringify(a)); console.log('https://github.com/team/relay/pull/41'); }
`,
  );
  chmodSync(join(bin, 'gh'), 0o755);
  const saved = join(root, 'proposal.json');
  const pushed = join(root, 'estimates/pushed-branches.json');
  const sources = ['--clones', clones, '--db', nerv, '--index', index];
  const temp = join(root, 'temp');
  mkdirSync(temp);
  const env = {
    ...process.env,
    TMPDIR: temp,
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    ...{ GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid' },
    ...{ GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' },
  };
  const node = (/** @type {string} */ tool, /** @type {string[]} */ ...args) =>
    spawnSync(process.execPath, [file(tool), ...sources, ...args], { encoding: 'utf8', env });
  const run = (projects = 'relay') => {
    const ran = node('estimate-weekly.mjs', '--home', root, '--report', report, '--save', saved, '--open', projects);
    assert.equal(ran.status, 0, ran.stderr);
    return JSON.parse(ran.stdout);
  };
  const branches = () => git(github, 'branch', '--format=%(refname:short)').trim().split('\n');
  return {
    root,
    pushed,
    temp,
    report,
    run,
    node,
    git,
    saved,
    asked,
    open,
    github,
    clone,
    branches,
    ix,
    db,
    work,
    put,
    publish,
  };
}

test('F-258-T10: no doubt: one pull request with the numbers, named in the log, and the clone of the index untouched', (t) => {
  const w = world(t);
  const refs = w.git(w.clone, 'for-each-ref');
  const said = w.run();
  assert.equal(said.projects.length, 1);
  const [relay] = said.projects;
  assert.deepEqual([relay.project, relay.pr, relay.doubt], ['relay', 41, null]);
  assert.deepEqual([relay.before, relay.after, relay.changed, relay.few], [5.6, 5.5, 1, 1]);
  const branch = w.branches().find((b) => b !== 'main');
  assert.match(String(branch), /^estimate\/new-hours-\d{4}-\d\d-\d\d$/);
  const step = JSON.parse(w.git(w.github, 'show', `${branch}:docs/work/tasks/B-002-T01.json`));
  // One step only: records of so few steps land unread, new hours that no person read never do.
  const all = w.git(w.github, 'diff', '--name-only', 'main', String(branch)).trim().split('\n');
  assert.notEqual(reviewClass(all, { risk: [], documentation: [] }), 'none', all.join(' '));
  assert.equal(JSON.parse(w.git(w.github, 'show', `${branch}:docs/work/hours-proposal.json`)).digest, said.digest);
  assert.equal(step.effort.agentHours, 0.5);
  assert.match(step.effort.basis, /4 h before, checked by Ada\. New hours .*; 0\.6 h before, checked by the review/);
  assert.match(w.git(w.github, 'show', `${branch}:docs/archive/reconciliation-2026.md`), /#41\b/);
  const files = w.git(w.github, 'ls-tree', '-r', '--name-only', String(branch));
  assert.doesNotMatch(files, /hours-reviews\/(?!d\.json)/, 'nobody reviewed it yet, so no review is claimed');
  const ask = JSON.parse(readFileSync(w.asked, 'utf8'));
  const body = ask[ask.indexOf('--body') + 1];
  assert.match(body, /5\.6 h left, 5\.5 h with the new hours/);
  assert.match(body, /bugs, medium: 1 steps, 0\.6 h to 0\.5 h \(5 steps of this project\)/);
  assert.ok(!ask.includes('--draft'), 'a normal pull request');
  assert.equal(w.git(w.clone, 'for-each-ref'), refs);
  assert.equal(w.git(w.clone, 'worktree', 'list').trim().split('\n').length, 1);
});

test('F-258-T10: what it leaves is its proof: the same proposal can be made again from the commits it names', (t) => {
  const w = world(t);
  const said = w.run();
  const p = JSON.parse(readFileSync(w.saved, 'utf8'));
  assert.equal(said.at, p.at);
  assert.equal(said.digest, p.digest);
  assert.equal(said.commits.relay, w.git(w.clone, 'rev-parse', 'main').trim());
  assert.equal(w.node('estimate-proposal.mjs', '--check', w.saved).status, 0);
});

const nothing = (/** @type {ReturnType<typeof world>} */ w, /** @type {string} */ doubt) => {
  const [relay] = w.run().projects;
  assert.deepEqual([relay.doubt, relay.pr], [doubt, null]);
  assert.deepEqual(w.branches(), ['main']);
  assert.ok(!existsSync(w.asked), 'nothing was asked of GitHub');
};
test('F-258-T10: the first write is never automatic, also when a step has the sentence of another', (t) =>
  nothing(world(t, { started: false }), 'first'));
test('F-258-T10: more than a quarter of the hours changing is left to a person', (t) =>
  nothing(world(t, { hours: 1, feature: 0.25 }), 'much'));
test('F-258-T11: a rise above the planned hours is written by no one, and named to the owner', (t) => {
  const w = world(t, { before: 2, feature: 90 });
  w.db.exec("UPDATE coding_runs SET started = '2020-03-10T08:30:00.000Z', ended = '2020-03-10T11:00:00.000Z'");
  const [relay] = w.run().projects;
  assert.deepEqual([relay.doubt, relay.pr], [null, null]);
  assert.deepEqual(
    relay.waiting.map((/** @type {any} */ x) => [x.id, x.from]),
    [['B-002-T01', 0.6]],
  );
  assert.deepEqual(w.branches(), ['main']);
  assert.ok(!existsSync(w.asked), 'nothing was asked of GitHub');
});
test('F-258-T11: a cut lands and a rise waits: the pull request names the rise, and so does the next week', (t) => {
  const w = world(t, { before: 0.3, hours: 0.3, feature: 40 });
  w.put('B-003-T01', 'planned', 4, { baselineAgentHours: 2 });
  w.publish();
  const [relay] = w.run().projects;
  assert.deepEqual([relay.pr, relay.doubt], [41, null]);
  assert.deepEqual(relay.waiting, [{ id: 'B-002-T01', from: 0.3, to: 0.5 }]);
  const branch = String(w.branches().find((b) => b !== 'main'));
  const task = (/** @type {string} */ id) =>
    JSON.parse(w.git(w.github, 'show', `${branch}:docs/work/tasks/${id}.json`));
  assert.equal(task('B-003-T01').effort.agentHours, 0.5);
  assert.equal(task('B-002-T01').effort.agentHours, 0.3, 'the rise waits');
  const ask = JSON.parse(readFileSync(w.asked, 'utf8'));
  assert.match(ask[ask.indexOf('--body') + 1], /wait for the owner.*\n- B-002-T01: 0\.3 h to 0\.5 h/);
  // The next week: the cut is written and its pull request is open; the rise is still named.
  writeFileSync(w.open, JSON.stringify([{ number: 41, headRefName: branch }]));
  const [next] = w.run().projects;
  assert.equal(next.doubt, 'open');
  assert.deepEqual(next.waiting, relay.waiting);
});
test('F-258-T15: the hours before are the same whatever the words in the basis say', (t) => {
  for (const basis of [COUNTED, COUNTED.replace('4 h before', '9 h before'), 'Counted anew; it was four hours.']) {
    const w = world(t, { basis });
    const planned = () => {
      assert.equal(w.node('estimate-proposal.mjs', '--save', w.saved).status, 0);
      return JSON.parse(readFileSync(w.saved, 'utf8')).projects[0].lines[0].planned;
    };
    assert.equal(planned(), 4, basis);
    // Hours that a person changes later are not what it was planned with.
    w.put('B-002-T01', 'planned', 0.7, { baselineAgentHours: 2, basis });
    w.publish();
    assert.equal(planned(), 4, basis);
  }
  // Without new hours from closed steps, a change of hours is only a person's.
  const never = world(t, { started: false });
  assert.equal(never.node('estimate-proposal.mjs', '--save', never.saved).status, 0);
  assert.equal(JSON.parse(readFileSync(never.saved, 'utf8')).projects[0].lines[0].planned, undefined);
});
test('F-258-T10: a live index without the hours before is left to a person', (t) => {
  const w = world(t);
  w.ix.exec('ALTER TABLE step_hours DROP COLUMN hours_before');
  nothing(w, 'index');
});
test('F-258-T10: it says whether the live index was the new one, also when nothing would change', (t) => {
  const w = world(t, { hours: 0.5 });
  assert.equal(w.run().index, true);
  w.ix.exec('ALTER TABLE step_hours DROP COLUMN hours_before');
  assert.equal(w.run().index, false);
});
test('F-258-T10: a live index or a clone that cannot be read ends the run with an error, not with a result', (t) => {
  const w = world(t);
  const fails = () => {
    const ran = w.node('estimate-weekly.mjs', '--home', w.root, '--save', w.saved, '--open', 'relay');
    assert.notEqual(ran.status, 0);
    assert.equal(ran.stdout, '');
    assert.notEqual(ran.stderr.trim(), '');
    assert.ok(!existsSync(w.asked));
    assert.deepEqual(w.branches(), ['main']);
  };
  const index = join(w.clone, '../../index.sqlite');
  renameSync(index, `${index}.away`);
  fails();
  assert.ok(!existsSync(index), 'and none was made in its place');
  renameSync(`${index}.away`, index);
  rmSync(join(w.clone, 'objects'), { recursive: true });
  fails();
});
test('F-258-T10: a project without a clone is named as not read, never left out', (t) => {
  const w = world(t);
  const lamp = w.run('relay,lamp').projects.find((/** @type {any} */ p) => p.project === 'lamp');
  assert.deepEqual([lamp?.doubt, lamp?.pr], ['failed', null]);
  assert.match(lamp.why, /clone/);
});
test('F-258-T10: a project the live index counts and has no clone of ends the run with its name, and nothing is opened', (t) => {
  const w = world(t);
  w.ix.exec("INSERT INTO step_hours VALUES('kettle','B-001-T01',NULL,NULL)");
  const ran = w.node('estimate-weekly.mjs', '--home', w.root, '--save', w.saved, '--open', 'relay');
  assert.notEqual(ran.status, 0);
  assert.equal(ran.stdout, '');
  assert.match(ran.stderr, /kettle/);
  assert.ok(!existsSync(w.asked));
  assert.deepEqual(w.branches(), ['main']);
});
test('F-258-T10: GitHub that cannot be read is no result in order', (t) => {
  const w = world(t);
  rmSync(w.open);
  const [relay] = w.run().projects;
  assert.deepEqual([relay.doubt, relay.pr], ['failed', null]);
  assert.deepEqual(w.branches(), ['main']);
});

test('F-258-T10: last week’s pull request is still open: no second one', (t) => {
  const w = world(t);
  writeFileSync(w.open, '[{"number":40,"headRefName":"estimate/new-hours-2030-03-03"}]');
  nothing(w, 'open');
});

test('F-258-T10: a project whose own check refuses the hours gets no branch, and says so', (t) => {
  const w = world(t);
  mkdirSync(join(w.work, 'tools'));
  writeFileSync(join(w.work, 'tools/work-items.mjs'), "console.error('Invalid task effort'); process.exit(1);\n");
  w.publish();
  const [relay] = w.run().projects;
  assert.equal(relay.doubt, 'refused');
  assert.match(relay.why, /Invalid task effort/);
  assert.deepEqual(w.branches(), ['main']);
});

test('F-258-T10: a pull request that was not opened leaves no branch behind, and is no success', (t) => {
  const w = world(t);
  writeFileSync(`${w.open}.down`, '');
  const [relay] = w.run().projects;
  assert.deepEqual([relay.doubt, relay.pr], ['failed', null]);
  assert.match(relay.why, /no network/);
  assert.deepEqual(w.branches(), ['main']);
});

test('F-258-T10: a project NERV may not work in, and one with nothing to change, get no pull request', (t) => {
  const w = world(t);
  const [relay] = w.run('').projects;
  assert.deepEqual([relay.doubt, relay.pr], [null, null]);
  assert.deepEqual(w.branches(), ['main']);
  const same = world(t, { hours: 0.5 });
  assert.deepEqual([same.run().projects[0].changed, same.branches()], [0, ['main']]);
});

const config = (/** @type {ReturnType<typeof world>} */ w, /** @type {boolean} */ on) =>
  writeFileSync(join(w.root, 'config.json'), JSON.stringify({ autoEstimate: on }));
test('F-258-T10: switched off after the program started: nothing is pushed', (t) => {
  const w = world(t);
  config(w, false);
  nothing(w, 'off');
  // While GitHub is asked, just before the push.
  config(w, true);
  writeFileSync(`${w.open}.off-read`, '');
  nothing(w, 'off');
});
test('F-258-T10: switched off between the push and the pull request: the branch goes again, and none is opened', (t) => {
  const w = world(t);
  // GitHub's own side turns it off when the branch arrives.
  const hook = join(w.github, 'hooks/post-receive');
  writeFileSync(
    hook,
    `#!/bin/sh\necho '{"autoEstimate":false}' > '${join(w.root, 'config.json')}'\necho x >> '${w.root}/pushes'\n`,
  );
  chmodSync(hook, 0o755);
  nothing(w, 'off');
  assert.equal(readFileSync(join(w.root, 'pushes'), 'utf8').trim().split('\n').length, 2, 'pushed, and taken away');
});
test('F-258-T10: a switch that cannot be read is not on', (t) => {
  const w = world(t);
  writeFileSync(join(w.root, 'config.json'), '{"autoEst');
  nothing(w, 'failed');
});

/** Each way in which somebody can be on the open bug. @type {[string, (w: ReturnType<typeof world>) => void][]} */
const WORK = [
  [
    'a run that has not ended',
    (w) =>
      w.db.exec(
        "INSERT INTO coding_runs(run_id,job_id,repo_id,agent,step_id,started,state,result) VALUES('r9','j9','relay','claude','B-002-T01','2030-03-10T10:00:00.000Z','running','running')",
      ),
  ],
  [
    'a live claim',
    (w) =>
      writeFileSync(
        `${w.open}.claims`,
        JSON.stringify({
          claims: [{ task: 'B-002-T01', owner: 'Ada', state: 'active', expires: Date.now() + 3_600_000 }],
        }),
      ),
  ],
  [
    'an open pull request',
    (w) => writeFileSync(w.open, '[{"number":7,"title":"fix(B-002-T01): the lamp","headRefName":"ada/lamp"}]'),
  ],
];
for (const [how, start] of WORK)
  test(`F-258-T10: a step in work is left as it is, and counted: ${how}`, (t) => {
    const w = world(t);
    start(w);
    const [relay] = w.run().projects;
    assert.deepEqual([relay.pr, relay.doubt, relay.taken, relay.changed], [null, null, 1, 1]);
    assert.deepEqual(w.branches(), ['main']);
    // The proposal holds it still: code makes the same again whatever is at work.
    assert.equal(JSON.parse(readFileSync(w.saved, 'utf8')).projects[0].lines.length, 1);
    assert.equal(w.node('estimate-proposal.mjs', '--check', w.saved).status, 0);
  });
test('F-258-T10: a claim that ran out holds no step', (t) => {
  const w = world(t);
  const claims = [{ task: 'B-002-T01', owner: 'Ada', state: 'active', expires: Date.now() - 1000 }];
  writeFileSync(`${w.open}.claims`, JSON.stringify({ claims }));
  assert.equal(w.run().projects[0].pr, 41);
});

/** A branch on GitHub with one commit of its own. @param {ReturnType<typeof world>} w @param {string} name */
const branchAt = (w, name) => {
  const sha = w.git(w.github, 'commit-tree', 'main^{tree}', '-p', 'main', '-m', TITLE).trim();
  w.git(w.github, 'update-ref', `refs/heads/${name}`, sha);
  return sha;
};
const TITLE = 'docs: new hours for 1 open steps, from the real hours of closed ones';
/** One that a run which was cut off pushed, and wrote down. @param {ReturnType<typeof world>} w @param {string} name */
const left = (w, name) => {
  const book = existsSync(w.pushed) ? JSON.parse(readFileSync(w.pushed, 'utf8')) : { relay: {} };
  book.relay[name] = [branchAt(w, name)];
  mkdirSync(dirname(w.pushed), { recursive: true });
  writeFileSync(w.pushed, JSON.stringify(book));
};
const OLD = 'estimate/new-hours-2020-03-03';

test('F-258-T10: a branch goes only when GitHub says that it has no pull request', (t) => {
  for (const how of ['unread', 'full']) {
    const w = world(t, { hours: 0.5 });
    left(w, OLD);
    writeFileSync(`${w.open}.${how}`, '');
    const [relay] = w.run().projects;
    assert.deepEqual([relay.doubt, w.branches().sort()], ['failed', [OLD, 'main']], how);
  }
});

test('F-258-T10: a commit that somebody adds while it is looked at is not lost', (t) => {
  const w = world(t, { hours: 0.5 });
  left(w, OLD);
  writeFileSync(`${w.open}.add`, `git --git-dir='${w.github}' update-ref refs/heads/${OLD} main\n`);
  const [relay] = w.run().projects;
  assert.deepEqual([relay.doubt, w.branches().sort()], ['failed', [OLD, 'main']]);
});

test('F-258-T10: a pull request that GitHub opened without an answer keeps its branch, and its number is said', (t) => {
  const w = world(t);
  writeFileSync(`${w.open}.opens`, '');
  const [relay] = w.run().projects;
  assert.deepEqual([relay.doubt, relay.pr], ['failed', 41]);
  assert.equal(w.branches().length, 2);
  // Nobody can tell whether it was opened.
  const none = world(t);
  writeFileSync(`${none.open}.down`, '');
  writeFileSync(`${none.open}.unread`, '');
  assert.deepEqual([none.run().projects[0].pr, none.branches().length], [null, 2]);
  // It is written down with its commit, so a later run can look again; an open one is not.
  const at = none.git(none.github, 'rev-parse', none.branches()[0] ?? '').trim();
  assert.deepEqual(Object.values(JSON.parse(readFileSync(none.pushed, 'utf8')).relay), [[at]]);
  const fine = world(t);
  fine.run();
  assert.deepEqual(JSON.parse(readFileSync(fine.pushed, 'utf8')), {});
});

test('F-258-T10: the number is in the report as soon as the pull request is open', (t) => {
  const w = world(t);
  // The second push, after it was opened, finds the report.
  const hook = join(w.github, 'hooks/post-receive');
  writeFileSync(hook, `#!/bin/sh\ncp '${w.report}' '${w.report}.pushed'\n`);
  chmodSync(hook, 0o755);
  const said = w.run();
  const during = JSON.parse(readFileSync(`${w.report}.pushed`, 'utf8'));
  assert.deepEqual([during.projects[0].pr, during.projects.length, during.todo], [41, 1, ['relay']]);
  assert.deepEqual([said.projects.length, said.todo], [1, []]);
});

test('F-258-T10: what a run that was cut off left is cleared at the next start, and nothing else', (t) => {
  const w = world(t, { hours: 0.5 });
  const today = `estimate/new-hours-${new Date().toISOString().slice(0, 10)}`;
  for (const name of ['2020-03-03', '2020-03-04', '2020-03-05']) left(w, `estimate/new-hours-${name}`);
  left(w, today);
  // Somebody went on with this one, and made that one, with the words of NERV.
  w.git(
    w.github,
    'update-ref',
    'refs/heads/estimate/new-hours-2020-03-05',
    w.git(w.github, 'commit-tree', 'main^{tree}', '-p', 'estimate/new-hours-2020-03-05', '-m', TITLE).trim(),
  );
  branchAt(w, 'estimate/new-hours-2020-03-06');
  writeFileSync(w.open, '[{"number":40,"headRefName":"estimate/new-hours-2020-03-04"}]');
  for (const name of ['nerv-new-hours-old', 'nerv-new-hours-now', 'other-old']) mkdirSync(join(w.temp, name));
  const old = new Date(Date.now() - 2 * 3_600_000);
  for (const name of ['nerv-new-hours-old', 'other-old']) utimesSync(join(w.temp, name), old, old);
  w.run();
  const kept = ['estimate/new-hours-2020-03-04', 'estimate/new-hours-2020-03-05', 'estimate/new-hours-2020-03-06'];
  assert.deepEqual(w.branches().sort(), [...kept, today, 'main'].sort());
  assert.deepEqual(readdirSync(w.temp).sort(), ['nerv-new-hours-now', 'other-old']);
});

test('F-258-T10: a pull request from a copy of somebody else does not hold ours', (t) => {
  const w = world(t);
  writeFileSync(w.open, '[{"number":40,"headRefName":"estimate/new-hours-2030-03-03","isCrossRepository":true}]');
  assert.equal(w.run().projects[0].pr, 41);
});

test('F-258-T10: the report is whole after each project: a run that is cut off loses no number', (t) => {
  const w = world(t);
  writeFileSync(`${w.open}.keep-report`, '');
  const said = w.run();
  assert.deepEqual(said.todo, []);
  assert.deepEqual(JSON.parse(readFileSync(w.report, 'utf8')), said);
  // What stood there when the pull request was asked for: the proposal is made, and this project is still to do.
  const during = JSON.parse(readFileSync(`${w.report}.during`, 'utf8'));
  assert.deepEqual([during.digest, during.todo, during.projects], [said.digest, ['relay'], []]);
});

test('F-258-T10: it says how old each clone is, also when there is nothing to write', (t) => {
  const w = world(t, { hours: 0.5 });
  const at = '2030-01-01T00:00:00.000Z';
  w.ix.prepare("UPDATE fetches SET fetched_at=?, error='no network'").run(at);
  assert.deepEqual(w.run().fetched, { relay: at });
  w.ix.exec('DROP TABLE fetches');
  assert.deepEqual(w.run().fetched, { relay: null });
});
