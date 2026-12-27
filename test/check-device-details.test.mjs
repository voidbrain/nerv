// @ts-check
// B-533-T01: a printer serial number or a private LAN address never reaches docs/ or test/. The refused values are
// joined at run time: this file is itself checked.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const tool = fileURLToPath(new URL('../tools/check-device-details.mjs', import.meta.url));
// A coding job's GIT_* settings name its own repository, not the invented one.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));

/** @param {Record<string, string>} files */
const check = (files) => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-device-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: root, env });
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), content);
    }
    execFileSync('git', ['add', '-A'], { cwd: root, env });
    const { status, stdout, stderr } = spawnSync(process.execPath, [tool], { cwd: root, env, encoding: 'utf8' });
    return { status, output: stdout + stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};
/** @param {number[]} parts */
const ip = (...parts) => parts.join('.');

test('B-533: a private LAN address in docs/ or test/ is refused with its file and line, never its value', () => {
  for (const address of [ip(10, 1, 2, 3), ip(172, 16, 0, 9), ip(172, 31, 255, 1), ip(192, 168, 7, 42)])
    for (const file of ['docs/work/records/B-1.md', 'test/a.test.ts']) {
      const { status, output } = check({ [file]: `first\nconnect to ${address}:8883.\nThe device is ${address}.\n` });
      assert.equal(status, 1, output);
      assert.ok(output.includes(`${file}:2`) && output.includes(`${file}:3`), output);
      assert.ok(!output.includes(address), 'the value is not printed');
    }
});

test('B-533: a printer serial number is refused with its file and line, never its value', () => {
  for (const serial of [['01S00C', '123456789'].join(''), ['0309CA', '471800123'].join('')]) {
    const { status, output } = check({ 'docs/notes.md': `# Notes\n\nCN=${serial}, refused\n` });
    assert.equal(status, 1, output);
    assert.ok(output.includes('docs/notes.md:3'), output);
    assert.ok(!output.includes(serial), 'the value is not printed');
  }
});

test('B-533: invented examples, public addresses and other folders pass', () => {
  const { status, output } = check({
    'docs/setup.md': 'Hosts 192.0.2.50, 198.51.100.7 and 203.0.113.9; serials 0300AA000000000 and 01S00C000000000.\n',
    'test/a.test.ts': `const a = ['172.32.0.1', '172.15.0.1', '100.64.0.1', '127.0.0.1', '1.${ip(10, 0, 0, 1)}'];\n`,
    'src/a.ts': `// ${ip(192, 168, 7, 42)}\n`,
  });
  assert.equal(status, 0, output);
});

test('B-533: a listed test keeps only the private addresses it is listed with', () => {
  const file = 'test/egress-proxy.test.ts';
  assert.equal(check({ [file]: `'${ip(10, 0, 0, 7)}'\n` }).status, 0);
  assert.equal(check({ [file]: `'${ip(10, 0, 0, 77)}'\n` }).status, 1);
  assert.equal(check({ 'test/other.test.ts': `'${ip(10, 0, 0, 7)}'\n` }).status, 1);
});

test('B-533: the check runs in check:fast and in the pull request checks', () => {
  /** @param {string} path */
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
  assert.match(JSON.parse(read('../package.json')).scripts['check:fast'], /npm run check:device-details\b/);
  assert.match(read('../.github/workflows/ci.yml'), /run: npm run check:device-details\b/);
});
