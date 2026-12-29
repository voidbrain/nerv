// @ts-check
// F-130-T33: Home (/), the page NERV opens on, end to end in Chrome against the real service and the production build
// (run `npm run build` first), as the approved drawing docs/design/F-130: the state line, Needs you with its decisions,
// the chat with Misato, Coming up and Messages, updated by the live feed. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { card, hold, homeService, press, SAID, TOO_SMALL } from './fixtures/home.mjs';

const NO_FINDINGS = { violations: [], undecided: [] };
const inDays = (/** @type {number} */ days, hour = 9) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hour, 30, 0, 0);
  return d.toISOString();
};
const local = (/** @type {string} */ iso) => {
  const d = new Date(iso);
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const fill = (/** @type {string} */ selector, /** @type {string} */ value) =>
  `(() => { const i = document.querySelector('nerv-home ${selector}'); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`;
const ROWS = `[...document.querySelectorAll('nerv-home nerv-reminders [data-reminder-id]')].map((r) => r.querySelector('.bx-list-row-label').textContent + ' | ' + r.querySelector('.bx-list-row-detail').textContent)`;
const TITLES = `[...document.querySelectorAll('nerv-home nerv-reminders .bx-list-row-label')].map((e) => e.textContent)`;
const READY = `document.querySelector('nerv-home-needs [data-card] .reject button')?.disabled === false`;
const INBOX = `[...document.querySelectorAll('nerv-home nerv-inbox .bx-list-row-label')].map((e) => e.textContent)`;

test(
  'F-130-T33: Home shows the state, the reminders and the messages, and follows changes by itself',
  { timeout: 180000 },
  () =>
    homeService(async ({ store, origin, api, code }) => {
      const now = () => new Date().toISOString();
      const add = (/** @type {string} */ id, /** @type {string} */ message) =>
        store.db
          .prepare(
            "INSERT INTO deliveries(id,reminder_id,kind,message,created,read_at) VALUES(?,NULL,'coding_job',?,?,NULL)",
          )
          .run(id, message, now());
      for (let n = 1; n <= 5; n++) add('m' + n, 'Neutral message ' + n);
      for (const [title, days] of /** @type {const} */ ([
        ['Renew the library card', 5],
        ['Take the bins out', 1],
        ['Water the plants', 2],
        ['Call the bike shop', 9],
      ]))
        await api('reminders', { method: 'POST', body: JSON.stringify({ title, due: inDays(days) }) });
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
        await until(`${ROWS}.length === 3`, 30000);
        assert.equal(await evaluate(`document.title`), 'NERV · Home');
        assert.equal(await evaluate(`getComputedStyle(${card('.cols')}).display`), 'grid', 'the page styles applied');

        // The earliest three, by when they are due; Show all brings the rest.
        assert.deepEqual(await evaluate(TITLES), ['Take the bins out', 'Water the plants', 'Renew the library card']);
        assert.match((await evaluate(ROWS))[0], /\| Tomorrow, 09:30$/);
        await evaluate(press('nerv-reminders .all'));
        await until(`${ROWS}.length === 4`);

        // The newest three messages; Older goes back, Newer returns.
        await until(`${INBOX}.length === 3`);
        assert.deepEqual(await evaluate(INBOX), ['Neutral message 5', 'Neutral message 4', 'Neutral message 3']);
        assert.match(await evaluate(`${card('nerv-inbox')}.textContent`), /5 new/);
        await evaluate(press('nerv-inbox .older'));
        await until(`${INBOX}[0] === 'Neutral message 2'`);
        await evaluate(press('nerv-inbox .newer'));
        await until(`${INBOX}[0] === 'Neutral message 5'`);

        // The live feed brings a change with no reload and no Refresh, and leaves the rows already there in place.
        await until(`${card('.feed')}.textContent.includes('live')`, 15000);
        await evaluate(
          `document.querySelectorAll('nerv-home [data-reminder-id], nerv-home [data-inbox-id]').forEach((e) => { e.dataset.kept = '1'; })`,
        );
        add('m6', 'Neutral message 6');
        await api('reminders', { method: 'POST', body: JSON.stringify({ title: 'Buy stamps', due: inDays(3) }) });
        await until(`${INBOX}[0] === 'Neutral message 6'`, 20000);
        await until(`${TITLES}.includes('Buy stamps')`, 20000);
        assert.equal(await evaluate(`document.querySelectorAll('nerv-home [data-reminder-id][data-kept]').length`), 4);
        assert.equal(await evaluate(`document.querySelectorAll('nerv-home [data-inbox-id][data-kept]').length`), 2);

        // The state line leads to Health on the Dashboard; the header leads to the other pages.
        assert.match(await evaluate(`${card('.state')}.textContent`), /All well|Needs a look|Something is down/);
        assert.deepEqual(
          await evaluate(`[...document.querySelectorAll('nerv-home header nav a')].map((a) => a.getAttribute('href'))`),
          ['/', '/full', '/workshop', '/coding', '/print', '/apps', '/gauntlet', '/dashboard/'],
        );
        await evaluate(`${card('.state a')}.click()`);
        await until(
          `location.pathname + location.hash === '/full#health' && !!document.querySelector('nerv-dashboard')`,
        );
        assert.deepEqual(errors, [], 'no page errors');
      });
    }),
);

