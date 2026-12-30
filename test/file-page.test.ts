// B-647-T06: an HTML file goes out as a page without anything that makes a browser act on it: what is taken out, and
// what stays. It asks the base over HTTP, as the page does, and looks at what comes back; no browser is needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import { cleaned } from '../src/page-clean.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { Terminals } from '../src/terminals.ts';

const OUT = 'https://away.example';
const page = (body: string, head = '') => `<html><head>${head}</head><body>${body}</body></html>`;

/** What the file says, and what of it goes out. */
const CASES: [name: string, file: string, served: string][] = [
  [
    'its words, its look and a drawing stay',
    page('<h1 class="a">Rules</h1><svg viewBox="0 0 9 9"><use href="#x"></use></svg>', '<style>h1{color:red}</style>'),
    page('<h1 class="a">Rules</h1><svg viewBox="0 0 9 9"><use href="#x"></use></svg>', '<style>h1{color:red}</style>'),
  ],
  [
    'a picture that stands in the file stays',
    page('<img src="data:image/png;base64,AA==">'),
    page('<img src="data:image/png;base64,AA==">'),
  ],
  ['every link element', page('a<link rel="icon" href="x">', `<LINK rel=preconnect href="${OUT}">`), page('a')],
  ['a link element in a drawing', page('<svg><link href="x"></link></svg>'), page('<svg></svg>')],
  [
    'a meta that acts as a header, not one that names',
    page('', `<meta http-equiv="Refresh" content="1"><meta name="viewport" content="width=9">`),
    page('', '<meta name="viewport" content="width=9">'),
  ],
  [
    'frames, and what is written in them',
    page(`a<iframe srcdoc="<link rel=preconnect href='${OUT}'>">b</iframe>`),
    page('a'),
  ],
  ['embedded files', page(`<object data="${OUT}"><p>b</p></object><embed src="${OUT}">c`), page('c')],
  [
    'scripts, and rules for what to load ahead',
    page('a<script type="speculationrules">{}</script><script>1</script>'),
    page('a'),
  ],
  ['a base address', page('a', `<base href="${OUT}">`), page('a')],
  [
    'where a link leads',
    page(`<a href="${OUT}" ping="${OUT}" id="x">Go</a><a href="#x">Up</a>`),
    page('<a id="x">Go</a><a>Up</a>'),
  ],
  ['where an area leads', page(`<map><area href="${OUT}" alt="b"></map>`), page('<map><area alt="b"></map>')],
  [
    'where a link of a drawing leads, also when it is given later',
    page(`<svg><a xlink:href="${OUT}"><set attributeName="href" to="${OUT}"></set><text>b</text></a></svg>`),
    page('<svg><a><text>b</text></a></svg>'),
  ],
  ['an address of a formula', page(`<math><mi href="${OUT}">x</mi></math>`), page('<math><mi>x</mi></math>')],
  [
    'addresses of what is not in the file',
    page(`<img src="${OUT}" srcset="${OUT} 2x" alt="b"><video poster="${OUT}"></video>`),
    page('<img alt="b"><video></video>'),
  ],
  [
    'where a form goes',
    page(`<form action="${OUT}"><button formaction="${OUT}">b</button></form>`),
    page('<form><button>b</button></form>'),
  ],
  [
    'what waits in a template, and what is for a browser without scripts',
    page(
      `<div><template shadowrootmode="open"><link href="x">a</template></div><noscript><link href="x"><p>b</p></noscript>`,
    ),
    page('<div><template shadowrootmode="open">a</template></div><noscript><p>b</p></noscript>'),
  ],
];

