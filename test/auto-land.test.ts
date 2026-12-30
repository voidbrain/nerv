// F-191-T11: automatic landing. On by default, NERV asks its lander for the green, reviewed PRs whose push the owner
// approved, at exactly the head that push recorded; any other PR needs Land. A fake gh on PATH; PRs are invented.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { databasePath, readConfig } from '../src/config.ts';
import { validateSwitches } from '../src/config-switches.ts';
import type { Lander } from '../src/lander.ts';
import { LandingRounds } from '../src/landing-rounds.ts';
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
  comments: [],
  ...extra,
});

/** NERV's own review of each PR approved its newest commit (B-472: a comment would not do). */
function approve(store: Store, prs: readonly { number: number; headRefOid: string; baseRefName: string }[]): void {
  const reviews = store.prThreads.reviews;
  for (const { number, headRefOid: head, baseRefName: base } of prs) {
    const key = { repo: 'alpha', pr: number, head, base };
    const row = reviews.ask({ ...key, class: 'design', builders: ['x'] }, new Date());
    reviews.begins(row.id, { reader: 'r', model: 'm', why: 'w' }, new Date());
    reviews.says(row.id, 'r', { verdict: 'APPROVE', findings: [], tokens: 1 }, new Date());
  }
}

/** A coding.push_pr card as the Ledger keeps it: decided by `source` (null: still waiting), with what the push did. */
function push(
  store: Store,
  number: number,
  options: {
    source?: string | null;
    result?: Record<string, unknown>;
    error?: string;
    base?: string;
    onto?: boolean;
  } = {},
): void {
  const sortie = store.ledger.openSortie('owner', `Open PR ${number}`, 'trusted');
  const prUrl = `https://github.com/voidbrain/alpha/pull/${number}`;
  const branch = `coding/job-${number}`;
  const p = store.ledger.propose(sortie, {
    tool: 'coding.push_pr',
    stage: 'production',
    args: {
      ...{ branch, baseBranch: options.base ?? 'main', head: sha(number) },
      ...(options.onto ? { existingPrUrl: prUrl } : {}),
    },
  });
  if (options.source === null) return;
  store.ledger.decide(p.approvalId!, 'approve', options.source ?? 'dashboard');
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
  let listed: ReturnType<typeof pr>[] = [];
  /** `whole`: GitHub answers the role's own list too; without it only the pushes the owner approved are looked at. */
  const list = (prs: typeof listed, whole = false) => {
    listed = prs;
    writeFileSync(join(home, 'whole.json'), String(whole));
    writeFileSync(join(home, 'prs.json'), JSON.stringify(prs));
  };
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
const prs = JSON.parse(require('node:fs').readFileSync(${JSON.stringify(join(home, 'prs.json'))}, 'utf8'));
if (a[0] === 'pr' && a[1] === 'list') process.stdout.write(JSON.stringify(prs));
else if (/pulls\\?/.test(a[1]) && require('node:fs').readFileSync(${JSON.stringify(join(home, 'whole.json'))}, 'utf8') !== 'true') process.exit(1);
else if (a[0] === 'pr' && a[1] === 'view') process.stdout.write(JSON.stringify(prs.find((p) => p.number === Number(a[2]))));
else import(${JSON.stringify(new URL('./fixtures/gh-prs.ts', import.meta.url).href)}).then((gh) => process.stdout.write(gh.ghAnswer(prs, a)));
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
  async function pass(
    seed: (store: Store) => void,
    rows: unknown[] = [],
    unread: readonly number[] = [],
  ): Promise<{ pr: number; head: string; mode: string }[]> {
    const store = new Store(databasePath(home), undefined, { home });
    const asked: { pr: number; head: string; mode: string }[] = [];
    store.lander = {
      rows: () => rows,
      request: (t: { pr: number; head: string }, mode: string) => asked.push({ pr: t.pr, head: t.head, mode }),
      stop: () => undefined,
    } as unknown as Lander;
    try {
      seed(store);
      approve(
        store,
        listed.filter((p) => !unread.includes(p.number)),
      );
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

  it('when the list cannot be read, leaves every other PR to Land: no card, a waiting card, a failed push, a head pushed after the approval', async () => {
    list([pr(1), pr(2), pr(3), pr(4, { headRefOid: 'a'.repeat(40) })]);
    const asked = await pass((s) => {
      push(s, 2, { source: null });
      push(s, 3, { error: 'the push failed' });
      push(s, 4);
    });
    assert.deepEqual(asked, []);
  });

  // F-192-T06 (owner, 2026-12-30): green and reviewed is enough, with no card of his for the push.
  it('asks for a PR of ours that a review approved with no card for its push, never for one without it', async () => {
    list([pr(1), pr(2), pr(3, { author: { login: 'someone' } })], true);
    assert.deepEqual(await pass(() => undefined, [], [2]), [{ pr: 1, head: sha(1), mode: 'one' }]);
  });

  it('leaves an approved PR that is a draft, not green or not reviewed', async () => {
    list([
      pr(1, { isDraft: true }),
      pr(2, { statusCheckRollup: [{ name: 'check', status: 'IN_PROGRESS', conclusion: '' }] }),
      pr(3),
    ]);
    const asked = await pass((s) => [1, 2, 3].forEach((n) => push(s, n)), [], [3]);
    assert.deepEqual(asked, []);
  });

  it("takes NERV's own commit that names the PR in its record, on top of the approved one", async () => {
    list([pr(1, { headRefOid: 'b'.repeat(40) })]);
    const asked = await pass((s) => push(s, 1, { result: { namedHead: 'b'.repeat(40) } }));
    assert.deepEqual(asked, [{ pr: 1, head: 'b'.repeat(40), mode: 'one' }]);
  });

  it("F-191-T09: a push onto a PR's own branch counts only when an approved push opened that PR", async () => {
    const resolved = 'c'.repeat(40);
    list([pr(1, { headRefOid: resolved }), pr(2, { headRefOid: resolved })]);
    const asked = await pass((s) => {
      push(s, 1);
      for (const n of [1, 2]) push(s, n, { onto: true, result: { head: resolved } });
    });
    assert.deepEqual(asked, [{ pr: 1, head: resolved, mode: 'one' }]);
  });

  it('a push under a queue grant that no longer holds needs Land', async () => {
    list([pr(1)]);
    assert.deepEqual(await pass((s) => push(s, 1, { source: 'grant:gone' })), []);
  });

  // F-191-T25: the owner decides cards on the dashboard and in Telegram (docs/design/F-191-T02.md); a program can hold
  // the admin token (api), run the command line, or be another base or a panel. Those pushes need Land.
  it('counts only an approval of the dashboard, Telegram or a queue he saved', async () => {
    const others = ['api', 'cli', 'peer:nerv-02', 'panel:desk', 'owner-words', 'owner-press', 'invented'];
    const all = ['dashboard', 'telegram', ...others];
    list(all.map((_, i) => pr(i + 1)));
    const asked = await pass((s) => all.forEach((source, i) => push(s, i + 1, { source })));
    assert.deepEqual(
      asked.map((a) => all[a.pr - 1]),
      ['dashboard', 'telegram'],
    );
  });

  it('another repository with the same PR number is not covered', async () => {
    list([pr(1)]);
    const prUrl = 'https://github.com/voidbrain/beta/pull/1';
    assert.deepEqual(await pass((s) => push(s, 1, { result: { prUrl } })), []);
  });

  // Review of #2758: the head stays the same when a PR moves to another base, and then carries that base's commits.
  it('leaves a PR that goes to another branch than the default one, or was approved for another', async () => {
    list([pr(1, { baseRefName: 'feature/x' }), pr(2)]);
    const asked = await pass((s) => {
      push(s, 1);
      push(s, 2, { base: 'feature/x' });
    });
    assert.deepEqual(asked, []);
  });

  it("leaves a PR whose GitHub review asks for changes, though NERV's own approves its head", async () => {
    list([pr(1, { reviewDecision: 'CHANGES_REQUESTED' })]);
    assert.deepEqual(await pass((s) => push(s, 1)), []);
  });

  it('tries a head three times, then leaves it to Land; a new head starts again', async () => {
    const row = { repo: 'alpha', pr: 1, state: 'not-ready', head: sha(1), exit_code: 4, reason: 'still not landed' };
    list([pr(1)]);
    assert.equal((await pass((s) => push(s, 1), [row, row])).length, 1);
    assert.deepEqual(await pass((s) => push(s, 1), [row, row, row]), []);
    const older = { ...row, head: 'c'.repeat(40) };
    assert.equal((await pass((s) => push(s, 1), [older, older, older])).length, 1);
  });

  it('is asked again just before it lands: the switch, the approval, the base and the review', async () => {
    list([pr(1)]);
    const store = new Store(databasePath(home), undefined, { home });
    const refusal = (head = sha(1), number = 1) =>
      (
        store as unknown as { autoLandRefusal(r: string, n: number, h: string): Promise<string | null> }
      ).autoLandRefusal('alpha', number, head);
    try {
      push(store, 1);
      assert.equal(await refusal(), null);
      assert.equal(await refusal('d'.repeat(40)), 'it has a new commit');
      list([pr(1, { baseRefName: 'feature/x' })]);
      assert.equal(await refusal(), 'it goes to feature/x, not to main');
      list([pr(1, { reviewDecision: 'CHANGES_REQUESTED' })]);
      assert.equal(await refusal(), 'changes requested');
      list([pr(1), pr(2, { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' })]);
      push(store, 2, { source: 'api' });
      assert.equal(await refusal(sha(2), 2), 'it conflicts with main');
      config({ autoLand: false });
      assert.equal(await refusal(), 'automatic landing is off');
    } finally {
      store.close();
    }
  });

  it('each switch of config.json is true or false', () => {
    for (const key of ['autoLand', 'autoReview', 'autoEstimate'] as const) {
      assert.equal(validateSwitches({ [key]: false })[key], false);
      assert.throws(() => validateSwitches({ [key]: 'no' }), new RegExp(`Invalid ${key}`));
    }
    assert.deepEqual(validateSwitches({}), {});
  });

  it('is on by default, and config.json autoLand false turns it off', async () => {
    assert.equal(readConfig(home).autoLand, undefined);
    config({ autoLand: 'no' });
    assert.throws(() => readConfig(home), /autoLand/);
    config({ autoLand: false });
    list([pr(1)]);
    assert.deepEqual(await pass((s) => push(s, 1)), []);
  });

  // F-192-T06 (owner, 2026-12-30): a derived closing lands with no card and no review; the round is written down.
  it('off: a queue at its open-PR limit starts none either, and the lander itself knows the switch', async () => {
    list([pr(1)]);
    config({ autoLand: false });
    const store = new Store(databasePath(home), undefined, { home });
    try {
      approve(store, listed);
      const said = await store.queueLandGreen('alpha');
      assert.deepEqual([said.started, said.off], [[], true]);
      store.lander!.request({ repo: 'alpha', pr: 1, head: sha(1) }, 'one', 'queue');
      await store.lander!.settled('alpha');
      assert.deepEqual(
        store.lander!.rows().map((r) => [r.state, r.reason]),
        [['not-ready', 'automatic landing is off']],
      );
    } finally {
      store.close();
    }
  });

  it('says in the owner’s language, reason included, what is on his list', async () => {
    const red = { statusCheckRollup: [{ name: 'build', status: 'COMPLETED', conclusion: 'FAILURE' }] };
    list([pr(1, { ...red, headRefName: 'fix/a' })], true);
    config({ language: 'it' });
    const said: string[] = [];
    await pass((store) => {
      new LandingRounds(store.db).sendBack(
        'alpha',
        1,
        sha(1),
        'red',
        () => false,
        new Date(Date.now() - 2 * 86_400_000),
      );
      store.addBrief = ((message: string) => said.push(message)) as never;
    });
    assert.deepEqual(said, ['alpha#1 non viene integrata ed è nella tua lista: controllo fallito: build.']);
  });

  it('asks for a derived closing that changes the backlog only, and writes the round of every project', async () => {
    const closing = { headRefName: 'bot/close-steps-2026-12-30', files: ['docs/work/tasks/F-001-T01.json'] };
    list([pr(5, closing), pr(6, { ...closing, files: ['docs/work/tasks/F-001-T02.json', 'src/a.ts'] })], true);
    assert.deepEqual(await pass(() => undefined, [], [5, 6]), [{ pr: 5, head: sha(5), mode: 'one' }]);
    const db = new DatabaseSync(databasePath(home));
    try {
      const [round] = new LandingRounds(db).view();
      assert.deepEqual([round?.repo, round?.state, round?.why], ['alpha', 'done', null]);
      assert.deepEqual(
        round?.prs.map((p) => p.pr),
        [5, 6],
      );
    } finally {
      db.close();
    }
    config({ autoLand: false });
    assert.deepEqual(await pass(() => undefined), []);
  });

  it(
    'the service lands them on its own: the join from the Ledger to the landings table',
    { timeout: 60_000 },
    async () => {
      list([pr(1), pr(2), pr(3)]);
      const store = new Store(databasePath(home), undefined, { home });
      push(store, 1);
      push(store, 2);
      approve(store, listed);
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
            { pr: 1, head: sha(1), asked_by: 'auto' },
            { pr: 2, head: sha(2), asked_by: 'auto' },
          ],
        );
      } finally {
        db.close();
        await runtime.close();
      }
    },
  );
});
