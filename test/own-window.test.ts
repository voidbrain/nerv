/**
 * F-174-T45: pure rules for opening a Coding page window in its own browser window: window ids, channel message
 * shapes, page state transitions, refused popups, unsaved text, and one-time same-origin admin-token handoff.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SavedWindow } from '../src/terminal-view.ts';
import { DATABASE_ID, FILES_IDS, GIT_ID } from '../src/terminal-windows.ts';
import { DEVICE_KEY } from '../web/src/device-pairing.ts';
import {
  AUTH_ASK_KIND,
  AUTH_TOKEN_KIND,
  COMPARE_WINDOW_ID,
  HANDOFF_TTL_MS,
  INITIAL_OWN_WINDOWS,
  OWN_WINDOW_FEATURES,
  TokenHandoff,
  acceptAuthToken,
  applyChannelToPage,
  clearNotice,
  isAuthAsk,
  isAuthToken,
  isOwnWindowId,
  isOwnWindowMessage,
  isSafeOrigin,
  markAway,
  markHere,
  openOwnWindow,
  ownWindowUrl,
  parseOwnWindowId,
  signOutCheck,
  windowHoldsText,
  windowPlaceState,
  type PopupWindow,
} from '../web/src/own-window.ts';
import { changeLayout, readLayout, withId, withStored } from '../web/src/own-window-layout.ts';
import { Session, type SessionDeps } from '../web/src/session.ts';

const WIN_A = '11111111-1111-4111-8111-111111111111';
const WIN_B = '22222222-2222-4222-8222-222222222222';
const ORIGIN = 'http://127.0.0.1:4317';

function fakePopup(): PopupWindow & {
  closed: boolean;
  focused: number;
  closeCalls: number;
  posted: { message: unknown; targetOrigin: string }[];
} {
  const popup = {
    closed: false,
    focused: 0,
    closeCalls: 0,
    posted: [] as { message: unknown; targetOrigin: string }[],
    focus() {
      popup.focused++;
    },
    close() {
      popup.closeCalls++;
      popup.closed = true;
    },
    postMessage(message: unknown, targetOrigin: string) {
      popup.posted.push({ message, targetOrigin });
    },
  };
  return popup;
}

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

function sessionDeps(
  tab = memoryStorage(),
  app = memoryStorage(),
  over: Partial<SessionDeps> = {},
): { deps: SessionDeps; tab: ReturnType<typeof memoryStorage>; app: ReturnType<typeof memoryStorage> } {
  return {
    tab,
    app,
    deps: {
      fetch: async () => new Response('{}', { status: 500 }),
      appStorage: () => app,
      tabStorage: () => tab,
      installed: false,
      userAgent: 'Mozilla/5.0 (Macintosh)',
      ...over,
    },
  };
}

test('window ids and urls allow only a window UUID or compare, never a token or path', () => {
  assert.equal(isOwnWindowId(WIN_A), true);
  assert.equal(isOwnWindowId(COMPARE_WINDOW_ID), true);
  assert.equal(parseOwnWindowId(WIN_A), WIN_A);
  assert.equal(parseOwnWindowId(COMPARE_WINDOW_ID), COMPARE_WINDOW_ID);
  assert.equal(ownWindowUrl(WIN_A), `/coding?window=${WIN_A}`);
  assert.equal(ownWindowUrl(COMPARE_WINDOW_ID), '/coding?window=compare');

  const bad: unknown[] = [
    '',
    null,
    undefined,
    42,
    'ABCDEF01-1111-4111-8111-111111111111',
    `${WIN_A}&token=secret`,
    '../etc/passwd',
    '/Users/owner/.nerv/token',
    'http://127.0.0.1:4317',
    'a'.repeat(64),
  ];
  for (const value of bad) {
    assert.equal(isOwnWindowId(value), false, String(value));
    assert.equal(parseOwnWindowId(value), null, String(value));
  }
  assert.throws(() => ownWindowUrl('not-a-window'));
});

test('BroadcastChannel message validation accepts only small id-only shapes', () => {
  const valid: unknown[] = [
    { kind: 'who' },
    { kind: 'signed-out' },
    { kind: 'showing', id: WIN_A },
    { kind: 'gone', id: WIN_A },
    { kind: 'show', id: COMPARE_WINDOW_ID },
    { kind: 'bring-back', id: WIN_A },
    { kind: 'stay', id: WIN_A },
    { kind: 'closed', id: WIN_B },
  ];
  for (const msg of valid) assert.equal(isOwnWindowMessage(msg), true, JSON.stringify(msg));

  const invalid: unknown[] = [
    null,
    undefined,
    'showing',
    [],
    {},
    { kind: 'unknown' },
    { kind: 'who', id: WIN_A },
    { kind: 'signed-out', token: 'k'.repeat(32) },
    { kind: 'showing' },
    { kind: 'stay' },
    { kind: 'stay', id: WIN_A, text: 'unsaved' },
    { kind: 'showing', id: 'not-a-uuid' },
    { kind: 'showing', id: WIN_A, text: 'terminal output' },
    { kind: 'showing', id: WIN_A, token: 'k'.repeat(32) },
    { kind: 'showing', id: WIN_A, path: '/home/secret' },
    { kind: 'bring-back', id: '' },
    { kind: 'gone', id: 123 },
  ];
  for (const msg of invalid) assert.equal(isOwnWindowMessage(msg), false, JSON.stringify(msg));
});

test('window state in the page: normal pop-out, blocked popup, unsaved text and channel updates', () => {
  assert.equal(windowPlaceState(INITIAL_OWN_WINDOWS, WIN_A), 'here');

  const calls: { url: string; target: string; features: string }[] = [];
  const unsaved = openOwnWindow(INITIAL_OWN_WINDOWS, WIN_A, {
    unsaved: true,
    open(url, target, features) {
      calls.push({ url, target, features });
      return fakePopup();
    },
  });
  assert.equal(calls.length, 0, 'unsaved editor never calls window.open');
  assert.equal(unsaved.popup, null);
  assert.equal(windowPlaceState(unsaved.state, WIN_A), 'here');
  assert.deepEqual(unsaved.state.notice, { id: WIN_A, kind: 'unsaved' });

  const blocked = openOwnWindow(INITIAL_OWN_WINDOWS, WIN_A, {
    unsaved: false,
    open(url, target, features) {
      calls.push({ url, target, features });
      return null;
    },
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { url: `/coding?window=${WIN_A}`, target: '', features: OWN_WINDOW_FEATURES });
  assert.equal(blocked.popup, null);
  assert.equal(windowPlaceState(blocked.state, WIN_A), 'here');
  assert.deepEqual(blocked.state.notice, { id: WIN_A, kind: 'popup-blocked' });

  const openedPopup = fakePopup();
  const opened = openOwnWindow(blocked.state, WIN_A, {
    unsaved: false,
    open(url, target, features) {
      calls.push({ url, target, features });
      return openedPopup;
    },
  });
  assert.equal(opened.popup, openedPopup);
  assert.equal(windowPlaceState(opened.state, WIN_A), 'away');
  assert.equal(opened.state.notice, null);

  let state = applyChannelToPage(opened.state, { kind: 'showing', id: WIN_B });
  assert.equal(windowPlaceState(state, WIN_A), 'away');
  assert.equal(windowPlaceState(state, WIN_B), 'away');

  state = applyChannelToPage(state, { kind: 'gone', id: WIN_A });
  assert.equal(windowPlaceState(state, WIN_A), 'here');
  assert.equal(windowPlaceState(state, WIN_B), 'away');

  state = applyChannelToPage(state, { kind: 'closed', id: WIN_B });
  assert.equal(windowPlaceState(state, WIN_B), 'here');

  state = markAway(state, WIN_A);
  state = applyChannelToPage(state, { kind: 'stay', id: WIN_A });
  assert.equal(windowPlaceState(state, WIN_A), 'away');
  assert.deepEqual(state.notice, { id: WIN_A, kind: 'unsaved' });

  state = applyChannelToPage(state, { kind: 'who' });
  assert.equal(windowPlaceState(state, WIN_A), 'away');
  // A signed-out channel message is only a hint: it does not clear away state until this tab's own session ends.
  state = applyChannelToPage(state, { kind: 'signed-out' });
  assert.equal(windowPlaceState(state, WIN_A), 'away');
  assert.equal(state.away.size, 1);

  const cleared = clearNotice(markHere(blocked.state, WIN_B), WIN_A);
  assert.equal(cleared.notice, null);
});

test('TokenHandoff sends the memory token only to the exact window and own origin, once, until signed in', () => {
  let clock = 1000;
  const handoff = new TokenHandoff(ORIGIN, () => clock);
  const child = fakePopup();
  const intruder = fakePopup();
  const secret = 'm'.repeat(32);

  assert.equal(isSafeOrigin(ORIGIN), true);
  assert.equal(isSafeOrigin('https://nerv.example.org'), true);
  assert.equal(isSafeOrigin('null'), false);
  assert.equal(isSafeOrigin('*'), false);
  assert.equal(isSafeOrigin(''), false);

  handoff.offer(child, WIN_A);
  assert.equal(handoff.size(), 1);

  // Wrong origin, wrong source, wrong window id, extra fields: all refused, nothing posted.
  assert.equal(
    handoff.handleMessage(
      { origin: 'http://evil.example', source: child, data: { kind: AUTH_ASK_KIND, id: WIN_A } },
      () => secret,
    ),
    false,
  );
  assert.equal(
    handoff.handleMessage({ origin: 'null', source: child, data: { kind: AUTH_ASK_KIND, id: WIN_A } }, () => secret),
    false,
  );
  assert.equal(
    handoff.handleMessage({ origin: ORIGIN, source: intruder, data: { kind: AUTH_ASK_KIND, id: WIN_A } }, () => secret),
    false,
  );
  assert.equal(
    handoff.handleMessage({ origin: ORIGIN, source: child, data: { kind: AUTH_ASK_KIND, id: WIN_B } }, () => secret),
    false,
  );
  assert.equal(
    handoff.handleMessage(
      { origin: ORIGIN, source: child, data: { kind: AUTH_ASK_KIND, id: WIN_A, extra: true } },
      () => secret,
    ),
    false,
  );
  assert.equal(child.posted.length, 0);
  assert.equal(intruder.posted.length, 0);

  // Exact window, exact own origin, exact window id: delivered once.
  assert.equal(
    handoff.handleMessage({ origin: ORIGIN, source: child, data: { kind: AUTH_ASK_KIND, id: WIN_A } }, () => secret),
    true,
  );
  assert.equal(child.posted.length, 1);
  assert.deepEqual(child.posted[0], {
    message: { kind: AUTH_TOKEN_KIND, id: WIN_A, token: secret },
    targetOrigin: ORIGIN,
  });
  assert.equal(handoff.size(), 0);

  // Second ask from the same window is refused.
  assert.equal(
    handoff.handleMessage({ origin: ORIGIN, source: child, data: { kind: AUTH_ASK_KIND, id: WIN_A } }, () => secret),
    false,
  );
  assert.equal(child.posted.length, 1);

  // Revoked once the child has signed in (announced showing) or opener signed out.
  const child2 = fakePopup();
  handoff.offer(child2, WIN_B);
  handoff.revokeWindow(WIN_B);
  assert.equal(
    handoff.handleMessage({ origin: ORIGIN, source: child2, data: { kind: AUTH_ASK_KIND, id: WIN_B } }, () => secret),
    false,
  );
  assert.equal(child2.posted.length, 0);

  // Expired offer is refused.
  const child3 = fakePopup();
  handoff.offer(child3, WIN_A);
  clock += HANDOFF_TTL_MS + 1;
  assert.equal(
    handoff.handleMessage({ origin: ORIGIN, source: child3, data: { kind: AUTH_ASK_KIND, id: WIN_A } }, () => secret),
    false,
  );
  assert.equal(child3.posted.length, 0);

  // Closed popup or missing memory token is refused.
  const child4 = fakePopup();
  handoff.offer(child4, WIN_A);
  child4.closed = true;
  assert.equal(
    handoff.handleMessage({ origin: ORIGIN, source: child4, data: { kind: AUTH_ASK_KIND, id: WIN_A } }, () => secret),
    false,
  );
  assert.equal(child4.posted.length, 0);

  const child5 = fakePopup();
  handoff.offer(child5, WIN_A);
  assert.equal(
    handoff.handleMessage({ origin: ORIGIN, source: child5, data: { kind: AUTH_ASK_KIND, id: WIN_A } }, () => null),
    false,
  );
  assert.equal(child5.posted.length, 0);
  handoff.revokeAll();
  assert.equal(handoff.size(), 0);
});

test('acceptAuthToken and handshake validators accept only the opener at own origin while signed out', () => {
  const opener = fakePopup();
  const other = fakePopup();
  const token = 't'.repeat(32);

  assert.equal(isAuthAsk({ kind: AUTH_ASK_KIND, id: WIN_A }), true);
  assert.equal(isAuthAsk({ kind: AUTH_ASK_KIND, id: 'bad' }), false);
  assert.equal(isAuthToken({ kind: AUTH_TOKEN_KIND, id: WIN_A, token }), true);
  assert.equal(isAuthToken({ kind: AUTH_TOKEN_KIND, id: WIN_A, token: '' }), false);
  assert.equal(isAuthToken({ kind: AUTH_TOKEN_KIND, id: WIN_A, token, extra: 1 }), false);

  const expected = { ownOrigin: ORIGIN, opener, id: WIN_A, alreadySignedIn: false };
  const validEvent = { origin: ORIGIN, source: opener, data: { kind: AUTH_TOKEN_KIND, id: WIN_A, token } };

  assert.equal(acceptAuthToken(validEvent, expected), token);
  assert.equal(acceptAuthToken(validEvent, { ...expected, alreadySignedIn: true }), null);
  assert.equal(acceptAuthToken({ ...validEvent, origin: 'http://evil.example' }, expected), null);
  assert.equal(acceptAuthToken({ ...validEvent, origin: 'null' }, expected), null);
  assert.equal(acceptAuthToken({ ...validEvent, source: other }, expected), null);
  assert.equal(acceptAuthToken(validEvent, { ...expected, opener: null }), null);
  assert.equal(acceptAuthToken({ ...validEvent, data: { kind: AUTH_TOKEN_KIND, id: WIN_B, token } }, expected), null);
});

test('windowHoldsText covers file unsaved edits, Git commit message and Database SQL, never a terminal', () => {
  const fileId = '00000000-0000-4000-8000-000000000002';
  const empty = { fileUnsaved: false, commitMessage: '', sql: '' };

  assert.equal(windowHoldsText(fileId, { ...empty, fileUnsaved: true }), true);
  assert.equal(windowHoldsText(fileId, { fileUnsaved: false, commitMessage: 'Fix', sql: 'SELECT 1' }), false);

  assert.equal(windowHoldsText(GIT_ID, { ...empty, commitMessage: 'Fix layout' }), true);
  assert.equal(windowHoldsText(GIT_ID, { ...empty, commitMessage: '   \n\t ' }), false);
  assert.equal(windowHoldsText(GIT_ID, { fileUnsaved: true, commitMessage: '', sql: 'SELECT 1' }), false);

  assert.equal(windowHoldsText(DATABASE_ID, { ...empty, sql: 'SELECT 1' }), true);
  assert.equal(windowHoldsText(DATABASE_ID, { ...empty, sql: '  \n ' }), false);
  assert.equal(windowHoldsText(DATABASE_ID, { fileUnsaved: true, commitMessage: 'Fix', sql: '' }), false);

  assert.equal(windowHoldsText(WIN_A, { fileUnsaved: false, commitMessage: 'Fix', sql: 'SELECT 1' }), false);

  const opened: string[] = [];
  for (const [id, held] of [
    [fileId, { ...empty, fileUnsaved: true }],
    [GIT_ID, { ...empty, commitMessage: 'Draft' }],
    [DATABASE_ID, { ...empty, sql: 'SELECT 1' }],
  ] as const) {
    const refused = openOwnWindow(INITIAL_OWN_WINDOWS, id, {
      unsaved: windowHoldsText(id, held),
      open: (url) => {
        opened.push(url);
        return fakePopup();
      },
    });
    assert.equal(refused.popup, null);
    assert.deepEqual(refused.state.notice, { id, kind: 'unsaved' });
  }
  assert.equal(opened.length, 0);
});

test('Session distinguishes memory-only tokens and notifies sign-out once per active session', async () => {
  const { deps, tab, app } = sessionDeps(undefined, undefined, {
    fetch: async () =>
      new Response(JSON.stringify({ token: 's'.repeat(64) }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  });
  const session = new Session(deps);
  let signOuts = 0;
  const off = session.onSignOut(() => signOuts++);

  assert.equal(await session.exchange('c'.repeat(32)), null);
  assert.equal(session.memoryOnly(), false);
  assert.equal(tab.map.size, 1);

  session.end();
  assert.equal(session.token(), '');
  assert.equal(tab.map.size, 0);
  assert.equal(signOuts, 1);

  // Ending again while already signed out does not notify a second time.
  session.end();
  assert.equal(signOuts, 1);

  // Pasted admin token stays in memory only.
  assert.equal(await session.signIn('a'.repeat(32)), null);
  assert.equal(session.memoryOnly(), true);
  assert.equal(tab.map.size, 0);
  assert.equal(app.map.size, 0);

  // Local sign-out notifies once.
  session.end();
  assert.equal(session.memoryOnly(), false);
  assert.equal(signOuts, 2);

  // Adopted memory token stays in memory only.
  session.adoptMemoryToken('b'.repeat(32));
  assert.equal(session.token(), 'b'.repeat(32));
  assert.equal(session.memoryOnly(), true);
  assert.equal(tab.map.size, 0);
  assert.equal(app.map.size, 0);

  off();
  session.end();
  assert.equal(signOuts, 2);
});

test('signed-out hint checks own credential: other stays, same ends, offline stays, two hints ask once', async () => {
  // 1. Two sessions, one refused: the other tab stays signed in and its stored paired device stays.
  const deviceToken = 'd'.repeat(64);
  const askedOther: string[] = [];
  const otherDeps = sessionDeps(undefined, undefined, {
    installed: true,
    fetch: async (input, init) => {
      const url = String(input);
      if (url === '/api/device/pair') {
        return new Response(JSON.stringify({ token: deviceToken }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      askedOther.push(`${init?.method ?? 'GET'} ${url}`);
      const auth = (init?.headers as Record<string, string> | undefined)?.['Authorization'];
      return new Response(JSON.stringify({ updater: null }), { status: auth === `Bearer ${deviceToken}` ? 200 : 401 });
    },
  });
  const tabA = new Session(sessionDeps().deps);
  const tabB = new Session(otherDeps.deps);
  assert.equal(await tabA.signIn('a'.repeat(32)), null);
  assert.equal(await tabB.signIn('ABCD-2345'), null);
  assert.equal(otherDeps.app.map.get(DEVICE_KEY), deviceToken);

  const checkB = signOutCheck(tabB);
  let waitB: Promise<void> | undefined;
  tabA.onSignOut(() => {
    waitB = checkB();
  });
  tabA.end();
  await waitB;

  assert.equal(tabA.token(), '');
  assert.equal(tabB.token(), deviceToken);
  assert.equal(tabB.paired(), true);
  assert.equal(tabB.ended(), '');
  assert.equal(otherDeps.app.map.get(DEVICE_KEY), deviceToken);
  assert.equal(askedOther.length, 1);
  assert.equal(askedOther[0], 'GET /api/update/status');

  // 2. Same session refused on the server: both end, with no echo request back to the first tab.
  const sharedToken = 's'.repeat(64);
  const askedFirst: string[] = [];
  const askedSecond: string[] = [];
  const first = new Session(
    sessionDeps(undefined, undefined, {
      fetch: async (input, init) => {
        askedFirst.push(`${init?.method ?? 'GET'} ${String(input)}`);
        return new Response(JSON.stringify({ error: 'Authentication required.' }), { status: 401 });
      },
    }).deps,
  );
  const second = new Session(
    sessionDeps(undefined, undefined, {
      fetch: async (input, init) => {
        askedSecond.push(`${init?.method ?? 'GET'} ${String(input)}`);
        return new Response(JSON.stringify({ error: 'Authentication required.' }), { status: 401 });
      },
    }).deps,
  );
  assert.equal(await first.signIn(sharedToken), null);
  assert.equal(await second.signIn(sharedToken), null);

  const checkFirst = signOutCheck(first);
  const checkSecond = signOutCheck(second);
  let waitSecond: Promise<void> | undefined;
  let waitFirst: Promise<void> | undefined;
  first.onSignOut(() => {
    waitSecond = checkSecond();
  });
  second.onSignOut(() => {
    waitFirst = checkFirst();
  });
  first.end();
  await waitSecond;
  await waitFirst;

  assert.equal(first.token(), '');
  assert.equal(second.token(), '');
  assert.equal(second.ended(), 'session');
  assert.equal(askedSecond.length, 1);
  assert.equal(askedFirst.length, 0);

  // 3. Offline answer ends nothing and keeps the stored device credential.
  const offlineToken = 'o'.repeat(64);
  let pairedOffline = false;
  const offlineDeps = sessionDeps(undefined, undefined, {
    installed: true,
    fetch: async (input) => {
      if (String(input) === '/api/device/pair' && !pairedOffline) {
        pairedOffline = true;
        return new Response(JSON.stringify({ token: offlineToken }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new TypeError('fetch failed');
    },
  });
  const offlineTab = new Session(offlineDeps.deps);
  assert.equal(await offlineTab.signIn('WXYZ-6789'), null);
  await signOutCheck(offlineTab)();

  assert.equal(offlineTab.token(), offlineToken);
  assert.equal(offlineTab.paired(), true);
  assert.equal(offlineTab.ended(), '');
  assert.equal(offlineDeps.app.map.get(DEVICE_KEY), offlineToken);

  // 4. Two hints at once make one question; a later hint after it settles asks once more.
  let asks = 0;
  let release!: () => void;
  const held = new Promise<void>((done) => {
    release = done;
  });
  const busyTab = new Session(
    sessionDeps(undefined, undefined, {
      fetch: async () => {
        asks++;
        if (asks === 1) await held;
        return new Response(JSON.stringify({ updater: null }), { status: 200 });
      },
    }).deps,
  );
  assert.equal(await busyTab.signIn('b'.repeat(32)), null);
  const checkBusy = signOutCheck(busyTab);
  const one = checkBusy();
  const two = checkBusy();
  assert.equal(asks, 1);
  release();
  await Promise.all([one, two]);
  assert.equal(asks, 1);

  await checkBusy();
  assert.equal(asks, 2);
});

const HALF = { x: 0, y: 0, width: 0.5, height: 1 };
const terminal = (id: string): SavedWindow => ({ id, folder: 'home', ...HALF });
/** The stored list of windows of one device; each request takes a moment, so two can cross. */
function layoutOf(windows: SavedWindow[]) {
  const base = {
    windows,
    async request(path: string, init?: RequestInit): Promise<unknown> {
      assert.equal(path, 'terminals/layout');
      await new Promise((done) => setTimeout(done, 5));
      if (init?.method === 'PUT') base.windows = (JSON.parse(init.body as string) as typeof base).windows;
      return { windows: base.windows };
    },
  };
  return base;
}

