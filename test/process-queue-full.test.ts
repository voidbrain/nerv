// B-436: under two running queues the nervous child answered approvals.pending late ("timed out after 5000 ms") and
// pollers piled up until "Process queue is full". Concurrent identical approvals.pending calls now share one request,
// a read that times out or is refused is retried once, and the log gets at most one warning a minute. F-013's bounded
// admission (fast refusal past MAX_CHILD_REQUESTS) is kept. Invented data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Runtime } from '../src/runtime.ts';
import { MAX_CHILD_REQUESTS, ProcessClient } from '../src/process-client.ts';
import { makeServer } from '../src/server.ts';
import { RequestError, Session } from '../web/src/session.ts';

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The nervous child stops answering: every request is held and released in order later (as in periodic-overlap). */
function stall(runtime: Runtime) {
  const child = runtime.nervous.child as unknown as {
    send: (message: unknown, callback?: (error: Error | null) => void) => boolean;
  };
  const original = child.send.bind(child);
  const held: { message: unknown; callback?: (error: Error | null) => void }[] = [];
  child.send = (message, callback) => {
    held.push({ message, callback });
    return true;
  };
  return {
    held,
    release() {
      if (child.send === original) return;
      child.send = original;
      for (const h of held.splice(0)) original(h.message, h.callback);
    },
  };
}

test('B-436-T01: concurrent approvals.pending calls beyond the bound share one request and are all answered', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-b436-'));
  const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  let child: ReturnType<typeof stall> | undefined;
  try {
    await runtime.ready();
    child = stall(runtime);
    // Two running queues' pollers (Telegram delivery, card cleanup, the dashboard) asking at once: more than the bound.
    const calls = Array.from({ length: MAX_CHILD_REQUESTS + 8 }, () =>
      runtime.nervous.call('approvals.pending', { limit: 20 }).then(
        (v) => (Array.isArray(v) ? 'answered' : 'odd'),
        (e: Error) => `refused: ${e.message}`,
      ),
    );
    await wait(50);
    assert.equal(child.held.length, 1, 'one request reaches the child');
    child.release();
    assert.deepEqual(
      (await Promise.all(calls)).filter((r) => r !== 'answered'),
      [],
    );
  } finally {
    child?.release();
    await runtime.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('B-436-T01: an approvals.pending that times out is retried once, with one warning a minute', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-b436-retry-'));
  const file = join(dir, 'late.mjs');
  // Answers every odd request late, after the caller's 100 ms (the child is busy), and every even one at once. B-436-T07:
  // it used to drop the odd ones, which no child does; a read asked again now joins the one still unanswered.
  writeFileSync(
    file,
    "let n=0;process.on('message',(m)=>{setTimeout(()=>process.send({jsonrpc:'2.0',id:m.id,result:[]}),++n%2?200:0);});" +
      "process.on('disconnect',()=>process.exit(0));process.send({nerv:'ready'});",
  );
  const c = new ProcessClient(pathToFileURL(file), [], 'nervous', 100);
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]) => void warnings.push(a.join(' '));
  try {
    assert.deepEqual(await c.call('approvals.pending', { limit: 5 }), []);
    assert.deepEqual(await c.call('approvals.pending', { limit: 5 }), []);
    assert.equal(warnings.length, 1, warnings.join('\n'));
    assert.match(warnings[0]!, /nervous approvals\.pending/);
  } finally {
    console.warn = warn;
    await c.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('B-436-T07: a stalled process holds one place for each thing a page reads, every read ends, and other calls go on', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-b436-t07-'));
  const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  const token = 'f'.repeat(32);
  const server = makeServer(runtime, token);
  let child: ReturnType<typeof stall> | undefined;
  try {
    await runtime.ready();
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const session = new Session({
      fetch: (input, init) => fetch(origin + String(input), init),
      pause: async () => void (await wait(5)),
      appStorage: () => undefined,
      tabStorage: () => undefined,
      installed: false,
      userAgent: 'test',
    });
    assert.equal(await session.signIn(token), null);
    child = stall(runtime);
    (runtime.nervous as unknown as { timeoutMs: number }).timeoutMs = 60;
    const paths = [
      'reminders/pending',
      'approvals',
      'sorties',
      'inbox',
      'push/status',
      'batteries',
      'coding/jobs',
      'memory',
      'bases',
      'status',
    ];
    const ends = await Promise.all(
      paths.map((path) =>
        Promise.race([
          session.request(path).then(
            () => 'answered',
            (e: unknown) => (e instanceof RequestError ? e.message : String(e)),
          ),
          wait(15_000).then(() => 'still waiting'),
        ]),
      ),
    );
    assert.deepEqual([...new Set(ends)], ['NERV did not answer in time.']);
    const held = child.held.map(({ message }) => {
      const { method, params } = message as { method: string; params: unknown };
      return `${method} ${JSON.stringify(params)}`;
    });
    assert.deepEqual(
      held.filter((h, i) => held.indexOf(h) !== i),
      [],
      'nothing is asked twice while the first is unanswered',
    );
    // Writes never join: each is its own request.
    const add = () => runtime.nervous.call('lists.toggle', { itemId: 'x' }).catch(() => undefined);
    const before = child.held.length;
    await Promise.all([add(), add()]);
    await add();
    assert.equal(child.held.length, before + 3);
    // Once it answers again, the page reads as before.
    (runtime.nervous as unknown as { timeoutMs: number }).timeoutMs = 5000;
    child.release();
    assert.ok(await session.request('reminders/pending'));
  } finally {
    child?.release();
    await new Promise<void>((done) => (server.close(() => done()), server.closeAllConnections()));
    await runtime.close();
    rmSync(home, { recursive: true, force: true });
  }
});
