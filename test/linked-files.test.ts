/** B-647-T06: what a path printed in a terminal opens, a picture's bytes, and an HTML file as a page. All of it invented. */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FilePages } from '../src/file-page.ts';
import { filesApart, FilesRefused, type FileRoots } from '../src/files.ts';
import type { FileLinked } from '../src/files-view.ts';
import { linkTargets, MAX_PICTURE } from '../src/linked-files.ts';
import { renderMarkdown } from '../src/markdown.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { Terminals } from '../src/terminals.ts';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

function mac(t: TestContext) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'nerv-linked-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const put = (path: string, text: string | Buffer = 'invented') => {
    const at = join(root, path);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, text);
    return at;
  };
  put('home/code/relay/docs/plan.md');
  put('home/code/relay.worktrees/fix/docs/plan.md');
  put('home/code/previews/rules map/index.html', '<h1>Rules</h1>');
  put('home/.nerv/token');
  put('home/.ssh/config');
  put('home/code/relay/.env');
  put('home/code/relay/server.pem');
  put('outside/a.md');
  const roots: FileRoots = {
    home,
    projects: [
      { id: 'relay', label: 'relay', path: join(home, 'code/relay') },
      { id: 'relay/fix', label: 'relay · fix', path: join(home, 'code/relay.worktrees/fix') },
    ],
    denied: [join(home, '.nerv')],
  };
  const find = (...targets: (string | { target: string; line: number })[]) =>
    filesApart('find', roots, {
      place: 'home',
      path: '',
      targets: linkTargets(targets.map((x) => (typeof x === 'string' ? { target: x } : x))),
    }) as Promise<FileLinked>;
  return { root, home, put, roots, find };
}
/** A path as an address has it: on Windows with slashes, and one before the drive. */
const web = (path: string) => pathToFileURL(path).pathname;
const refused = (code: FilesRefused['code']) => (e: unknown) => e instanceof FilesRefused && e.code === code;

test('a printed path is found in the innermost project around it, else under home', async (t) => {
  const { home, find } = mac(t);
  assert.deepEqual(await find({ target: join(home, 'code/relay/docs/plan.md'), line: 12 }), {
    place: 'project:relay',
    path: 'docs/plan.md',
    kind: 'file',
    line: 12,
  });
  assert.deepEqual(await find('~/code/relay.worktrees/fix/docs/../docs/plan.md'), {
    place: 'project:relay/fix',
    path: 'docs/plan.md',
    kind: 'file',
  });
  const page = { place: 'home', path: 'code/previews/rules map/index.html', kind: 'file' };
  for (const host of ['', 'localhost', hostname()])
    assert.deepEqual(await find(`file://${host}${web(home)}/code/previews/rules%20map/index.html#two`), page, host);
  assert.deepEqual(await find(`${home}/code/previews/`), { place: 'home', path: 'code/previews', kind: 'folder' });
  assert.deepEqual(await find(join(home, 'code/relay')), { place: 'project:relay', path: '', kind: 'folder' });
});

test('a link in a file starts at that file, and leaves its folder by the same rules', async (t) => {
  const { roots } = mac(t);
  const from = { place: 'project:relay', path: 'docs/plan.md' };
  const find = (target: string) =>
    filesApart('find', roots, { place: 'home', path: '', targets: [{ target }], from }) as Promise<FileLinked>;
  assert.deepEqual(await find('../../previews/rules map/index.html'), {
    place: 'home',
    path: 'code/previews/rules map/index.html',
    kind: 'file',
  });
  assert.equal((await find('plan.md')).path, 'docs/plan.md');
  for (const target of ['../.env', '../../../.ssh/config', '../../../../outside/a.md'])
    await assert.rejects(find(target), refused('not-shown'), target);
});

test('of several readings the first that is there counts', async (t) => {
  const { home, find } = mac(t);
  const plan = join(home, 'code/relay/docs/plan.md');
  assert.equal((await find(`${plan}See`, plan, join(home, 'code'))).path, 'docs/plan.md');
  await assert.rejects(find(`${plan}See`, '/relay/docs/plan.md'), refused('gone'));
});

