// B-445 review of #2011: the freeze's reads of merged work are bounded. ShippedReader reads every repository at once
// under one shared deadline, well under B-441-T09's 10 s answer deadline; a repository that does not answer in time or
// fails is reported unread (its steps go in as normal jobs), and a failed read is kept for a while so the next freeze
// does not wait on it again. Invented data only.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ShippedReader } from '../src/shipped-work.ts';

const repoOf = (args: string[]) => args[args.indexOf('--repo') + 1]!.replace('voidbrain/', '');
const merged = (n: number) =>
  JSON.stringify([
    { number: n, title: `B-001-T0${n}: invented`, body: '', headRefName: 'x', files: [{ path: 'src/a.ts' }] },
  ]);

describe('B-445 ShippedReader bounds a freeze', () => {
  it(
    'reads the repositories in parallel and gives up on a slow one at the shared deadline',
    { timeout: 5000 },
    async () => {
      const started: string[] = [];
      const reader = new ShippedReader(
        async (args) => {
          const repo = repoOf(args);
          started.push(repo);
          if (repo === 'slow') return new Promise<string>(() => {});
          await new Promise((done) => setTimeout(done, 30));
          return merged(repo === 'alpha' ? 1 : 2);
        },
        { deadlineMs: 150 },
      );
      const t = Date.now();
      const { sources, unread } = await reader.read(['alpha', 'beta', 'slow']);
      assert.ok(Date.now() - t < 1000, 'the read was not bounded');
      assert.deepEqual(started.sort(), ['alpha', 'beta', 'slow']);
      assert.deepEqual(sources.map((s) => s.ref).sort(), ['PR #1', 'PR #2']);
      assert.equal(unread.length, 1);
      assert.equal(unread[0]!.repo, 'slow');
      assert.match(unread[0]!.why, /did not answer/);
    },
  );

  it('B-516-T04: an open list cut at 50 is reported unread, not read as if whole', async () => {
    const full = JSON.stringify(
      Array.from({ length: 50 }, (_, i) => ({
        number: i + 1,
        title: `B-001-T01: invented ${i}`,
        body: '',
        headRefName: 'x',
        files: [{ path: 'src/a.ts' }],
      })),
    );
    const reader = new ShippedReader(async () => full);
    const { sources, unread } = await reader.readOpen(['alpha']);
    assert.deepEqual(sources, []);
    assert.equal(unread.length, 1);
    assert.match(unread[0]!.why, /cut at 50/);
  });

  it('keeps a failed read for a while, then reads again', async () => {
    let calls = 0;
    let now = 1_000_000;
    const reader = new ShippedReader(
      async () => {
        calls++;
        throw new Error('invented: repository not found');
      },
      { now: () => now },
    );
    const first = await reader.read(['ghost']);
    assert.match(first.unread[0]!.why, /repository not found/);
    const second = await reader.read(['ghost']);
    assert.equal(calls, 1, 'the next freeze waited on GitHub again');
    assert.deepEqual(second.unread, first.unread);
    now += 60 * 60_000;
    await reader.read(['ghost']);
    assert.equal(calls, 2);
  });
});
