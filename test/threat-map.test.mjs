// @ts-check
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { checkOutsideReaders, checkThreatMap } from '../tools/check-threat-map.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');

test('repo threat map passes checkThreatMap', () => {
  const result = checkThreatMap({ rootDir: REPO_ROOT });
  assert.equal(result.ok, true, result.errors.join('\n'));
  assert.equal(result.checkedRows, 30);
});

test('fails when a cited test file does not exist', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-threat-map-'));
  try {
    mkdirSync(join(dir, 'docs/security'), { recursive: true });
    writeFileSync(
      join(dir, 'docs/security/agentic-threats.md'),
      [
        '| Risk | Title | AISVS v1.01 | NERV Control (Source) | Test or Gap |',
        '|---|---|---|---|---|',
        '| ASI01 | Goal Hijack | `v1.01-C1.1.1` | `src/foo.ts` | `test/does-not-exist.test.ts` |',
      ].join('\n'),
    );

    const result = checkThreatMap({ rootDir: dir });
    assert.equal(result.ok, false);
    assert.match(result.errors[0], /does not exist: test\/does-not-exist\.test\.ts/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fails when a row has neither a cited test nor a named gap', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-threat-map-'));
  try {
    mkdirSync(join(dir, 'docs/security'), { recursive: true });
    writeFileSync(
      join(dir, 'docs/security/agentic-threats.md'),
      [
        '| Risk | Title | AISVS v1.01 | NERV Control (Source) | Test or Gap |',
        '|---|---|---|---|---|',
        '| LLM01 | Prompt Injection | `v1.01-C1.1.1` | `src/foo.ts` | TODO |',
      ].join('\n'),
    );

    const result = checkThreatMap({ rootDir: dir });
    assert.equal(result.ok, false);
    assert.match(result.errors[0], /neither a cited test nor a named gap/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('B-163-T01: fails when a gap row cites a closed or archived record', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-threat-map-'));
  const record = (id, status) =>
    [
      `### ${id}`,
      '',
      '**Invented**',
      '',
      '| Signal | Priority | Status | Effort |',
      '|:---:|---|---|---|',
      `| 🔴 | 🔶 P2 | ${status} | 🟡 Medium |`,
    ].join('\n');
  try {
    mkdirSync(join(dir, 'docs/security'), { recursive: true });
    mkdirSync(join(dir, 'docs/work/records'), { recursive: true });
    writeFileSync(join(dir, 'docs/work/records/F-901.md'), record('F-901', 'Open'));
    writeFileSync(join(dir, 'docs/work/records/F-903.md'), record('F-903', 'Closed'));
    writeFileSync(
      join(dir, 'docs/security/agentic-threats.md'),
      [
        '| Risk | Title | AISVS v1.01 | NERV Control (Source) | Test or Gap |',
        '|---|---|---|---|---|',
        '| ASI01 | Goal Hijack | `v1.01-C1.1.1` | `src/foo.ts` | gap, `F-901` |',
        '| ASI02 | Tool Misuse | `v1.01-C1.1.2` | `src/foo.ts` | gap, `F-902` |',
        '| ASI03 | Identity | `v1.01-C1.1.3` | `src/foo.ts` | gap, `F-903` |',
      ].join('\n'),
    );
    const result = checkThreatMap({ rootDir: dir });
    assert.equal(result.ok, false);
    assert.equal(result.errors.length, 2, result.errors.join('\n'));
    assert.match(result.errors[0], /ASI02.*F-902.*not an open record/);
    assert.match(result.errors[1], /ASI03.*F-903.*not an open record/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F-190-T01: a gap citing a JSON-and-prose record is open while the record is active', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-threat-map-'));
  try {
    mkdirSync(join(dir, 'docs/security'), { recursive: true });
    mkdirSync(join(dir, 'docs/work/records'), { recursive: true });
    writeFileSync(
      join(dir, 'docs/work/records/F-904.json'),
      JSON.stringify({ version: 1, id: 'F-904', kind: 'feature', title: 'Invented', priority: 'P2' }),
    );
    writeFileSync(join(dir, 'docs/work/records/F-904.md'), '# F-904\n\n## Issue\n\nInvented.\n');
    writeFileSync(
      join(dir, 'docs/security/agentic-threats.md'),
      [
        '| Risk | Title | AISVS v1.01 | NERV Control (Source) | Test or Gap |',
        '|---|---|---|---|---|',
        '| ASI01 | Goal Hijack | `v1.01-C1.1.1` | `src/foo.ts` | gap, `F-904` |',
      ].join('\n'),
    );
    const result = checkThreatMap({ rootDir: dir });
    assert.deepEqual(result.errors, []);
    assert.equal(result.ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F-190-T01 review: a malformed JSON record does not crash the check; an active one is open', () => {
  // check-threat-map reads only whether docs/work/records/<ID>.json exists; it never parses it.
  const dir = mkdtempSync(join(tmpdir(), 'nerv-threat-map-'));
  try {
    mkdirSync(join(dir, 'docs/security'), { recursive: true });
    mkdirSync(join(dir, 'docs/work/records'), { recursive: true });
    writeFileSync(join(dir, 'docs/work/records/F-905.json'), '{ "version": 1, "id": ');
    writeFileSync(
      join(dir, 'docs/security/agentic-threats.md'),
      [
        '| Risk | Title | AISVS v1.01 | NERV Control (Source) | Test or Gap |',
        '|---|---|---|---|---|',
        '| ASI01 | Goal Hijack | `v1.01-C1.1.1` | `src/foo.ts` | gap, `F-905` |',
      ].join('\n'),
    );
    const result = checkThreatMap({ rootDir: dir });
    assert.deepEqual(result.errors, []);
    assert.equal(result.ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('B-163-T04: a registered tool that reaches an outside source without the outside mark fails the check', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-threat-map-'));
  try {
    mkdirSync(join(dir, 'src'), { recursive: true });
    const registry = (mark) =>
      [
        'export const builtinTools: Tool[] = [',
        `  { name: 'mail.peek', effect: 'read'${mark ? ', outside: true' : ''} },`,
        "  { name: 'mail.alias', effect: 'read', outside: true },",
        "  { name: 'gmail.draft', effect: 'write-external' },",
        "  { name: 'notes.list', effect: 'read' },",
        '];',
        'function executeRaw(tool: string) {',
        '  switch (tool) {',
        "    case 'notes.list':",
        '      return [];',
        "    case 'mail.alias':",
        "    case 'mail.peek': {",
        '      return backend.gmail.read(id);',
        '    }',
        "    case 'gmail.draft': {",
        '      return backend.gmail.createDraft(input);',
        '    }',
        '  }',
        '}',
      ].join('\n');
    writeFileSync(join(dir, 'src/executors.ts'), registry(false));
    assert.deepEqual(checkOutsideReaders(dir), [
      'src/executors.ts: mail.peek reaches an outside source but is not marked outside: true in builtinTools',
    ]);
    writeFileSync(join(dir, 'src/executors.ts'), registry(true));
    assert.deepEqual(checkOutsideReaders(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('B-163-T04 review: each spelling of an outside source in an unmarked executor fails the check', () => {
  const spellings = [
    'const { gmail } = backend; return gmail.read(id);',
    'const { desktop, home } = backend; return desktop.replay(home);',
    'const {\n  browserDriver,\n} = backend; return browserDriver(9222);',
    'return backend?.gmail?.read(id);',
    "return backend['gmail'].read(id);",
    'return backend?.["desktop"].record(home);',
    'return backend.browserDriver(9222);',
    'return backend . gmail.read(id);',
    'return desktopOf( backend ).desktop.replay(home);',
    'return browserDriverFor(\n  backend, 9222);',
  ];
  const dir = mkdtempSync(join(tmpdir(), 'nerv-threat-map-'));
  try {
    mkdirSync(join(dir, 'src'), { recursive: true });
    for (const spelling of spellings) {
      writeFileSync(
        join(dir, 'src/executors.ts'),
        [
          'export const builtinTools: Tool[] = [',
          "  { name: 'mail.peek', effect: 'read' },",
          '];',
          'function executeRaw(tool: string) {',
          '  switch (tool) {',
          "    case 'mail.peek': {",
          `      ${spelling}`,
          '    }',
          '  }',
          '}',
        ].join('\n'),
      );
      assert.deepEqual(
        checkOutsideReaders(dir),
        ['src/executors.ts: mail.peek reaches an outside source but is not marked outside: true in builtinTools'],
        spelling,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
