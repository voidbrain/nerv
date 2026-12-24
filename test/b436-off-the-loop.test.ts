// B-436-T09, B-436-T10: what doctor asks for never holds up another answer, and a request to Misato that NERV was too
// busy to start says so and leaves nothing open. Invented names and text only.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, mock } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createMacDesktopDriver } from '../src/desktop-macos-driver.ts';
import { createDesktopControl } from '../src/desktop-service.ts';
import { ProcessClient } from '../src/process-client.ts';
import { RpcFault } from '../src/rpc.ts';
import { RuntimeChat } from '../src/runtime-chat.ts';
import { Store } from '../src/store.ts';
import { readAllowances } from '../src/usage-allowance.ts';

const until = async (done: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!done()) {
    assert.ok(Date.now() < end, 'did not happen in time');
    await new Promise((wait) => setTimeout(wait, 20));
  }
};

async function withDir(work: (dir: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-b436-'));
  try {
    await work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('B-436-T09: doctor asks off the event loop', () => {
  it(
    'a permission helper that takes 3 s delays no other answer, and is asked once',
    { skip: process.platform === 'win32' && 'the stand-in helper is a shell script' },
    () =>
      withDir(async (dir) => {
        const asked = join(dir, 'asked');
        const helper = join(dir, 'osascript');
        writeFileSync(helper, `#!/bin/sh\necho x >> '${asked}'\nsleep 3\necho '{"granted":true}'\n`);
        chmodSync(helper, 0o755);
        const control = createDesktopControl({
          driver: createMacDesktopDriver({ osascript: helper }),
          executable: '/opt/example/bin/node',
          sampleMouse: async () => [],
          openInputSession: () => {
            throw new Error('not used');
          },
        });
        const began = performance.now();
        const first = control.status();
        control.status();
        const took = performance.now() - began;
        assert.ok(took < 1500, `the helper held the process for ${Math.round(took)} ms`);
        assert.equal(first.available, false);
        assert.match(first.detail, /being checked/);
        await until(() => control.status().available);
        assert.equal(readFileSync(asked, 'utf8'), 'x\n', 'one helper for all the questions');
      }),
  );

  it('a usage reading is read from the disk once; new, removed and broken files are noticed', () =>
    withDir(async (dir) => {
      const folder = join(dir, 'allowances');
      mkdirSync(folder);
      const file = (c: string) => join(folder, `${c.repeat(64)}.json`);
      const reading = (provider: string, usedPercent: number, observedAt = '2026-12-06T11:00:00.000Z') =>
        JSON.stringify({
          version: 1,
          source: 'test',
          eventId: 'e1',
          provider,
          observedAt,
          buckets: [{ bucket: 'five_hour', usedPercent, windowMinutes: 300, resetsAt: null }],
        });
      const used = () => readAllowances(dir).map((s) => [s.provider, s.buckets[0]!.usedPercent]);
      writeFileSync(file('a'), reading('claude', 10));
      writeFileSync(file('b'), reading('codex', 20));
      writeFileSync(file('c'), '{half');
      assert.deepEqual(used(), [
        ['claude', 10],
        ['codex', 20],
      ]);
      writeFileSync(file('c'), reading('claude', 30, '2026-12-06T12:00:00.000Z'));
      rmSync(file('b'));
      const reads = mock.method(fs, 'readFileSync');
      syncBuiltinESMExports();
      try {
        assert.deepEqual(used(), [['claude', 30]]);
        assert.equal(used().length, 1);
        assert.deepEqual(
          reads.mock.calls.map((c) => c.arguments[0]),
          [file('c')],
        );
      } finally {
        reads.mock.restore();
        syncBuiltinESMExports();
      }
    }));
});

describe('B-436-T10: a request NERV was too busy to start', () => {
  const late = (method: string) =>
    new RpcFault(-32001, `nervous ${method} timed out after 5000 ms; outcome may be unknown.`);
  /** The owner's chat over a store, without processes; `fails` may throw in place of an answer. */
  const chatOver = (store: Store, fails: (method: string, answer: () => unknown) => unknown) => {
    const answer = (method: string, p: Record<string, unknown>) => {
      if (method === 'sorties.open') return store.ledger.openSortie('misato', p.title as string, 'trusted');
      if (method === 'sorties.finish') {
        if (p.reply) store.ledger.reply(p.sortieId as string, p.reply as string);
        return store.ledger.close(p.sortieId as string, p.status as 'failed');
      }
      return null;
    };
    const planned: string[] = [];
    const chat = new RuntimeChat({
      home: store.home,
      nervous: {
        call: async (method: string, p: Record<string, unknown>) => fails(method, () => answer(method, p)),
      },
      kaji: {},
      operatorDirectoryState: { hasKnownOrRetiredAlias: () => false },
      getDispatch: () => undefined,
      loop: async (sortieId: string) => (planned.push(sortieId), { sortieId, reply: 'ok', steps: [], waiting: [] }),
    } as never);
    return { chat, planned };
  };
  const withStore = (work: (store: Store) => Promise<void>) =>
    withDir(async (home) => {
      const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
      try {
        await work(store);
      } finally {
        store.close();
      }
    });
  const IT = 'NERV era troppo occupato e non ha iniziato questa richiesta. Non è stato fatto niente: inviala di nuovo.';
  const EN = 'NERV was too busy and did not start this request. Nothing was done: send it again.';

  it('says so when its first question gets no answer, in the language of the request', () =>
    withStore(async (store) => {
      const { chat, planned } = chatOver(store, (method, answer) => {
        if (method === 'misato.question') throw late(method);
        return answer();
      });
      assert.equal((await chat.chatOnce('stampa la staffa di prova')).error, IT);
      assert.equal((await chat.chatOnce('print the test bracket')).error, EN);
      assert.deepEqual([planned, store.sorties()], [[], []]);
    }));

  it('closes the request it could not note', () =>
    withStore(async (store) => {
      const { chat, planned } = chatOver(store, (method, answer) => {
        if (method === 'misato.note') throw late(method);
        return answer();
      });
      const reply = await chat.chatOnce('print the test bracket');
      assert.equal(reply.error, EN);
      assert.deepEqual(planned, []);
      await until(() => store.sorties()[0]?.status === 'failed');
    }));

  it('closes a request that opened after the wait for it was over', () =>
    withStore(async (store) => {
      const { chat, planned } = chatOver(store, (method, answer) => {
        if (method !== 'sorties.open') return answer();
        throw Object.assign(late(method), { late: new Promise((done) => setTimeout(() => done(answer()), 50)) });
      });
      assert.equal((await chat.chatOnce('print the test bracket')).error, EN);
      await until(() => store.sorties()[0]?.status === 'failed');
      assert.deepEqual(planned, []);
    }));

  it('any other error stays as it is', () =>
    withStore(async (store) => {
      const { chat } = chatOver(store, () => {
        throw new RpcFault(-32603, 'Internal error.');
      });
      await assert.rejects(chat.chatOnce('print the test bracket'), /Internal error/);
    }));

  it('a call that timed out carries the answer that still comes', () =>
    withDir(async (dir) => {
      const slow = join(dir, 'slow.mjs');
      writeFileSync(
        slow,
        "process.on('message',m=>setTimeout(()=>process.send({jsonrpc:'2.0',id:m.id,result:'opened'}),300));process.send({nerv:'ready'});process.on('disconnect',()=>process.exit(0));",
      );
      const client = new ProcessClient(pathToFileURL(slow), [], 'nervous', 25);
      try {
        const e = await client.call('sorties.open', { title: 'Test' }).then(
          () => assert.fail('it answered in time'),
          (e: RpcFault) => e,
        );
        assert.equal(e.code, -32001);
        assert.equal(await e.late, 'opened');
      } finally {
        await client.close();
      }
    }));
});
