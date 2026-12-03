import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';

// Neutral invented repository: one record with a heading, a list, raw HTML and a script that must stay text.
describe('F-164 the join: task panel Markdown through the HTTP API from a configured checkout', () => {
  const roots: string[] = [];
  after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

  // config.json codingRepos takes POSIX absolute paths only: coding checkouts live on the Mac, not on Windows.
  const posix = process.platform === 'win32' ? 'codingRepos takes POSIX paths only' : false;
  it(
    'renders a record sanitised, refuses paths outside docs/ and unconfigured repositories',
    { skip: posix },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-wdoc-'));
      roots.push(root);
      const repo = join(root, 'alpha');
      mkdirSync(join(repo, 'docs/work/records'), { recursive: true });
      writeFileSync(
        join(repo, 'docs/work/records/F-001.md'),
        '# Sample record\n\n- first point\n\n<script>alert(1)</script> [link](https://example.com/x)\n',
      );
      writeFileSync(join(root, 'secret.md'), '# outside\n');
      symlinkSync(join(root, 'secret.md'), join(repo, 'docs/escape.md'));
      const home = join(root, 'home');
      mkdirSync(home);
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({ codingRepos: [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }] }),
      );
      const store = new Store(':memory:', undefined, { home });
      const token = 'd'.repeat(32);
      const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
      const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
      const get = async (qs: string) => {
        const res = await fetch(`${origin}/api/live-index/doc?${qs}`, {
          headers: { authorization: 'Bearer ' + token },
        });
        return { status: res.status, data: (await res.json()) as { state?: string; html?: string; reason?: string } };
      };
      try {
        const ok = await get('repo=alpha&file=docs/work/records/F-001.md');
        assert.equal(ok.status, 200);
        assert.equal(ok.data.state, 'ready');
        assert.match(ok.data.html!, /<h1>Sample record<\/h1>/);
        assert.match(ok.data.html!, /<li>first point<\/li>/);
        assert.doesNotMatch(ok.data.html!, /<script/i);
        assert.match(ok.data.html!, /&lt;script&gt;/);
        assert.equal((await get('repo=alpha&file=docs/../../secret.md')).status, 400);
        assert.equal((await get('repo=alpha&file=src/x.ts')).status, 400);
        assert.equal((await get('repo=alpha&file=docs/escape.md')).data.state, 'missing');
        assert.equal((await get('repo=beta&file=docs/work/records/F-001.md')).data.state, 'missing');
        assert.equal((await get('repo=alpha&file=docs/x.md&extra=1')).status, 400);
      } finally {
        await new Promise<void>((done) => {
          server.close(() => done());
          server.closeAllConnections();
        });
        store.close();
      }
    },
  );
});

describe('F-164 task panel document paths', async () => {
  const { recordDocOf, resolveDocLink } = await import('../web/src/work-graph-layout.ts');
  it('a step opens its record; a relative docs link stays inside, anything else opens outside', () => {
    assert.deepEqual(recordDocOf({ id: 'alpha:F-001-T02', repo: 'alpha', parent: 'alpha:F-001' }), {
      repo: 'alpha',
      file: 'docs/work/records/F-001.md',
    });
    assert.deepEqual(recordDocOf({ id: 'beta:B-010', repo: 'beta', parent: null }), {
      repo: 'beta',
      file: 'docs/work/records/B-010.md',
    });
    assert.equal(resolveDocLink('docs/work/records/F-001.md', '../../decisions/x.md#a'), 'docs/decisions/x.md');
    assert.equal(resolveDocLink('docs/work/records/F-001.md', '../../../README.md'), null);
    assert.equal(resolveDocLink('docs/work/records/F-001.md', 'https://example.com/a.md'), null);
    assert.equal(resolveDocLink('docs/work/records/F-001.md', 'notes.txt'), null);
  });
});
