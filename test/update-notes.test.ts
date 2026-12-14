// F-179-T01: an update says what entered: the first-parent merges between the installed commit and the new one, each
// PR's number, title and the backlog IDs it names, newest first; printed when the update ends, reported in the inbox
// and kept in the chronicle (long lists folded after 10); words for an empty or unreadable range, never an empty list.
// A real fixture repository; neutral invented titles.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { enteredLines, readEntered, type UpdateEntered } from '../src/update-notes.ts';
import { lifecycleGit, nervUpdate } from '../src/nerv-update.ts';
import { recordUpdate } from '../src/milestones.ts';
import { Store } from '../src/store.ts';
import { chronicleDays, composeChronicle, gatherMilestones } from '../src/chronicle.ts';
import { reportUpdaterResult, writeUpdaterResult } from '../src/updater-result.ts';
import type { ManualUpdateResult } from '../src/manual-update.ts';
import type { ServiceHost, ServicePlan, ServiceReceipt } from '../src/node-lifecycle-execution.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'T',
      GIT_AUTHOR_EMAIL: 't@example.invalid',
      GIT_COMMITTER_NAME: 'T',
      GIT_COMMITTER_EMAIL: 't@example.invalid',
    },
  }).trim();

/** A main with `n` merged PRs (#101 first), one direct commit, and one squash-merged PR. */
function fixture(n: number): { dir: string; from: string; to: string } {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-f179-'));
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'f'), '0');
  git(dir, 'add', 'f');
  git(dir, 'commit', '-q', '-m', 'start');
  const from = git(dir, 'rev-parse', 'HEAD');
  for (let i = 1; i <= n; i++) {
    git(dir, 'checkout', '-q', '-b', `feat/${i}`);
    writeFileSync(join(dir, `p${i}`), String(i));
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', `work ${i}`);
    git(dir, 'checkout', '-q', 'main');
    git(
      dir,
      'merge',
      '-q',
      '--no-ff',
      `feat/${i}`,
      '-m',
      `Merge pull request #${100 + i} from neutral/feat-${i}`,
      '-m',
      `Neutral change ${i} (F-001-T0${i % 10}, B-002-T01)`,
    );
  }
  writeFileSync(join(dir, 'direct'), 'x');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'A direct commit names no PR');
  writeFileSync(join(dir, 'squash'), 'x');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'Squashed neutral fix for B-009-T02 (#200)');
  return { dir, from, to: git(dir, 'rev-parse', 'HEAD') };
}

