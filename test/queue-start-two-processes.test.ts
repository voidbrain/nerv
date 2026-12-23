// B-516-T07: the supervisor runs in the service and the coding jobs in the nervous process, so a pass can fall between a
// job's end, which frees the repository's lock, and its Open PR card, with several git commands in between. Two real
// processes over one database; a `git` that waits holds the job in exactly that place. Invented data.
import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { WorkGraphNode } from '../src/live-index.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import type { StartStepReply } from '../src/queue-start.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import { Store } from '../src/store.ts';

const STEP = 'alpha:F-001-T01';
const node = {
  id: STEP,
  repo: 'alpha',
  stepId: 'F-001-T01',
  kind: 'step',
  state: 'available',
  status: 'ready',
  agentReady: true,
  dependsOn: [],
} as unknown as WorkGraphNode;

for (const { does, design, passes, waitsAt } of [
  {
    does: "B-516-T07: a start that falls between a job's end and its Open PR card does not do the step again",
    design: false,
    // The first git command between the job's end and its card (jobBranchCommits, for the card). The same command runs
    // once before it, for the owner's check, while the job still holds the repository (B-564-T02).
    passes: 1,
    waitsAt: '"for-each-ref --format=%(objectname) %(subject) refs/heads/coding/f-001-t01-"',
  },
  {
    does: "B-564-T02: nor one that falls while NERV adds the owner's check of the job's design document",
    design: true,
    // That commit no longer blocks the nervous process, which answers a start meanwhile: the repository must be held.
    passes: 0,
    waitsAt: '"add -- docs/work/tasks/"',
  },
])
  it(does, { skip: process.platform === 'win32' }, async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-queue-two-processes-'));
    const repo = join(home, 'repos', 'alpha');
    const bin = join(home, 'bin');
    mkdirSync(repo, { recursive: true });
    mkdirSync(bin);
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    writeFileSync(join(repo, 'a.txt'), '1\n');
    execFileSync('git', ['-C', repo, 'add', '.']);
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        port: 4317,
        language: 'en',
        timeZone: 'Europe/Rome',
        codingRepos: [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
      }),
    );
    // The git command `waitsAt` waits for the file `go`, after it ran `passes` times.
    const [reached, go] = [join(home, 'reached'), join(home, 'go')];
    const git = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh
case "$*" in
  *${waitsAt}*)
    echo x >> '${home}/calls'
    if [ "$(wc -l < '${home}/calls')" -gt ${passes} ]; then
      : > '${reached}'
      while [ -d '${home}' ] && [ ! -f '${go}' ]; do sleep 0.02; done
    fi ;;
esac
exec '${git}' "$@"
`,
    );
    chmodSync(join(bin, 'git'), 0o755);
    const store = new Store(join(home, 'nerv.db'), undefined, { home });
    const nervous = fork(
      fileURLToPath(new URL('./fixtures/nervous-queue-jobs.ts', import.meta.url)),
      [home, design ? 'design' : ''],
      {
        env: { ...process.env, PATH: bin + delimiter + process.env.PATH },
      },
    );
    const gone = once(nervous, 'exit');
    /** The next message of the nervous process; fails when it ends first. */
    const answered = () =>
      Promise.race([
        once(nervous, 'message'),
        gone.then(() => {
          throw new Error('the nervous process ended');
        }),
      ]);
    try {
      await answered();
      store.forecastSettings().save({ queues: 1 });
      const q = store.queues();
      q.freeze(1, [STEP]);
      const sortieId = store.ledger.openSortie('owner', 'Queues', 'trusted');
      const replies: StartStepReply[] = [];
      const supervisor = new QueueSupervisor({
        db: store.db,
        settings: () => ({ queues: 1 }),
        nodes: async () => [node],
        repos: () => ['alpha'],
        queueRunner: () => DEFAULT_QUEUE_RUNNER,
        localModel: () => undefined,
        language: () => 'en',
        note: () => undefined,
        approval: (id) =>
          (store.db.prepare('SELECT decision, expires FROM approvals WHERE id = ?').get(id) as
            { decision: string | null; expires: string } | undefined) ?? null,
        act: async (action) => {
          const res = store.runAction(sortieId, { tool: action.tool, args: action.args, stage: 'production' });
          return { outcome: 'approval', reason: '', ...(res.approvalId ? { approvalId: res.approvalId } : {}) };
        },
        // The call waits in the nervous process until the job's end is through, its card included.
        startStep: async (params) => {
          const answer = answered();
          nervous.send(params);
          writeFileSync(go, '');
          const [{ reply }] = (await answer) as [{ reply: StartStepReply }];
          replies.push(reply);
          return reply;
        },
      });
      await supervisor.tick();
      assert.equal(store.decide(q.grants.get(1, 1)!.approval!, 'approve', 'owner').error, undefined);
      await supervisor.tick();
      assert.deepEqual(supervisor.status()[0]!.causes, ['repo-held'], 'the job runs');

      nervous.send('finish');
      for (let i = 0; i < 1500 && !existsSync(reached) && nervous.exitCode === null; i++) await sleep(20);
      assert.ok(existsSync(reached), 'the job is between its end and its card');
      await supervisor.tick();
      if (design) {
        assert.deepEqual([replies, supervisor.status()[0]!.causes], [[], ['repo-held']]);
        writeFileSync(go, '');
        const card = store.db.prepare(
          "SELECT 1 FROM approvals a JOIN actions x ON x.id = a.action_id WHERE x.tool = 'coding.push_pr'",
        );
        for (let i = 0; i < 1500 && !card.get() && nervous.exitCode === null; i++) await sleep(20);
      } else
        assert.deepEqual(
          replies.map((r) => r.state),
          ['held'],
        );
      assert.deepEqual(q.grants.jobs(1, 1), [], 'no second job, and no failed one');

      await supervisor.tick();
      const waits = supervisor.status()[0]!;
      assert.deepEqual(waits.causes, ['card']);
      assert.match(waits.wait ?? '', /F-001-T01 .*Open PR card/);
      assert.equal(replies.length, design ? 0 : 1, 'the next pass sees the card itself');
    } finally {
      writeFileSync(go, '');
      nervous.kill();
      await gone;
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
