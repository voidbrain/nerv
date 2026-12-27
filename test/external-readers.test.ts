// B-163-T03: every built-in tool that reads data from outside (mail, browser pages, screen text) is marked in the tool
// registry, and its result taints the sortie, so a new reader cannot skip the taint. Committed failing first: the
// registry had no outside-reader mark; B-163-T04 added the mark and took the `todo` off, the test otherwise unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CodingJobs } from '../src/coding-job-runner.ts';
import type { CodingJobPushResult } from '../src/coding-job.ts';
import { readScrolls } from '../src/config.ts';
import { builtinTools, execute, type ReminderBackend } from '../src/executors.ts';
import type { rerunFailed, updateBranch } from '../src/github-actions.ts';
import type { LandingRow, LandingState } from '../src/lander.ts';
import { Store } from '../src/store.ts';

/** The built-in tools whose result carries outside data: mail (a sent message's read-back too), page and screen text. */
// B-163-T04 review (requirement changed deliberately): desktop.record joins, its result names the front window, whose
// title can be a page title or a mail subject.
const OUTSIDE_READERS = [
  'browser.click',
  'desktop.record',
  'desktop.replay',
  'gmail.read',
  'gmail.search',
  'gmail.send',
];

test('every built-in tool that reads outside data is marked and taints its sortie', () => {
  const marked = builtinTools
    .filter((t) => (t as { outside?: true }).outside === true)
    .map((t) => t.name)
    .sort();
  assert.deepEqual(marked, OUTSIDE_READERS, 'the registry marks exactly the outside readers');
  const store = new Store(':memory:');
  try {
    const sorties = (
      store as unknown as {
        sortiesController: {
          ran: (s: string, a: string, t: string, o: { result: unknown }, t0: number, d: boolean) => unknown;
        };
      }
    ).sortiesController;
    for (const name of marked) {
      const sortie = store.ledger.openSortie('misato', 'Fixture read', 'trusted');
      try {
        sorties.ran(sortie, 'fixture-action', name, { result: { tainted: true } }, performance.now(), false);
      } catch {
        // the fixture action is not in the ledger; the taint is taken before the action is closed
      }
      assert.equal(store.ledger.trust(sortie), 'tainted', `${name}: its result taints the sortie`);
    }
  } finally {
    store.close();
  }
});

// B-413-T01: kaji.run's own result is a receipt, but another base's answer to it reaches this sortie later (B-094, the
// planner's reply) as text. An outside reader run there (mail, page, screen; reminders and recalled memory, which this
// base taints by content) carries outside text here too, so the late answer taints the sortie as an MCP one does
// (F-021-T04); a built-in tool that reads nothing from outside leaves it trusted. Committed failing first: only
// another base's MCP tools tainted.
test('another base answering kaji.run with an outside reader taints the sortie; a plain built-in does not', () => {
  const store = new Store(':memory:');
  try {
    const answer = (tool: string) => {
      const sortie = store.ledger.openSortie('misato', 'Fixture remote read', 'trusted');
      const q = store.queueRemote(sortie, 'NERV-02', tool, {});
      store.outboxDone(q.id, { outcome: 'grant', result: {} }, { base: 'NERV-02', text: 'Tabgha ran ' + tool + '.' });
      return store.ledger.trust(sortie);
    };
    for (const tool of [...OUTSIDE_READERS, 'reminders.list', 'memory.recall'])
      assert.equal(answer(tool), 'tainted', `${tool} answered by another base taints the sortie`);
    assert.equal(answer('lists.add_items'), 'trusted', 'a built-in that reads nothing from outside');
    assert.equal(answer('notes.read_note'), 'tainted', 'an MCP tool there, as before (F-021-T04)');
  } finally {
    store.close();
  }
});

