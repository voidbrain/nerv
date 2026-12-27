// F-239-T02: after a stop that interrupted a coding job, a repository's shared Git settings that are not those of before
// it are a question for the owner: what it says, what it shows, once per repository, and what each answer does.
// Real Git over temporary repositories. Invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { setImmediate as said } from 'node:timers/promises';
import { GitSettings, gitSettingsText } from '../src/git-settings.ts';
import { giveFolders, joinSharedConfig, mustBeDecided } from '../src/shared-git-config.ts';

const KEEP = { en: 'Keep the settings of now', it: 'Tieni le impostazioni di adesso' };
const BACK = { en: 'Go back to those of before', it: 'Torna a quelle di prima' };

function setUp(more = '') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-git-settings-')));
  const [repo, data] = [join(root, 'alpha'), join(root, 'data')];
  mkdirSync(data);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const config = join(repo, '.git', 'config');
  writeFileSync(config, `${readFileSync(config, 'utf8')}[remote "origin"]\n\turl = ../origin.git\n${more}`);
  const before = readFileSync(config, 'utf8');
  const script = join(root, 'stop.ts');
  const from = JSON.stringify(new URL('../src/shared-git-config.ts', import.meta.url).href);
  writeFileSync(
    script,
    `import { joinSharedConfig } from ${from};
await joinSharedConfig(${JSON.stringify(join(repo, '.git'))}, 'coding/cut', ${JSON.stringify(data)});
process.exit(9);
`,
  );
  assert.throws(() => execFileSync(process.execPath, [script], { stdio: 'pipe' }), { status: 9 });
  const notices: string[] = [];
  const make = (language: 'en' | 'it' = 'en') =>
    new GitSettings({
      repos: () => [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
      dataDir: data,
      language: () => language,
      notify: (m) => void notices.push(m),
    });
  const kept = () => readdirSync(join(data, 'shared-git-config')).filter((n) => !n.endsWith('.git'));
  return {
    repo,
    data,
    config,
    before,
    notices,
    make,
    kept,
    now: () => readFileSync(config, 'utf8'),
    copy: () =>
      join(
        data,
        'shared-git-config',
        kept().find((n) => n.endsWith('.json'))!,
      ),
    join: () => joinSharedConfig(join(repo, '.git'), 'coding/next', data),
    done: () => rmSync(root, { recursive: true, force: true }),
  };
}

