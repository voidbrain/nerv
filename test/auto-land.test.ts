// F-191-T11: automatic landing. On by default, NERV asks its lander for the green, reviewed PRs whose push the owner
// approved, at exactly the head that push recorded; any other PR needs Land. A fake gh on PATH; PRs are invented.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { databasePath, readConfig } from '../src/config.ts';
import type { Lander } from '../src/lander.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';

const sha = (n: number) => String(n).padStart(40, '0');
const pr = (number: number, extra: Record<string, unknown> = {}) => ({
  number,
  state: 'OPEN',
  isDraft: false,
  isCrossRepository: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  headRefOid: sha(number),
  baseRefName: 'main',
  headRefName: `coding/job-${number}`,
  reviewDecision: '',
  statusCheckRollup: [{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' }],
  comments: [
    {
      author: { login: 'voidbrain' },
      authorAssociation: 'OWNER',
      body: `Review verdict: APPROVE\nhead ${String(extra.headRefOid ?? sha(number))}\n\nInvented.`,
    },
  ],
  ...extra,
});

/** A coding.push_pr card as the Ledger keeps it: decided by `source` (null: still waiting), with what the push did. */
function push(
  store: Store,
  number: number,
  options: { source?: string | null; result?: Record<string, unknown>; error?: string } = {},
): void {
  const sortie = store.ledger.openSortie('owner', `Open PR ${number}`, 'trusted');
  const branch = `coding/job-${number}`;
  const p = store.ledger.propose(sortie, {
    tool: 'coding.push_pr',
    stage: 'production',
    args: { branch, head: sha(number) },
  });
  if (options.source === null) return;
  store.ledger.decide(p.approvalId!, 'approve', options.source ?? 'dashboard');
  const prUrl = `https://github.com/voidbrain/alpha/pull/${number}`;
  store.ledger.finished(
    sortie,
    p.actionId,
    'coding.push_pr',
    options.error
      ? { error: options.error }
      : { result: { branch, remote: 'origin', prUrl, head: sha(number), ...options.result } },
  );
}

describe('F-191-T11 automatic landing', { skip: process.platform === 'win32' }, () => {
  let home: string;
  let saved: NodeJS.ProcessEnv;
  const list = (prs: unknown[]) => writeFileSync(join(home, 'prs.json'), JSON.stringify(prs));
  const config = (extra: Record<string, unknown> = {}) =>
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        timeZone: 'UTC',
        codingRepos: [{ id: 'alpha', localPath: join(home, 'alpha'), defaultBranch: 'main' }],
        ...extra,
      }),
    );
  before(() => {
    saved = { ...process.env };
  });
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'nerv-auto-land-'));
    dirs.push(home);
    mkdirSync(join(home, 'bin'));
    mkdirSync(join(home, 'alpha'));
    writeFileSync(
      join(home, 'bin', 'gh'),
      `#!/usr/bin/env node
const a = process.argv.slice(2);
if (a[0] === 'pr' && a[1] === 'list') process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(join(home, 'prs.json'))}, 'utf8'));
else if (a[0] === 'api' && a[1] === 'user') process.stdout.write('voidbrain\\n');
else { process.stderr.write('fake gh: unknown ' + a.join(' ')); process.exit(1); }
`,
    );
    chmodSync(join(home, 'bin', 'gh'), 0o755);
    process.env.PATH = join(home, 'bin') + delimiter + saved.PATH;
    process.env.HOME = home;
    process.env.XDG_CACHE_HOME = join(home, 'xdg');
    config();
  });
  const dirs: string[] = [];
  after(() => {
    for (const key of ['PATH', 'HOME', 'XDG_CACHE_HOME'])
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  /** One pass over a Store whose lander only records what it is asked. */
  async function pass(seed: (store: Store) => void): Promise<{ pr: number; head: string; mode: string }[]> {
    const store = new Store(databasePath(home), undefined, { home });
    const asked: { pr: number; head: string; mode: string }[] = [];
    store.lander = {
      rows: () => [],
      request: (t: { pr: number; head: string }, mode: string) => asked.push({ pr: t.pr, head: t.head, mode }),
      stop: () => undefined,
    } as unknown as Lander;
    try {
      seed(store);
      await store.autoLand();
      return asked;
    } finally {
      store.close();
    }
  }

  it('asks for every green reviewed PR the owner approved, together, at the head its push recorded', async () => {
    list([pr(1), pr(2)]);
    const asked = await pass((s) => {
      push(s, 1);
      push(s, 2, { source: 'telegram' });
    });
    // 'one' is --no-join: only the PRs asked for join the run (B-562)
    assert.deepEqual(asked, [
      { pr: 1, head: sha(1), mode: 'one' },
      { pr: 2, head: sha(2), mode: 'one' },
    ]);
  });

  it('leaves every other PR to Land: no card, a waiting card, a failed push, a head pushed after the approval', async () => {
    list([pr(1), pr(2), pr(3), pr(4, { headRefOid: 'a'.repeat(40) })]);
    const asked = await pass((s) => {
      push(s, 2, { source: null });
      push(s, 3, { error: 'the push failed' });
      push(s, 4);
    });
    assert.deepEqual(asked, []);
  });

  it('leaves an approved PR that is a draft, not green or not reviewed', async () => {
    list([
      pr(1, { isDraft: true }),
      pr(2, { statusCheckRollup: [{ name: 'check', status: 'IN_PROGRESS', conclusion: '' }] }),
      pr(3, { comments: [] }),
    ]);
    const asked = await pass((s) => [1, 2, 3].forEach((n) => push(s, n)));
    assert.deepEqual(asked, []);
  });

  it("takes NERV's own commit that names the PR in its record, on top of the approved one", async () => {
    list([pr(1, { headRefOid: 'b'.repeat(40) })]);
    const asked = await pass((s) => push(s, 1, { result: { namedHead: 'b'.repeat(40) } }));
    assert.deepEqual(asked, [{ pr: 1, head: 'b'.repeat(40), mode: 'one' }]);
  });

  it('a push under a queue grant that no longer holds needs Land', async () => {
    list([pr(1)]);
    assert.deepEqual(await pass((s) => push(s, 1, { source: 'grant:gone' })), []);
  });

  it('another repository with the same PR number is not covered', async () => {
    list([pr(1)]);
    const prUrl = 'https://github.com/voidbrain/beta/pull/1';
    assert.deepEqual(await pass((s) => push(s, 1, { result: { prUrl } })), []);
  });

  it('is on by default, and config.json autoLand false turns it off', async () => {
    assert.equal(readConfig(home).autoLand, undefined);
    config({ autoLand: 'no' });
    assert.throws(() => readConfig(home), /autoLand/);
    config({ autoLand: false });
    list([pr(1)]);
    assert.deepEqual(await pass((s) => push(s, 1)), []);
  });

  it(
    'the service lands them on its own: the join from the Ledger to the landings table',
    { timeout: 60_000 },
    async () => {
      list([pr(1), pr(2), pr(3)]);
      const store = new Store(databasePath(home), undefined, { home });
      push(store, 1);
      push(store, 2);
      store.close();
      const runtime = new Runtime(databasePath(home), undefined, home, { openPrs: () => ({ open: 0 }) });
      const db = new DatabaseSync(databasePath(home));
      try {
        await runtime.ready();
        const rows = () => db.prepare('SELECT pr, head, asked_by FROM landings ORDER BY pr').all();
        for (let i = 0; i < 300 && rows().length < 2; i++) await new Promise((r) => setTimeout(r, 50));
        assert.deepEqual(
          rows().map((r) => ({ ...r })),
          [
            { pr: 1, head: sha(1), asked_by: 'queue' },
            { pr: 2, head: sha(2), asked_by: 'queue' },
          ],
        );
      } finally {
        db.close();
        await runtime.close();
      }
    },
  );
});