test(
  'F-130-T33: a reminder is added, edited and cancelled on Home, and a refused one says why',
  { timeout: 180000 },
  () =>
    homeService(async ({ store, origin, code }) => {
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
        await until(`!!${card('nerv-reminders .new button')}`, 30000);
        await evaluate(press('nerv-reminders .new'));
        await until(`document.activeElement?.matches('nerv-reminders .add input[type=text]')`);
        const alert = `${card('nerv-reminders [role=alert]')}?.textContent.trim() ?? ''`;
        const submit = `${card('nerv-reminders form')}.requestSubmit()`;

        // No title, no date, a past date: said, nothing saved.
        for (const [title, due] of [
          ['', local(inDays(2))],
          ['No date', ''],
          ['Past', '2020-01-01T09:30'],
        ]) {
          await evaluate(fill('nerv-reminders .add input[type=text]', title));
          await evaluate(fill('nerv-reminders .add input[type=datetime-local]', due));
          await evaluate(submit);
          await until(`${alert} === 'Could not save: check the title and future date.'`);
          assert.equal(store.list().length, 0);
        }
        const due = inDays(2);
        await evaluate(fill('nerv-reminders .add input[type=text]', '<b>Sketch</b> / Disegno'));
        await evaluate(fill('nerv-reminders .add input[type=datetime-local]', local(due)));
        await evaluate(submit);
        await until(`${TITLES}[0] === '<b>Sketch</b> / Disegno'`);
        assert.equal(await evaluate(alert), '');
        const [added] = store.list();
        assert.equal(added.due, due, 'the local time was saved as its instant');

        // Edit: prefilled; Keep as is gives the focus back; a server refusal is said; a save renames it.
        const edit = press(`[data-reminder-id="${added.id}"] .edit-btn`);
        await evaluate(edit);
        await until(`!!${card('.rem-edit')}`);
        assert.equal(await evaluate(`${card('.rem-edit input[type=text]')}.value`), added.title);
        assert.equal(await evaluate(`${card('.rem-edit input[type=datetime-local]')}.value`), local(due));
        await evaluate(press('.rem-edit .keep-btn'));
        const focused = `document.activeElement?.closest('.edit-btn')?.closest('[data-reminder-id]')?.dataset.reminderId === '${added.id}'`;
        await until(focused);
        await evaluate(edit);
        await until(`!!${card('.rem-edit')}`);
        await evaluate(fill('.rem-edit input[type=text]', 'Sketch, renamed'));
        await evaluate(
          `{ const original = window.fetch; window.fetch = (input, init) => init?.method === 'PATCH' ? Promise.resolve(new Response('{"error":"no"}', { status: 500 })) : original(input, init); window.restoreFetch = () => { window.fetch = original; }; }`,
        );
        await evaluate(`${card('.rem-edit')}.requestSubmit()`);
        await until(`${alert} === 'Could not update the reminder.'`);
        assert.equal(store.list()[0].title, added.title);
        await evaluate(`window.restoreFetch()`);
        await evaluate(`${card('.rem-edit')}.requestSubmit()`);
        await until(`${TITLES}[0] === 'Sketch, renamed'`);
        await until(focused);

        // A failed cancel is said and can be tried again.
        await evaluate(
          `{ const original = window.fetch; window.fetch = (input, init) => init?.method === 'DELETE' ? Promise.resolve(new Response('{"error":"no"}', { status: 503 })) : original(input, init); window.restoreFetch = () => { window.fetch = original; }; }`,
        );
        const cancel = press(`[data-reminder-id="${added.id}"] .cancel-btn`);
        await evaluate(cancel);
        await until(`${alert} === 'Could not cancel the reminder.'`);
        assert.equal(store.list()[0].cancelled, null);
        await evaluate(`window.restoreFetch()`);
        await evaluate(cancel);
        await until(`${TITLES}.length === 0`);
        assert.ok(store.list()[0].cancelled, 'the service holds the cancellation');
        assert.deepEqual(errors, [], 'no page errors');
      });
    }),
);

