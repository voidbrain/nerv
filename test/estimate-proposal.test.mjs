// @ts-check
// F-258-T10: the weekly proposal of new hours, over invented clones, jobs and merges: what it says, the proof that code
// can check again, and what it takes to write it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { CodingJobHistory } from '../src/coding-job-history.ts';

/**
 * A test that writes hours: that asks GitHub first, and its stand-in is a script, which Windows does not start.
 * @param {string} name @param {(t: import('node:test').TestContext) => void} check
 */
const it = (name, check) =>
  void test(name, { skip: process.platform === 'win32' && 'the stand-in for the GitHub CLI is a script' }, check);

const tool = fileURLToPath(new URL('../tools/estimate-proposal.mjs', import.meta.url));

/** @param {import('node:test').TestContext} t */
function world(t) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-proposal-'));
  const clones = join(root, 'clones');
  mkdirSync(clones);
  const folder = (/** @type {string} */ project) => join(root, project);
  /** @param {string} cwd @param {string[]} args */
  const git = (cwd, ...args) =>
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, stdio: 'pipe' });
  const file = (/** @type {string} */ p, /** @type {string} */ id) => join(folder(p), 'docs/work/tasks', `${id}.json`);
  /** @param {string} p @param {string} id @param {string} status @param {number} hours @param {object[]} [prs] */
  const put = (p, id, status, hours, prs = []) =>
    writeFileSync(
      file(p, id),
      `${JSON.stringify({ id, status, category: 'code', effort: { size: 'medium', estimate: `${hours} h agent`, basis: 'Invented.', reviewed: '2030-03-10', agentHours: hours }, prs }, null, 2)}\n`,
    );
  const publish = (/** @type {string} */ p) => {
    git(folder(p), 'add', '-A');
    git(folder(p), 'commit', '-qm', 'x');
    git(folder(p), 'push', '-q', join(clones, `${p}.git`), 'main');
  };
  const nerv = join(root, 'nerv.sqlite');
  const db = new DatabaseSync(nerv);
  new CodingJobHistory(db);
  db.exec(`CREATE TABLE queue_jobs(queue, batch, step, job_id);
    CREATE TABLE queue_steps(queue, batch, step, state, pr);
    CREATE TABLE queue_step_briefs(queue, batch, step, brief)`);
  const index = join(root, 'index.sqlite');
  const ix = new DatabaseSync(index);
  ix.exec('CREATE TABLE merged_prs(repo, number, merged_at, created_at)');
  ix.exec('CREATE TABLE step_hours(repo, id, hours_before)');
  t.after(() => {
    db.close();
    ix.close();
    rmSync(root, { recursive: true, force: true });
  });
  for (const p of ['relay', 'lamp']) {
    mkdirSync(join(folder(p), 'docs/work/tasks'), { recursive: true });
    git(folder(p), 'init', '-q', '-b', 'main');
    git(folder(p), 'remote', 'add', 'origin', `https://example.invalid/team/${p}.git`);
    git(root, 'init', '-q', '--bare', '-b', 'main', join(clones, `${p}.git`));
  }
  const ids = [1, 2, 3, 4, 5].map((n) => `B-001-T0${n}`);
  for (const id of ids) put('relay', id, 'planned', 2);
  put('relay', 'B-002-T01', 'planned', 4);
  put('lamp', 'B-001-T01', 'planned', 3);
  put('lamp', 'F-001-T01', 'planned', 3);
  publish('relay');
  publish('lamp');
  ids.forEach((id, n) => {
    put('relay', id, 'closed', 0, [{ pr: n + 1 }]);
    db.prepare(
      "INSERT INTO coding_runs(run_id,job_id,repo_id,agent,step_id,started,ended,state,result,pr) VALUES(?,?,'relay','claude',?,'2020-03-10T10:00:00.000Z','2020-03-10T10:30:00.000Z','completed','finished',?)",
    ).run(id, id, id, n + 1);
    db.prepare('INSERT INTO queue_jobs VALUES(1,?,?,?)').run(n, `relay:${id}`, id);
    ix.prepare("INSERT INTO merged_prs VALUES('relay',?,'2020-03-10T12:00:00Z',NULL)").run(n + 1);
  });
  publish('relay');
  const saved = join(root, 'proposal.json');
  // A stand-in for the GitHub CLI: its open pull requests are in a file, and nobody claims a step.
  const bin = join(root, 'bin');
  const open = join(root, 'open.json');
  mkdirSync(bin);
  writeFileSync(open, '[]');
  writeFileSync(
    join(bin, 'gh'),
    `#!${process.execPath}
if (process.argv[2] === 'pr') process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(open)}, 'utf8'));
else { process.stderr.write('gh: Not Found (HTTP 404)'); process.exit(1); }
`,
  );
  chmodSync(join(bin, 'gh'), 0o755);
  const run = (/** @type {string[]} */ ...args) =>
    spawnSync(process.execPath, [tool, '--clones', clones, '--db', nerv, '--index', index, ...args], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` },
    });
  const read = (/** @type {string} */ p, /** @type {string} */ id) => JSON.parse(readFileSync(file(p, id), 'utf8'));
  /** A review of the saved proposal, as another agent leaves it. @param {object} [more] */
  const review = (more = {}) => {
    const p = JSON.parse(readFileSync(saved, 'utf8'));
    const out = join(root, 'review.json');
    const said = {
      proposal: p.digest,
      reader: 'Reviewer',
      at: new Date().toISOString(),
      verdict: 'agree',
      findings: ['The five samples are of one kind.'],
      largest: { relay: [4, 1] },
    };
    writeFileSync(out, JSON.stringify({ ...said, ...more }));
    return out;
  };
  /** @param {string} project @param {string[]} more */
  const write = (project, ...more) => run('--write', saved, '--repo', folder(project), '--by', 'Writer', ...more);
  /** The one review kept in a project. @param {string} project */
  const kept = (project) => {
    const at = join(folder(project), 'docs/work/hours-reviews');
    const [name, ...more] = readdirSync(at);
    assert.deepEqual(more, []);
    return JSON.parse(readFileSync(join(at, /** @type {string} */ (name)), 'utf8'));
  };
  return { run, open, saved, read, folder, put, publish, db, ix, review, write, kept };
}

test('F-258-T10: it says old and new hours for each project, from how many steps and where, with no record IDs', (t) => {
  const w = world(t);
  const ran = w.run();
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout, /relay: 4 h left, 1 h with the new hours/);
  assert.match(ran.stdout, /lamp: 6 h left, 3\.75 h with the new hours/);
  assert.match(ran.stdout, /5 steps of this project/);
  assert.match(ran.stdout, /5 steps of all projects/);
  assert.match(ran.stdout, /too few closed steps.*: 1\b/);
  assert.doesNotMatch(ran.stdout, /B-00|F-00/);
  assert.match(w.run('--lang', 'it').stdout, /relay: restano 4 h, 1 h con le ore nuove/);
});

test('F-258-T10: steps of the owner are not in it, as in the hours of the page', (t) => {
  const w = world(t);
  const file = join(w.folder('lamp'), 'docs/work/tasks/F-002-T01.json');
  const effort = { size: 'medium', estimate: '6 h', basis: 'Invented.', reviewed: '2030-03-10', agentHours: 6 };
  writeFileSync(file, JSON.stringify({ id: 'F-002-T01', status: 'planned', category: 'hardware', effort, prs: [] }));
  w.publish('lamp');
  assert.match(w.run().stdout, /lamp: 6 h left/);
});

test('F-258-T10: the saved proposal is its own proof: code makes it again and refuses one that was changed', (t) => {
  const w = world(t);
  assert.equal(w.run('--save', w.saved).status, 0);
  // What landed later does not change what was proposed then.
  w.ix.exec("INSERT INTO merged_prs VALUES('relay',99,'2999-01-01T00:00:00Z',NULL)");
  const good = w.run('--check', w.saved);
  assert.equal(good.status, 0, good.stderr);
  const p = JSON.parse(readFileSync(w.saved, 'utf8'));
  p.projects[1].lines[0].new = 8;
  writeFileSync(w.saved, JSON.stringify(p));
  assert.equal(w.run('--check', w.saved).status, 1);
  assert.equal(w.run('--check', `${w.saved}.none`).status, 2, 'no proof is no yes');
});

test('F-258-T10: --weekly makes one a week, not one a run', (t) => {
  const w = world(t);
  assert.equal(w.run('--weekly', '--save', w.saved).status, 0);
  const first = readFileSync(w.saved, 'utf8');
  assert.equal(w.run('--weekly', '--save', w.saved).status, 0);
  assert.equal(readFileSync(w.saved, 'utf8'), first);
  const old = { ...JSON.parse(first), at: new Date(Date.now() - 8 * 24 * 3600_000).toISOString() };
  writeFileSync(w.saved, JSON.stringify(old));
  assert.equal(w.run('--weekly', '--save', w.saved).status, 0);
  assert.notEqual(JSON.parse(readFileSync(w.saved, 'utf8')).at, old.at);
});

it('F-258-T10: it is written only with the review of somebody else, for steps that did not move, and keeps the baseline', (t) => {
  const w = world(t);
  w.run('--save', w.saved);
  assert.equal(w.write('relay').status, 2, 'nobody checked it');
  assert.equal(w.write('relay', '--checked-by', 'Reviewer').status, 2, 'a typed name is no review');
  for (const [wrong, why] of /** @type {[object, RegExp][]} */ ([
    [{ proposal: 'f'.repeat(64) }, /another proposal/],
    [{ reader: ' writer ' }, /somebody else/],
    [{ reader: '' }, /reader/],
    [{ verdict: 'changes' }, /does not agree/],
    [{ findings: [] }, /findings/],
    [{ at: '2020-01-01T00:00:00.000Z' }, /older/],
  ])) {
    const ran = w.write('relay', '--review', w.review(wrong));
    assert.equal(ran.status, 2);
    assert.match(ran.stderr, why);
  }
  assert.equal(w.read('relay', 'B-002-T01').effort.agentHours, 4, 'nothing was written');
  const ran = w.write('relay', '--review', w.review());
  assert.equal(ran.status, 0, ran.stderr);
  const { effort } = w.read('relay', 'B-002-T01');
  assert.deepEqual([effort.agentHours, effort.estimateAgentHours, effort.baselineAgentHours], [1, 1, 4]);
  assert.equal(effort.estimate, '1 h agent');
  assert.match(effort.basis, /New hours from closed steps \d{4}-\d\d-\d\d: 5 .*, checked by Reviewer/);
  assert.match(effort.basis, /; 4 h before,/, 'the live index reads the old figure here');
  const { digest } = JSON.parse(readFileSync(w.saved, 'utf8'));
  const kept = join(w.folder('relay'), 'docs/work/hours-reviews', `${digest.slice(0, 12)}.json`);
  const said = JSON.parse(readFileSync(kept, 'utf8'));
  assert.deepEqual(
    [said.proposal, said.reader, said.writer],
    [digest, 'Reviewer', 'Writer'],
    'it lands with the hours',
  );
  w.put('lamp', 'B-001-T01', 'planned', 7);
  assert.equal(w.write('lamp', '--review', w.review({ largest: { lamp: [6, 3.75] } })).status, 0);
  assert.equal(w.read('lamp', 'B-001-T01').effort.agentHours, 7, 'somebody estimated it again since');
});

it('F-258-T10: more than a quarter of the hours changes only when the review names both figures of that project', (t) => {
  const w = world(t);
  w.run('--save', w.saved);
  for (const largest of [undefined, {}, { lamp: [6, 3.75] }, { relay: [4, 2] }]) {
    const ran = w.write('relay', '--review', w.review({ largest }));
    assert.equal(ran.status, 2);
    assert.match(ran.stderr, /4 h.*1 h/);
  }
  assert.equal(w.read('relay', 'B-002-T01').effort.agentHours, 4);
  assert.equal(w.write('relay', '--review', w.review()).status, 0);
});

it('F-258-T10: more hours than before wait for the owner', (t) => {
  const w = world(t);
  w.db.exec("UPDATE coding_runs SET started = '2020-03-10T08:30:00.000Z', ended = '2020-03-10T11:00:00.000Z'");
  const ran = w.run('--save', w.saved);
  assert.match(ran.stdout, /for the owner/i);
  const review = w.review({ largest: { relay: [4, 5] } });
  const left = w.write('relay', '--review', review);
  assert.equal(left.status, 0);
  assert.match(left.stdout, /B-002-T01: 4 h to 5/, 'the rise is named');
  assert.equal(w.read('relay', 'B-002-T01').effort.agentHours, 4);
  w.write('relay', '--review', review, '--owner-said-yes');
  assert.equal(w.read('relay', 'B-002-T01').effort.agentHours, 5);
});

test('F-258-T10: it writes nothing while the live index cannot say what the hours were before', (t) => {
  const w = world(t);
  w.run('--save', w.saved);
  w.ix.exec('ALTER TABLE step_hours DROP COLUMN hours_before');
  const ran = w.write('relay', '--review', w.review());
  assert.equal(ran.status, 2);
  assert.match(ran.stderr, /live index/);
  assert.equal(w.read('relay', 'B-002-T01').effort.agentHours, 4);
});

test('F-258-T10: a project the live index counts and has no clone of is an error, not a shorter proposal', (t) => {
  const w = world(t);
  w.ix.exec("INSERT INTO step_hours VALUES('kettle','B-001-T01',NULL)");
  const ran = w.run('--save', w.saved);
  assert.equal(ran.status, 2);
  assert.match(ran.stderr, /kettle/);
});

/** Two features at 1 h that the closed ones say take longer, beside the bug at 4 h that takes less. @param {ReturnType<typeof world>} w */
function risesBesideCuts(w) {
  const done = [1, 2, 3, 4, 5].map((n) => ({ id: `F-008-T0${n}`, pr: 20 + n }));
  for (const id of ['F-009-T01', 'F-009-T02', ...done.map((d) => d.id)]) w.put('relay', id, 'planned', 1);
  w.publish('relay');
  for (const { id, pr } of done) {
    w.put('relay', id, 'closed', 0, [{ pr }]);
    w.db
      .prepare(
        "INSERT INTO coding_runs(run_id,job_id,repo_id,agent,step_id,started,ended,state,result,pr) VALUES(?,?,'relay','claude',?,'2020-03-10T09:10:00.000Z','2020-03-10T11:50:00.000Z','completed','finished',?)",
      )
      .run(id, id, id, pr);
    w.db.prepare('INSERT INTO queue_jobs VALUES(1,?,?,?)').run(pr, `relay:${id}`, id);
    w.ix.prepare("INSERT INTO merged_prs VALUES('relay',?,'2020-03-10T12:00:00Z',NULL)").run(pr);
  }
  w.publish('relay');
}

it('F-258-T10: the limit measures what is written: a rise that waits for the owner does not hide a cut', (t) => {
  const w = world(t);
  risesBesideCuts(w);
  w.run('--save', w.saved);
  const own = JSON.parse(readFileSync(w.saved, 'utf8')).projects.find((/** @type {any} */ p) => p.project === 'relay');
  assert.equal(own.before, 6);
  assert.ok(own.after >= own.before * 0.75, `the rises hide the cut: ${own.after}`);
  const refused = w.write('relay', '--review', w.review({ largest: undefined }));
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /6 h.*3 h/);
  assert.equal(w.read('relay', 'B-002-T01').effort.agentHours, 4);
  assert.equal(w.write('relay', '--review', w.review({ largest: { relay: [6, 3] } })).status, 0);
  assert.equal(w.read('relay', 'B-002-T01').effort.agentHours, 1);
  assert.equal(w.read('relay', 'F-009-T01').effort.agentHours, 1);
  const kept = w.kept('relay');
  assert.deepEqual([kept.before, kept.after, kept.less, kept.more], [6, 3, 3, 0]);
});

it('F-258-T11: a rise left out is named with its hours before and after, in what is kept and what is said', (t) => {
  const w = world(t);
  risesBesideCuts(w);
  w.run('--save', w.saved);
  const ran = w.write('relay', '--review', w.review({ largest: { relay: [6, 3] } }));
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout, /F-009-T01: 1 h to \d/);
  assert.match(ran.stdout, /F-009-T02/);
  const { waiting } = w.kept('relay');
  assert.deepEqual(
    waiting.map((/** @type {any} */ x) => [x.id, x.from]),
    [
      ['F-009-T01', 1],
      ['F-009-T02', 1],
    ],
  );
  assert.ok(waiting.every((/** @type {any} */ x) => x.to > x.from));
});

it('F-258-T10: with the yes of the owner cuts and rises are both counted, never one against the other', (t) => {
  const w = world(t);
  risesBesideCuts(w);
  w.run('--save', w.saved);
  const own = JSON.parse(readFileSync(w.saved, 'utf8')).projects.find((/** @type {any} */ p) => p.project === 'relay');
  assert.ok(
    Math.abs(own.after - own.before) <= own.before / 4,
    `the two nearly cancel: ${own.before} and ${own.after}`,
  );
  const refused = w.write('relay', '--review', w.review({ largest: undefined }), '--owner-said-yes');
  assert.equal(refused.status, 2);
  const named = w.review({ largest: { relay: [own.before, own.after] } });
  assert.equal(w.write('relay', '--review', named, '--owner-said-yes').status, 0);
  const kept = w.kept('relay');
  assert.deepEqual(
    [kept.before, kept.after, kept.less, kept.more],
    [6, own.after, 3, Math.round((own.after - 3) * 100) / 100],
  );
});

it('F-258-T10: a step that moved since the proposal is not in the figures', (t) => {
  const w = world(t);
  w.run('--save', w.saved);
  w.put('relay', 'B-002-T01', 'planned', 3);
  const ran = w.write('relay', '--review', w.review({ largest: undefined }));
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(w.read('relay', 'B-002-T01').effort.agentHours, 3);
});

it('F-258-T10: a step in work is not written, by a person either, and an unread GitHub writes nothing', (t) => {
  const w = world(t);
  w.run('--save', w.saved);
  rmSync(w.open);
  const unread = w.write('relay', '--review', w.review());
  assert.equal(unread.status, 2);
  assert.equal(w.read('relay', 'B-002-T01').effort.agentHours, 4);
  const pr = {
    number: 7,
    title: 'fix(B-002-T01): the lamp',
    body: '',
    headRefName: 'ada/lamp',
    files: [],
    changedFiles: 0,
  };
  writeFileSync(w.open, JSON.stringify([pr]));
  const ran = w.write('relay', '--review', w.review());
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout, /0 step files were written.*1 in work/);
  assert.equal(w.read('relay', 'B-002-T01').effort.agentHours, 4);
  assert.equal(w.run('--check', w.saved).status, 0, 'what is at work changes no proposal');
});