describe('F-239-T02: the question about a repository’s Git settings', { skip: process.platform === 'win32' }, () => {
  for (const language of ['en', 'it'] as const)
    it(`${language}: the two answers come first, so that no cut removes them, and the keys follow`, () => {
      const s = setUp();
      try {
        const long = Array.from({ length: 40 }, (_, i) => `\tinvented${i} = ${'v'.repeat(80)}\n`).join('');
        writeFileSync(s.config, `${s.before.replace('../origin.git', '../other.git')}[invented]\n${long}`);
        const [q] = s.make(language).open();
        const text = gitSettingsText(q!, language);
        assert.ok(text.indexOf(KEEP[language]) >= 0 && text.indexOf(BACK[language]) > 0, text);
        assert.ok(text.indexOf(BACK[language]) + BACK[language].length < 200, text);
        assert.ok(text.slice(0, 80).includes('alpha'), text);
        assert.ok(text.includes('invented.invented0'), text);
        assert.ok(!text.includes('vvv') && !text.includes('other.git'), text);
        assert.ok(q!.keys.some((k) => k.key === 'remote.origin.url'));
        assert.ok(q!.keys.length <= 12 && q!.more > 0);
      } finally {
        s.done();
      }
    });

  it('a value is shown only where it cannot hold a secret, and an address in a key is not', () => {
    const s = setUp('[core]\n\tignorecase = true\n');
    try {
      writeFileSync(
        s.config,
        s.before.replace(/ignorecase = true\n$/, 'ignorecase = false\n') +
          '[http "https://someone:hunter2@example.invalid/x"]\n\textraheader = AUTHORIZATION: abc123\n' +
          '[url "https://hunter2@example.invalid/"]\n\tinsteadOf = x\n[invented]\n\tpin = 123456\n',
      );
      const [q] = s.make().open();
      const said = JSON.stringify(q) + gitSettingsText(q!, 'en') + gitSettingsText(q!, 'it');
      assert.ok(!/hunter2|someone|abc123|123456/.test(said), said);
      assert.ok(
        q!.keys.some((k) => k.key === 'core.ignorecase' && k.before!.endsWith('true') && k.now!.endsWith('false')),
        said,
      );
      assert.ok(
        q!.keys.some((k) => /^http\..*\.extraheader$/.test(k.key) && k.now === undefined),
        said,
      );
      assert.ok(
        q!.keys.some((k) => k.key === 'invented.pin' && k.now === undefined),
        said,
      );
    } finally {
      s.done();
    }
  });

  it('is said once for the repository, however often and by whom it is met, also after a restart', async () => {
    const s = setUp();
    try {
      writeFileSync(s.config, `${s.before}[invented]\n\ta = b\n`);
      const first = s.make();
      assert.equal(first.waits('alpha'), true);
      assert.equal(first.waits('alpha'), true);
      first.open();
      await said();
      writeFileSync(s.config, `${s.before}[invented]\n\ta = c\n`);
      const second = s.make();
      assert.equal(second.waits('alpha'), true);
      assert.equal(second.waits('elsewhere'), false);
      await said();
      assert.equal(s.notices.length, 1, s.notices.join('\n'));
      const [q] = second.open();
      assert.equal(await second.answer('alpha', q!.id, 'keep'), true);
      assert.equal(second.waits('alpha'), false);
      assert.deepEqual(s.kept(), [], 'nothing is left of the question');
    } finally {
      s.done();
    }
  });

  it('a new question after a repair by hand is said again', async () => {
    const s = setUp();
    try {
      const settings = s.make();
      writeFileSync(s.config, `${s.before}[invented]\n\ta = b\n`);
      assert.equal(settings.waits('alpha'), true);
      await said();
      writeFileSync(s.config, s.before);
      assert.equal(settings.waits('alpha'), false);
      writeFileSync(s.config, `${s.before}[invented]\n\ta = c\n`);
      assert.equal(settings.waits('alpha'), true);
      await said();
      assert.equal(s.notices.length, 2, s.notices.join('\n'));
    } finally {
      s.done();
    }
  });

  for (const answer of ['keep', 'restore'] as const)
    it(`${answer}: the next job starts, from the settings the owner chose`, async () => {
      const s = setUp();
      try {
        const now = `${s.before}[invented]\n\ta = b\n[branch "other"]\n\tremote = origin\n`;
        writeFileSync(s.config, now);
        const settings = s.make();
        await assert.rejects(s.join(), (e: Error) => e.name === 'GitSettingsUndecided' && e.message.includes(KEEP.en));
        const [q] = settings.open();
        assert.equal(await settings.answer('alpha', 'another', answer), false, 'an answer to what was shown before');
        assert.equal(s.now(), now);
        assert.equal(await settings.answer('alpha', q!.id, answer), true);
        assert.equal(s.now().includes('invented'), answer === 'keep');
        assert.match(s.now(), /branch "other"/, "another program's branch stays");
        assert.equal(mustBeDecided(join(s.repo, '.git')), undefined);
        assert.deepEqual(settings.open(), []);
        assert.equal(await settings.answer('alpha', q!.id, answer), false, 'it is answered once');
        const job = await s.join();
        await job.leave();
        assert.deepEqual(s.kept(), []);
      } finally {
        s.done();
      }
    });

  it('while a job runs there is no question: its end settles it', async () => {
    const s = setUp();
    try {
      const job = await s.join();
      writeFileSync(s.config, `${s.before}[invented]\n\ta = b\n`);
      assert.deepEqual(s.make().open(), []);
      assert.equal(s.make().waits('alpha'), false);
      await job.leave();
      assert.equal(s.now(), s.before);
    } finally {
      s.done();
    }
  });

  it('settings that git cannot read can only go back', () => {
    const s = setUp();
    try {
      writeFileSync(s.config, '[core\n');
      const [q] = s.make().open();
      assert.deepEqual(q!.answers, ['restore']);
      const text = gitSettingsText(q!, 'en');
      assert.ok(text.includes(BACK.en) && !text.includes(KEEP.en), text);
    } finally {
      s.done();
    }
  });

  const asks = (what: string, more: string, change: (before: string) => string, expected: boolean) =>
    it(`${what}: ${expected ? 'asks' : 'no question'}`, async () => {
      const s = setUp(more);
      try {
        const now = change(s.before);
        assert.notEqual(now, s.before);
        writeFileSync(s.config, now);
        assert.equal(s.make().waits('alpha'), expected);
        await said();
        assert.equal(s.notices.length, expected ? 1 : 0);
        assert.equal(s.now(), now);
      } finally {
        s.done();
      }
    });
  const add = (text: string) => (before: string) => before + text;
  asks("gh's mark on the remote", '', add('[remote "origin"]\n\tgh-resolved = base\n'), false);
  asks('gh sent to another repository', '', add('[remote "origin"]\n\tgh-resolved = other/alpha\n'), true);
  asks("the large files' format", '', add('[lfs]\n\trepositoryformatversion = 0\n'), false);
  asks("git's own upkeep off", '', add('[maintenance]\n\tauto = false\n'), false);
  asks("another branch's keys", '', add('[branch "x"]\n\tremote = origin\n'), false);
  asks("the remote's address", '', (b) => b.replace('../origin.git', '../other.git'), true);
  asks('where the large files come from', '', add('[lfs]\n\turl = https://example.invalid\n'), true);
  const [user, gpg] = ['[user]\n\tname = A\n', '[gpg]\n\tformat = ssh\n'];
  asks('the same keys in another order', user + gpg, (b) => b.replace(user + gpg, gpg + user), false);
  asks(
    'two values of one key in another order',
    '[user]\n\tname = A\n\tname = B\n',
    (b) => b.replace('name = A\n\tname = B', 'name = B\n\tname = A'),
    true,
  );
  const [file, name] = ['[include]\n\tpath = other\n', '[user]\n\tname = A\n'];
  asks('a file taken in before or after a key', file + name, (b) => b.replace(file + name, name + file), true);
  const [all, one] = ['[credential]\n\thelper =\n', '[credential "https://example.invalid"]\n\thelper = store\n'];
  asks('sign-in helpers in another order', all + one, (b) => b.replace(all + one, one + all), true);

  for (const language of ['en', 'it'] as const)
    it(`${language}: a damaged copy is named with what to do, and both answers work from the plain one`, async () => {
      const s = setUp();
      try {
        const copy = s.copy();
        writeFileSync(copy, '{"config":');
        writeFileSync(s.config, `${s.before}[invented]\n\ta = b\n`);
        const settings = s.make(language);
        const [q] = settings.open();
        const text = gitSettingsText(q!, language);
        assert.ok(text.includes(copy), text);
        assert.match(text, language === 'en' ? /is damaged/ : /è danneggiato/);
        assert.ok(text.includes(KEEP[language]) && text.includes(BACK[language]), text);
        assert.equal(await settings.answer('alpha', q!.id, 'restore'), true);
        assert.equal(s.now(), s.before);
        assert.deepEqual(s.kept(), []);
      } finally {
        s.done();
      }
    });

  it('a damaged copy with no plain one: only the settings of now can stay', async () => {
    const s = setUp();
    try {
      const copy = s.copy();
      writeFileSync(copy, 'null');
      rmSync(copy.replace(/json$/, 'before'));
      const settings = s.make();
      const [q] = settings.open();
      assert.deepEqual(q!.answers, ['keep']);
      const text = gitSettingsText(q!, 'en');
      assert.ok(text.includes(copy) && text.includes(KEEP.en) && !text.includes(BACK.en), text);
      await assert.rejects(s.join(), (e: Error) => e.message.includes(copy));
      assert.equal(await settings.answer('alpha', q!.id, 'keep'), true);
      assert.equal(s.now(), s.before);
      await (await s.join()).leave();
    } finally {
      s.done();
    }
  });

  it('what never comes back out of a leftover folder is known in any case', () => {
    const s = setUp();
    try {
      const own = join(s.data, 'left');
      const names = ['HOOKS', 'Worktrees', 'Modules', 'Info', 'Remotes', 'BRANCHES', 'NERV-runs'];
      const common = join(s.data, 'common');
      mkdirSync(common);
      for (const name of [...names, 'lfs']) mkdirSync(join(own, name), { recursive: true });
      giveFolders(own, common);
      assert.deepEqual(readdirSync(common), ['lfs']);
      assert.ok(existsSync(join(own, 'HOOKS')));
    } finally {
      s.done();
    }
  });
});
