// B-474-T01: a fetch or a push of the Git window goes with everything it started when NERV itself dies, as it does at
// its time limit. The stand-in is git itself for every other command.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { gitProject, run } from './fixtures/git-project.ts';

const skip = process.platform === 'win32' && 'a stand-in is a shell script';
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

for (const command of ['fetch', 'push'] as const)
  test(`${command}: nothing of it is left when NERV dies meanwhile`, { skip, timeout: 60_000 }, async (t) => {
    const p = gitProject();
    t.after(() => p.remove());
    p.put(join(p.lane, 'a.txt'), 'two\n');
    run(p.lane, 'commit', '-qam', 'second');
    const bin = join(p.root, 'bin');
    const [started, outlived] = [join(p.root, 'started'), join(p.root, 'outlived')];
    mkdirSync(bin);
    const git = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh
for word in "$@"; do
  if [ "$word" = ${command} ]; then
    (sleep 3 && : > '${outlived}') </dev/null >/dev/null 2>&1 &
    : > '${started}'
    sleep 20
  fi
done
exec '${git}' "$@"
`,
    );
    chmodSync(join(bin, 'git'), 0o755);
    const url = (path: string) => JSON.stringify(new URL(path, import.meta.url).href);
    const action = command === 'fetch' ? 'gitFetch(folder)' : 'gitPush(folder, head)';
    const code = `
      import { gitFetch, gitFolders, gitPush } from ${url('../src/git-panel.ts')};
      const repos = [{ id: 'relay', localPath: ${JSON.stringify(p.primary)}, defaultBranch: 'main' }];
      const folder = gitFolders({ home: ${JSON.stringify(p.home)}, repos, installs: [] }).find((f) => f.id === 'relay/lane');
      const head = ${JSON.stringify(run(p.lane, 'rev-parse', 'HEAD'))};
      await ${action};`;
    const nerv = spawn(process.execPath, ['--input-type=module', '-e', code], {
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    const gone = new Promise((done) => nerv.once('close', done));
    for (let i = 0; i < 600 && !existsSync(started) && nerv.exitCode === null; i++) await wait(50);
    assert.equal(existsSync(started), true, `the ${command} runs`);
    nerv.kill('SIGKILL');
    await gone;
    await wait(4500);
    assert.equal(existsSync(outlived), false, 'what git started has ended too');
  });