test('F-130-T33: Needs you shows what is asked in plain words and decides it', { timeout: 180000 }, () =>
  homeService(async ({ store, origin, code }) => {
    const facts = store.ledger.openSortie('owner', 'Neutral facts', 'trusted');
    for (const text of ['Ada likes tea', 'Ada reads maps'])
      store.runAction(facts, { tool: 'memory.remember', args: { text }, stage: 'prototype' });
    const errand = store.ledger.openSortie('misato', 'Neutral errand', 'trusted');
    store.runAction(errand, {
      tool: 'reminders.add',
      args: { title: 'Neutral reminder', due: '2099-01-01T08:00:00Z' },
      stage: 'prototype',
    });
    await browser(async ({ page, evaluate, until, errors }) => {
      await page('Emulation.setTimezoneOverride', { timezoneId: 'Europe/Rome' });
      await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
      await until(`document.querySelectorAll('nerv-home-needs [data-card]').length === 2`, 30000);
      const cards = await evaluate(
        `[...document.querySelectorAll('nerv-home-needs [data-card]')].map((c) => c.textContent.replace(/\\s+/g, ' '))`,
      );
      assert.match(cards[0], /Remember these facts.*Ada likes tea.*Ada reads maps/);
      assert.match(cards[1], /Add a reminder.*Title:\s*Neutral reminder.*When:\s*Thursday, 1 January 2099 at 09:00/);
      assert.match(cards[1], /The request: “Neutral errand”\. Nothing happens until you decide\. Expires in \d+ min\./);
      assert.doesNotMatch(cards.join(' '), /Sync Ratio/, 'the ratio stays on the Dashboard');
      // The message about a card names it, and follows the decision.
      await until(`${INBOX}[0] === 'Add a reminder: waits for your yes'`);
      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(axeRun('nerv-home')), NO_FINDINGS, 'axe with cards');
      // The focus goes to a card, never to its Approve, and to the empty list at the end: not to the top of the page.
      await evaluate(`${card('[data-card]:nth-of-type(2) .approve button')}.focus()`);
      await evaluate(press('[data-card]:nth-of-type(2) .approve'));
      await until(`document.querySelectorAll('nerv-home-needs [data-card]').length === 1`);
      await until(`document.activeElement?.matches('nerv-home-needs [data-card]')`);
      assert.deepEqual(
        store.list().map((/** @type {any} */ r) => r.title),
        ['Neutral reminder'],
        'the service ran it once',
      );
      await until(`${INBOX}.includes('Add a reminder: asked for your yes')`);
      await until(READY);
      await new Promise((done) => setTimeout(done, 1000)); // B-599: a card that has just moved takes no press
      await evaluate(`${card('[data-card] .reject button')}.focus()`);
      await evaluate(press('[data-card] .reject'));
      await until(`document.querySelectorAll('nerv-home-needs [data-card]').length === 0`);
      await until(`document.activeElement?.matches('nerv-home-needs .none')`);
      assert.equal((await store.approvals(20)).length, 0);
      assert.match(await evaluate(`${card('nerv-home-needs')}.textContent`), /Nothing waits for you/);
      assert.deepEqual(errors, [], 'no page errors');
    });
  }),
);

