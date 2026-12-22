import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';

// F-181-T34 (with 🦺 Harness:F-145): a feature's approved mock (its record's `mock` field) beside the latest side-by-side
// screenshot its steps' evidence names, each dated, read from a configured checkout through the HTTP API. Neutral
// invented repository.
describe('F-181-T34 the join: a feature mock and its latest side-by-side screenshot through the HTTP API', () => {
  const roots: string[] = [];
  after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));
  const posix = process.platform === 'win32' ? 'codingRepos takes POSIX paths only' : false;

  it(
    'reads the mock, the latest screenshot, the owner acceptance; refuses what it may not read',
    { skip: posix },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-mock-'));
      roots.push(root);
      const repo = join(root, 'alpha');
      for (const d of ['docs/work/records', 'docs/work/tasks', 'docs/design/river'])
        mkdirSync(join(repo, d), { recursive: true });
      const png = (name: string, byte: number) =>
        writeFileSync(join(repo, 'docs/design/river', name), Buffer.from([byte]));
      png('mock-1440.png', 1);
      png('mock-390.png', 2);
      png('side-by-side-a.png', 3);
      png('side-by-side-b.png', 4);
      writeFileSync(join(repo, 'docs/design/river/mock.html'), '<html></html>');
      const mock = {
        picture: ['docs/design/river/mock-1440.png', 'docs/design/river/mock-390.png'],
        source: 'docs/design/river/mock.html',
        approved: '2026-12-11',
        by: 'owner',
      };
      const record = (id: string, extra: object = {}) =>
        writeFileSync(
          join(repo, `docs/work/records/${id}.json`),
          JSON.stringify({ version: 1, id, kind: 'feature', title: 'Invented', priority: 'P2', ...extra }),
        );
      const step = (id: string, fields: object) =>
        writeFileSync(
          join(repo, `docs/work/tasks/${id}.json`),
          JSON.stringify({
            version: 1,
            id,
            parent: id.slice(0, 5),
            capabilities: ['ui'],
            acceptance: ['Built'],
            ...fields,
          }),
        );
      record('F-001', { mock });
      record('F-002');
      step('F-001-T01', {
        status: 'implemented',
        acceptance: [
          'Built',
          'Implemented 2026-12-10: side-by-side docs/design/river/side-by-side-a.png beside docs/design/river/mock-1440.png',
        ],
      });
      step('F-001-T02', {
        status: 'implemented',
        prs: [
          {
            pr: 7,
            note: '2026-12-12 side-by-side docs/design/river/side-by-side-b.png beside docs/design/river/mock-390.png',
          },
        ],
      });
      // planned: its evidence does not count yet
      step('F-001-T03', {
        status: 'planned',
        acceptance: [
          '2026-12-13 side-by-side docs/design/river/side-by-side-a.png beside docs/design/river/mock-1440.png',
        ],
      });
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
        const res = await fetch(`${origin}/api/live-index/mock?${qs}`, {
          headers: { authorization: 'Bearer ' + token },
        });
        return { status: res.status, data: (await res.json()) as Record<string, unknown> };
      };
      try {
        const ok = await get('repo=alpha&record=F-001');
        assert.equal(ok.status, 200);
        assert.equal(ok.data.state, 'ready');
        assert.equal(ok.data.approved, '2026-12-11');
        assert.equal(ok.data.by, 'owner');
        assert.deepEqual(
          (ok.data.pictures as { path: string; src: string }[]).map((p) => [p.path, p.src]),
          [
            ['docs/design/river/mock-1440.png', 'data:image/png;base64,AQ=='],
            ['docs/design/river/mock-390.png', 'data:image/png;base64,Ag=='],
          ],
        );
        assert.deepEqual(
          ok.data.shot,
          {
            path: 'docs/design/river/side-by-side-b.png',
            src: 'data:image/png;base64,BA==',
            step: 'F-001-T02',
            day: '2026-12-12',
          },
          'the latest dated side-by-side screenshot of a done step',
        );
        assert.equal(ok.data.accepted, null);
        assert.equal(ok.data.matches, false, 'no owner acceptance yet: it does not match the mock yet');

        // B-521: the F-181 shape: a closed decision owner-check never compared the build, the final step is still open
        step('F-001-T04', {
          status: 'closed',
          title: 'Owner: keep the icon row?',
          category: 'owner-check',
          capabilities: ['evidence-review'],
        });
        step('F-001-T05', {
          status: 'planned',
          title: 'Owner: final acceptance against the approved mock (mock-1440.png)',
          category: 'owner-check',
          effort: { ownerKind: 'procedure' },
        });
        const decided = await get('repo=alpha&record=F-001');
        assert.equal(decided.data.accepted, null, 'a closed decision owner-check is not the final acceptance');
        assert.equal(decided.data.matches, false, 'it does not match the mock yet');

        step('F-001-T05', {
          status: 'closed',
          title: 'Owner: final acceptance against the approved mock (mock-1440.png)',
          category: 'owner-check',
          effort: { ownerKind: 'procedure' },
        });
        const accepted = await get('repo=alpha&record=F-001');
        assert.deepEqual(accepted.data.accepted, { step: 'F-001-T05' });
        assert.equal(accepted.data.matches, true, 'the owner accepted the build beside the mock');

        for (const f of ['F-001-T01', 'F-001-T02']) step(f, { status: 'implemented' });
        const none = await get('repo=alpha&record=F-001');
        assert.equal(none.data.shot, null);
        assert.equal(none.data.matches, false, 'no screenshot: it does not match the mock yet');

        assert.deepEqual((await get('repo=alpha&record=F-002')).data, { state: 'none' }, 'a record without a mock');
        assert.deepEqual((await get('repo=alpha&record=F-009')).data, { state: 'none' }, 'no such record');
        assert.equal((await get('repo=beta&record=F-001')).data.state, 'missing', 'an unconfigured repository');
        record('F-003', { mock: { ...mock, picture: '../outside.png' } });
        assert.equal((await get('repo=alpha&record=F-003')).data.state, 'missing', 'a picture outside docs/design');
        assert.equal((await get('repo=alpha&record=../F-001')).status, 400);
        assert.equal((await get('repo=alpha&record=F-001&file=x')).status, 400);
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
