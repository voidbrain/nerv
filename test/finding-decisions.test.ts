// F-166-T18 (owner 2026-12-05: "1 accept decline per each finding", then "ok" to one PR per panel): a review result
// lists its findings (coordinator:F-033-T33 serves them per run), each with Accept, Decline and Inspect; "Send N
// decisions" sends the panel's accepted findings as one PR behind one approval card, a record with its first step
// each in the project that owns it; the declines are kept in NERV once the card is proposed. A declined finding
// does not come back while its evidence is unchanged. Unit tests for the parse, the key, the store and the count, and
// the join across HTTP, the gate, git and the health route. Neutral invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import {
  applyFindingDecisions,
  FindingDecisionStore,
  type FindingMeasure,
  findingKey,
  parseFindingDeclines,
} from '../src/finding-decisions.ts';
import { draftRecord, parseNewRecordRequest } from '../src/new-record.ts';
import { proposeNewRecordFromOrigin } from '../src/solution-order-job.ts';
import { readHealthAnswer, type LiveIndexHealthView, type ReviewRun } from '../src/workshop-health.ts';
import { adoptionEffect, resultsToCheck } from '../src/review-marks.ts';
import { argsHash, type Approval } from '../src/ledger.ts';
import { SEND_LIMITS } from '../src/finding-send.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import type { OwnerAction } from '../src/runtime-api.ts';
import { makeFakeSolution, writeSolutionHome } from './fixtures/solution-order.ts';

const FINDINGS = [
  { id: 'A1', text: 'Backups are never restore-tested', evidence: 'docs/audits/2026-12-01-audit.md' },
  { id: 'A2', text: 'Two CI jobs are unpinned', evidence: 'https://example.com/ci/run/1' },
  { id: 'A3', text: 'The token review is missing', evidence: null },
];

const answer = (findings: unknown, evidence = FINDINGS) => ({
  version: 1,
  projects: [
    {
      repo: 'alpha',
      harnessVersion: null,
      lastAudit: '2026-12-01',
      reviews: [
        {
          kind: 'audit',
          last: '2026-12-01',
          days: 7,
          due: null,
          overdue: false,
          result: 'docs/audits/2026-12-01-audit.md',
          runs: [
            {
              date: '2026-12-01',
              result: 'docs/audits/2026-12-01-audit.md',
              skills: null,
              openFindings: null,
              ...(findings === undefined ? {} : { findings: findings === 'list' ? evidence : findings }),
            },
          ],
        },
      ],
    },
  ],
});

