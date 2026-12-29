// @ts-check
// F-258-T10: the command that fills the real hours of closed steps, on an invented project, database and index.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { CodingJobHistory } from '../src/coding-job-history.ts';

const tool = fileURLToPath(new URL('../tools/estimate-actuals.mjs', import.meta.url));

/** @param {import('node:test').TestContext} t */
function world(t) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-actuals-'));
  const repo = join(root, 'Relay');
  const tasks = join(repo, 'docs/work/tasks');
  mkdirSync(tasks, { recursive: true });
  /** @param {string[]} args */
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd: repo });
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'https://example.invalid/team/Relay.git');
  const file = (/** @type {string} */ id) => join(tasks, `${id}.json`);
  const read = (/** @type {string} */ id) => JSON.parse(readFileSync(file(id), 'utf8'));
  /** @param {string} id @param {string} status @param {Record<string, unknown>} effort @param {object[]} [prs] */
  const put = (id, status, effort, prs = []) =>
    writeFileSync(
      file(id),
      `${JSON.stringify({ id, status, category: 'code', effort: { size: 'small', basis: 'Invented.', reviewed: '2030-03-10', ...effort }, prs }, null, 2)}\n`,
    );
  const commit = () => {
    git('add', '-A');
    git('commit', '-qm', 'x');
  };

  const nerv = join(root, 'nerv.sqlite');
  const db = new DatabaseSync(nerv);
  new CodingJobHistory(db);
  db.exec(`CREATE TABLE queue_jobs(queue, batch, step, job_id);
    CREATE TABLE queue_steps(queue, batch, step, state, pr);
    CREATE TABLE queue_step_briefs(queue, batch, step, brief)`);
  let n = 0;
  /** @param {string} id @param {string} from @param {string} to @param {{ pr?: number, state?: string, brief?: string }} [more] */
  const job = (id, from, to, { pr, state = 'done', brief } = {}) => {
    n += 1;
    db.prepare(
      "INSERT INTO coding_runs(run_id,job_id,repo_id,agent,step_id,started,ended,state,result,pr) VALUES(?,?,'relay','claude',?,?,?,'completed','finished',?)",
    ).run(`r${n}`, `j${n}`, id, `2030-03-10T${from}:00.000Z`, `2030-03-10T${to}:00.000Z`, pr ?? null);
    db.prepare('INSERT INTO queue_jobs VALUES(1,?,?,?)').run(n, `relay:${id}`, `j${n}`);
    db.prepare('INSERT INTO queue_steps VALUES(1,?,?,?,NULL)').run(n, `relay:${id}`, state);
    if (brief) db.prepare('INSERT INTO queue_step_briefs VALUES(1,?,?,?)').run(n, `relay:${id}`, brief);
  };
  const index = join(root, 'index.sqlite');
  const ix = new DatabaseSync(index);
  ix.exec('CREATE TABLE merged_prs(repo, number, merged_at, created_at)');
  /** @param {number} number @param {string} time */
  const merge = (number, time) =>
    ix.prepare("INSERT INTO merged_prs VALUES('relay',?,?,NULL)").run(number, `2030-03-10T${time}:00Z`);
  t.after(() => {
    db.close();
    ix.close();
    // Windows removes no folder whose files are open.
    rmSync(root, { recursive: true, force: true });
  });
  /** @param {string[]} args */
  const run = (...args) =>
    spawnSync(process.execPath, [tool, '--repo', repo, '--db', nerv, '--index', index, ...args], { encoding: 'utf8' });

  // As they were planned, then as they were closed: closing sets the hours left to 0 and keeps no baseline.
  put('B-001-T01', 'planned', { agentHours: 2 });
  commit();
  put('B-001-T01', 'closed', { agentHours: 0 }, [{ pr: 7 }]);
  put('B-001-T02', 'closed', { agentHours: 0 }, [{ pr: 7 }]);
  put('B-001-T03', 'closed', { agentHours: 0, actualAgentHours: 9, actualSource: 'stated' });
  put('B-001-T04', 'closed', { agentHours: 0, reviewed: '2030-01-01' });
  put('B-001-T05', 'planned', { agentHours: 1 });
  put('B-001-T06', 'closed', { agentHours: 0 }, [{ pr: 7, note: 'recorded' }]);
  commit();
  job('B-001-T01', '10:00', '10:12', { pr: 7 });
  job('B-001-T05', '10:00', '10:12', { pr: 7 });
  job('B-001-T06', '14:00', '14:03', { brief: 'verify and close (implemented): PR #7 merged' });
  merge(7, '12:10');
  merge(3, '12:30');
  return { repo, run, read, git, put };
}