test('B-625: a card whose only field has no name shows it as text, not as a list', { timeout: 180000 }, () =>
  homeService(async ({ store, origin, code }) => {
    const ask = (/** @type {string} */ tool, /** @type {object} */ args) =>
      store.runAction(store.ledger.openSortie('owner', 'Neutral request', 'trusted'), {
        tool,
        args,
        stage: 'prototype',
      });
    ask('memory.remember', { text: 'Ada likes tea' });
    ask('reminders.add', { title: 'Neutral reminder', due: '2099-01-01T08:00:00Z' });
    await browser(async ({ page, evaluate, until, errors }) => {
      await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
      await until(`document.querySelectorAll('nerv-home-needs [data-card]').length === 2`, 30000);
      assert.deepEqual(
        await evaluate(
          `[...document.querySelectorAll('nerv-home-needs [data-card]')].map((c) => [c.querySelector('.detail').textContent, c.querySelectorAll('dl').length, c.querySelectorAll('dt').length])`,
        ),
        [
          ['Ada likes tea', 0, 0],
          ['Neutral reminder', 1, 2],
        ],
      );
      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(axeRun('nerv-home-needs')), NO_FINDINGS, 'axe with both cards');
      assert.deepEqual(errors, [], 'no page errors');
    });
  }),
);

test('F-130-T33: a second press never decides the card that moved up', { timeout: 180000 }, () =>
  homeService(async ({ store, origin, code }) => {
    const errand = store.ledger.openSortie('misato', 'Neutral errand', 'trusted');
    for (const title of ['One', 'Two', 'Three'])
      store.runAction(errand, {
        tool: 'reminders.add',
        args: { title, due: '2099-01-01T08:00:00Z' },
        stage: 'prototype',
      });
    await browser(async ({ page, evaluate, until, errors }) => {
      await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
      const count = `document.querySelectorAll('nerv-home-needs [data-card]').length`;
      await until(`${count} === 3 && ${READY}`, 30000);
      const top = `document.querySelector('nerv-home-needs [data-card] .approve button').click()`;
      // Three presses on the same spot, 300 and 450 ms after the first.
      await evaluate(
        `new Promise((done) => { ${top}; setTimeout(() => { ${top} }, 300); setTimeout(() => { ${top}; done() }, 450); })`,
      );
      await until(`${count} === 2 && ${READY}`, 10000);
      assert.equal(store.list().length, 1, 'one card approved, not the one that took its place');
      // After a moment the next card can be decided (B-599: SteadyCards).
      await new Promise((done) => setTimeout(done, 1000));
      // Whoever writes meanwhile keeps the place.
      await evaluate(`${top}; ${card('nerv-home-chat textarea, nerv-home-chat bx-composer input')}.focus()`);
      await until(`${count} === 1 && ${READY}`);
      await new Promise((done) => setTimeout(done, 300));
      assert.ok(await evaluate(`!!document.activeElement?.closest('bx-composer')`), 'the focus stays in the chat');
      assert.equal(store.list().length, 2);
      assert.deepEqual(errors, [], 'no page errors');
    });
  }),
);

test('F-130-T33: a key held down approves once and adds one reminder', { timeout: 180000 }, () =>
  homeService(async ({ store, origin, code }) => {
    store.runAction(store.ledger.openSortie('misato', 'Neutral errand', 'trusted'), {
      tool: 'reminders.add',
      args: { title: 'One', due: '2099-01-01T08:00:00Z' },
      stage: 'prototype',
    });
    await browser(async ({ page, evaluate, until, errors }) => {
      // What is sent is counted; a decision fails, and a new reminder takes its time.
      await page('Page.addScriptToEvaluateOnNewDocument', {
        source: `{ const send = window.fetch; window.__sent = { approvals: 0, reminders: 0 };
          window.fetch = async (...a) => {
            const what = a[1]?.method === 'POST' && /api\\/(approvals|reminders)/.exec(String(a[0]?.url ?? a[0]))?.[1];
            if (!what) return send(...a);
            window.__sent[what]++;
            if (what === 'approvals') return new Response('{"error":"Neutral failure"}', { status: 500 });
            await new Promise((go) => setTimeout(go, 500));
            return send(...a);
          }; }`,
      });
      await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
      await until(READY, 30000);
      let sent = 0;
      for (const key of /** @type {const} */ (['Enter', ' ']))
        for (const button of ['.approve button', '.reject button']) {
          await new Promise((done) => setTimeout(done, 1000)); // B-599: a card that has just moved takes no press
          await evaluate(`${card('[data-card] ' + button)}.focus()`);
          await hold(page, key, 2500);
          await until(`${READY} && ${card('nerv-home-needs')}.textContent.includes('Neutral failure')`);
          const what = `${button} with ${JSON.stringify(key)}`;
          assert.equal(await evaluate(`window.__sent.approvals`), ++sent, `${what} is sent once`);
          await until(`document.activeElement?.matches('nerv-home-needs [data-card]')`);
        }

      await evaluate(press('nerv-reminders .new'));
      await until(`document.activeElement?.matches('nerv-reminders .add input[type=text]')`);
      await evaluate(fill('nerv-reminders .add input[type=text]', 'Buy stamps'));
      await evaluate(fill('nerv-reminders .add input[type=datetime-local]', local(inDays(2))));
      await hold(page, 'Enter', 1500);
      await until(`${TITLES}.includes('Buy stamps')`);
      assert.equal(await evaluate(`window.__sent.reminders`), 1, 'one reminder');
      assert.deepEqual(errors, [], 'no page errors');
    });
  }),
);