test('an own window changes its entry in the list as it is stored now, not in the one it read at its start', async () => {
  const base = layoutOf([terminal(WIN_A)]);
  await readLayout(base);
  base.windows = [terminal(WIN_A), terminal(WIN_B)];
  const next = '33333333-3333-4333-8333-333333333333';
  await changeLayout(base, (all) => withId(all, WIN_A, next));
  assert.deepEqual(base.windows, [terminal(next), terminal(WIN_B)]);
});

test('two windows that change the stored list at once both keep their change', async () => {
  const [files, more] = FILES_IDS as [string, string];
  const tree = (id: string, folder: string): SavedWindow => ({ id, folder, show: 'files', ...HALF });
  const base = layoutOf([tree(files, 'home')]);
  await Promise.all([
    changeLayout(base, (all) => all.map((w) => (w.id === files ? { ...w, folder: 'documents' } : w))),
    changeLayout(base, (all) => [...all, tree(more, 'home')]),
  ]);
  assert.deepEqual(base.windows, [tree(files, 'documents'), tree(more, 'home')]);
});

test('a hidden Coding page that NERV answers as busy keeps no other window from saving its layout', async () => {
  let windows: SavedWindow[] = [terminal(WIN_A)];
  let asked = 0;
  let show = () => {};
  const signals: unknown[] = [];
  const page = (busy: () => boolean, shown: () => Promise<void>) =>
    new Session(
      sessionDeps(undefined, undefined, {
        fetch: async (_url, init) => {
          signals.push(init?.signal);
          if (busy()) return new Response(JSON.stringify({ error: 'busy', waiting: true }), { status: 503 });
          if (init?.method === 'PUT') windows = (JSON.parse(init.body as string) as { windows: SavedWindow[] }).windows;
          return new Response(JSON.stringify({ windows }), { status: 200 });
        },
        pause: async () => {},
        shown,
      }).deps,
    );
  const coding = page(
    () => asked++ === 0,
    () => new Promise((done) => (show = done)),
  );
  const read = readLayout(coding);
  await new Promise((done) => setTimeout(done, 20));
  signals.length = 0;
  const own = page(
    () => false,
    async () => {},
  );
  const saved = changeLayout(own, (all) => [...all, terminal(WIN_B)]).then(() => 'saved');
  const late = new Promise((done) => setTimeout(done, 1000, 'waits for the hidden page'));
  const outcome = await Promise.race([saved, late]);
  show();
  await saved;
  assert.equal(outcome, 'saved');
  assert.ok(
    signals.length === 2 && signals.every((s) => s instanceof AbortSignal),
    'each call in the lock has a limit',
  );
  assert.deepEqual(await read, [terminal(WIN_A), terminal(WIN_B)]);
  // A change asks once: a busy NERV is said to the page, and the lock is free again.
  await assert.rejects(
    changeLayout(
      page(
        () => true,
        () => new Promise(() => {}),
      ),
      (all) => all,
    ),
    /busy/,
  );
});