describe('F-166-T18 the findings of a review run', () => {
  it('reads each run’s findings as items, null when the run names none, absent when the index sends none', () => {
    const runOf = (v: unknown) => readHealthAnswer(answer(v)).projects[0]!.reviews[0]!.runs![0]!;
    assert.deepEqual(runOf('list').findings, FINDINGS);
    assert.equal(runOf(null).findings, null);
    assert.equal('findings' in runOf(undefined), false);
  });

  it('refuses a malformed finding', () => {
    for (const bad of [
      'none',
      [{ id: '', text: 'x', evidence: null }],
      [{ id: 'A1', text: '', evidence: null }],
      [{ id: 'A1', text: 'x', evidence: 3 }],
      [{ id: 'A1', text: 'x' }],
      [{ id: 'a'.repeat(81), text: 'x', evidence: null }],
      [{ id: 'A1', text: 'x'.repeat(2001), evidence: null }],
      [{ id: 'A1', text: 'x', evidence: 'e'.repeat(301) }],
      [
        { id: 'A1', text: 'x', evidence: null },
        { id: 'A1', text: 'y', evidence: null },
      ],
    ])
      assert.throws(() => readHealthAnswer(answer(bad)), /malformed finding/, JSON.stringify(bad));
  });

  // Review of #1417 (deliberate change): an id is unique only within one manifest and evidence may be null, so the key
  // takes the project, the review, the id, the text and the evidence; a reworded finding comes back.
  it('keys a finding by its project, review, id, text and evidence', () => {
    const key = findingKey('alpha', 'audit', FINDINGS[0]!);
    assert.match(key, /^[0-9a-f]{16}$/);
    assert.equal(findingKey('alpha', 'audit', { ...FINDINGS[0]! }), key);
    assert.notEqual(findingKey('alpha', 'audit', { ...FINDINGS[0]!, text: 'reworded' }), key);
    assert.notEqual(
      findingKey('alpha', 'audit', { ...FINDINGS[0]!, evidence: 'docs/audits/2026-12-08-audit.md' }),
      key,
    );
    assert.notEqual(findingKey('beta', 'audit', FINDINGS[0]!), key);
    assert.notEqual(findingKey('alpha', 'maintenance', FINDINGS[0]!), key);
    assert.notEqual(findingKey('alpha', 'audit', FINDINGS[1]!), key);
  });

  it('a declined finding does not hide another with the same id and no evidence, in a later run or another review', () => {
    const db = new DatabaseSync(':memory:');
    const store = new FindingDecisionStore(db);
    const backups = { id: 'A1', text: 'Backups are never restore-tested', evidence: null };
    store.decline({ declines: [{ key: findingKey('alpha', 'audit', backups) }] });
    const secrets = { id: 'A1', text: 'Secrets show in the logs', evidence: null };
    const two = answer('list', [secrets]);
    const review = two.projects[0]!.reviews[0]!;
    two.projects[0]!.reviews.push({
      ...review,
      kind: 'maintenance',
      runs: [{ ...review.runs[0]!, findings: [backups] }],
    } as typeof review);
    const view = applyFindingDecisions({ state: 'ready', ...readHealthAnswer(two) }, store.list());
    const listed =
      view.state === 'ready' ? view.projects[0]!.reviews.map((r) => r.runs![0]!.findings![0]!.decision) : [];
    assert.deepEqual(listed, [undefined, undefined], 'neither the later audit finding nor the maintenance one');
    db.close();
  });

  it('takes declines with optional reasons, and refuses anything else', () => {
    const key = findingKey('alpha', 'audit', FINDINGS[0]!);
    assert.deepEqual(parseFindingDeclines({ declines: [{ key }, { key: '0123456789abcdef', reason: '  fine  ' }] }), [
      { key, reason: '' },
      { key: '0123456789abcdef', reason: 'fine' },
    ]);
    for (const bad of [
      null,
      [],
      {},
      { declines: [] },
      { declines: [{ key: 'x' }] },
      { declines: [{ key, reason: 'a'.repeat(501) }] },
      { declines: [{ key, extra: 1 }] },
      { declines: [{ key }], extra: 1 },
      { declines: Array.from({ length: 21 }, () => ({ key })) },
    ])
      assert.throws(() => parseFindingDeclines(bad), Error, JSON.stringify(bad));
  });

  it('keeps decisions and puts them on the findings: declined with its reason, accepted with its PR', () => {
    const db = new DatabaseSync(':memory:');
    const store = new FindingDecisionStore(db);
    const [a, b] = FINDINGS.map((f) => findingKey('alpha', 'audit', f));
    store.decline({ declines: [{ key: a, reason: 'fine as is' }] });
    store.accepted('alpha', [{ key: b!, review: 'audit' }], 'https://github.com/example/alpha/pull/41');
    assert.throws(() => store.accepted('alpha', [{ key: b!, review: 'audit' }], 'not a link'), Error);
    assert.throws(
      () => store.accepted('alpha', [{ key: 'x', review: 'audit' }], 'https://github.com/example/alpha/pull/41'),
      Error,
    );
    const view = applyFindingDecisions({ state: 'ready', ...readHealthAnswer(answer('list')) }, store.list());
    assert.equal(view.state, 'ready');
    const findings = view.state === 'ready' ? view.projects[0]!.reviews[0]!.runs![0]!.findings : null;
    assert.deepEqual(findings, [
      { ...FINDINGS[0], key: a, decision: 'declined', reason: 'fine as is' },
      { ...FINDINGS[1], key: b, decision: 'accepted', pr: 'https://github.com/example/alpha/pull/41' },
      { ...FINDINGS[2], key: findingKey('alpha', 'audit', FINDINGS[2]!) },
    ]);
    const failed: LiveIndexHealthView = { state: 'failed', reason: 'down' };
    assert.deepEqual(applyFindingDecisions(failed, store.list()), failed);
    db.close();
  });

  it('counts the undecided findings to check, and a result without a findings list as before', () => {
    const db = new DatabaseSync(':memory:');
    const store = new FindingDecisionStore(db);
    const [a] = FINDINGS.map((f) => findingKey('alpha', 'audit', f));
    store.decline({ declines: [{ key: a }] });
    const ready = applyFindingDecisions({ state: 'ready', ...readHealthAnswer(answer('list')) }, store.list());
    const projects = ready.state === 'ready' ? ready.projects : [];
    assert.equal(resultsToCheck(projects, []), 2, 'two findings undecided');
    assert.equal(
      resultsToCheck(projects, [], new Set([findingKey('alpha', 'audit', FINDINGS[1]!)])),
      1,
      'one declined here',
    );
    const none = readHealthAnswer(answer([])).projects;
    assert.equal(resultsToCheck(none, []), 0, 'a run with no findings has nothing to check');
    const unlisted = readHealthAnswer(answer(null)).projects;
    assert.equal(resultsToCheck(unlisted, []), 1, 'a result without a findings list is checked as a whole');
    db.close();
  });

  // Review of #1417 (deliberate change): the card authorises only the records; the declines are saved by NERV, never
  // listed on the card, and the limits come from src/finding-send.ts.
  it('takes the accepted findings of one panel as one new record request, within the shared limits', () => {
    const [a, , c] = FINDINGS.map((f) => findingKey('alpha', 'audit', f));
    const request = parseNewRecordRequest({
      repo: 'alpha',
      findings: [
        { key: a, review: 'audit', text: ' Backups  are never\nrestore-tested ', evidence: FINDINGS[0]!.evidence },
        { key: c, review: 'audit', text: 'The token | review is missing', evidence: null },
      ],
    });
    assert.deepEqual(request, {
      repo: 'alpha',
      title: 'review findings',
      findings: [
        {
          key: a,
          review: 'audit',
          text: 'Backups are never restore-tested',
          evidence: 'docs/audits/2026-12-01-audit.md',
        },
        { key: c, review: 'audit', text: 'The token | review is missing', evidence: null },
      ],
    });
    const ok = { key: a, review: 'audit', text: 'x', evidence: null };
    for (const findings of [
      null,
      [],
      { accepted: [ok] },
      [{ ...ok, key: 'x' }],
      [{ ...ok, review: '../x' }],
      [{ ...ok, text: '' }],
      [{ ...ok, text: 'x'.repeat(SEND_LIMITS.text + 1) }],
      [{ ...ok, evidence: 3 }],
      [{ ...ok, evidence: 'e'.repeat(SEND_LIMITS.evidence + 1) }],
      [{ ...ok, extra: 1 }],
      Array.from({ length: SEND_LIMITS.accepted + 1 }, () => ok),
    ])
      assert.throws(() => parseNewRecordRequest({ repo: 'alpha', findings }), Error, JSON.stringify(findings));
    assert.throws(() => parseNewRecordRequest({ repo: 'alpha', title: 'Both', findings: [ok] }), Error);
  });

  it('F-166-T36: an accepted finding may carry a measure with its run day, checked as a result mark was', () => {
    const [a, b] = FINDINGS.map((f) => findingKey('alpha', 'audit', f));
    const ok = { key: a!, review: 'audit', text: 'x', evidence: null };
    assert.deepEqual(
      parseNewRecordRequest({
        repo: 'alpha',
        findings: [
          { ...ok, measure: 'skill', skill: 'tidy-records', last: '2026-12-01' },
          { ...ok, key: b!, measure: 'findings', last: '2026-12-01' },
        ],
      }).findings,
      [
        { ...ok, measure: 'skill', skill: 'tidy-records', last: '2026-12-01' },
        { ...ok, key: b!, measure: 'findings', last: '2026-12-01' },
      ],
    );
    for (const bad of [
      { ...ok, measure: 'mood', last: '2026-12-01' },
      { ...ok, measure: 'findings' },
      { ...ok, measure: 'findings', last: 'soon' },
      { ...ok, last: '2026-12-01' },
      { ...ok, measure: 'skill', last: '2026-12-01' },
      { ...ok, measure: 'findings', skill: 'tidy-records', last: '2026-12-01' },
      { ...ok, skill: 'tidy-records' },
    ])
      assert.throws(() => parseNewRecordRequest({ repo: 'alpha', findings: [bad] }), Error, JSON.stringify(bad));
  });

  it("F-166-T36: keeps an accepted finding's measure with its run, one per run; a decline clears it", () => {
    const db = new DatabaseSync(':memory:');
    // As F-166-T18 made the table: the new columns are added once, a second store changes nothing.
    db.exec(
      'CREATE TABLE workshop_finding_decisions(key TEXT PRIMARY KEY, decision TEXT NOT NULL, ' +
        'reason TEXT NOT NULL, pr TEXT, updated TEXT NOT NULL)',
    );
    db.prepare('INSERT INTO workshop_finding_decisions VALUES(?, ?, ?, ?, ?)').run(
      '0123456789abcdef',
      'accepted',
      '',
      'https://github.com/example/alpha/pull/7',
      '2026-12-01T00:00:00Z',
    );
    new FindingDecisionStore(db);
    const store = new FindingDecisionStore(db);
    const [a, b, c] = FINDINGS.map((f) => findingKey('alpha', 'audit', f));
    const pr = 'https://github.com/example/alpha/pull/41';
    store.accepted(
      'alpha',
      [
        { key: a!, review: 'audit', measure: 'findings', last: '2026-12-01' },
        { key: b!, review: 'audit', measure: 'findings', last: '2026-12-01' },
        { key: c!, review: 'audit' },
      ],
      pr,
    );
    assert.deepEqual(store.measures(), [
      { repo: 'alpha', review: 'audit', last: '2026-12-01', measure: 'findings', skill: '' },
    ]);
    // A second card naming a measured finding with no measure keeps the measure; a decline clears it.
    store.accepted(
      'alpha',
      [
        { key: a!, review: 'audit' },
        { key: b!, review: 'audit' },
      ],
      pr,
    );
    assert.deepEqual(store.measures(), [
      { repo: 'alpha', review: 'audit', last: '2026-12-01', measure: 'findings', skill: '' },
    ]);
    store.decline({ declines: [{ key: a! }, { key: b! }] });
    assert.deepEqual(store.measures(), []);
    assert.equal(store.list().length, 4, 'the row from before is kept');
    db.close();
  });

  it('drafts a record from an accepted finding: a short title, the whole finding and its evidence in the Issue', () => {
    const text = `Backups are never restore-tested | ${'and more words '.repeat(12)}`;
    const { record, step } = draftRecord('F-008', text, '2026-12-10', undefined, { review: 'audit', text });
    const title = /^\*\*(.+)\*\*$/m.exec(record)![1]!;
    assert.ok(title.length <= 120, title);
    assert.ok(!title.includes('|'), title);
    assert.match(record, /\| \*\*Issue\*\* \| Owner 2026-12-10 accepted a finding of the NERV audit review: "Backups/);
    assert.match(record, /Evidence: none named/);
    assert.equal(JSON.parse(step).title.length <= 126, true);
  });
});

describe('F-166-T18 the join: findings -> Decline, Accept -> one Orange card -> one PR, shown on the findings', () => {
  const roots: string[] = [];
  after(() => {
    while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
  });

  it('keeps a declined finding declined, and opens one PR with a record per accepted finding', async () => {
    const fake = makeFakeSolution();
    roots.push(fake.root);
    const git = (...args: string[]) => execFileSync('git', ['-C', fake.alpha.dir, ...args], { encoding: 'utf8' });
    mkdirSync(join(fake.alpha.dir, 'docs/work/records'), { recursive: true });
    writeFileSync(join(fake.alpha.dir, '.harness.json'), JSON.stringify({ workItems: { enabled: true } }) + '\n');
    writeFileSync(join(fake.alpha.dir, 'docs/work/records/F-001.md'), '### F-001\n\n**Paint the fence**\n');
    git('add', '.');
    git('commit', '-qm', 'records');
    git('push', '-q', 'origin', 'main');

    const home = writeSolutionHome(fake.root, fake.coordinator.dir);
    const store = new Store(':memory:', undefined, { home });
    store.codingPrOpener = () => 'https://github.com/example/alpha/pull/41';
    let served = answer('list');
    Object.assign(store, {
      liveIndexHealth: async () => ({ state: 'ready', ...readHealthAnswer(served) }),
      // as Runtime.proposeNewRecord does, on the solution checkout
      proposeNewRecord: async (input: unknown) =>
        proposeNewRecordFromOrigin({ checkout: fake.coordinator.dir, ...parseNewRecordRequest(input) }),
      act: (action: OwnerAction) => {
        const sortieId = store.ledger.openSortie('owner', action.request.slice(0, 500), 'trusted');
        return store.runAction(sortieId, { tool: action.tool, args: action.args, stage: action.stage ?? 'production' });
      },
    });
    const token = 'f'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(origin + path, {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, data: (await res.json()) as Record<string, unknown> };
    };
    type Served = { key: string; text: string; decision?: string; reason?: string; pr?: string };
    const findings = async () =>
      (
        (await call('GET', '/api/live-index/health')).data as {
          projects: { reviews: { runs: { findings: Served[] }[] }[] }[];
        }
      ).projects[0]!.reviews[0]!.runs[0]!.findings;
    try {
      const [a, b, c] = await findings();
      assert.ok(a && b && c);
      assert.equal(a.decision, undefined);

      // Decline: kept at once with its reason; a malformed decline is refused.
      assert.equal((await call('PUT', '/api/live-index/finding-decisions', { declines: [{ key: 'x' }] })).status, 400);
      await call('PUT', '/api/live-index/finding-decisions', {
        declines: [{ key: b.key, reason: 'pinned elsewhere' }],
      });
      assert.deepEqual(
        (await findings()).map((f) => [f.decision, f.reason]),
        [
          [undefined, undefined],
          ['declined', 'pinned elsewhere'],
          [undefined, undefined],
        ],
      );

      // Send: the checks name the first free ID; nothing is pushed before the owner approves the one card.
      const args = {
        repo: 'alpha',
        findings: [a, c].map((f) => ({
          key: f.key,
          review: 'audit',
          text: f.text,
          evidence: FINDINGS.find((x) => x.text === f.text)!.evidence,
        })),
      };
      const proposal = (await call('POST', '/api/live-index/records/propose', args)).data;
      assert.deepEqual(proposal, {
        ok: true,
        id: 'F-002',
        title: 'docs(F-002, F-003): new records from NERV review findings',
      });
      const act = await call('POST', '/api/actions', {
        request: String(proposal.title),
        tool: 'solution.new_record_pr',
        args,
        stage: 'production',
      });
      assert.deepEqual([act.data.outcome, act.data.pattern], ['approval', 'orange']);
      assert.equal((await findings())[0]!.pr, undefined);
      const result = (await call('POST', `/api/approvals/${String(act.data.approvalId)}`, { decision: 'approve' })).data
        .result as { prUrl: string; branch: string; ids: string[] };
      assert.equal(result.prUrl, 'https://github.com/example/alpha/pull/41');
      assert.deepEqual(result.ids, ['F-002', 'F-003']);
      const after1 = await findings();
      assert.deepEqual(
        after1.map((f) => [f.decision, f.pr]),
        [
          ['accepted', 'https://github.com/example/alpha/pull/41'],
          ['declined', undefined],
          ['accepted', 'https://github.com/example/alpha/pull/41'],
        ],
      );
      const show = (file: string) =>
        execFileSync('git', ['-C', fake.alpha.remote, 'show', `${result.branch}:${file}`], { encoding: 'utf8' });
      assert.match(show('docs/work/records/F-002.md'), /accepted a finding of the NERV audit review: "Backups/);
      assert.match(show('docs/work/records/F-003.md'), /The token review is missing/);
      assert.equal(JSON.parse(show('docs/work/tasks/F-003-T01.json')).parent, 'F-003');
      const log = execFileSync('git', ['-C', fake.alpha.remote, 'log', '--format=%s', `main..${result.branch}`], {
        encoding: 'utf8',
      });
      assert.equal(log.trim().split('\n').length, 1, 'one commit, one PR');

      // The next run lists the same findings: the declined one stays declined; new evidence brings it back.
      served = answer('list', [FINDINGS[0]!, { ...FINDINGS[1]!, evidence: 'https://example.com/ci/run/2' }]);
      assert.deepEqual(
        (await findings()).map((f) => f.decision),
        ['accepted', undefined],
      );
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      store.close();
    }
  });
  it('F-166-T36: a measure chosen before Send is on the card, kept on approval, and measured after the next run', async () => {
    const fake = makeFakeSolution();
    roots.push(fake.root);
    const git = (...args: string[]) => execFileSync('git', ['-C', fake.alpha.dir, ...args], { encoding: 'utf8' });
    mkdirSync(join(fake.alpha.dir, 'docs/work/records'), { recursive: true });
    writeFileSync(join(fake.alpha.dir, '.harness.json'), JSON.stringify({ workItems: { enabled: true } }) + '\n');
    writeFileSync(join(fake.alpha.dir, 'docs/work/records/F-001.md'), '### F-001\n\n**Paint the fence**\n');
    git('add', '.');
    git('commit', '-qm', 'records');
    git('push', '-q', 'origin', 'main');

    const home = writeSolutionHome(fake.root, fake.coordinator.dir);
    const store = new Store(':memory:', undefined, { home });
    store.codingPrOpener = () => 'https://github.com/example/alpha/pull/42';
    const run = (date: string, openFindings: number) => ({
      date,
      result: `docs/audits/${date}-audit.md`,
      skills: null,
      openFindings,
      findings: FINDINGS,
    });
    const served: { projects: { reviews: { runs: unknown[] }[] }[] } = answer('list');
    served.projects[0]!.reviews[0]!.runs = [run('2026-12-01', 3)];
    Object.assign(store, {
      liveIndexHealth: async () => ({ state: 'ready', ...readHealthAnswer(served) }),
      proposeNewRecord: async (input: unknown) =>
        proposeNewRecordFromOrigin({ checkout: fake.coordinator.dir, ...parseNewRecordRequest(input) }),
      act: (action: OwnerAction) => {
        const sortieId = store.ledger.openSortie('owner', action.request.slice(0, 500), 'trusted');
        return store.runAction(sortieId, { tool: action.tool, args: action.args, stage: action.stage ?? 'production' });
      },
    });
    const token = 'g'.repeat(32);
    const usageStore = join(fake.root, 'no-usage');
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome', usageStore });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(origin + path, {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, data: (await res.json()) as Record<string, unknown> };
    };
    type Health = {
      projects: { reviews: { runs: (ReviewRun & { findings: { key: string; text: string }[] })[] }[] }[];
    };
    const review = async () => ((await call('GET', '/api/live-index/health')).data as Health).projects[0]!.reviews[0]!;
    try {
      const [a, , c] = (await review()).runs.at(-1)!.findings;
      assert.ok(a && c);
      const item = (f: { key: string; text: string }) => ({
        key: f.key,
        review: 'audit',
        text: f.text,
        evidence: FINDINGS.find((x) => x.text === f.text)!.evidence,
      });
      // Both accepted findings measured by the findings still open: one measure for the run.
      const args = {
        repo: 'alpha',
        findings: [a, c].map((f) => ({ ...item(f), measure: 'findings', last: '2026-12-01' })),
      };
      const unmeasured = { repo: 'alpha', findings: [a, c].map(item) };
      assert.notEqual(argsHash(args), argsHash(unmeasured), 'the measure is part of the gated payload');
      const missingDay = { repo: 'alpha', findings: [{ ...item(a), measure: 'findings' }] };
      assert.equal((await call('POST', '/api/live-index/records/propose', missingDay)).status, 400);
      const proposal = (await call('POST', '/api/live-index/records/propose', args)).data;
      assert.equal(proposal.ok, true);
      const act = await call('POST', '/api/actions', {
        request: String(proposal.title),
        tool: 'solution.new_record_pr',
        args,
        stage: 'production',
      });
      assert.equal(act.data.outcome, 'approval');
      // The card the owner approves shows the measure.
      const cards = (await call('GET', '/api/approvals?limit=5')).data as unknown as Approval[];
      const card = cards.find((x) => x.id === act.data.approvalId)!.card;
      assert.deepEqual(card.args, args);
      assert.deepEqual(
        (await call('GET', '/api/live-index/review-marks')).data.measures,
        [],
        'nothing before approval',
      );

      await call('POST', `/api/approvals/${String(act.data.approvalId)}`, { decision: 'approve' });
      const measures = (await call('GET', '/api/live-index/review-marks')).data.measures as FindingMeasure[];
      assert.deepEqual(measures, [
        { repo: 'alpha', review: 'audit', last: '2026-12-01', measure: 'findings', skill: '' },
      ]);
      assert.deepEqual(adoptionEffect((await review()).runs, measures[0]!), { state: 'waiting' });

      // The next run: one finding still open instead of three.
      served.projects[0]!.reviews[0]!.runs = [run('2026-12-01', 3), run('2026-12-08', 1)];
      assert.deepEqual(adoptionEffect((await review()).runs, measures[0]!), { state: 'worked', before: 3, after: 1 });
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      store.close();
    }
  });
});
