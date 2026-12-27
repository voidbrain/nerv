import type { TestContext } from 'node:test';
import { createServer, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../../src/runtime.ts';
import { Store } from '../../src/store.ts';

/** A real Runtime whose model waits for the test before each planning answer. */
export async function thinking(t: TestContext) {
  const waiting: ServerResponse[] = [];
  const heard: string[] = [];
  let hungUp = 0;
  const model = createServer((req, res) => {
    let body = '';
    req
      .on('data', (c) => (body += c))
      .on('end', () => {
        const last = (JSON.parse(body || '{}') as { messages?: { content: string }[] }).messages?.at(-1)?.content;
        if (!last?.startsWith('{')) return void res.writeHead(404).end('{}');
        heard.push(body);
        waiting.push(res);
        res.on('close', () => {
          if (res.writableEnded) return;
          hungUp++;
          waiting.splice(waiting.indexOf(res), 1);
        });
      });
  });
  await new Promise<void>((done) => model.listen(0, '127.0.0.1', done));
  const home = mkdtempSync(join(tmpdir(), 'nerv-stop-'));
  const url = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ models: { local: { baseUrl: url, model: 'invented-model' } } }),
  );
  new Store(join(home, 'nerv.sqlite'), undefined, { home }).close();
  const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  await runtime.ready();
  t.after(async () => {
    await runtime.close();
    model.closeAllConnections();
    await new Promise((done) => model.close(done));
    rmSync(home, { recursive: true, force: true });
  });
  const say = (plan: object) => {
    const res = waiting.shift()!;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(plan) }, finish_reason: 'stop' }] }));
  };
  return { runtime, home, waiting, say, heard, turns: () => heard.length, hungUp: () => hungUp };
}
