// @ts-check
// F-258-T10: the weekly run over invented projects: it makes a proposal that code can check again, opens one pull
// request with the numbers where nothing is in doubt, and writes nothing where a person has to look first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { CodingJobHistory } from '../src/coding-job-history.ts';
import { reviewClass } from '../src/review-class.ts';

const file = (/** @type {string} */ name) => fileURLToPath(new URL(`../tools/${name}`, import.meta.url));
/** Hours of a step that were counted anew before. */
const COUNTED =
  'Invented. New hours from closed steps 2030-03-01: 5 bug steps of this project, medium; 4 h before, checked by Ada.';

/**
 * relay: five closed bugs of 2 h that took half an hour each; one open bug, first 2 h, and one feature nobody can compare.
 * @param {import('node:test').TestContext} t @param {{ basis?: string, hours?: number, feature?: number }} [o]
 */
function world(t, { basis = COUNTED, hours = 0.6, feature = 5 } = {}) {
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
  t.after(() => {
    db.close();
    ix.close();
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(join(work, 'docs/archive/reconciliation-2026.md'), '# Reconciliation log 2026\n');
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
  writeFileSync(open, '[]');
  writeFileSync(
    join(bin, 'gh'),
    `#!${process.execPath}
const fs = require('node:fs'), a = process.argv.slice(2);
if (a[1] === 'list') process.stdout.write(fs.readFileSync(${JSON.stringify(open)}, 'utf8'));
else if (fs.existsSync(${JSON.stringify(open)} + '.down')) { process.stderr.write('no network'); process.exit(1); }
else { fs.writeFileSync(${JSON.stringify(asked)}, JSON.stringify(a)); console.log('https://github.com/team/relay/pull/41'); }
`,
  );
  chmodSync(join(bin, 'gh'), 0o755);
  const saved = join(root, 'proposal.json');
  const sources = ['--clones', clones, '--db', nerv, '--index', index];
  const env = {
    ...process.env,
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    ...{ GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid' },
    ...{ GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' },
  };
  const node = (/** @type {string} */ tool, /** @type {string[]} */ ...args) =>
    spawnSync(process.execPath, [file(tool), ...sources, ...args], { encoding: 'utf8', env });
  const run = (projects = 'relay') => {
    const ran = node('estimate-weekly.mjs', '--save', saved, '--open', projects);
    assert.equal(ran.status, 0, ran.stderr);
    return JSON.parse(ran.stdout);
  };
  const branches = () => git(github, 'branch', '--format=%(refname:short)').trim().split('\n');
  return { run, node, git, saved, asked, open, github, clone, branches, ix, db, work, put, publish };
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
  assert.doesNotMatch(files, /hours-reviews/, 'nobody reviewed it yet, so no review is claimed');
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
test('F-258-T10: the first write is never automatic', (t) => nothing(world(t, { basis: 'Invented.' }), 'first'));
test('F-258-T10: more than a quarter of the hours changing is left to a person', (t) =>
  nothing(world(t, { hours: 1, feature: 0.25 }), 'much'));
test('F-258-T10: a rise above the planned hours is left to a person', (t) => {
  const w = world(t, { basis: COUNTED.replace('4 h before', '2 h before'), feature: 90 });
  w.db.exec("UPDATE coding_runs SET started = '2020-03-10T08:30:00.000Z', ended = '2020-03-10T11:00:00.000Z'");
  nothing(w, 'rise');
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
    const ran = w.node('estimate-weekly.mjs', '--save', w.saved, '--open', 'relay');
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
  const ran = w.node('estimate-weekly.mjs', '--save', w.saved, '--open', 'relay');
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
