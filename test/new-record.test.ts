// F-169-T07: when a Workshop search finds nothing, the query becomes a draft record in the project the owner picks:
// one PR to that project behind the Orange card, nothing written without it. Unit tests for the request check, the
// next free ID and the draft, and the join across HTTP, the gate and git with a fake solution. Neutral invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { draftRecord, nextRecordId, parseNewRecordRequest } from '../src/new-record.ts';
import { openNewRecordPr, proposeNewRecordFromOrigin } from '../src/solution-order-job.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import type { OwnerAction } from '../src/runtime-api.ts';
import { makeFakeSolution, remoteHasBranch, writeSolutionHome } from './fixtures/solution-order.ts';

describe('F-169-T07 the request', () => {
  it('takes a project and a one-line title, spaces collapsed', () => {
    assert.deepEqual(parseNewRecordRequest({ repo: 'alpha', title: '  Paint   the shed  ' }), {
      repo: 'alpha',
      title: 'Paint the shed',
    });
  });

  it('refuses anything else', () => {
    for (const bad of [
      null,
      [],
      { repo: 'alpha' },
      { title: 'Paint the shed' },
      { repo: '../alpha', title: 'Paint the shed' },
      { repo: 'alpha', title: 'x' },
      { repo: 'alpha', title: 'a'.repeat(121) },
      { repo: 'alpha', title: 'Paint | the shed' },
      { repo: 'alpha', title: 'Paint\u0000the shed' },
      { repo: 'alpha', title: 'Paint the shed', extra: 1 },
    ])
      assert.throws(() => parseNewRecordRequest(bad), Error, JSON.stringify(bad));
  });
});

