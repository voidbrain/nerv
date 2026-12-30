// F-256-T14: the live rules map: each project's rules and what stands behind each, read at the commit of its main in the
// live index's clone. What cannot be read says why, and is never 0 or green. Neutral invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { ruleId } from '../tools/check-rules.mjs';
import { instructionId } from '../tools/procedures.mjs';
import { readRulesMap } from '../src/rules-map.ts';
import { notGreen, plainRule, type ProjectRules } from '../src/rules-view.ts';
import type { LiveIndexHealthView } from '../src/workshop-health.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { rulesClones } from './fixtures/rules-clones.ts';

const NOW = new Date('2026-12-29T12:00:00.000Z');
const READ = '2026-12-29T11:50:00.000Z';
const CHECKED = 'Every lamp has a **switch**.';
const JUDGED = 'A lamp suits its room.';
const FACT = 'The lamps are in the hall.';
const AREA = 'A cable is never longer than the hall.';
const id = ruleId;
const RUN = 'https://github.com/voidbrain/alpha/actions/runs/1';

const fixture = rulesClones();
after(() => fixture.close());

const files = (own: object, shared: object = { open: 0, rules: {} }) => ({
  'AGENTS.md': `# Notes\n\n- ${CHECKED}\n- ${JUDGED}\n- ${FACT}\n`,
  'docs/agents/areas/hall.md': `- ${AREA}\n`,
  'docs/rules-enforced.json': JSON.stringify(own),
  'tools/rules-enforced.json': JSON.stringify(shared),
  'package.json': '{}',
});
const answers = {
  open: 0,
  rules: {
    [id(JUDGED)]: { by: 'judgement', who: 'the independent reviewer' },
    [id(FACT)]: { by: 'text', why: 'says where they are' },
    [id(AREA)]: { by: 'check', check: 'test/cable.test.ts', proof: 'test/cable.test.ts' },
  },
};
const shared = { open: 0, rules: { [id(CHECKED)]: { by: 'check', check: 'check:lamps', proof: 'harness' } } };
const health = (repo: string, more: object = {}, state = 'fine'): LiveIndexHealthView => ({
  state: 'ready',
  projects: [
    {
      repo,
      harnessVersion: null,
      lastAudit: null,
      reviews: [],
      readAt: READ,
      activities: [{ kind: 'ci', last: '2026-12-29', next: null, state: state as 'fine', evidence: RUN }],
      ...more,
    },
  ],
});
const read = async (view: LiveIndexHealthView, known: string[] = []): Promise<ProjectRules[]> => {
  const map = await readRulesMap({ health: view, known, clones: fixture.clones });
  assert.equal(map.state, 'ready');
  return map.state === 'ready' ? map.projects : [];
};