test('F-130-T33: the time left moves, and a card that ran out says so', { timeout: 180000 }, () =>
  homeService(async ({ store, origin, code }) => {
    const errand = store.ledger.openSortie('misato', 'Neutral errand', 'trusted');
    store.runAction(errand, {
      tool: 'reminders.add',
      args: { title: 'Neutral', due: '2099-01-01T08:00:00Z' },
      stage: 'prototype',
    });
    await browser(async ({ page, evaluate, until, errors }) => {
      await page('Page.addScriptToEvaluateOnNewDocument', {
        source: `{ const Real = Date; window.__ahead = 0; window.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + window.__ahead); } static now() { return Real.now() + window.__ahead; } }; }`,
      });
      await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
      const text = `(${card('nerv-home-needs')}?.textContent ?? '')`;
      await until(`/Expires in 59 min/.test(${text}) && ${READY}`, 30000);
      await evaluate(`window.__ahead = 30 * 60_000`);
      await until(`/Expires in 29 min/.test(${text})`, 5000);
      // It runs out while the page still shows it: the press says so, and nothing ran.
      store.db.prepare('UPDATE approvals SET expires=?').run('2020-01-01T00:00:00.000Z');
      await evaluate(press('[data-card] .approve'));
      await until(`${text}.includes('This card had expired')`);
      assert.equal(store.list().length, 0);
      assert.deepEqual(errors, [], 'no page errors');
    });
  }),
);

