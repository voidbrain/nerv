// F-256-T85: the brief of an agent outside the queues is made from a step of the plan (`nerv agent brief --step REPO:ID`):
// it brings the step's record, decisions and earlier findings, and NERV shows the agent on that step. Without a step
// there is no brief. A test across the command, the live index's clones and the store. Invented data only.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { databasePath } from '../src/config.ts';
import { INDEX_CLONES } from '../src/keeper-clones.ts';
import { stepBrief } from '../src/step-brief.ts';
import { Store } from '../src/store.ts';
import { rulesClones } from './fixtures/rules-clones.ts';

const FILES = {
  'docs/work/tasks/F-002-T01.json': JSON.stringify({
    id: 'F-002-T01',
    title: 'Paint the gate',
    goal: 'The gate lasts',
    status: 'planned',
    acceptance: ['Two coats of green'],
    resources: ['src/gate.ts'],
    history: [{ date: '2026-12-02', text: 'The first try used the wrong brush' }],
  }),
  'docs/work/records/F-002.md': '# F-002\n\n## Issue\n\nThe gate rusts.\n',
  'docs/work/notes/F-002/2026-12-03-0900-primer.md': 'The primer needs a day to dry\n',
  'docs/work/notes/F-002/2026-12-04-0900-hinge.md': 'The hinge was oiled\n',
  'docs/work/notes/F-003/2026-12-03-0900-other.md': 'A note of another record\n',
  'docs/decisions/colours.md':
    '# Colours\n\nThe owner chose green\nfor F-002-T01.\n\nThe shed is blue (F-003).\n\nIn another project: gamma:F-002 is red.\n\n' +
    '| Decided | What |\n|---|---|\n| 2026-12-01 | Water paint only, beta:F-002 |\n| 2026-12-01 | No gravel, F-0021 |\n',
  'docs/audits/2026-12-05-full.md': '# Audit\n\n- The gate has no test (F-002)\n- The shed leaks (F-003)\n',
};

