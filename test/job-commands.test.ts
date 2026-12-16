import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { JOB_RULES, jobCommandVerdict, jobSandbox, jobToolchainReads } from '../src/job-commands.ts';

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

describe('B-378-T02: a job reads in the home folder only its worktree and toolchain', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-reads-')));
  after(() => rmSync(home, { recursive: true, force: true }));
  const nerv = join(home, '.nerv');
  // Every allowed path exists: an entry that does not is dropped (B-378-T02 review, item 2).
  for (const d of ['.npm', '.config/git', '.config/gh', '.nerv-app/bin', '.nerv/bin', '.ssh', '.claude', 'bin'])
    mkdirSync(join(home, d), { recursive: true });
  for (const f of ['.gitconfig', '.config/git/config']) writeFileSync(join(home, f), '');

  it('denies the home folder and NERV_HOME elsewhere; reads again the worktree and the toolchain', () => {
    const elsewhere = join(home, '..', 'nerv-data-elsewhere');
    const box = jobSandbox(join(home, 'wt'), { HOME: home, NERV_HOME: elsewhere, PATH: '/usr/bin' });
    assert.deepEqual(box.filesystem.denyRead, [home, join(home, '..', 'nerv-data-elsewhere')]);
    assert.ok(box.filesystem.allowRead.includes(join(home, 'wt')));
    assert.ok(box.filesystem.allowRead.includes(join(home, '.npm')));
    assert.ok(box.filesystem.allowRead.includes(join(home, '.gitconfig')));
    assert.ok(!('jobDenyRead' in box));
  });

  it("drops a PATH entry that is the home folder, holds NERV's data or a credential store, or lies inside one", () => {
    const path = [
      home,
      join(home, '.config'),
      join(home, '.nerv-app', 'bin'),
      join(nerv, 'bin'),
      join(home, '.ssh'),
      join(home, '.claude'),
      join(home, 'bin'),
      '/usr/bin',
      'relative/bin',
    ].join(delimiter);
    const reads = jobToolchainReads({ HOME: home, NERV_HOME: nerv, PATH: path }, []);
    assert.ok(reads.includes(join(home, 'bin')), 'a tool folder under the home folder');
    for (const p of [
      home,
      join(home, '.config'),
      join(home, '.nerv-app', 'bin'),
      join(nerv, 'bin'),
      join(home, '.ssh'),
    ])
      assert.ok(!reads.includes(p), `${p} stays denied`);
    // ~/.claude holds the CLI's sign-in tokens.
    assert.ok(!reads.includes(join(home, '.claude')));
    // Outside the home folder nothing needs reading again, and a relative entry names nothing.
    assert.ok(!reads.includes('/usr/bin') && !reads.some((p) => p.includes('relative')));
  });

  it('keeps the credential files beside the Git config denied', () => {
    const reads = jobToolchainReads({ HOME: home, PATH: '' }, []);
    assert.ok(reads.includes(join(home, '.config', 'git', 'config')));
    for (const p of [
      join(home, '.git-credentials'),
      join(home, '.config', 'git'),
      join(home, '.config', 'git', 'credentials'),
    ])
      assert.ok(!reads.some((r) => r === p), `${p} stays denied`);
  });

  it("reads again only the Node install's bin and lib/node_modules, not a generic prefix such as ~/.local", () => {
    const prefix = join(home, '.local');
    mkdirSync(join(prefix, 'bin'), { recursive: true });
    mkdirSync(join(prefix, 'lib', 'node_modules', 'npm'), { recursive: true });
    mkdirSync(join(prefix, 'share', 'keyrings'), { recursive: true });
    writeFileSync(join(prefix, 'bin', 'node'), '');
    const reads = jobToolchainReads({ HOME: home, PATH: '' }, [], join(prefix, 'bin', 'node'));
    assert.ok(reads.includes(join(prefix, 'bin')));
    assert.ok(reads.includes(join(prefix, 'lib', 'node_modules')));
    assert.ok(!reads.includes(prefix), 'the whole prefix stays denied');
    assert.ok(!reads.some((p) => p.startsWith(join(prefix, 'share'))));
  });

  it('drops a PATH entry that does not exist or is a dangling link, instead of allowing it unresolved', () => {
    symlinkSync(join(home, '.aws'), join(home, 'awslink'));
    const path = [join(home, 'awslink'), join(home, 'not-there'), join(home, 'bin')].join(delimiter);
    const reads = jobToolchainReads({ HOME: home, PATH: path }, [join(home, 'gone')]);
    assert.ok(reads.includes(join(home, 'bin')));
    for (const p of ['awslink', 'not-there', 'gone', '.aws'])
      assert.ok(!reads.includes(join(home, p)), `${p} is not on the allow list`);
  });

  it('reads nothing again without a home folder', () => {
    assert.deepEqual(jobToolchainReads({ PATH: '/usr/bin' }, []), []);
  });
});
