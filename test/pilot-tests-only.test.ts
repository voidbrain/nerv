// F-193-T19: what the right to run tests covers: the tests and scripts the job began with, not what the pilot wrote.
import assert from 'node:assert/strict';
import { rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { pilotCallVerdict } from '../src/coding-pilots.ts';
import { jobCliSettings } from '../src/job-commands.ts';
import { pilotJob } from './fixtures/pilot-job.ts';

const SCRIPTS = {
  test: 'node --test --import ./test/fixtures/guard.mjs test/*.test.mjs',
  'test:tool': 'node tools/run.mjs --all',
  'test:chain': 'npm run test:tool',
  lint: 'eslint .',
};
const FILES = {
  'package.json': JSON.stringify({ scripts: SCRIPTS }),
  'src/a.mjs': '1',
  'tools/run.mjs': '1',
  'tools/part.mjs': '1',
  'test/a.test.mjs': '1',
  'test/b.test.mjs': '1',
  'test/fixtures/guard.mjs': '1',
  'README.md': '1',
};

describe(
  'F-193-T19 a pilot that runs tests runs only what the job began with',
  { skip: process.platform === 'win32' },
  () => {
    let at: ReturnType<typeof pilotJob>;
    beforeEach(() => void (at = pilotJob(FILES)));
    afterEach(() => at.end());
    const runs = (command: string, rights = ['read', 'change', 'tests']) =>
      pilotCallVerdict({ name: 'X', rights }, 'Bash', { command }, at.job)?.ok;

    it('runs the tests and the test scripts as they were', () => {
      for (const command of ['npm test', 'npm run test', 'npm run test:tool', 'npm run test:chain', 'node --test'])
        assert.equal(runs(command), true, command);
      assert.equal(runs('node --test test/a.test.mjs ./test/b.test.mjs'), true);
      assert.equal(runs('npm ci --offline --ignore-scripts'), true);
    });

    it('runs them still after a change of the source or of a text', () => {
      at.write('src/a.mjs', '2');
      at.write('README.md', '2');
      assert.equal(runs('npm test'), true);
      assert.equal(runs('node --test test/a.test.mjs'), true);
    });

    it('runs no file that is not a test by its name, and none that is not there', () => {
      for (const path of ['tools/run.mjs', 'src/a.mjs', 'test', 'test/fixtures/guard.mjs', 'test/none.test.mjs', '.'])
        assert.equal(runs(`node --test ${path}`), false, path);
      assert.equal(runs('node --test test/a.test.mjs tools/run.mjs'), false);
      assert.equal(runs('npm run test:none'), false);
    });

    it('runs no test that the pilot wrote, changed or linked', () => {
      at.write('test/new.test.mjs', '1');
      assert.equal(runs('node --test test/new.test.mjs'), false);
      assert.equal(runs('node --test test/a.test.mjs'), true, 'the others still run by name');
      for (const command of ['node --test', 'npm test', 'npm run test:tool'])
        assert.equal(runs(command), false, command);
      at.write('test/a.test.mjs', '2');
      assert.equal(runs('node --test test/a.test.mjs'), false);
      rmSync(join(at.job, 'test/b.test.mjs'));
      symlinkSync(join(at.job, 'src/a.mjs'), join(at.job, 'test/b.test.mjs'));
      assert.equal(runs('node --test test/b.test.mjs'), false);
    });

    it('runs no script when what it starts, or how npm starts it, is not as it was', () => {
      for (const path of ['package.json', '.npmrc', 'tools/part.mjs', 'test/fixtures/guard.mjs', 'x.config.mjs']) {
        const job = pilotJob(FILES);
        try {
          job.write(
            path,
            path === 'package.json' ? JSON.stringify({ scripts: { ...SCRIPTS, test: 'node x.mjs' } }) : '2',
          );
          const pilot = { name: 'X', rights: ['read', 'change', 'tests'] };
          const command = 'npm run test:chain';
          assert.equal(pilotCallVerdict(pilot, 'Bash', { command }, job.job)?.ok, false, path);
        } finally {
          job.end();
        }
      }
    });

    it('refuses when the commit the job began at cannot be known', () => {
      writeFileSync(join(at.common, 'logs', 'refs', 'heads', 'coding', 'x'), '');
      assert.equal(runs('npm test'), false);
      assert.equal(runs('node --test test/a.test.mjs'), false);
      const nowhere = pilotCallVerdict(
        { name: 'X', rights: ['tests'] },
        'Bash',
        { command: 'npm test' },
        '/work/job-x',
      );
      assert.equal(nowhere?.ok, false);
    });

    it('a pilot that changes but does not read runs no code of its own either', () => {
      at.write('test/new.test.mjs', '1');
      const blind = ['change', 'commands'];
      for (const command of ['node src/a.mjs', 'node --test test/new.test.mjs', 'npm run lint'])
        assert.equal(runs(command, blind), false, command);
      assert.equal(runs('git status', blind), true);
      assert.equal(runs('node --test test/a.test.mjs', blind), true);
      assert.equal(runs('node src/a.mjs', ['read', ...blind]), true);
    });

    it('a pilot that runs no other command changes no package', () => {
      const write = (path: string, rights: string[]) =>
        pilotCallVerdict({ name: 'X', rights }, 'Write', { file_path: join(at.job, path) }, at.job)?.ok;
      assert.equal(write('node_modules/a/index.js', ['change', 'tests']), false);
      assert.equal(write('src/node_modules/a.js', ['change', 'tests']), false);
      assert.notEqual(write('src/b.mjs', ['change', 'tests']), false);
      assert.notEqual(write('node_modules/a/index.js', ['read', 'change', 'commands']), false);
    });

    it('allows the commands of a pilot without the right to change no new entry of the project', () => {
      const writes = (job: string) => {
        const { allowWrite, denyWrite } = JSON.parse(jobCliSettings(job, { name: 'X', rights: ['tests'] })).sandbox
          .filesystem as { allowWrite: string[]; denyWrite: string[] };
        const inside = (of: string[], path: string) => of.some((d) => !relative(d, path).startsWith('..'));
        return (path: string) => inside(allowWrite, join(job, path)) && !inside(denyWrite, join(job, path));
      };
      const may = writes(at.job);
      assert.equal(may('.npmrc'), false);
      assert.equal(may('new/a.mjs'), false);
      assert.equal(may('node_modules/a'), true, 'its packages can be installed');
      assert.equal(writes(join(at.job, 'none'))('a'), false, 'a worktree that is not there');
    });
  },
);