test('what the tree hides stays closed, whatever a program prints', async (t) => {
  const { root, home, find } = mac(t);
  symlinkSync(join(root, 'outside'), join(home, 'code/way-out'));
  for (const target of [
    join(home, '.nerv/token'),
    '~/.ssh/config',
    '~/.ssh/none',
    '~/code/relay/.env',
    '~/code/relay/server.pem',
    '~/code/relay/not-there.pem',
    '~/code/relay/../../.ssh/config',
    '~/../outside/a.md',
    '~/code/way-out/a.md',
    join(root, 'outside/a.md'),
    '/etc/hosts',
    `file://elsewhere.example${web(home)}/code/relay/docs/plan.md`,
    `file://${web(home)}/code/relay/docs%2Fplan.md`,
    `file://${web(home)}/%2e%2e/outside/a.md`,
    'code/relay/docs/plan.md',
    `${home}/code/relay/docs/plan.md\0`,
  ])
    await assert.rejects(find(target), refused('not-shown'), target);
  await assert.rejects(find('~/code/relay/docs/none.md'), refused('gone'));
  // Nor does a linked folder tell what is in the closed one it leads to.
  symlinkSync(join(home, '.ssh'), join(home, 'code/dot'));
  for (const target of ['~/code/dot/config', '~/code/dot/none', '~/code/dot/none/deeper'])
    await assert.rejects(find(target), refused('not-shown'), target);
  for (const bad of [
    undefined,
    [],
    [{}],
    [{ target: 7 }],
    [{ target: 'x'.repeat(5000) }],
    Array(25).fill({ target: '/a' }),
  ])
    assert.throws(() => linkTargets(bad), refused('not-shown'));
});

test('a second name of a file is not found where the file itself would not open', async (t) => {
  const { home, find } = mac(t);
  linkSync(join(home, '.ssh/config'), join(home, 'code/notes.txt'));
  await assert.rejects(find('~/code/notes.txt'), refused('not-shown'));
  // In a project package managers link files so.
  linkSync(join(home, 'code/relay/docs/plan.md'), join(home, 'code/relay/docs/same.md'));
  assert.equal((await find('~/code/relay/docs/same.md')).path, 'docs/same.md');
});

test('a picture comes by its bytes, not by its name, and by the same rules', async (t) => {
  const { put, roots } = mac(t);
  const picture = (path: string) => filesApart('picture', roots, { place: 'home', path });
  put('home/code/shot.png', PNG);
  put('home/code/page.png', '<script>alert(1)</script>');
  put('home/code/huge.png', Buffer.concat([PNG, Buffer.alloc(MAX_PICTURE)]));
  put('home/.ssh/shot.png', PNG);
  assert.deepEqual(await picture('code/shot.png'), {
    name: 'shot.png',
    type: 'image/png',
    data: PNG.toString('base64'),
  });
  assert.deepEqual(await picture('code/page.png'), { name: 'page.png', missing: 'binary', size: 25 });
  assert.deepEqual(await picture('code/huge.png'), {
    name: 'huge.png',
    missing: 'large',
    size: PNG.length + MAX_PICTURE,
  });
  await assert.rejects(picture('.ssh/shot.png'), refused('not-shown'));
});

test('a Markdown file made to be slow is drawn in no time', () => {
  const from = performance.now();
  for (const text of ['['.repeat(256_000), '[a]('.repeat(64_000), `|a|\n${' '.repeat(64_000)}x`]) renderMarkdown(text);
  assert.ok(performance.now() - from < 2000);
});

test('a link of Markdown whose words are another address says where it leads', () => {
  const drawn = (text: string) => renderMarkdown(text).replace(/<\/?(?:p|a|strong|em|code)(?: [^<>]*)?>/g, '');
  assert.equal(
    drawn('[https://bank.example/in](https://away.example/x)'),
    'https://bank.example/in (https://away.example)',
  );
  assert.equal(drawn('[**bank.example**](http://away.example:81/x)'), 'bank.example (http://away.example:81)');
  assert.equal(drawn('[bank.example](//away.example/x)'), 'bank.example (https://away.example)');
  assert.equal(drawn('[away.example](https://away.example.org)'), 'away.example (https://away.example.org)');
  assert.equal(
    drawn('[https://bank.example/](https://bank.example@away.example)'),
    'https://bank.example/ (https://away.example)',
  );
  assert.equal(
    drawn('[away.example, or bank.example](https://away.example)'),
    'away.example, or bank.example (https://away.example)',
  );
  assert.equal(
    drawn('[b\u0430nk.example](https://b\u0430nk.example)'),
    `b\u0430nk.example (${new URL('https://b\u0430nk.example').origin})`,
  );
  for (const plain of [
    '[away.example](https://away.example/x)',
    '[https://away.example/x?a=1&b=2](https://away.example/y)',
    '[Notes](https://away.example)',
    '[plan.md](docs/plan.md)',
  ])
    assert.equal(drawn(plain).includes('('), false, plain);
  for (const words of ['The plan, part 2 (B-647)', 'Don’t', '“The plan”', 'and/or', 'Perché no?', '計画', 'תוכנית'])
    assert.equal(drawn(`[${words}](https://away.example)`), words);
  assert.equal(drawn("[Don't](https://away.example)"), 'Don&#39;t', 'escaped, and no address');
  // Words made to look like an address.
  for (const words of [
    ...['bank\uFF0Eexample', 'bank\u2024example', 'ba\u200Bnk', 'bank\u3002example', 'bank\uA4F8example'],
    ...['bank\u0660example', 'bank:81', 'me@bank', '**bank**.example'],
  ])
    assert.ok(drawn(`[${words}](https://away.example)`).endsWith(' (https://away.example)'), words);
  assert.equal(drawn('[a\u202Eb](https://away.example)'), 'a\u2039U+202E\u203Ab (https://away.example)');
});