// B-413-T01: the tools B-413 names, decided. Each returns a receipt: ids NERV made, the arguments it was given (from
// this sortie: a tainted one runs no local write, EVA-03) and enums; none returns text from outside. The coding agent's
// output goes to the owner's inbox and the job view, never into a tool result; another base's answer to kaji.run is
// tainted when it arrives (test above).
const NOT_OUTSIDE: Record<string, string> = {
  'kaji.run': "a receipt (queued, base, tool, pilot, outbox id, a fixed note); the other base's answer comes later",
  'fpv.import_build': 'the new build id, the name it was given and counts; sourceRef is stored as given, never fetched',
  'fpv.add_doc': 'the new doc id and the model and sourceRef it was given; sourceRef is never fetched',
  'coding.push_pr': 'the branch and remote it was given and the PR URL gh made; the PR title is its own argument',
  'coding.install_package': 'the job id, the package name@version it was given and the restart run id NERV made',
  'coding.start_job': 'the new job id, repository, agent and state; the agent output goes to the inbox and job view',
  'coding.followup_job': 'the job id, the new run id and state; the agent output goes to the inbox and job view',
  'coding.stop_job':
    'the job id, the run ids NERV is stopping, and false for one that waited for its usage limit and does not go on',
  'coding.approve_pr': 'the job id and its branch name, coding/<job id>, which NERV made',
  'github.update_branch': 'the repository, PR number and head it was given',
  'github.rerun_failed': 'the repository, PR number and head it was given and the numeric ids of the reran runs',
  'github.land_pr': "the repository, PR number and head it was given and the lander's state, an enum",
  'github.train_add': "the repository, PR number and head it was given and the lander's state, an enum",
};

test('kaji.run, fpv.import_build, fpv.add_doc and every coding.* and github.* tool is decided', () => {
  const named = builtinTools
    .map((t) => t.name)
    .filter((n) => ['kaji.run', 'fpv.import_build', 'fpv.add_doc'].includes(n) || /^(coding|github)\./.test(n))
    .sort();
  const decided = [...OUTSIDE_READERS, ...Object.keys(NOT_OUTSIDE)].filter((n) => named.includes(n)).sort();
  assert.deepEqual(decided, named, 'each is an outside reader or listed here with its reason');
  for (const name of Object.keys(NOT_OUTSIDE)) {
    assert.ok(named.includes(name), `${name} is a built-in tool`);
    assert.ok(!OUTSIDE_READERS.includes(name), `${name} is not both`);
  }
});

test('kaji.run returns a receipt with no text from the other base', () => {
  const backend = {
    queueRemote: () => ({ id: 'out-1' }),
  } as unknown as ReminderBackend;
  const got = execute(
    backend,
    'kaji.run',
    { base: 'NERV-02', tool: 'lists.add_items', args: { name: 'shopping' } },
    { sortieId: 's-1' },
  );
  assert.deepEqual(got, {
    queued: true,
    to: 'NERV-02',
    tool: 'lists.add_items',
    id: 'out-1',
    note: 'Sent over the Kaji line; its result follows as a message.',
  });
});

