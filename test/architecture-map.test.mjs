// @ts-check
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { checkRuntime, runtimeSection, writeRuntime } from '../tools/architecture-map.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');

/** An invented tree: one process, one route module, one runner. */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-architecture-map-'));
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'docs/architecture'), { recursive: true });
  writeFileSync(join(dir, 'src/brain-process.ts'), '// Execution boundary: model routes only.\nexport const x = 1;\n');
  writeFileSync(join(dir, 'src/server.ts'), "if (req.method === 'GET' && path === '/api/status') {}\n");
  writeFileSync(
    join(dir, 'src/eva-runner.ts'),
    "/** Runs a job. */\nconst sandboxBin = '/usr/bin/sandbox-exec';\nconst p = process.env.HOME;\n",
  );
  writeFileSync(
    join(dir, 'docs/architecture/runtime.md'),
    '# Architecture\n\nHand-written prose.\n\n<!-- runtime-map:start -->\n<!-- runtime-map:end -->\n',
  );
  return dir;
}

test('the generated section lists a route found in src/server.ts', () => {
  const dir = fixture();
  try {
    assert.match(runtimeSection(dir), /`GET \/api\/status`/);
    assert.match(runtimeSection(dir), /Execution boundary: model routes only/);
    assert.match(runtimeSection(dir), /sandbox-exec/);
    assert.match(runtimeSection(dir), /`HOME`/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the check fails while the committed section is stale, and passes after a write', () => {
  const dir = fixture();
  try {
    assert.equal(checkRuntime({ rootDir: dir }).ok, false);
    writeRuntime({ rootDir: dir });
    assert.equal(checkRuntime({ rootDir: dir }).ok, true);
    writeFileSync(join(dir, 'src/server.ts'), "if (path === '/api/status') {}\nif (path === '/api/added') {}\n");
    const stale = checkRuntime({ rootDir: dir });
    assert.equal(stale.ok, false);
    assert.match(stale.errors.join('\n'), /node tools\/architecture-map\.mjs/);
    writeRuntime({ rootDir: dir });
    assert.match(readFileSync(join(dir, 'docs/architecture/runtime.md'), 'utf8'), /\/api\/added/);
    assert.match(readFileSync(join(dir, 'docs/architecture/runtime.md'), 'utf8'), /Hand-written prose\./);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a runner that passes the whole environment and a token to its job names both', () => {
  const dir = fixture();
  try {
    writeFileSync(
      join(dir, 'src/claude-sdk-runner.ts'),
      [
        '/**',
        ' * A coding job on an invented SDK. The key stays in this process.',
        ' */',
        'const env = options.env ?? process.env;',
        'run({ env: { ...scrub(env), BASE_URL: grant.baseUrl, ANTHROPIC_API_KEY: grant.token, QUIET: "1" } });',
        '',
      ].join('\n'),
    );
    const line = runtimeSection(dir)
      .split('\n')
      .filter((l) => l.startsWith('- `src/claude-sdk-runner.ts`'))
      .at(-1);
    assert.match(line ?? '', /whole process environment/);
    assert.match(line ?? '', /tokens? passed to the job `ANTHROPIC_API_KEY`/);
    assert.doesNotMatch(line ?? '', /none by name/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('routes are the server-side matches with their methods, not client fetches or URL builders', () => {
  const dir = fixture();
  try {
    writeFileSync(
      join(dir, 'src/server.ts'),
      [
        "if (req.method === 'GET' && path === '/api/status') {}",
        "else if (req.method === 'GET' && /^\\/api\\/thumbs\\/[\\w-]{1,64}$/.test(path)) {}",
        '',
      ].join('\n'),
    );
    writeFileSync(
      join(dir, 'src/doctor-client.ts'),
      "const pathname = new URL(u).pathname;\nawait fetch('http://127.0.0.1:' + port + '/api/doctor');\n",
    );
    writeFileSync(
      join(dir, 'src/thumbs.ts'),
      'const pathname = u.pathname;\nexport const thumbUrl = (id) => `/api/thumbs/${id}`;\n',
    );
    const section = runtimeSection(dir);
    assert.match(section, /`GET \/api\/thumbs\/\[\\w-\]\{1,64\}`/);
    assert.doesNotMatch(section, /doctor-client\.ts/);
    assert.doesNotMatch(section, /src\/thumbs\.ts/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('summaries keep whole sentences, and the process list names who starts each process', () => {
  const dir = fixture();
  try {
    writeFileSync(
      join(dir, 'src/step-runner.ts'),
      "/**\n * A step's runner, chosen in an invented menu and written to the\n * step's file. More detail follows here.\n */\nexport {};\n",
    );
    writeFileSync(join(dir, 'src/runtime.ts'), "const brain = new URL('./brain-process.ts', import.meta.url);\n");
    const section = runtimeSection(dir);
    assert.match(
      section,
      /`src\/step-runner\.ts`: A step's runner, chosen in an invented menu and written to the step's file\.\n/,
    );
    assert.match(section, /`src\/brain-process\.ts` \(started by `src\/runtime\.ts`\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the committed docs/architecture/runtime.md is fresh', () => {
  const result = checkRuntime({ rootDir: REPO_ROOT });
  assert.equal(result.ok, true, result.errors.join('\n'));
});
