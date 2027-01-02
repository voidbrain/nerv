import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
// @ts-expect-error the backlog checker is plain JavaScript without types
import { settings, taskCatalog } from '../tools/work-items.mjs';
import { designDocsIn, ownerCheckFor } from '../src/design-doc-check.ts';

// B-464: which changed files are design documents, and the owner-check task a job leaves for them.
describe('B-464 designDocsIn', () => {
  it('keeps design notes and decision documents, never images, the decision index or other docs', () => {
    assert.deepEqual(
      designDocsIn([
        'docs/design/B-300-T02.md',
        'docs/decisions/lane-approval.md',
        'docs/decisions/README.md',
        'docs/design/river-v2/mock.html',
        'docs/design/queues/built-1.png',
        'docs/STYLE-GUIDE.md',
        'src/a.ts',
      ]),
      ['docs/design/B-300-T02.md', 'docs/decisions/lane-approval.md'],
    );
  });
});

describe('B-464 ownerCheckFor', () => {
  const base = { stepId: 'B-900-T01', docs: ['docs/design/x.md'], branch: 'coding/b-900-t01-ab12cd34' };

  it('takes the next task number of the parent, waits on the step and names the document and the branch', () => {
    const made = ownerCheckFor({ ...base, tasks: [{ id: 'B-900-T01' }, { id: 'B-900-T03' }, { id: 'B-901-T09' }] });
    assert.ok(made);
    assert.equal(made.id, 'B-900-T04');
    assert.equal(made.file, 'docs/work/tasks/B-900-T04.json');
    const t = JSON.parse(made.content) as Record<string, unknown>;
    assert.equal(t.id, 'B-900-T04');
    assert.equal(t.parent, 'B-900');
    assert.equal(t.category, 'owner-check');
    assert.equal(t.status, 'planned');
    assert.deepEqual(t.dependsOn, ['B-900-T01']);
    assert.equal(t.ownerLink, 'docs/design/x.md');
    assert.match(JSON.stringify(t.acceptance), /docs\/design\/x\.md/);
    assert.match(JSON.stringify(t.acceptance), /coding\/b-900-t01-ab12cd34/);
    assert.ok(made.content.endsWith('\n'));
  });

  it('B-485: the effort carries a reviewed date, the job end day, which the backlog check requires', () => {
    const made = ownerCheckFor({ ...base, tasks: [] });
    const t = JSON.parse(made!.content) as { effort: { reviewed?: string } };
    assert.match(t.effort.reviewed ?? '', /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(t.effort.reviewed, new Date().toISOString().slice(0, 10));
  });

  it("takes the areas of the job's own step, which the check of the rules asks of an open step", () => {
    const areas = (tasks: Parameters<typeof ownerCheckFor>[0]['tasks']) =>
      (JSON.parse(ownerCheckFor({ ...base, tasks })!.content) as { areas?: string[] }).areas;
    assert.deepEqual(
      areas([
        { id: 'B-900-T01', areas: ['workshop'] },
        { id: 'B-900-T02', areas: ['other'] },
      ]),
      ['workshop'],
    );
    assert.equal(areas([{ id: 'B-900-T01' }]), undefined, 'a project without areas gets none');
  });

  it('adds nothing when an owner-check already holds the document', () => {
    assert.equal(
      ownerCheckFor({ ...base, tasks: [{ id: 'B-900-T02', category: 'owner-check', ownerLink: 'docs/design/x.md' }] }),
      null,
    );
  });

  it('B-485: a link naming a heading of the document covers it; a link to another document covers nothing', () => {
    assert.equal(
      ownerCheckFor({
        ...base,
        tasks: [{ id: 'B-900-T02', category: 'owner-check', ownerLink: 'docs/design/x.md#your-answer' }],
      }),
      null,
    );
    const other = ownerCheckFor({
      ...base,
      tasks: [{ id: 'B-900-T02', category: 'owner-check', ownerLink: 'docs/design/xy.md#your-answer' }],
    });
    assert.equal(other?.id, 'B-900-T03');
  });

  it('adds nothing for no document, and takes a feature step id as well', () => {
    assert.equal(ownerCheckFor({ ...base, docs: [], tasks: [] }), null);
    assert.equal(ownerCheckFor({ ...base, stepId: 'F-001-T02', tasks: [{ id: 'F-001-T02' }] })?.id, 'F-001-T03');
  });

  it('names every document when the job wrote several', () => {
    const made = ownerCheckFor({ ...base, docs: ['docs/design/x.md', 'docs/decisions/y.md'], tasks: [] });
    const t = JSON.parse(made!.content) as { acceptance: string[]; ownerLink: string };
    assert.match(t.acceptance.join(' '), /docs\/decisions\/y\.md/);
    assert.equal(t.ownerLink, 'docs/design/x.md');
  });
});

// B-485: the generator and the backlog checker meet here; run the generated step through the real checker, so a
// rule the checker adds later (an effort key, a date format) breaks this test instead of the owner-check at run time.
describe('B-485 ownerCheckFor against the backlog checker', () => {
  it('the generated owner-check step passes the real task catalog, effort included', () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-b485-'));
    try {
      cpSync('.harness.json', join(root, '.harness.json'));
      cpSync('docs', join(root, 'docs'), { recursive: true });
      const made = ownerCheckFor({
        stepId: 'B-485-T01',
        docs: ['docs/STYLE-GUIDE.md'],
        branch: 'coding/b-485-t01-ab12cd34',
        tasks: [{ id: 'B-485-T01' }],
      });
      assert.ok(made);
      writeFileSync(join(root, made.file), made.content);
      const { tasks } = taskCatalog(root, settings(root)) as { tasks: { id: string }[] };
      assert.ok(tasks.some((t) => t.id === made.id));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