test('fpv.import_build and fpv.add_doc return what they were given and leave a trusted sortie trusted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-b413-'));
  const store = new Store(join(dir, 'nerv.sqlite'), readScrolls(dir), { home: dir });
  try {
    // An owner sortie closes after its action, so each tool runs in its own.
    const sortie = store.ledger.openSortie('owner', 'Fixture FPV build', 'trusted');
    const build = await store.runAction(sortie, {
      tool: 'fpv.import_build',
      args: { name: 'Kestrel-2', sourceRef: 'build-note:Kestrel-2', components: [{ role: 'fc', model: 'AeroFC-F7' }] },
      stage: 'production',
    });
    const { buildId, ...rest } = build.result as { buildId: string };
    assert.match(buildId, /^bld_/);
    assert.deepEqual(rest, { name: 'Kestrel-2', shareable: false, componentCount: 1, wiringCount: 0 });
    assert.equal(store.ledger.trust(sortie), 'trusted');
    const docSortie = store.ledger.openSortie('owner', 'Fixture FPV doc', 'trusted');
    const doc = await store.runAction(docSortie, {
      tool: 'fpv.add_doc',
      args: { model: 'AeroFC-F7', title: 'Fixture pinout', sourceRef: 'doc:aerofc-f7', pinouts: [] },
      stage: 'production',
    });
    const { docId, ...given } = doc.result as { docId: string };
    assert.match(docId, /^doc_/);
    assert.deepEqual(given, { model: 'AeroFC-F7', sourceRef: 'doc:aerofc-f7' });
    assert.equal(store.ledger.trust(docSortie), 'trusted');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// The coding.* and github.* results are pinned by type: a field added to one (agent output, a PR title, a check name)
// fails npm run typecheck here, so its decision is made again.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const pinned: [
  Same<ReturnType<CodingJobs['start']>, { jobId: string; repoId: string; agent: string; state: 'running' }>,
  Same<ReturnType<CodingJobs['followUp']>, { jobId: string; runId: string; state: 'running' }>,
  Same<ReturnType<CodingJobs['stop']>, { jobId: string; stopping: string[] }>,
  Same<Awaited<ReturnType<CodingJobs['approvePr']>>, { jobId: string; approved: string }>,
  Same<Awaited<ReturnType<CodingJobs['approvePackage']>>, { jobId: string; package: string; restartId: string }>,
  Same<CodingJobPushResult, { branch: string; remote: string; prUrl: string; head: string }>,
  Same<Awaited<ReturnType<typeof updateBranch>>, { repo: string; pr: number; head: string }>,
  Same<Awaited<ReturnType<typeof rerunFailed>>, { repo: string; pr: number; reran: number[] }>,
  // github.land_pr and github.train_add return these four fields of the lander's row (src/executors.ts).
  Same<
    Pick<LandingRow, 'repo' | 'pr' | 'head' | 'state'>,
    { repo: string; pr: number; head: string; state: LandingState }
  >,
  Same<LandingState, 'waiting' | 'running' | 'merged' | 'conflict' | 'failed' | 'new-head' | 'closed' | 'not-ready'>,
] = [true, true, true, true, true, true, true, true, true, true];
test('the coding.* and github.* results keep their pinned receipt shapes', () => {
  assert.ok(pinned.every(Boolean));
});

test('another base answering kaji.run with sorties.explain or approvals.list taints the sortie', () => {
  const store = new Store(':memory:');
  try {
    for (const tool of ['sorties.explain', 'approvals.list']) {
      const sortie = store.ledger.openSortie('misato', 'Fixture remote read', 'trusted');
      const q = store.queueRemote(sortie, 'NERV-02', tool, {});
      store.outboxDone(q.id, { outcome: 'grant', result: {} }, { base: 'NERV-02', text: 'Tabgha ran ' + tool + '.' });
      assert.equal(store.ledger.trust(sortie), 'tainted', tool);
    }
  } finally {
    store.close();
  }
});

// Review of #1749 (B-413-T01): an error reaches the planner too (its step history), and another base puts it in its
// answer's text. github.* errors can carry the first line of gh's stderr and a base branch name; coding.push_pr and
// coding.approve_pr errors carry git's or gh's. Such an error taints the sortie, here and when another base sends it;
// an error from a tool that does not talk to GitHub leaves it trusted. Committed failing first.
const GITHUB_ERRORS = [
  'coding.approve_pr',
  'coding.push_pr',
  'github.land_pr',
  'github.rerun_failed',
  'github.train_add',
  'github.update_branch',
];
test('an error from a tool that talks to GitHub taints the sortie, here and from another base', () => {
  const store = new Store(':memory:');
  try {
    const sorties = (
      store as unknown as {
        sortiesController: {
          ran: (s: string, a: string, t: string, o: { error: string }, t0: number, d: boolean) => unknown;
        };
      }
    ).sortiesController;
    const local = (tool: string) => {
      const sortie = store.ledger.openSortie('misato', 'Fixture failed call', 'trusted');
      try {
        sorties.ran(sortie, 'fixture-action', tool, { error: 'gh failed: fixture text' }, performance.now(), false);
      } catch {
        // the fixture action is not in the ledger; the taint is taken before the action is closed
      }
      return store.ledger.trust(sortie);
    };
    const remote = (tool: string, result: Record<string, unknown>) => {
      const sortie = store.ledger.openSortie('misato', 'Fixture remote call', 'trusted');
      const q = store.queueRemote(sortie, 'NERV-02', tool, {});
      store.outboxDone(q.id, result, { base: 'NERV-02', text: 'Tabgha ran ' + tool + '.' });
      return store.ledger.trust(sortie);
    };
    for (const tool of GITHUB_ERRORS) {
      assert.equal(local(tool), 'tainted', `${tool}: its error taints the sortie`);
      assert.equal(remote(tool, { outcome: 'grant', error: 'gh failed: fixture text' }), 'tainted', tool);
      assert.equal(remote(tool, { outcome: 'grant', result: {} }), 'trusted', `${tool}: a receipt does not`);
    }
    assert.equal(local('lists.add_items'), 'trusted', 'an error from a tool that does not talk to GitHub');
    assert.equal(remote('lists.add_items', { outcome: 'grant', error: 'No such list.' }), 'trusted');
  } finally {
    store.close();
  }
});