test('a new id takes the old one its place, also when Coding gave the new terminal a window already', () => {
  const added = { ...terminal(WIN_B), x: 0.5 };
  assert.deepEqual(withId([{ ...terminal(WIN_A), conversation: 'old' }, added], WIN_A, WIN_B, 'new'), [
    { ...terminal(WIN_B), conversation: 'new' },
  ]);
  assert.deepEqual(withId([added], WIN_A, WIN_B), [added]);
});

test('Coding keeps what an own window stored of itself, and its own places and windows', () => {
  const id = FILES_IDS[0]!;
  const mine: SavedWindow[] = [
    { id, folder: 'home', path: 'old', show: 'files', ...HALF, state: 'minimized' },
    terminal(WIN_A),
    terminal(WIN_B),
  ];
  const stored: SavedWindow[] = [
    { id, folder: 'documents', show: 'files', x: 0.5, y: 0, width: 0.2, height: 1 },
    { ...terminal(WIN_A), folder: 'documents' },
  ];
  assert.deepEqual(withStored(mine, stored, [id, WIN_B]), [
    { id, folder: 'documents', show: 'files', ...HALF, state: 'minimized' },
    terminal(WIN_A),
    terminal(WIN_B),
  ]);
});

test('an own window says that its id is now another, that its entry changed, and that it left for Coding', () => {
  for (const message of [
    { kind: 'became', id: WIN_A, to: WIN_B },
    { kind: 'changed', id: WIN_A },
    { kind: 'left', id: WIN_A },
  ])
    assert.equal(isOwnWindowMessage(message), true, message.kind);
  for (const message of [
    { kind: 'became', id: WIN_A },
    { kind: 'became', id: WIN_A, to: 'x' },
    { kind: 'became', id: WIN_A, to: WIN_B, path: '/home' },
    { kind: 'changed', id: WIN_A, path: '/home' },
  ])
    assert.equal(isOwnWindowMessage(message), false, JSON.stringify(message));
  const away = markAway(INITIAL_OWN_WINDOWS, WIN_A);
  assert.deepEqual([...applyChannelToPage(away, { kind: 'became', id: WIN_A, to: WIN_B }).away], [WIN_B]);
  assert.deepEqual([...applyChannelToPage(away, { kind: 'left', id: WIN_A }).away], []);
  assert.deepEqual([...applyChannelToPage(away, { kind: 'changed', id: WIN_A }).away], [WIN_A]);
});
