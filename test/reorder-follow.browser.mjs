// @ts-check
// B-424: Commit order whose gate reply outlives the bus timeout. The Order tab says it is still deciding (never "timed
// out after 5000 ms"), follows the sortie, and once the approved push fails shows the plain reason and next step.
// Neutral invented data; a fake coordinator whose pre-push hook fails as B-192 saw it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { ActionStillRunning } from '../src/rpc.ts';
import { parseReorderRequest } from '../src/solution-order.ts';
import { proposeFromOrigin } from '../src/solution-order-job.ts';
import { browser } from './fixtures/browser.mjs';
import { fakeLiveIndexOrder, makeFakeCoordinator, writeSolutionHome } from './fixtures/solution-order.ts';

const note = `document.querySelector('nerv-live-index-card [data-testid="li-order-commit-note"]')?.textContent ?? ''`;

/** The Order tab over a test service whose gate answers after the bus gave up; `casper` is the intent seat's vote. */
async function slowGate(casper, work) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-reorder-follow-web-'));
  const fake = makeFakeCoordinator();
  const home = writeSolutionHome(fake.root, fake.checkout);
  const hook = join(fake.checkout, '.git', 'hooks', 'pre-push');
  writeFileSync(hook, '#!/bin/sh\necho "pre-push: line 3: exec: node: not found" >&2\nexit 127\n');
  chmodSync(hook, 0o755);
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const store = new Store(':memory:', undefined, { home });
  Object.assign(store, {
    setLanguage: async (language) => ({ language }),
    liveIndexOrder: () => fakeLiveIndexOrder(fake.checkout),
    liveIndexGraph: () => ({ state: 'failed', reason: 'not in this test' }),
    proposeOrder: (input) => proposeFromOrigin({ checkout: fake.checkout, ...parseReorderRequest(input) }),
    // The gate records the action, but its reply comes after the bus gave up (runtime.act's ActionStillRunning).
    act: async (action) => {
      const sortieId = store.ledger.openSortie('owner', action.request.slice(0, 500), 'trusted');
      store.runAction(sortieId, {
        tool: action.tool,
        args: action.args,
        stage: action.stage ?? 'production',
        ...(casper ? { casper } : {}),
      });
      throw new ActionStillRunning(sortieId, 'nervous actions.act timed out after 5000 ms; outcome may be unknown.');
    },
  });
  const token = 'f'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  try {
    await browser(async (b) => {
      const { page, evaluate, until } = b;
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
      await until(`!!document.querySelector('nerv-live-index-card [data-testid="li-tab-order"]')`, 30000);
      await evaluate(`document.querySelector('nerv-live-index-card [data-testid="li-tab-order"]').click()`);
      await until(`document.querySelectorAll('bx-sortable-list li[data-item-id]').length === 3`, 30000);
      const handle = 'bx-sortable-list li[data-item-id="alpha:F-001"] .bx-sortable-list-handle';
      for (const k of [' ', 'ArrowDown', ' '])
        await evaluate(
          `document.querySelector('${handle}').dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, cancelable: true }))`,
        );
      await until(`document.querySelector('[data-testid="li-order-save"] button')?.disabled === false`, 10000);
      await evaluate(`document.querySelector('[data-testid="li-order-save"] button').click()`);
      await work({ ...b, store, origin, token });
    });
  } finally {
    await new Promise((done) => {
      server.close(() => done(undefined));
      server.closeAllConnections();
    });
    store.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(fake.root, { recursive: true, force: true });
  }
}

const bar = `document.querySelector('nerv-live-index-card bx-draft-bar')?.textContent.replace(/\\s+/g, ' ') ?? ''`;

test('a Casper veto on a slow bus ends the follow with the refusal, never "still deciding"', { timeout: 180000 }, () =>
  slowGate(
    { seat: 'casper', vote: 'reject', reason: 'Not what the owner asked.' },
    async ({ until, evaluate, errors }) => {
      await until(`(${bar}).includes('Not what the owner asked')`, 30000);
      const shown = await evaluate(bar);
      assert.match(shown, /The MAGI refused the new order/);
      assert.doesNotMatch(shown, /still deciding|timed out/);
      assert.deepEqual(errors, []);
    },
  ),
);

test('a Commit order slower than the bus follows its sortie to the plain failure', { timeout: 180000 }, () =>
  slowGate(undefined, async ({ page, evaluate, until, errors, store, origin, token }) => {
    await until(`(${note}).includes('still deciding')`, 30000);
    assert.doesNotMatch(await evaluate(note), /timed out/);

    const [card] = store.ledger.pendingApprovals();
    assert.ok(card, 'the reorder waits on its Orange card');
    const res = await fetch(`${origin}/api/approvals/${card.id}`, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approve' }),
    });
    assert.equal(res.status, 200);
    const failed = `document.querySelector('[data-testid="li-order-failed"]')?.textContent.replace(/\\s+/g, ' ').trim() ?? ''`;
    await until(`(${failed}).includes('Node.js')`, 30000);
    const shown = await evaluate(failed);
    assert.match(shown, /Approved, but sending the order failed\. .*Node\.js.*Update NERV/);
    assert.doesNotMatch(shown, /pre-push|not found|timed out/);
    if (process.env.B424_SHOT) {
      const { data } = await page('Page.captureScreenshot', { format: 'png' });
      writeFileSync(process.env.B424_SHOT, Buffer.from(data, 'base64'));
    }
    assert.deepEqual(errors, []);
  }),
);
