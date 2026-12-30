// @ts-check
// F-256-T15: what src/keeper-roles.ts calls refused is refused: each tool runs on a folder of its own with one mistake in
// it. The other roles' refusals have their own tests (src/keeper-roles.ts names them).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const ROOT = join(import.meta.dirname, '..');

/** @param {(at: string, run: (tool: string, args?: string[], input?: string) => { code: number | null, said: string }) => void} use */
function folder(use) {
  const at = mkdtempSync(join(tmpdir(), 'nerv-roles-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: at });
    cpSync(join(ROOT, 'tools'), join(at, 'tools'), { recursive: true });
    symlinkSync(join(ROOT, 'node_modules'), join(at, 'node_modules'), 'junction');
    use(at, (tool, args = [], input = '') => {
      const env = { ...process.env, GITHUB_ACTIONS: '', CLAUDE_PROJECT_DIR: at };
      const ran = spawnSync(process.execPath, [join(at, 'tools', tool), ...args], {
        cwd: at,
        env,
        input,
        encoding: 'utf8',
      });
      return { code: ran.status, said: ran.stdout + ran.stderr };
    });
  } finally {
    rmSync(at, { recursive: true, force: true });
  }
}

test('F-256-T15: Harness: a copied file that was changed here is refused', () => {
  folder((at, run) => {
    for (const path of ['AGENTS.md', '.harness.json', 'package.json', 'docs/rules-enforced.json'])
      cpSync(join(ROOT, path), join(at, path), { recursive: true });
    appendFileSync(join(at, 'tools/heavy.mjs'), '// changed\n');
    const { code, said } = run('check-rules.mjs');
    assert.notEqual(code, 0);
    assert.match(said, /tools\/heavy\.mjs is the harness's, and was changed here/);
  });
});

test('F-256-T15: Bricks: a part built by hand is refused', () => {
  folder((at, run) => {
    mkdirSync(join(at, 'web/src'), { recursive: true });
    mkdirSync(join(at, 'docs'));
    writeFileSync(join(at, 'package.json'), '{"dependencies":{"@angular/core":"*","@voidbrain/bricks":"*"}}');
    writeFileSync(
      join(at, '.harness.json'),
      '{"conventions":{"sourceDirs":["web/src"],"uiRoleMap":"node_modules/@voidbrain/bricks/ui-roles.json"}}',
    );
    writeFileSync(join(at, 'docs/ui-baseline.json'), '{"version":2,"kinds":[],"total":0,"files":{}}');
    const style = 'p { margin: 0; padding: 0; inline-size: 4rem; }';
    for (const name of ['lamp', 'cable'])
      writeFileSync(join(at, `web/src/${name}.ts`), `@Component({ template: \`<p></p>\`, styles: \`${style}\` })\n`);
    const { code, said } = run('check-conventions.mjs');
    assert.notEqual(code, 0);
    assert.match(said, /web\/src\/lamp\.ts: 1 hand-built copy/);
  });
});

test('F-256-T15: Dispatcher: a heavy run outside the line is refused, and one in the line is not', () => {
  folder((at, run) => {
    const call = (/** @type {string} */ command) =>
      run('guard.mjs', ['claude'], JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: at }));
    const refused = call('npm test');
    assert.equal(refused.code, 2);
    assert.match(refused.said, /would not wait its turn/);
    assert.equal(call('node tools/heavy.mjs -- npm test').code, 0);
  });
});