test('an address of a page opens once, and not for long', () => {
  let now = 0;
  const pages = new FilePages(() => now);
  const ask = (ticket: string) => {
    let said: [number, string] = [0, ''];
    const res = { writeHead: (status: number) => (said = [status, '']), end: (html: string) => (said[1] = html) };
    const url = new URL(`http://x/api/files/page?ticket=${ticket}`);
    assert.equal(pages.serve({ method: 'GET' } as never, res as never, url), true);
    return said;
  };
  const ticket = pages.keep('<p>one');
  assert.match(ticket, /^[0-9a-f]{64}$/);
  assert.deepEqual(
    [ask(ticket), ask(ticket), ask('')],
    [
      [200, '<p>one'],
      [404, ''],
      [404, ''],
    ],
  );
  const late = pages.keep('<p>late');
  now = 30_000;
  assert.deepEqual(ask(late), [404, '']);
  const first = pages.keep('<p>first');
  for (let i = 0; i < 16; i++) pages.keep('<p>more');
  assert.deepEqual(ask(first), [404, ''], 'no more than 16 wait');
});

test('over HTTP: only the owner’s own sign-in gets a page, and it comes with a policy that shuts it in', async (t) => {
  const m = mac(t);
  const key = 'sk-ant-api03-' + 'a1B2'.repeat(12);
  m.put('home/code/previews/key.html', `<p>${key}</p>`);
  const token = 't'.repeat(32);
  const store = new Store(':memory:', undefined, { home: m.home });
  const terminals = new Terminals({
    folders: () => [],
    record: { open: async () => '', close: async () => {} },
    startHost: () => ({ send: () => {}, stop: async () => {} }),
    guard: (command) => command,
  });
  const server = makeServer(store, token, { terminals, files: () => m.roots });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    store.close();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`;
  const call = async (path: string, bearer: string, value: unknown) => {
    const r = await fetch(base + path, {
      method: 'POST',
      body: JSON.stringify(value),
      headers: { ...(bearer && { authorization: `Bearer ${bearer}` }), 'content-type': 'application/json' },
    });
    return { status: r.status, body: (await r.json()) as Record<string, string> };
  };
  const code = (await call('session/codes', token, {})).body.code;
  const session = (await call('session/exchange', '', { code })).body.token!;
  const page = { place: 'home', path: 'code/previews/key.html' };
  const asks: [string, unknown][] = [
    ['files/page', page],
    ['files/find', { targets: [{ target: '~/code/previews/key.html' }] }],
    ['files/picture', page],
  ];
  for (const [path, value] of asks) {
    assert.equal((await call(path, '', value)).status, 401, path);
    assert.equal((await call(path, token, value)).status, 403, path);
    assert.equal((await call(path, session, value)).status, 200, path);
  }
  assert.equal((await call('files/page', session, { place: 'home', path: 'code/relay/docs/plan.md' })).status, 403);
  assert.equal((await call('files/page', session, { place: 'home', path: '.ssh/config' })).status, 403);

  const { ticket } = (await call('files/page', session, page)).body;
  const shown = await fetch(`${base}files/page?ticket=${ticket}`);
  assert.equal(shown.status, 200);
  assert.equal(await shown.text(), '<html><head></head><body><p>[redacted]</p></body></html>');
  const policy = shown.headers.get('content-security-policy')!.split('; ');
  for (const rule of ['sandbox', "default-src 'none'", "form-action 'none'", "frame-ancestors 'self'"])
    assert.ok(policy.includes(rule), rule);
  assert.ok(!/https?:|\*|allow-|connect-src|script-src/.test(policy.join()), 'nothing from outside, and no script');
  assert.equal(shown.headers.get('cache-control'), 'no-store');
  assert.equal(shown.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await fetch(`${base}files/page?ticket=${ticket}`)).status, 404);
});