describe('F-179-T01 what entered with an update', () => {
  it('reads each first-parent merge newest first, with its PR number, title and backlog IDs', async () => {
    const f = fixture(2);
    try {
      const e = await readEntered(lifecycleGit, f.dir, f.from, f.to);
      assert.deepEqual(e.prs, [
        { pr: 200, title: 'Squashed neutral fix for B-009-T02', ids: ['B-009-T02'] },
        { pr: 102, title: 'Neutral change 2 (F-001-T02, B-002-T01)', ids: ['F-001-T02', 'B-002-T01'] },
        { pr: 101, title: 'Neutral change 1 (F-001-T01, B-002-T01)', ids: ['F-001-T01', 'B-002-T01'] },
      ]);
      assert.deepEqual(enteredLines(e, 'en'), [
        `What entered (3 PRs, ${f.from.slice(0, 7)}..${f.to.slice(0, 7)}):`,
        '  #200 Squashed neutral fix for B-009-T02 · B-009-T02',
        '  #102 Neutral change 2 (F-001-T02, B-002-T01) · F-001-T02, B-002-T01',
        '  #101 Neutral change 1 (F-001-T01, B-002-T01) · F-001-T01, B-002-T01',
      ]);
      assert.equal(enteredLines(e, 'it')[0], `Cosa è entrato (3 PR, ${f.from.slice(0, 7)}..${f.to.slice(0, 7)}):`);
    } finally {
      rmSync(f.dir, { recursive: true, force: true });
    }
  });

  it('folds a long list after 10, and says so for an empty or unreadable range', async () => {
    const f = fixture(12);
    try {
      const e = await readEntered(lifecycleGit, f.dir, f.from, f.to);
      assert.equal(e.prs.length, 13);
      const lines = enteredLines(e, 'en');
      assert.equal(lines.length, 12);
      assert.equal(lines.at(-1), '  … and 3 more');
      assert.equal(enteredLines(e, 'it').at(-1), '  … e altre 3');
      const none = await readEntered(lifecycleGit, f.dir, f.to, f.to);
      assert.deepEqual(enteredLines(none, 'en'), [
        `No merged PR entered between ${f.to.slice(0, 7)} and ${f.to.slice(0, 7)}.`,
      ]);
      const bad = await readEntered(lifecycleGit, f.dir, 'f'.repeat(40), f.to);
      assert.ok(bad.error);
      assert.match(enteredLines(bad, 'en')[0]!, /^What entered could not be read: /);
      assert.match(enteredLines(bad, 'it')[0]!, /^Non si è potuto leggere cosa è entrato: /);
    } finally {
      rmSync(f.dir, { recursive: true, force: true });
    }
  });

  it('nerv update prints what entered when it ends and leaves it in the result', async () => {
    const A = 'a'.repeat(40),
      B = 'b'.repeat(40);
    const log = `Merge pull request #7 from neutral/x\x1fNeutral seven (F-007-T01)\x1e`;
    const fake = async (args: string[]) => {
      const ok = (out = '') => ({ status: 0, out, err: '' });
      if (args[0] === 'rev-parse') return ok(A);
      if (args[0] === 'ls-remote') return ok(`${B}\trefs/heads/main`);
      if (args[0] === 'cat-file') return ok();
      if (args[0] === 'merge-base') return { status: 1, out: '', err: 'no' };
      if (args[0] === 'fetch') return ok();
      if (args[0] === 'rev-list') return ok('1');
      if (args[0] === 'log') return ok(log);
      throw Error('unexpected git ' + args.join(' '));
    };
    const host = {
      context: { userHome: '/neutral', home: '/neutral/.nerv', source: '/neutral/.nerv-app' },
      inspect: async () => ({ registration: 'owned', runtime: 'owned' }),
    } as unknown as ServiceHost;
    const order: string[] = [];
    const written: ManualUpdateResult[] = [];
    const report = await nervUpdate(
      {
        host,
        git: fake,
        plan: async (_h, action) =>
          ({
            action,
            digest: 'd'.repeat(64),
            blockers:
              action === 'update' && (!order.includes('stop') || order.includes('start'))
                ? ['Stop the selected service and descendants first.']
                : [],
          }) as unknown as ServicePlan,
        applyPlan: async (_h, p) => {
          order.push(p.action);
          return { state: 'completed', digest: 'd'.repeat(64) } as unknown as ServiceReceipt;
        },
        writeResult: (r) => written.push(r),
      },
      { check: false },
    );
    assert.equal(report.ok, true, report.lines.join('\n'));
    const text = report.lines.join('\n');
    assert.match(text, /What entered \(1 PR, aaaaaaa\.\.bbbbbbb\):\n {2}#7 Neutral seven \(F-007-T01\) · F-007-T01/);
    assert.deepEqual(written[0]!.entered?.prs, [{ pr: 7, title: 'Neutral seven (F-007-T01)', ids: ['F-007-T01'] }]);
  });

  it('the restarted service reports it in the inbox and keeps it in the chronicle', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-f179-home-'));
    try {
      new Store(join(home, 'nerv.sqlite')).close();
      const entered: UpdateEntered = {
        from: 'a'.repeat(40),
        to: 'b'.repeat(40),
        prs: Array.from({ length: 12 }, (_, i) => ({ pr: 300 - i, title: `Neutral ${i}`, ids: [] })),
      };
      writeUpdaterResult(home, {
        outcome: 'completed',
        channel: 'main',
        revision: 'b'.repeat(40),
        reasons: [],
        recovery: [],
        entered,
      });
      const messages: string[] = [];
      assert.equal(await reportUpdaterResult(home, (m) => void messages.push(m), 'en', 'Europe/Rome'), true);
      assert.match(messages[0]!, /What entered \(12 PRs, aaaaaaa\.\.bbbbbbb\):\n {2}#300 Neutral 0/);
      assert.match(messages[0]!, /… and 2 more/);
      const read = new DatabaseSync(join(home, 'nerv.sqlite'));
      try {
        const text = composeChronicle(chronicleDays(gatherMilestones(read), 'Europe/Rome'), 'en');
        assert.match(
          text,
          /NERV updated to bbbbbbb: 12 PRs entered \(#300, #299, #298, #297, #296, #295, #294, #293, #292, #291, and 2 more\)\. \[milestone:1\]/,
        );
        assert.equal(
          recordUpdate(read, new Date().toISOString(), { ...entered, prs: [] }),
          false,
          'nothing entered is not news',
        );
      } finally {
        read.close();
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
