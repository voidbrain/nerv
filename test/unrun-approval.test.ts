// B-536-T02: NERV stopped between the owner's approval and its action. At the next start the action is recorded as not
// run, its request ends as failed, and the owner reads once, in NERV's language, that it did not run and how to ask
// again. Real Store on a throwaway database; the stop is the ledger's decision alone. Invented requests and queue only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { knownActionFailure } from '../src/action-failure.ts';
import { COORDINATOR_STATE_SCHEMA } from '../src/coordinator-snapshot.ts';
import { CoordinatorAuthorityError } from '../src/coordinator-authority.ts';
import type { CodingJobs } from '../src/coding-job-runner.ts';
import { laneCardArgs } from '../src/lanes.ts';
import type { WorkerLease } from '../src/worker-jobs.ts';
import { defaultPolicy } from '../src/policy.ts';
import { RuntimeApprovals, type RuntimeApprovalsHost } from '../src/runtime-approvals.ts';
import { Runtime } from '../src/runtime.ts';
import { MISATO_SOURCE, OWNER_SOURCE, Store } from '../src/store.ts';
import type { Step } from '../src/misato.ts';
import { decisionText } from '../src/telegram.ts';

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((f) => f()));

const EN =
  'You approved “Water the plants”, but NERV stopped and has no record that it ran, so it took your approval back. Before you ask for it again, look at its request S-#### and at newer ones for the same work, and check whether it is already done.';
const IT =
  'Hai approvato “Water the plants”, ma NERV si è fermato e non gli risulta che sia partito, quindi ha ritirato la tua approvazione. Prima di chiederlo di nuovo, guarda la sua richiesta S-#### e quelle più nuove per lo stesso lavoro, e controlla se è già stato fatto.';

/** The request's reference changes with each run. */
const plain = (text: string) => text.replace(/S-[0-9A-F]{4}/, 'S-####');