async function base(t: { after: (f: () => unknown) => void }) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-file-page-')));
  mkdirSync(join(home, 'code'));
  const store = new Store(':memory:', undefined, { home });
  const terminals = new Terminals({
    folders: () => [],
    record: { open: async () => '', close: async () => {} },
    startHost: () => ({ send: () => {}, stop: async () => {} }),
    guard: (command) => command,
  });
  const token = 't'.repeat(32);
  const server = makeServer(store, token, { terminals, files: () => ({ home, projects: [], denied: [] }) });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    store.close();
    rmSync(home, { recursive: true, force: true });
  });
  const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`;
  const call = async (path: string, bearer: string, value: unknown) => {
    const headers = { ...(bearer && { authorization: `Bearer ${bearer}` }), 'content-type': 'application/json' };
    const answer = await fetch(api + path, { method: 'POST', body: JSON.stringify(value), headers });
    return (await answer.json()) as Record<string, string>;
  };
  const session = (await call('session/exchange', '', { code: (await call('session/codes', token, {})).code })).token!;
  let asText: unknown;
  const served = async (html: string) => {
    writeFileSync(join(home, 'code/a.html'), html);
    const said = await call('files/page', session, { place: 'home', path: 'code/a.html' });
    ({ asText } = said);
    return (await fetch(`${api}files/page?ticket=${said.ticket}`)).text();
  };
  return Object.assign(served, { asText: () => asText });
}

/** The link elements in a page as a browser without scripts reads it. */
function links(html: string): number {
  let found = 0;
  const waiting: Tree.ParentNode[] = [parse(html, { scriptingEnabled: false })];
  for (let node = waiting.pop(); node; node = waiting.pop())
    for (const child of node.childNodes) {
      if (child.nodeName === 'link') found++;
      if ('childNodes' in child) waiting.push(child);
      if ('content' in child) waiting.push(child.content);
    }
  return found;
}

test('an HTML page goes out without what makes a browser reach the network', async (t) => {
  const served = await base(t);
  for (const [name, file, expected] of CASES)
    await t.test(name, async () => assert.equal(await served(file), expected));
});

test('what one reading of a page hides and the next one finds does not go out either', async (t) => {
  const served = await base(t);
  const link = `<link rel=preconnect href=${OUT}>`;
  for (const file of [
    `<form><math><mtext></form><form><mglyph><style></math>${link}</style>`,
    `<math><mtext><table><mglyph><style><!--</style><img title="--&gt;${link.replaceAll('<', '&lt;').replaceAll('>', '&gt;')}">`,
    `<svg></p><style><a title="</style>${link}">`,
    `<plaintext>${link}`,
  ]) {
    const page = await served(file);
    assert.ok(page.length, file);
    assert.equal(links(page), 0, file);
  }
});

test('no comment goes out, wherever it stands', async (t) => {
  const served = await base(t);
  const hidden = `</style><link rel=preconnect href=${OUT}>`;
  const forms = ['svg style', 'svg title', 'svg textarea', 'svg xmp', 'svg noembed', 'math style'].map((x) => {
    const [around, name] = x.split(' ');
    return `<${around}><${name}><!--${hidden}-->a</${name}></${around}>`;
  });
  for (const file of [
    `<!--${hidden}--><p>a<!--b--></p><!--c-->`,
    '<template><!--b-->a</template><?xml b?>a<!b>',
    '<style><!-- h1{color:red} --></style>a',
    '<style>\n<!-- h1{color:red} --></style>a',
    '<xmp><!-- b --></xmp><noembed><!-- b --></noembed><noframes><!<!----</noframes>a',
    ...forms,
  ]) {
    const page = await served(file);
    assert.ok(page.includes('a'), file);
    assert.ok(!page.includes('<!--') && !page.includes('<link'), `${file}: ${page}`);
  }
  assert.match(await served('<style><!-- h1{color:red} --></style>'), /h1\{color:red\}/, 'the style itself stays');
});

test('only a style goes out with its text as it stands, and that has no mark of a tag in it', () => {
  const body = (html: string) => /<body>([^]*)<\/body>/.exec(cleaned(html) ?? '')?.[1];
  assert.equal(
    body('<p></p><style>a::before{content:"<b>"}</style>'),
    '<p></p><style>a::before{content:"\\3c b>"}</style>',
  );
  for (const name of ['xmp', 'noembed', 'noframes', 'plaintext'])
    assert.equal(body(`<p></p><${name}>a<b>`), '<p></p><pre>a&lt;b&gt;</pre>', name);
  assert.equal(body('<svg><xmp>a</xmp></svg>'), '<svg><g>a</g></svg>');
  assert.equal(body('<p></p><pre>\n\n\n\n\n\n\n\n\na</pre>'), `<p></p><pre>${'\n'.repeat(9)}a</pre>`);
});

test('a page that cannot go out as one goes out as its text, and the base says so', async (t) => {
  const served = await base(t);
  assert.equal(await served('<x<link>a'), '<!doctype html><pre>&lt;x&lt;link&gt;a</pre>');
  assert.equal(served.asText(), true);
  await served('<p>a');
  assert.equal(served.asText(), false);
});

test('a page made to be slow or deep is answered, without its links', async (t) => {
  const served = await base(t);
  for (const file of ['<div>'.repeat(50_000), '<b><p>'.repeat(40_000), '<a><table>'.repeat(25_000)]) {
    const from = performance.now();
    const page = await served(`${file}<link rel="preconnect" href="${OUT}">`);
    assert.ok(page.length);
    assert.equal(links(page.slice(-200)), 0);
    assert.ok(performance.now() - from < 20_000);
  }
});