test('F-258-T10: it prints first and changes nothing without --write', (t) => {
  const w = world(t);
  w.put('B-001-T02', 'closed', { agentHours: 0 }, [{ pr: 3 }]);
  w.git('commit', '-qam', 'x');
  const ran = w.run();
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout, /real hours found: 1\b/i);
  assert.match(ran.stdout, /outside the queues: 1\b/);
  assert.match(ran.stdout, /only closed.*: 1\b/);
  assert.match(ran.stdout, /Nothing was written/);
  assert.doesNotMatch(ran.stdout, /B-001/, 'no record IDs');
  assert.equal(String(w.git('status', '--porcelain')), '');
  const italian = w.run('--lang', 'it');
  assert.match(italian.stdout, /Ore reali trovate: 1\b/);
  assert.match(italian.stdout, /Non è stato scritto nulla/);
});

test('F-258-T10: --write keeps what was known, says why nothing is known, and restores the first estimate', (t) => {
  const w = world(t);
  w.put('B-001-T02', 'closed', { agentHours: 0 }, [{ pr: 3 }]);
  w.git('commit', '-qam', 'x');
  const before = w.read('B-001-T03');
  const ran = w.run('--write');
  assert.equal(ran.status, 0, ran.stderr);
  const built = w.read('B-001-T01').effort;
  assert.equal(built.actualAgentHours, 2.25, 'in quarter hours, as the records ask');
  assert.equal(built.actualSource, 'measured');
  assert.equal(built.baselineAgentHours, 2);
  assert.match(built.basis, /working time 0\.2 h; from start to merge 2\.17 h/);
  for (const [id, why] of [
    ['B-001-T02', /No actual: .*outside the queues/],
    ['B-001-T06', /No actual: .*only closed/],
  ]) {
    const { effort } = w.read(String(id));
    assert.match(effort.basis, /** @type {RegExp} */ (why));
    assert.ok(!('actualAgentHours' in effort) && !('actualSource' in effort), 'not known is not 0');
  }
  assert.deepEqual(w.read('B-001-T03'), before);
  assert.doesNotMatch(w.read('B-001-T04').effort.basis, /No actual/, 'closed before NERV kept its jobs');
  assert.ok(!('actualAgentHours' in w.read('B-001-T05').effort), 'an open step');
  const once = String(w.git('diff'));
  assert.equal(w.run('--write').status, 0);
  assert.equal(String(w.git('diff')), once, 'a second run changes nothing');
});

test('F-258-T10: one job whose pull request holds another step too is of several steps', (t) => {
  const w = world(t);
  const { steps } = JSON.parse(w.run('--json').stdout);
  const why = Object.fromEntries(steps.map((/** @type {any} */ s) => [s.id, s.why ?? 'known']));
  assert.equal(why['B-001-T01'], 'several');
});

test('F-258-T10: a folder or a database that cannot be read ends with its reason, never with 0 steps', (t) => {
  const w = world(t);
  for (const args of [
    ['--repo', join(w.repo, 'nowhere')],
    ['--db', join(w.repo, 'none.sqlite')],
  ]) {
    const ran = w.run(...args);
    assert.equal(ran.status, 2);
    assert.match(ran.stderr, /./);
  }
});

test('F-258-T10: the command has its name in package.json', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(scripts['estimate:actuals'], 'node tools/estimate-actuals.mjs');
});