function setup(language: 'en' | 'it' = 'en') {
  const home = mkdtempSync(join(tmpdir(), 'nerv-b536-t02-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 4317, language, timeZone: 'Europe/Rome' }));
  const open = () =>
    new Store(
      join(home, 'nerv.db'),
      { policy: { ...defaultPolicy, blue: ['reminders.add'] }, source: 'test' },
      { home },
    );
  let store = open();
  cleanups.push(() => {
    store.close();
    rmSync(home, { recursive: true, force: true });
  });
  const add = (sortie: string, title = 'Water the plants') => {
    const args = { title, due: '2099-01-01T09:00:00Z' };
    const { approvalId, reason } = store.runAction(sortie, { tool: 'reminders.add', args, stage: 'production' });
    assert.ok(approvalId, reason);
    return approvalId;
  };
  return {
    home,
    get store() {
      return store;
    },
    add,
    sortie: (source: string) => store.ledger.openSortie(source, 'Water the plants', 'trusted'),
    /** The approval is recorded, NERV stops before the action runs, then starts again. */
    approveAndStop(id: string) {
      store.ledger.decide(id, 'approve', 'telegram');
      this.restart();
    },
    restart() {
      store.close();
      store = open();
      store.closeUnrunApprovals();
      store.expire();
    },
    told: () =>
      store
        .inboxPage()
        .items.filter((i) => i.kind === 'brief')
        .map((i) => plain(i.message)),
    failed: (sortie: string) =>
      store
        .events(sortie)
        .filter((e) => e.kind === 'action.failed')
        .map((e) => plain((e.payload as { error: string }).error)),
  };
}

describe('B-536-T02 an approved action that never ran because NERV stopped', () => {
  for (const [language, text] of [
    ['en', EN],
    ['it', IT],
  ] as const)
    it(`the owner is told once, in ${language}, and the request ends as failed`, () => {
      const h = setup(language);
      const sortie = h.sortie(OWNER_SOURCE);
      const id = h.add(sortie);
      h.approveAndStop(id);
      assert.deepEqual(h.told(), [text]);
      assert.deepEqual(h.failed(sortie), [text], 'the card’s action says the same');
      const message = h.store.inboxPage().items.find((i) => i.kind === 'brief')!.message;
      assert.ok(message.includes(`S-${sortie.slice(0, 4).toUpperCase()} `), 'it names the request');
      const explained = knownActionFailure(message)!;
      assert.doesNotMatch(explained.en.reason + explained.it.reason, /nothing happened|non è successo nulla/);
      assert.equal(h.store.sortie(sortie)?.status, 'failed');
      assert.equal(h.store.inboxPage().items.filter((i) => i.digest).length, 0, 'sent at once, not in the digest');
      assert.match(
        knownActionFailure(text)!.en.next,
        /^Look at the latest requests/,
        'a stale card in the dashboard never says to approve it again',
      );
      h.store.closeUnrunApprovals();
      assert.deepEqual(h.told(), [text], 'told once');
      assert.equal(h.store.list().length, 0);
    });

  it('a base that starts many times in a row says it once, also for a request that stays open', () => {
    const h = setup();
    const owner = h.add(h.sortie(OWNER_SOURCE));
    const chat = h.sortie(MISATO_SOURCE);
    const id = h.add(chat);
    h.store.ledger.note(chat, 'misato.waiting', { approvalIds: [id, h.add(chat, 'Feed the fish')] });
    h.store.ledger.decide(owner, 'approve', 'telegram');
    h.approveAndStop(id);
    for (let i = 0; i < 5; i++) h.restart();
    assert.deepEqual(h.told(), [EN, EN], 'one message for each of the two actions');
    assert.equal(h.failed(chat).length, 1);
    h.store.decide(id, 'approve', 'telegram');
    assert.equal(h.store.list().length, 0, 'no late Approve runs it');
  });

  it('a later tap runs nothing and reads the same words, in Telegram too', () => {
    const h = setup();
    const id = h.add(h.sortie(OWNER_SOURCE));
    h.approveAndStop(id);
    for (const answer of ['approve', 'reject'] as const) {
      const decided = h.store.decide(id, answer, 'telegram');
      assert.equal(plain(decisionText({ ...decided, already: true })), EN);
      assert.equal(plain(decisionText(decided)), EN, 'a tap relayed from another base');
    }
    assert.equal(h.store.list().length, 0);
  });

  it('a chat request gets the same words as its reply, and is not resumed', () => {
    const h = setup();
    const sortie = h.sortie(MISATO_SOURCE);
    const id = h.add(sortie);
    h.store.ledger.note(sortie, 'misato.waiting', { approvalIds: [id] });
    h.approveAndStop(id);
    const replies = h.store.events(sortie).filter((e) => e.kind === 'misato.reply');
    assert.deepEqual(
      replies.map((e) => plain((e.payload as { text: string }).text)),
      [EN],
    );
    assert.equal(h.store.sortie(sortie)?.status, 'failed');
    assert.deepEqual(h.store.ledger.resumable(), []);
    assert.deepEqual(h.told(), [EN]);
  });

  it('a chat request with another card waiting stays open; once resumed, that action reads as not run', () => {
    const h = setup();
    const sortie = h.sortie(MISATO_SOURCE);
    const id = h.add(sortie);
    const other = h.add(sortie, 'Feed the fish');
    h.store.ledger.note(sortie, 'misato.waiting', { approvalIds: [id, other] });
    h.approveAndStop(id);
    assert.equal(h.store.sortie(sortie)?.status, 'open');
    h.store.decide(other, 'approve', 'telegram');
    const claim = h.store.ledger.claimResume(sortie)!;
    assert.deepEqual(
      claim.decisions.map((d) => 'notRun' in d && d.notRun),
      [true, false],
    );
  });

  for (const [language, last] of [
    ['en', /no record that it ran, so it took your approval back\. The queue asks again with a new card\.$/],
    ['it', /ha ritirato la tua approvazione\. La coda chiede di nuovo con una nuova carta\.$/],
  ] as const)
    it(`a queue card: its queue grant ends, so the queue asks again by itself, and the owner reads so, in ${language}`, () => {
      const h = setup(language);
      h.store.forecastSettings().save({ queues: 1 });
      const until = new Date(Date.now() + 3_600_000).toISOString();
      const grants = () => h.store.queues().grants;
      const grant = grants().proposeStanding(1, { runner: 'claude', model: 'default', until, steps: null })!;
      const sortie = h.sortie(OWNER_SOURCE);
      const args = { queue: 1, runner: 'claude', model: 'default', until, grant: grant.id };
      const { approvalId } = h.store.runAction(sortie, { tool: 'queue.allow', args, stage: 'production' });
      h.approveAndStop(approvalId!);
      assert.equal(grants().standingById(grant.id)!.state, 'ended');
      assert.match(h.told()[0]!, last);
    });

  it('an action that ran, one still waiting and a request already closed are left alone', () => {
    const h = setup();
    const ran = h.sortie(OWNER_SOURCE);
    h.store.decide(h.add(ran), 'approve', 'telegram');
    const waiting = h.sortie(OWNER_SOURCE);
    h.add(waiting, 'Feed the fish');
    const old = h.sortie(OWNER_SOURCE);
    h.store.ledger.decide(h.add(old, 'Sweep the floor'), 'approve', 'telegram');
    h.store.ledger.close(old, 'failed');
    h.store.closeUnrunApprovals();
    assert.deepEqual(h.told(), []);
    assert.equal(h.store.sortie(waiting)?.status, 'open');
    assert.equal(h.store.list().length, 1);
  });

  // Review of #2397: the resumed request told the model "The owner approved it; it ran." for an action with no outcome,
  // so the reply could tell the owner it was done. Real ledger claim, real resume; the model's turn is only recorded.
  it('a resumed chat request never reads that an action ran when it did not', async () => {
    const h = setup();
    const sortie = h.sortie(MISATO_SOURCE);
    const id = h.add(sortie);
    h.store.ledger.note(sortie, 'misato.waiting', { approvalIds: [id] });
    // Resumed before any start-up step saw it: approved, no result, no error.
    h.store.ledger.decide(id, 'approve', 'telegram');
    const steps: Step[] = [];
    const answers: Record<string, () => unknown> = {
      'misato.resumable': () => h.store.ledger.resumable(),
      'watch.get': () => null,
      'misato.claim': () => h.store.ledger.claimResume(sortie),
    };
    const approvals = new RuntimeApprovals({
      nervous: { call: async (method: string) => answers[method]!() },
      resumeListeners: [],
      record: async (_sortie: string, _steps: Step[], step: Step) => void steps.push(step),
      clarificationHistory: async () => ({ context: [], original: 'Water the plants' }),
      loop: async () => null,
    } as unknown as RuntimeApprovalsHost);
    await approvals.sweep();
    assert.equal(h.store.list().length, 0);
    assert.deepEqual(
      steps.map((s) => plain(s.reason!)),
      [
        'The owner approved it, but NERV did not run it now and has no record that it ran. Before you propose it again, read its request S-#### and newer ones for the same work with sorties.explain, check whether it is already done, and tell the owner what you find.',
      ],
    );
  });

  it('once the resumed request reads that it did not run, a late Approve does not run it', () => {
    const h = setup();
    const sortie = h.sortie(MISATO_SOURCE);
    const id = h.add(sortie);
    h.store.ledger.note(sortie, 'misato.waiting', { approvalIds: [id] });
    h.store.ledger.decide(id, 'approve', 'telegram');
    assert.equal(h.store.claimResume(sortie)!.decisions[0]!.notRun, true);
    assert.equal(plain(decisionText(h.store.decide(id, 'approve', 'telegram'))), EN);
    assert.equal(h.store.list().length, 0);
  });

  it('the real service, started after the stop, tells the owner and answers a late tap with the same words', async () => {
    const h = setup();
    const sortie = h.sortie(OWNER_SOURCE);
    const id = h.add(sortie);
    h.store.ledger.decide(id, 'approve', 'telegram');
    const runtime = new Runtime(join(h.home, 'nerv.db'), undefined, h.home);
    try {
      const late = await runtime.decide(id, 'approve', 'dashboard');
      assert.equal(plain(late.error!), EN);
    } finally {
      await runtime.close();
    }
    assert.deepEqual(h.told(), [EN]);
    assert.equal(h.store.sortie(sortie)?.status, 'failed');
    assert.equal(h.store.list().length, 0);
  });

  // Review of 2867e9ba: a base that lost the main role while it was stopped cannot know whether the new main ran it.
  describe('only the main base takes an approval back', () => {
    const role = (h: ReturnType<typeof setup>, mode: 'active' | 'standby', lease = 0) => {
      h.store.db.exec(COORDINATOR_STATE_SCHEMA);
      h.store.db.prepare('DELETE FROM coordinator_state').run();
      h.store.db
        .prepare(
          'INSERT INTO coordinator_state(id,coordinator_epoch,coordinator_fence,replication_mode,lease_expires_at) VALUES(1,1,1,?,?)',
        )
        .run(mode, lease);
    };
    const pass = (h: ReturnType<typeof setup>) => {
      try {
        h.store.tick();
      } catch (e) {
        assert.ok(e instanceof CoordinatorAuthorityError);
      }
      h.store.expire();
    };

    for (const [why, mode, lease] of [
      ['a standby', 'standby', 0],
      ['a base whose lease ran out while it was stopped', 'active', 1],
    ] as const)
      it(`${why} says and changes nothing; once it is the main base it tells the owner, once`, () => {
        const h = setup();
        const sortie = h.sortie(OWNER_SOURCE);
        const id = h.add(sortie);
        h.store.ledger.decide(id, 'approve', 'telegram');
        role(h, mode, lease);
        h.restart();
        pass(h);
        assert.deepEqual(h.told(), []);
        assert.deepEqual(h.failed(sortie), []);
        assert.equal(h.store.sortie(sortie)?.status, 'open');
        role(h, 'active');
        pass(h);
        pass(h);
        assert.deepEqual(h.told(), [EN]);
        assert.equal(h.store.sortie(sortie)?.status, 'failed');
        role(h, 'standby');
        pass(h);
        role(h, 'active');
        pass(h);
        assert.deepEqual(h.told(), [EN], 'not again after it lost and got back the role');
      });

    it('a standby does not resume a chat request whose approved action it cannot know about', () => {
      const h = setup();
      const sortie = h.sortie(MISATO_SOURCE);
      const id = h.add(sortie);
      h.store.ledger.note(sortie, 'misato.waiting', { approvalIds: [id] });
      h.store.ledger.decide(id, 'approve', 'telegram');
      role(h, 'standby');
      assert.equal(h.store.claimResume(sortie), null);
      role(h, 'active');
      assert.equal(h.store.claimResume(sortie)!.decisions[0]!.notRun, true);
    });
  });

  it('one that cannot be written now is tried again and stays open; it does not hold back the others', () => {
    const h = setup();
    const [bad, good] = [h.sortie(OWNER_SOURCE), h.sortie(OWNER_SOURCE)];
    const ids = [h.add(bad), h.add(good, 'Feed the fish')];
    for (const id of ids) h.store.ledger.decide(id, 'approve', 'telegram');
    const { ledger } = h.store;
    const finished = ledger.finished.bind(ledger);
    ledger.finished = (sortieId, ...rest) => {
      if (sortieId === bad) throw new Error('database is locked');
      finished(sortieId, ...rest);
    };
    const now = Date.now();
    h.store.tick(new Date(now));
    h.store.expire();
    assert.equal(h.store.sortie(good)?.status, 'failed');
    assert.equal(h.told().length, 1, 'the other one is told');
    assert.equal(h.store.sortie(bad)?.status, 'open', 'not closed before the owner is told');
    ledger.finished = finished;
    h.store.tick(new Date(now + 60_000));
    h.store.tick(new Date(now + 120_000));
    h.store.expire();
    assert.equal(h.told().length, 2, 'told on the next try, once');
    assert.equal(h.store.sortie(bad)?.status, 'failed');
  });

  it('a resumed request leaves a card made for another base to its worker job', () => {
    const h = setup();
    const sortie = h.sortie(MISATO_SOURCE);
    const id = h.add(sortie);
    h.store.ledger.note(sortie, 'misato.waiting', { approvalIds: [id] });
    h.store.ledger.decide(id, 'approve', 'telegram');
    h.store.workerJobs.approval = () => ({ id: 'invented' }) as unknown as WorkerLease;
    h.store.claimResume(sortie);
    assert.deepEqual(h.failed(sortie), []);
  });

  it('a Reject of a package card taken back still ends the package request, once', () => {
    const h = setup();
    const pkg = { runId: 'job-invented', name: 'tiny-date', version: '1.2.3' };
    const args = { ...pkg, jobId: 'job-invented', repoId: 'invented', branch: 'coding/x', dev: false, why: 'dates' };
    const { approvalId } = h.store.runAction(h.sortie(OWNER_SOURCE), {
      tool: 'coding.install_package',
      args,
      stage: 'production',
    });
    h.approveAndStop(approvalId!);
    const told: unknown[] = [];
    h.store.codingJobs = { refusePackage: (card: unknown) => told.push(card) } as unknown as CodingJobs;
    assert.equal(plain(decisionText(h.store.decide(approvalId!, 'approve', 'telegram'))), EN);
    assert.deepEqual(h.store.decide(approvalId!, 'reject', 'telegram'), { decision: 'reject' });
    h.store.decide(approvalId!, 'reject', 'telegram');
    assert.deepEqual(told, [pkg]);
  });

  it('a lane whose card was taken back can ask for its card again', () => {
    const h = setup();
    const lane = h.store.lanes.propose(
      {
        refs: [{ repo: 'invented', step: 'F-001-T01', blobs: { 'docs/work/tasks/F-001-T01.json': 'a'.repeat(40) } }],
        runner: 'opencode',
        model: 'invented:7b',
        jobs: 1,
        until: new Date(Date.now() + 3_600_000),
      },
      { allowlist: ['invented'], dayUsd: 5 },
    );
    h.store.lanes.claimCard(lane.id);
    const { approvalId } = h.store.runAction(h.sortie(OWNER_SOURCE), {
      tool: 'lane.approve',
      args: { ...laneCardArgs(lane) },
      stage: 'production',
    });
    h.approveAndStop(approvalId!);
    assert.equal(h.store.lanes.claimCard(lane.id).state, 'pending');
  });
});