test(
  'F-130-T33: a message is read once it is on screen, a long one once it is opened; push goes on and off',
  { timeout: 180000 },
  () =>
    homeService(async ({ store, origin, code }) => {
      const long = 'Neutral long message. '.repeat(30).trim();
      for (const [id, message] of [
        ['long', long],
        ['short', '<img src=x onerror="throw new Error(1)"> Neutral'],
      ])
        store.db
          .prepare(
            "INSERT INTO deliveries(id,reminder_id,kind,message,created,read_at) VALUES(?,NULL,'coding_job',?,?,NULL)",
          )
          .run(id, message, new Date().toISOString());
      const readAt = (/** @type {string} */ id) =>
        store.inbox().find((/** @type {any} */ d) => d.id === id)?.read_at ?? null;
      const settled = async (/** @type {() => unknown} */ done) => {
        for (let n = 0; n < 100 && !done(); n++) await new Promise((next) => setTimeout(next, 50));
        return !!done();
      };
      await browser(async ({ page, evaluate, until, errors }) => {
        // F-004-T05: the push service itself cannot be reached here, so the browser's side of it is invented.
        await page('Page.addScriptToEvaluateOnNewDocument', {
          source: `{ let sub = null; const endpoint = location.origin + '/invented-push/1';
          const made = { endpoint, unsubscribe: async () => { sub = null; return true; },
            toJSON: () => ({ endpoint, keys: { p256dh: 'BIiSg_bF84f_w5pY51_mock_p256dh_key_base64url', auth: 'mock_auth_secret_16' } }) };
          const pushManager = { getSubscription: async () => sub, subscribe: async () => (sub = made) };
          Object.defineProperty(navigator.serviceWorker, 'ready', { configurable: true, get: () => Promise.resolve({ pushManager }) });
          window.Notification = { permission: 'granted', requestPermission: async () => 'granted' };
          window.PushManager = function () {}; }`,
        });
        // B-149: on a phone the messages start below the fold.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
        await until(`${INBOX}.length === 2`, 30000);
        await new Promise((done) => setTimeout(done, 500));
        assert.equal(readAt('short'), null, 'off screen is not read');
        const short = card('[data-inbox-id=short]');
        const pause = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms));
        const tab = (/** @type {string} */ state) =>
          evaluate(
            `Object.defineProperty(document, 'visibilityState', { configurable: true, value: '${state}' }); document.dispatchEvent(new Event('visibilitychange'))`,
          );
        // B-597: a row that stands on screen only for a moment is not read, nor is one in a hidden tab.
        await evaluate(`${short}.scrollIntoView()`);
        await pause(300);
        await evaluate(`scrollTo(0, 0)`);
        await pause(1500);
        assert.equal(readAt('short'), null, 'on screen for a moment is not read');
        await tab('hidden');
        await evaluate(`${short}.scrollIntoView()`);
        await pause(1500);
        assert.equal(readAt('short'), null, 'in a hidden tab is not read');
        await tab('visible');
        assert.ok(await settled(() => readAt('short')), 'on screen for a second is read');
        assert.equal(readAt('long'), null, 'only its start was shown');
        assert.equal(await evaluate(`document.querySelector('nerv-inbox img') === null`), true, 'a message stays text');
        await evaluate(press('[data-inbox-id=long] bx-button'));
        await until(`${card('nerv-inbox .whole')}?.textContent.trim() === ${JSON.stringify(long)}`);
        assert.ok(await settled(() => readAt('long')), 'opened is read');

        const flip = `document.querySelector('nerv-home .push-toggle [role=switch]')`;
        await evaluate(`${flip}.click()`);
        assert.ok(
          await settled(() => store.listPushSubscriptions().length === 1),
          'the service holds the subscription',
        );
        await until(`${flip}.getAttribute('aria-checked') === 'true'`);
        await evaluate(`${flip}.click()`);
        assert.ok(await settled(() => store.listPushSubscriptions().length === 0), 'and lets it go');
        await until(`${flip}.getAttribute('aria-checked') === 'false'`);
        // F-130-T43: a permission that is not given is said here too, in the words of the Dashboard's Notifications.
        const said = `document.querySelector('nerv-home .push-toggle + [role=status]').textContent.trim()`;
        for (const [answer, words] of [
          ['default', 'Not allowed: notifications stay off.'],
          ['denied', 'Blocked on this device: allow notifications for NERV in its settings, then reload.'],
        ]) {
          await evaluate(
            `window.Notification = { permission: '${answer}', requestPermission: async () => '${answer}' }; ${flip}.click()`,
          );
          await until(`${said} === ${JSON.stringify(words)}`);
          await until(`${flip}.getAttribute('aria-checked') === 'false'`);
        }
        assert.deepEqual(errors, [], 'no page errors');
      });
    }),
);

test(
  'F-130-T33: the chat asks Misato, keeps its checklist ticked in every tab and starts afresh',
  { timeout: 180000 },
  () =>
    homeService(async ({ store, origin, code }) => {
      const { items } = store.lists.addItems('shopping', ['Milk']);
      const { toChecklistSurface } = await import('../src/lists.ts');
      store.chat = async (/** @type {string} */ message, /** @type {string} */ conversation) => {
        const sortieId = store.ledger.openSortie('misato', message, 'trusted');
        // Recorded as the service does, so that the chat knows Misato still sees it.
        store.ledger.note(sortieId, 'misato.request', { text: message, conversation });
        const view = store.lists.show('shopping');
        store.ledger.note(sortieId, 'misato.step', {
          step: {
            outcome: 'grant',
            tool: 'lists.show',
            args: {},
            result: { ...view, surface: toChecklistSurface(view) },
          },
        });
        store.ledger.reply(sortieId, 'Here is your list.');
        return { sortieId, reply: 'Here is your list.', steps: [], waiting: [] };
      };
      store.chatHistory = async (/** @type {string} */ conversation) =>
        store.ledger
          .conversation(conversation)
          .map(({ request, source }) => ({ request, ...(source ? { sortieId: source } : {}) }));
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
        await until(`!!${card('nerv-home-chat bx-composer input')}`, 30000);
        await evaluate(fill('nerv-home-chat bx-composer input', 'Show the list'));
        await evaluate(`${card('nerv-home-chat bx-composer form')}.requestSubmit()`);
        await until(`${SAID}.length === 2`);
        const lines = await evaluate(SAID);
        assert.match(lines[0], /^you: .*You\s?Show the list/);
        assert.match(lines[1], /^misato: .*Misato\s?Here is your list\./);
        const box = `${card('nerv-home-chat bx-checklist-card input[type=checkbox]')}`;
        await until(`!!${box}`, 15000);
        await evaluate(`${box}.click()`);
        for (let n = 0; n < 100 && !store.lists.show('shopping').items[0].done; n++)
          await new Promise((done) => setTimeout(done, 50));
        assert.equal(store.lists.show('shopping').items[0].done, true, 'the tick reached the service');
        // B-477, F-082: another tab's change reaches this one.
        await evaluate(
          `new BroadcastChannel('nerv-lists').postMessage({ listId: 'any', itemId: '${items[0].id}', done: false })`,
        );
        await until(`${box}.checked === false`);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('nerv-home')), NO_FINDINGS, 'axe with a checklist');
        await evaluate(press('nerv-home-chat .fresh'));
        await until(`${SAID}.length === 1 && ${SAID}[0].includes('New conversation')`);
        assert.deepEqual(errors, [], 'no page errors');
      });
    }),
);

