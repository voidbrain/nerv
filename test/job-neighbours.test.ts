// F-239-T02: the rules for a job beside others in its repository (docs/decisions/lane-approval.md, "Per-repository job
// limit"), pure. The joins are in test/jobs-per-repo.test.ts. Invented data.
import assert from 'node:assert/strict';
import { describe, it, test } from 'node:test';
import { receiptJob, nextRunId } from '../src/job-neighbours.ts';
import { ADD_ONLY_FILES, jobWait, jobWaitText, namesFiles, type JobFacts } from '../src/job-rules.ts';

const job = (step: string, over: Partial<JobFacts> = {}): JobFacts => ({
  job: `${step.toLowerCase()}-0a1b2c3d`,
  step,
  areas: [],
  files: [],
  ...over,
});
const rules = { limit: 3, addOnlyFiles: ADD_ONLY_FILES };
const say = (w: ReturnType<typeof jobWait>) => w && [jobWaitText(w, 'en'), jobWaitText(w, 'it')];

test('F-239-T02: fewer than the limit may run; the text names the count, and a limit of 1 reads as before', () => {
  const running = [job('F-001-T01'), job('F-002-T01'), job('F-003-T01')];
  assert.equal(jobWait('alpha', job('F-004-T01'), running.slice(0, 2), rules), null);
  assert.deepEqual(say(jobWait('alpha', job('F-004-T01'), running, rules)), [
    'repository alpha runs 3 of 3 jobs',
    'repository alpha: 3 job in corso su 3',
  ]);
  assert.deepEqual(say(jobWait('alpha', job('F-004-T01'), running.slice(0, 1), { ...rules, limit: 1 })), [
    'repository alpha busy',
    'repository alpha occupato',
  ]);
  // A lowered limit stops nothing that runs; nothing new starts.
  assert.equal(jobWait('alpha', job('F-004-T01'), running, { ...rules, limit: 2 })?.cause, 'repo-held');
});

test('F-239-T02: never beside a job of the same record or area, each a cause of its own', () => {
  assert.deepEqual(say(jobWait('alpha', job('F-001-T02'), [job('F-001-T01')], rules)), [
    'waits for alpha:F-001-T01, a step of the same record',
    'aspetta alpha:F-001-T01, un passo dello stesso record',
  ]);
  const ui = { areas: ['web', 'ui'] };
  assert.deepEqual(say(jobWait('alpha', job('F-002-T01', { areas: ['ui'] }), [job('F-001-T01', ui)], rules)), [
    'waits for alpha:F-001-T01, a step of the same area (ui)',
    'aspetta alpha:F-001-T01, un passo della stessa area (ui)',
  ]);
  assert.equal(jobWait('alpha', job('F-002-T01'), [job('F-001-T01', ui)], rules), null, 'no area: only its record');
  const change = { job: 'job-0a1b2c3d', step: null, areas: [] };
  assert.equal(jobWait('alpha', change, [change], rules)?.cause, 'same-record', 'two runs would share a worktree');
});

test('F-239-T08: steps of one record or area run together when both name their files and share none', () => {
  const over = (files: string[]) => ({ areas: ['ui'], named: true, files });
  const mine = job('F-001-T02', over(['src/a.ts', 'web/lamp/**', 'docs/work/records/F-001.md']));
  const beside = (files: string[], more: Partial<JobFacts> = {}) =>
    jobWait('alpha', mine, [job('F-001-T01', { ...over(files), ...more })], rules);
  assert.equal(beside(['src/b.ts', 'docs/work/records/F-001.md']), null, 'a note in the record is no shared file');
  assert.deepEqual(say(beside(['src/b.ts', 'src/a.ts'])), [
    'waits for alpha:F-001-T01, which changes src/a.ts too',
    'aspetta alpha:F-001-T01, che cambia anche src/a.ts',
  ]);
  assert.equal(beside(['web/lamp/on.ts'])?.cause, 'file-overlap', 'a file of a folder it names');
  assert.equal(beside(['web/**'])?.cause, 'file-overlap', 'a folder around it');
  assert.equal(beside(['web/lamps.ts']), null);
  assert.equal(beside(['src/b.ts'], { named: false })?.cause, 'same-record', 'one that names no file: as before');
  assert.equal(beside([], { files: 'many' })?.cause, 'same-record');
  const { files: _files, ...unread } = job('F-001-T01', over([]));
  assert.deepEqual(jobWait('alpha', mine, [unread], rules), { cause: 'repo-held', repo: 'alpha', unread: true });
  assert.equal(
    jobWait('alpha', { ...mine, named: false }, [unread], rules)?.cause,
    'same-record',
    'the reason that is known comes first',
  );
  assert.equal(
    jobWait('alpha', { ...mine, step: 'F-001-T01' }, [job('F-001-T01', over([]))], rules)?.cause,
    'same-record',
  );
});