// Re-review of #1749: the solution.*_pr tools push and open PRs through gh too, and pass its error (full stderr) on.
test('an error from a solution PR tool taints the sortie, here and from another base', () => {
  const store = new Store(':memory:');
  try {
    const sorties = (
      store as unknown as {
        sortiesController: {
          ran: (s: string, a: string, t: string, o: { error: string }, t0: number, d: boolean) => unknown;
        };
      }
    ).sortiesController;
    const sortie = store.ledger.openSortie('misato', 'Fixture failed reorder', 'trusted');
    try {
      sorties.ran(
        sortie,
        'fixture-action',
        'solution.reorder_pr',
        { error: 'gh: fixture text' },
        performance.now(),
        false,
      );
    } catch {
      // the fixture action is not in the ledger; the taint is taken before the action is closed
    }
    assert.equal(store.ledger.trust(sortie), 'tainted');
    const there = store.ledger.openSortie('misato', 'Fixture remote reorder', 'trusted');
    const q = store.queueRemote(there, 'NERV-02', 'solution.notes_pr', {});
    store.outboxDone(
      q.id,
      { outcome: 'grant', error: 'gh: fixture text' },
      { base: 'NERV-02', text: 'Tabgha failed.' },
    );
    assert.equal(store.ledger.trust(there), 'tainted');
  } finally {
    store.close();
  }
});

// B-413-T02: an error reaches the planner too (its step history; another base's answer text). Decided for every outside
// reader: its error taints the sortie, because each can carry outside text: gmail.* Google's API message, browser.click
// the page's control names and origin, desktop.record and desktop.replay the front window's title. Committed failing
// first: only an outside reader's result tainted here; another base's answer already tainted (B-413-T01).
test("an outside reader's error taints the sortie, here and from another base", () => {
  const store = new Store(':memory:');
  try {
    const sorties = (
      store as unknown as {
        sortiesController: {
          ran: (s: string, a: string, t: string, o: { error: string }, t0: number, d: boolean) => unknown;
        };
      }
    ).sortiesController;
    for (const tool of OUTSIDE_READERS) {
      const sortie = store.ledger.openSortie('misato', 'Fixture failed read', 'trusted');
      try {
        sorties.ran(sortie, 'fixture-action', tool, { error: 'Fixture server message' }, performance.now(), false);
      } catch {
        // the fixture action is not in the ledger; the taint is taken before the action is closed
      }
      assert.equal(store.ledger.trust(sortie), 'tainted', `${tool}: its error taints the sortie`);
      const there = store.ledger.openSortie('misato', 'Fixture remote failed read', 'trusted');
      const q = store.queueRemote(there, 'NERV-02', tool, {});
      store.outboxDone(
        q.id,
        { outcome: 'grant', error: 'Fixture server message' },
        { base: 'NERV-02', text: 'Tabgha failed.' },
      );
      assert.equal(store.ledger.trust(there), 'tainted', `${tool}: another base's error taints the sortie`);
    }
  } finally {
    store.close();
  }
});