describe('the rules map', () => {
  it('gives each rule what stands behind it, the shared answers and the own ones, and counts them', async () => {
    const commit = fixture.commit('alpha', files(answers, shared));
    const [p] = await read(health('alpha'));
    assert.ok(p && 'rules' in p);
    assert.equal(p.commit, commit);
    assert.equal(p.readAt, READ);
    assert.deepEqual(p.counts, { check: 2, judgement: 1, open: 0, text: 1, none: 0 });
    assert.deepEqual(
      p.rules.map((r) => [r.rule, r.file, r.by, r.behind]),
      [
        [CHECKED, 'AGENTS.md', 'check', 'check:lamps'],
        [JUDGED, 'AGENTS.md', 'judgement', 'the independent reviewer'],
        [FACT, 'AGENTS.md', 'text', 'says where they are'],
        [AREA, 'docs/agents/areas/hall.md', 'check', 'test/cable.test.ts'],
      ],
    );
    assert.deepEqual(p.ci, { state: 'fine', last: '2026-12-29', evidence: RUN });
    assert.equal(p.procedures, null, 'no answers for the procedures yet: not counted, never 0');
    assert.deepEqual(notGreen(p, NOW), []);
  });

  it('follows main: an open rule and one with no answer are not green', async () => {
    const { [id(FACT)]: _gone, ...rest } = answers.rules;
    fixture.commit(
      'alpha',
      files({ open: 1, rules: { ...rest, [id(JUDGED)]: { by: 'open', step: 'F-001-T01' } } }, shared),
    );
    const [p] = await read(health('alpha'));
    assert.ok(p && 'rules' in p);
    assert.deepEqual(p.counts, { check: 2, judgement: 0, open: 1, text: 0, none: 1 });
    assert.deepEqual(notGreen(p, NOW), ['open']);
  });

  it('counts the instructions that stand on the procedure pages, as the check does, and an open one is not green', async () => {
    const [WIPE, DIM, COUNT] = ['- Wipe each lamp on Monday.', '- Dim the hall at night.', '- Count the lamps first.'];
    const pages = { 'docs/agents/lamps.md': `# Lamps\n\n${WIPE}\n${DIM}\n`, 'docs/backlog/hall.md': `${COUNT}\n` };
    const project = (by: string) => ({
      ...files(
        { ...answers, procedures: { [instructionId(WIPE)]: { by, who: 'the owner', why: 'a check could see it' } } },
        {
          ...shared,
          procedures: {
            [instructionId(DIM)]: { by: 'check', check: 'check:hall' },
            '0badc0de': { by: 'open', why: 'stands on a page this project does not have' },
          },
        },
      ),
      ...pages,
    });
    fixture.commit('alpha', project('judgement'));
    const [p] = await read(health('alpha'));
    assert.ok(p && 'rules' in p);
    assert.deepEqual(p.procedures, { check: 1, judgement: 1, open: 0, text: 0, none: 1 });
    assert.deepEqual(notGreen(p, NOW), ['open'], 'an instruction nobody answered');
    pages['docs/backlog/hall.md'] = '';
    fixture.commit('alpha', project('judgement'));
    assert.deepEqual(notGreen((await read(health('alpha')))[0]!, NOW), []);
    fixture.commit('alpha', project('open'));
    assert.deepEqual(notGreen((await read(health('alpha')))[0]!, NOW), ['open']);
  });

  it('says why a project cannot be read, and never calls it green', async () => {
    fixture.commit('alpha', files(answers, shared));
    fixture.commit('broken', { ...files(answers, shared), 'docs/rules-enforced.json': '{' });
    const { 'tools/rules-enforced.json': _none, ...without } = files(answers);
    fixture.commit('bare', without);
    for (const [repo, why] of [
      ['ghost', /clone/],
      ['broken', /docs\/rules-enforced\.json/],
      ['bare', /tools\/rules-enforced\.json/],
    ] as const) {
      const [p] = await read(health(repo));
      assert.ok(p && 'unread' in p, repo);
      assert.match(p.unread, why);
      assert.deepEqual(notGreen(p, NOW), ['unread']);
    }
    const list = await read(health('alpha'), ['alpha', 'unlisted']);
    assert.deepEqual(
      list.map((p) => [p.repo, 'unread' in p]),
      [
        ['alpha', false],
        ['unlisted', true],
      ],
    );
  });

  it('is not green when the reading is old or has no time, or the CI of main is red or not known', async () => {
    fixture.commit('alpha', files(answers, shared));
    const problems = async (view: LiveIndexHealthView) => notGreen((await read(view))[0]!, NOW);
    assert.deepEqual(await problems(health('alpha', { readAt: '2026-12-29T09:00:00.000Z' })), ['old']);
    assert.deepEqual(await problems(health('alpha', { readAt: null })), ['old']);
    assert.deepEqual(await problems(health('alpha', {}, 'overdue')), ['ci-red']);
    assert.deepEqual(await problems(health('alpha', { activities: [] })), ['ci-unknown']);
  });

  it('says a rule in plain words', () => {
    assert.equal(
      plainRule('**Lamps**: see `npm test` and [the hall](docs/hall.md). <!-- project -->'),
      'Lamps: see npm test and the hall.',
    );
  });

  it('says what the live index says when it does not answer', async () => {
    const failed: LiveIndexHealthView = { state: 'failed', reason: 'no answer' };
    assert.deepEqual(await readRulesMap({ health: failed, known: ['alpha'], clones: fixture.clones }), failed);
  });

  it('is served to the dashboard, and to nobody without a sign-in', async () => {
    fixture.commit('alpha', files(answers, shared));
    let asked = 0;
    const store = Object.assign(new Store(':memory:'), { liveIndexHealth: async () => (asked++, health('alpha')) });
    const token = 'r'.repeat(32);
    const api = makeServer(store, token, { indexClones: fixture.clones });
    await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
    const url = `http://127.0.0.1:${(api.address() as AddressInfo).port}/api/live-index/rules`;
    try {
      assert.equal((await fetch(url)).status, 401);
      const headers = { authorization: 'Bearer ' + token };
      const res = await fetch(url, { headers });
      assert.equal(res.status, 200);
      const map = (await res.json()) as { projects: { repo: string; counts: { check: number } }[] };
      assert.deepEqual(
        map.projects.map((p) => [p.repo, p.counts.check]),
        [['alpha', 2]],
      );
      assert.equal((await fetch(url + '?x=1', { headers })).status, 400);
      // The page reads the health first: the map then uses that answer and asks the index nothing more.
      await fetch(url.replace('rules', 'health'), { headers });
      asked = 0;
      await fetch(url, { headers });
      assert.equal(asked, 0);
    } finally {
      await new Promise<void>((done) => {
        api.close(() => done());
        api.closeAllConnections();
      });
      store.close();
    }
  });
});

// The first call after NERV's update of 30 December 2026 was cut: a git call for each page of twelve projects took 26 s,
// and the server closes a request after 15.
it('F-256-T18: a project with many pages is read with as few git calls as one with a single page', async () => {
  const bin = mkdtempSync(join(tmpdir(), 'nerv-rules-git-'));
  const calls = join(bin, 'calls');
  const real = execFileSync('/usr/bin/which', ['git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'git'), `#!/bin/sh\necho x >> '${calls}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const pages = Object.fromEntries(
    Array.from({ length: 30 }, (_, i) => [`docs/agents/page-${i}.md`, `# Page ${i}\n\n- Invented – ünïcode ${i}.\n`]),
  );
  fixture.commit('one-page', files(answers, shared));
  fixture.commit('many-pages', { ...files(answers, shared), ...pages });
  const path = process.env['PATH'];
  process.env['PATH'] = `${bin}:${path}`;
  try {
    const count = async (repo: string) => {
      rmSync(calls, { force: true });
      const [project] = await read(health(repo));
      assert.ok(project && 'counts' in project, JSON.stringify(project));
      return readFileSync(calls, 'utf8').length;
    };
    assert.equal(await count('many-pages'), await count('one-page'));
  } finally {
    process.env['PATH'] = path;
    rmSync(bin, { recursive: true, force: true });
  }
});
