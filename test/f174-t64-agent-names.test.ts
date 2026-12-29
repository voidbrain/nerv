import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { TERMINAL_AGENTS } from '../src/terminal-agents.ts';
import { goneNames, goneOf } from '../src/terminal-names.ts';
import { KNOWN_NAMES } from '../src/terminal-guard.ts';
import { Terminals } from '../src/terminals.ts';

// Stand-in programs: plain files that hold (or lack) the names; nothing is started.
const standIn = (text: string): { dir: string; path: string } => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-names-'));
  const path = join(dir, 'codex');
  writeFileSync(path, text);
  chmodSync(path, 0o755);
  return { dir, path };
};

test('the guard names the places of Claude Code, Codex, OpenCode and agy', () => {
  assert.deepEqual(Object.keys(KNOWN_NAMES).sort(), ['agy', 'claude', 'codex', 'opencode']);
  assert.ok(KNOWN_NAMES.codex!.includes('app-server-control'));
});

test('a program that holds every name has none gone', async () => {
  const { dir, path } = standIn(`xx ${KNOWN_NAMES.codex!.join(' ')} yy`);
  try {
    assert.deepEqual(await goneNames(path, KNOWN_NAMES.codex!), []);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('a name that is missing is told, the others are not', async () => {
  const names = KNOWN_NAMES.codex!;
  const { dir, path } = standIn(names.slice(1).join(' '));
  try {
    assert.deepEqual(await goneNames(path, names), [names[0]]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('a name split across two reads is still found', async () => {
  const { dir, path } = standIn(`${'a'.repeat(64 * 1024 - 3)}needle${'b'.repeat(10)}`);
  try {
    assert.deepEqual(await goneNames(path, ['needle']), []);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('the Coding page list says which names of an agent are gone', async () => {
  const terminals = new Terminals({
    folders: () => [],
    record: { open: async () => '', close: async () => {} },
    startHost: () => {
      throw new Error('no host');
    },
    guard: (c) => c,
    hasProgram: () => true,
    installed: () => true,
    gone: async (agent) => (agent.id === 'codex' ? ['app-server-control'] : []),
  });
  const { agents } = await terminals.list();
  assert.deepEqual(agents.find((a) => a.id === 'codex')?.gone, ['app-server-control']);
  assert.equal(agents.find((a) => a.id === 'claude')?.gone, undefined);
});

// The Codex of the ChatGPT app: a short start script beside the program, so the names stand in the program only.
const started = (script: string, program: string) => {
  const { dir } = standIn(script);
  mkdirSync(join(dir, 'app'));
  writeFileSync(join(dir, 'app', 'codex'), program);
  const codex = TERMINAL_AGENTS.find((a) => a.id === 'codex')!;
  return goneOf(codex, { PATH: dir, HOME: dir }).finally(() => rmSync(dir, { recursive: true }));
};

test('a start script is not the program: the names are looked for in what it starts', async () => {
  const script = '#!/bin/sh\nhere=$(dirname "$0")\nexec "$here/app/codex" "$@"\n';
  const names = KNOWN_NAMES.codex!;
  assert.deepEqual(await started(script, names.join(' ')), []);
  assert.deepEqual(await started(script, names.slice(1).join(' ')), [names[0]]);
});

test('a start script that does not say where its program is accuses nothing', async () => {
  assert.deepEqual(await started('#!/usr/bin/env node\nimport("./found-at-run-time.js");\n', ''), []);
});