describe('F-256-T85 the brief of an agent outside the queues comes from a step', () => {
  let index: ReturnType<typeof rulesClones>;
  before(() => {
    index = rulesClones();
    index.commit('beta', FILES);
  });
  after(() => index.close());

  it('one with a step holds its record, its decisions and its findings, and nothing of another', async () => {
    const brief = await stepBrief(index.clones, 'beta:F-002-T01');
    const part = (from: string, to?: string) => {
      const at = brief.indexOf(`\n## ${from}\n`);
      assert.ok(at >= 0, `no part ${from} in:\n${brief}`);
      return brief.slice(at, to ? brief.indexOf(`\n## ${to}\n`) : undefined);
    };
    for (const words of ['Paint the gate', 'The gate lasts', 'Two coats of green', 'src/gate.ts'])
      assert.ok(part('Step', 'Record').includes(words), words);
    assert.match(part('Record', 'Decisions'), /The gate rusts\./);
    const decisions = part('Decisions', 'Earlier findings');
    assert.match(decisions, /docs\/decisions\/colours\.md/);
    assert.match(decisions, /The owner chose green\nfor F-002-T01\./);
    assert.match(decisions, /Water paint only/);
    const findings = part('Earlier findings');
    for (const words of ['wrong brush', 'The primer needs a day', 'The gate has no test'])
      assert.ok(findings.includes(words), words);
    assert.ok(findings.indexOf('The hinge was oiled') < findings.indexOf('The primer needs'), 'newest note first');
    assert.doesNotMatch(brief, /shed|gravel|gamma|another record/);
  });

  it('finds the records the expression made of the command would have found', async () => {
    const lines = [
      'F-002',
      'F-002-T01',
      '(F-002)',
      'beta:F-002',
      'beta:F-002-T01',
      'gamma:F-002',
      'x-beta:F-002',
      'beta2:F-002',
      'BETA:F-002',
      'F-0021',
      'F-002a',
      'F-002_',
      'xF-002',
      'F-F-002',
      '-F-002',
      ':F-002',
      '::F-002',
      'a :F-002',
      'F-003',
      'f-002',
      'F-003, F-002',
      'gamma:F-002 and F-002',
      'F-002/F-003',
      '`F-002`',
      '#F-002',
      '3beta:F-002',
      'beta:beta:F-002',
      'B-002',
    ];
    index.commit('beta', { ...FILES, 'docs/decisions/colours.md': lines.map((l, i) => `- n${i}n ${l}\n`).join('') });
    const brief = await stepBrief(index.clones, 'beta:F-002-T01');
    const named = new RegExp('(?<![\\w:-])(?:beta:)?F-002(?!\\w)');
    const found = lines.filter((_, i) => brief.includes(`- n${i}n `));
    assert.deepEqual(
      found,
      lines.filter((l) => named.test(` ${l}`)),
    );
    index.commit('beta', FILES);
  });

  it('says so when no decision and no finding names the record', async () => {
    index.commit('delta', {
      'docs/work/tasks/B-001-T01.json': JSON.stringify({ id: 'B-001-T01', title: 'Mend it', status: 'planned' }),
      'docs/work/records/B-001.md': '# B-001\n',
    });
    const brief = await stepBrief(index.clones, 'delta:B-001-T01');
    assert.match(brief, /## Decisions\n\nNone names B-001\./);
    assert.match(brief, /## Earlier findings\n\nNone names B-001\./);
  });

  it('there is none without a step of the plan', async () => {
    await assert.rejects(stepBrief(index.clones, 'beta:F-002-T09'), /beta:F-002-T09 is not a step of the plan/);
    await assert.rejects(stepBrief(index.clones, 'beta:F-002'), /beta:F-002 is not a step of the plan/);
    index.commit('omega', {
      'docs/work/tasks/B-001-T01.json': JSON.stringify({ id: 'B-001-T01', title: 'Mend it', status: 'closed' }),
      'docs/work/records/B-001.md': '# B-001\n',
    });
    await assert.rejects(stepBrief(index.clones, 'omega:B-001-T01'), /omega:B-001-T01 is closed/);
    await assert.rejects(stepBrief(index.clones, 'nowhere:F-002-T01'), /plan of nowhere cannot be read/);
  });

  it('across the join: the command gives the brief and NERV shows the agent on its step; refused, it shows none', async () => {
    const user = mkdtempSync(join(tmpdir(), 'nerv-step-brief-'));
    const home = join(user, 'nerv');
    mkdirSync(home);
    const own = rulesClones(join(user, relative(homedir(), INDEX_CLONES)));
    own.commit('beta', FILES);
    new Store(databasePath(home)).close();
    const cli = (...args: string[]) =>
      new Promise<{ status: number; stdout: string; stderr: string }>((done) =>
        execFile(
          process.execPath,
          ['src/cli.ts', 'agent', 'brief', ...args],
          // On Windows the home folder is USERPROFILE.
          { env: { ...process.env, HOME: user, USERPROFILE: user, NERV_HOME: home, NERV_PORT: '9' } },
          (error, stdout, stderr) => done({ status: error ? 1 : 0, stdout, stderr }),
        ),
      );
    const shown = () => {
      const store = new Store(databasePath(home));
      try {
        return store.outsideAgentJobs().map((j) => [j.agent, j.repoId, j.stepId, j.what]);
      } finally {
        store.close();
      }
    };
    try {
      const without = await cli('--name', 'Helper 1');
      assert.equal(without.status, 1);
      assert.match(without.stderr, /no brief without a step/i);
      assert.equal((await cli('--name', 'Helper 1', '--step', 'beta:F-002-T09')).status, 1);
      assert.deepEqual(shown(), []);

      const given = await cli('--name', 'Helper 1', '--step', 'beta:F-002-T01');
      assert.equal(given.status, 0, given.stderr);
      assert.match(given.stdout, /The gate rusts\./);
      assert.match(given.stdout, /nerv agent end --name "Helper 1" --step beta:F-002-T01/);
      assert.deepEqual(shown(), [['Helper 1', 'beta', 'F-002-T01', 'Paint the gate']]);
    } finally {
      rmSync(user, { recursive: true, force: true });
    }
  });
});
