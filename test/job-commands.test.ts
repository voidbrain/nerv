import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { JOB_RULES, jobCommandVerdict } from '../src/job-commands.ts';

const root = mkdtempSync(join(tmpdir(), 'nerv-job-commands-'));
const worktree = join(root, 'wt');
mkdirSync(join(worktree, 'tools'), { recursive: true });
symlinkSync(root, join(worktree, 'out'));
after(() => rmSync(root, { recursive: true, force: true }));

describe('B-375: the commands a coding job may run', () => {
  for (const command of [
    'npm test',
    'npm run check:fast',
    'npm ci --offline',
    'node --test test/a.test.ts',
    'node tools/gauntlet.mjs --pack it',
    'git status --short',
    'git diff HEAD^',
    'git add src/a.ts',
    'git commit -m "Fix the job base"',
    "git commit -m 'Fix B-375: a & b | c'",
  ])
    it(`allows ${command}`, () => assert.deepEqual(jobCommandVerdict(command, worktree), { ok: true }));

  for (const [command, why] of [
    ['git push origin coding/x', /NERV pushes/],
    ['git fetch origin', /not allowed/],
    ['git -C .. status', /not allowed|outside/],
    ['curl https://example.invalid', /outside|not on/],
    ['cd ..', /outside/],
    ['cd tools', /not on/],
    ['npm test && git push', /one simple command/],
    ['npm test; curl x', /one simple command/],
    ['npm test | tee log', /one simple command/],
    ['echo x > ../escape.txt', /one simple command/],
    ['node tools/a.mjs /etc/passwd', /outside/],
    ['git add ../other/file', /outside/],
    ['git add out/file', /outside/],
    ['node --require=/tmp/x.js tools/a.mjs', /outside/],
    ['node -e "1"', /no options/],
    ['node --test "--import=data:text/javascript,1" a.test.mjs', /no options/],
    ['node --inspect=0.0.0.0:9229 tools/a.mjs', /no options/],
    ['git diff --ext-diff', /--ext-diff/],
    ['git log --output=README.md', /--output/],
    ['git commit -S -m x', /-S/],
    ['git commit -qS -m x', /-qS/],
    ['git commit --gpg-si -m x', /--gpg-si/],
    ['git commit --templ=t.txt', /--templ/],
    ['git commit -F/etc/passwd', /outside/],
    ['git commit -qF../../secret', /outside/],
    ['git diff --no-index -O/etc/hosts a b', /outside/],
    ['npm ci --offline --registry=x', /npm runs only/],
    ['npm test --script-shell=x', /npm runs only/],
    ['npm run --prefix=x test', /npm runs only/],
    ['A=1 npm test', /not on/],
    ["g''it push", /NERV pushes/],
    ['git diff a=~/x', /one simple command/],
    ['npm install left-pad', /npm runs only/],
    ['npm ci', /npm runs only/],
    ['git commit -m "$(cat /etc/passwd)"', /one simple command/],
    ['cat ~/.ssh/id_rsa', /one simple command/],
    ['npx something', /npx is not allowed/], // B-384: the refusal names npm run <script>
    ['sh -c "git push"', /not on/],
    ['git add src/*.ts', /one simple command/],
  ] as const)
    it(`refuses ${command}`, () => {
      const v = jobCommandVerdict(command, worktree);
      assert.equal(v.ok, false);
      assert.match((v as { why: string }).why, why);
    });
});

describe('B-384: a job runs its checks through npm scripts, not npx', () => {
  it('refuses npx with the way that works: npm run <script>', () => {
    for (const command of ['npx tsc -p tsconfig.app.json --noEmit', 'npx prettier --check src']) {
      const v = jobCommandVerdict(command, worktree);
      assert.equal(v.ok, false);
      assert.match(
        (v as { why: string }).why,
        /npx is not allowed in a job: run the check through the repository's npm scripts, npm run <script>/,
      );
    }
  });

  it('the job rules say npx is refused and checks run through npm run <script>', () => {
    assert.match(JOB_RULES, /npx is refused/);
    assert.match(JOB_RULES, /run the repository's checks through its own npm scripts \(npm run <script>/);
  });

  it('B-386: the job rules say browser and e2e tests run in CI only (owner decision 2026-12-14)', () => {
    assert.match(JOB_RULES, /Browser and e2e tests run in CI only: do not run them in a job/);
  });
});