test('F-130-T33: Home fits its screen and passes axe in each theme, mode and language', { timeout: 300000 }, () =>
  homeService(async ({ store, origin, api, code }) => {
    const errand = store.ledger.openSortie('owner', 'Neutral errand', 'trusted');
    store.runAction(errand, {
      tool: 'docs.save',
      args: { title: 'Neutral', body: 'n'.repeat(300) },
      stage: 'prototype',
    });
    await api('reminders', {
      method: 'POST',
      body: JSON.stringify({ title: 'Neutral-reminder-with-one-long-word-'.repeat(4), due: inDays(3) }),
    });
    await browser(async ({ page, evaluate, until, errors }) => {
      // A browser with no voice of its own, as on Linux: the chat says so in a line of its own.
      await page('Page.addScriptToEvaluateOnNewDocument', {
        source: `speechSynthesis.getVoices = () => [{ lang: 'xx', localService: false, name: 'Neutral far voice' }]`,
      });
      await page('Page.navigate', { url: origin + '/' });
      await until(`!!document.querySelector('nerv-home nerv-sign-in')`, 30000);
      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(axeRun()), NO_FINDINGS, 'axe signed out');
      for (const [width, height] of [
        [1440, 900],
        [390, 844],
        [320, 740],
      ]) {
        await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 700 });
        for (const [theme, mode, accent, lang] of [
          ['simple', 'dark', 'orange', 'en'],
          ['simple', 'light', 'blue', 'it'],
          ['simple', 'light', 'mono', 'en'],
          ['eva', 'dark', 'mono', 'it'],
          ['eva', 'light', 'orange', 'en'],
        ]) {
          const name = `${theme} ${mode} ${accent} ${lang} at ${width}`;
          await evaluate(
            `localStorage.setItem('nerv.workspace.theme', JSON.stringify({ theme: '${theme}', mode: '${mode}', accent: '${accent}' }))`,
          );
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
          await until(
            `document.querySelectorAll('nerv-home [data-reminder-id], nerv-home [data-card]').length === 2 && document.documentElement.dataset.accent === '${accent}'`,
            30000,
          );
          await evaluate(
            `(() => { const s = document.querySelector('nerv-language-control select'); s.value = '${lang}'; s.dispatchEvent(new Event('change')); })()`,
          );
          await until(`document.documentElement.lang === '${lang}'`);
          assert.equal(
            await evaluate(`document.documentElement.scrollWidth <= ${width}`),
            true,
            name + ': no sideways scroll',
          );
          if (width < 700)
            assert.deepEqual(
              await evaluate(
                `[...document.querySelectorAll('nerv-home :is(input, select, textarea)')].filter((e) => e.getClientRects().length && parseFloat(getComputedStyle(e).fontSize) < 16).map((e) => e.outerHTML)`,
              ),
              [],
              name + ': no field zooms on focus',
            );
          assert.deepEqual(await evaluate(TOO_SMALL), [], name + ': each card holds what is in it');
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun()), NO_FINDINGS, name + ': axe');
        }
      }
      assert.deepEqual(errors, [], 'no page errors');
    });
  }),
);