test('F-239-T08: a `contract:` entry is no file: a step naming only contracts names none and waits as before', () => {
  const none = ['AGENTS.md', 'generated:views'];
  assert.equal(namesFiles(['contract:backlog-ids', ...none], []), false);
  assert.equal(namesFiles(['contract:backlog-ids', 'src/a.ts'], []), true, 'a file beside a contract still counts');
});

test('F-239-T02: never beside a job that changes a file it is expected to change; an add-only file does not count', () => {
  const mine = job('F-002-T01', { files: ['web/src/i18n.ts', 'docs/work/records/F-001.md', 'src/a.ts'] });
  const other = (files: string[]) => [job('F-001-T01', { files })];
  assert.deepEqual(say(jobWait('alpha', mine, other(['src/b.ts', 'src/a.ts']), rules)), [
    'waits for alpha:F-001-T01, which changes src/a.ts too',
    'aspetta alpha:F-001-T01, che cambia anche src/a.ts',
  ]);
  assert.equal(jobWait('alpha', mine, other(['web/src/i18n.ts', 'docs/work/records/F-001.md']), rules), null);
  assert.equal(
    jobWait('alpha', mine, other(['web/src/i18n.ts']), { ...rules, addOnlyFiles: [] })?.cause,
    'file-overlap',
    'the list is a setting',
  );
  const { files: _files, ...unread } = job('F-001-T01');
  assert.deepEqual(jobWait('alpha', mine, [unread], rules), { cause: 'repo-held', repo: 'alpha', unread: true });
});

test('F-239-T02: beside a job with too many changed files only a step with no expected file starts', () => {
  const many = [job('F-001-T01', { files: 'many' })];
  assert.deepEqual(say(jobWait('alpha', job('F-002-T01', { files: ['src/a.ts'] }), many, rules)), [
    'waits for alpha:F-001-T01, which has changed more files than NERV compares',
    'aspetta alpha:F-001-T01, che ha cambiato più file di quanti NERV ne confronta',
  ]);
  for (const files of [[], ['web/src/i18n.ts']])
    assert.equal(jobWait('alpha', job('F-002-T01', { files }), many, rules), null);
});

test("F-239-T02: a job's later runs are the same job", () => {
  for (const later of ['', '-c12ab', '-l12ab', '-p12ab', '-r12ab'])
    assert.deepEqual(receiptJob(`coding-f-001-t01-0a1b2c3d${later}`), { job: 'f-001-t01-0a1b2c3d', step: 'F-001-T01' });
  assert.deepEqual(receiptJob('coding-job-0a1b2c3d'), { job: 'job-0a1b2c3d', step: null });
});

describe('the number of a later run of a job (F-216-T08)', () => {
  it('draws again when an earlier run already has it, so no run is refused as a replay', () => {
    const drawn = ['c961aaaa', 'c961bbbb', '0d17cccc'];
    const asked: string[] = [];
    const jobs = {
      receipt: (id: string) => {
        asked.push(id);
        return id === 'coding-job-36baeb66-cc961' ? { id } : undefined;
      },
    };
    assert.equal(
      nextRunId(jobs, 'job-36baeb66', 'c', () => drawn.shift()!),
      'job-36baeb66-c0d17',
    );
    assert.deepEqual(asked, ['coding-job-36baeb66-cc961', 'coding-job-36baeb66-cc961', 'coding-job-36baeb66-c0d17']);
  });
});