describe('F-169-T07 the draft', () => {
  it('takes the next F number no record, step or archive heading has used', () => {
    assert.equal(nextRecordId([], []), 'F-001');
    assert.equal(
      nextRecordId(
        ['F-002.md', 'B-031.md', 'F-003-T04.json'],
        ['# Archive\n\n### F-007\n\n**Old**\n', 'F-009 in prose'],
      ),
      'F-008',
    );
  });

  it('writes a record with its first step, in the harness format, from the owner words', () => {
    const { record, step } = draftRecord('F-008', 'Paint the shed', '2026-12-05');
    assert.match(record, /^### F-008\n\n\*\*Paint the shed\*\*\n/);
    assert.match(record, /\| 🔴 \| 🔹 P3 \| Open \| 🟢 Small \|/);
    assert.match(record, /\*\*→ Human action required: No\*\*<br \/>Next: from tasks\./);
    assert.match(record, /\| \*\*Issue\*\* \| Owner 2026-12-05 in the NERV Workshop: "Paint the shed"/);
    assert.match(record, /\| PR \/ evidence \| — \|/);
    assert.ok(record.endsWith('---\n'));
    const t = JSON.parse(step);
    assert.deepEqual([t.id, t.parent, t.status, t.effort.agentHours], ['F-008-T01', 'F-008', 'planned', 1]);
    assert.ok(step.endsWith('}\n'));
    assert.equal(draftRecord('F-008', 'Paint the shed', '2026-12-05').json, undefined);
  });

  it('F-190-T01: writes a JSON-and-prose record for a project whose records are JSON', () => {
    const { record, json, step } = draftRecord('F-008', 'Paint the shed', '2026-12-05', undefined, undefined, true);
    assert.deepEqual(JSON.parse(json!), {
      version: 1,
      id: 'F-008',
      kind: 'feature',
      title: 'Paint the shed',
      priority: 'P3',
      opened: '2026-12-05',
      reviewed: '2026-12-05',
    });
    assert.ok(json!.endsWith('}\n'));
    assert.match(record, /^# F-008\n\n## Issue\n\nOwner 2026-12-05 in the NERV Workshop: "Paint the shed"/);
    assert.match(record, /\n## Reproduce\n\nNot yet written: drafted from the Workshop search\.\n/);
    assert.match(
      record,
      /\n## Notes\n\n2026-12-05: drafted from the NERV Workshop search; first step F-008-T01 plans it\.\n$/,
    );
    assert.doesNotMatch(record, /\||<details>|Human action/);
    assert.equal(JSON.parse(step).id, 'F-008-T01');
  });

  it("F-190-T01 review: a JSON record's prose is one line per value and refuses what check:work refuses", () => {
    // As the harness's tools/new.mjs (12.8.2): each value one line, no leading |, no status line, no <details>.
    // Every value here starts with NERV's own words, so a leading | cannot reach it; the other two can.
    const { record } = draftRecord('F-008', 'Paint\nthe shed', '2026-12-05', 'seen in\n  the log', undefined, true);
    assert.match(record, /\n## Issue\n\nOwner 2026-12-05 accepted a NERV Gap review proposal: "Paint the shed"\. /);
    assert.match(record, /Evidence: seen in the log\n/);
    for (const evidence of ['a <details> block', 'Human action required: Procedure']) {
      assert.throws(
        () => draftRecord('F-008', 'Paint the shed', '2026-12-05', evidence, undefined, true),
        /holds what a JSON record's prose refuses/,
        evidence,
      );
    }
    // inside code, <details> is text, as in the template
    assert.match(
      draftRecord('F-008', 'Paint the shed', '2026-12-05', 'the `<details>` tag', undefined, true).record,
      /`<details>`/,
    );
  });
});

describe('F-169-T07 the join: HTTP -> Orange gate -> one PR to the picked project', () => {
  const roots: string[] = [];
  after(() => {
    while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
  });

  it('proposes, waits for the card, then opens one PR with the draft record and its first step', async () => {
    const fake = makeFakeSolution();
    roots.push(fake.root);
    // alpha keeps record sources and an archive that already used F-004
    const git = (...args: string[]) => execFileSync('git', ['-C', fake.alpha.dir, ...args], { encoding: 'utf8' });
    mkdirSync(join(fake.alpha.dir, 'docs/work/records'), { recursive: true });
    mkdirSync(join(fake.alpha.dir, 'docs/archive'), { recursive: true });
    writeFileSync(join(fake.alpha.dir, '.harness.json'), JSON.stringify({ workItems: { enabled: true } }) + '\n');
    writeFileSync(join(fake.alpha.dir, 'docs/work/records/F-001.md'), '### F-001\n\n**Paint the fence**\n');
    writeFileSync(join(fake.alpha.dir, 'docs/archive/backlog-2026.md'), '### F-004\n\n**Old**\n');
    git('add', '.');
    git('commit', '-qm', 'records');
    git('push', '-q', 'origin', 'main');

    const home = writeSolutionHome(fake.root, fake.coordinator.dir);
    const store = new Store(':memory:', undefined, { home });
    store.codingPrOpener = () => 'https://github.com/example/alpha/pull/9';
    Object.assign(store, {
      proposeNewRecord: (input: unknown) =>
        proposeNewRecordFromOrigin({ checkout: fake.coordinator.dir, ...parseNewRecordRequest(input) }),
      act: (action: OwnerAction) => {
        const sortieId = store.ledger.openSortie('owner', action.request.slice(0, 500), 'trusted');
        return store.runAction(sortieId, { tool: action.tool, args: action.args, stage: action.stage ?? 'production' });
      },
    });
    const token = 'r'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(origin + path, {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, data: (await res.json()) as Record<string, unknown> };
    };
    try {
      const request = { repo: 'alpha', title: 'Paint the shed' };
      assert.deepEqual((await call('POST', '/api/live-index/records/propose', request)).data, {
        ok: true,
        id: 'F-005',
        title: 'docs(F-005): new record from the NERV Workshop: Paint the shed',
      });
      // a project the solution does not name, or one without record sources, is refused before any card
      assert.deepEqual((await call('POST', '/api/live-index/records/propose', { ...request, repo: 'gamma' })).data, {
        ok: false,
        message: 'unknown repository gamma',
      });
      assert.equal((await call('POST', '/api/live-index/records/propose', { repo: 'alpha' })).status, 400);

      // Orange: nothing is pushed before the owner approves.
      const act = await call('POST', '/api/actions', {
        request: 'docs(F-005): new record from the NERV Workshop: Paint the shed',
        tool: 'solution.new_record_pr',
        args: request,
        stage: 'production',
      });
      assert.deepEqual([act.data.outcome, act.data.pattern], ['approval', 'orange']);
      const heads = () =>
        execFileSync('git', ['ls-remote', '--heads', fake.alpha.remote], { encoding: 'utf8' }).trim().split('\n');
      assert.equal(heads().length, 1);

      const result = (await call('POST', `/api/approvals/${String(act.data.approvalId)}`, { decision: 'approve' })).data
        .result as { prUrl: string; branch: string; id: string };
      assert.equal(result.prUrl, 'https://github.com/example/alpha/pull/9');
      assert.equal(result.id, 'F-005');
      assert.equal(remoteHasBranch(fake.alpha.remote, result.branch), true);
      const show = (path: string) =>
        execFileSync('git', ['-C', fake.alpha.remote, 'show', `${result.branch}:${path}`], { encoding: 'utf8' });
      assert.match(show('docs/work/records/F-005.md'), /^### F-005\n\n\*\*Paint the shed\*\*/);
      assert.equal(JSON.parse(show('docs/work/tasks/F-005-T01.json')).parent, 'F-005');
      // Never the coordinator, never the working copy; the temporary worktree is gone.
      assert.equal(remoteHasBranch(fake.coordinator.remote, result.branch), false);
      assert.equal(git('status', '--porcelain').trim(), '');
      assert.equal(git('worktree', 'list').trim().split('\n').length, 1);
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      store.close();
    }
  });

  it('F-190-T01: opens the PR with a JSON-and-prose record when the project keeps its records as JSON', () => {
    const fake = makeFakeSolution();
    roots.push(fake.root);
    const git = (...args: string[]) => execFileSync('git', ['-C', fake.alpha.dir, ...args], { encoding: 'utf8' });
    mkdirSync(join(fake.alpha.dir, 'docs/work/records'), { recursive: true });
    writeFileSync(join(fake.alpha.dir, '.harness.json'), JSON.stringify({ workItems: { enabled: true } }) + '\n');
    writeFileSync(
      join(fake.alpha.dir, 'docs/work/records/F-001.json'),
      JSON.stringify({ version: 1, id: 'F-001', kind: 'feature', title: 'Paint the fence', priority: 'P3' }) + '\n',
    );
    writeFileSync(join(fake.alpha.dir, 'docs/work/records/F-001.md'), '# F-001\n\n## Issue\n\nThe fence.\n');
    git('add', '.');
    git('commit', '-qm', 'records');
    git('push', '-q', 'origin', 'main');
    const result = openNewRecordPr({
      checkout: fake.coordinator.dir,
      opener: () => 'https://github.com/example/alpha/pull/10',
      repo: 'alpha',
      title: 'Paint the shed',
    });
    assert.equal(result.id, 'F-002');
    const show = (path: string) =>
      execFileSync('git', ['-C', fake.alpha.remote, 'show', `${result.branch}:${path}`], { encoding: 'utf8' });
    assert.equal(JSON.parse(show('docs/work/records/F-002.json')).title, 'Paint the shed');
    assert.match(show('docs/work/records/F-002.md'), /^# F-002\n\n## Issue\n/);
    assert.equal(JSON.parse(show('docs/work/tasks/F-002-T01.json')).parent, 'F-002');
  });

  it('refuses a project that keeps no record sources', () => {
    const fake = makeFakeSolution();
    roots.push(fake.root);
    assert.deepEqual(proposeNewRecordFromOrigin({ checkout: fake.coordinator.dir, repo: 'alpha', title: 'Paint' }), {
      ok: false,
      message: 'alpha keeps no record sources (workItems in .harness.json)',
    });
  });
});
