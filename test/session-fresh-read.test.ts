import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { readConfig } from '../src/config.ts';
import { adviceForConversation } from '../src/session-fresh-read.ts';
import { listed } from '../src/terminal-listed.ts';

const ID = '11111111-2222-3333-4444-555555555555';
const START = '2026-01-10T08:00:00.000Z';
const line = (o: object) => JSON.stringify(o);
const compact = { type: 'system', subtype: 'compact_boundary', timestamp: '2026-01-10T09:00:00.000Z' };

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fresh-'));
  mkdirSync(join(root, 'projects', '-some-folder'), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const writeLog = (...lines: object[]) =>
  writeFileSync(join(root, 'projects', '-some-folder', `${ID}.jsonl`), lines.map(line).join('\n') + '\n');
const base = () => ({
  root: join(root, 'projects'),
  maxCompactions: 1,
  finished: false,
  claudeVersion: '',
  watched: [] as string[],
});

describe('freshMaxCompactions setting', () => {
  it('takes a whole number from 0 and refuses other values', () => {
    const write = (freshMaxCompactions: unknown) =>
      writeFileSync(
        join(root, 'config.json'),
        JSON.stringify({
          port: 4317,
          language: 'en',
          timeZone: 'Europe/Rome',
          models: { local: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'm' } },
          base: { id: 'NERV-01', name: 'NERV-01' },
          freshMaxCompactions,
        }),
      );
    write(5);
    assert.equal(readConfig(root).freshMaxCompactions, 5);
    for (const bad of [-1, 2.5, '3', null]) {
      write(bad);
      assert.throws(() => readConfig(root), /freshMaxCompactions/, JSON.stringify(bad));
    }
  });
});

describe('adviceForConversation', () => {
  it('reads the log of a conversation by its ID, wherever its folder is', () => {
    writeLog({ type: 'user', timestamp: START }, compact, compact);
    const a = adviceForConversation(ID, base());
    assert.equal(a.state, 'fresh');
    assert.match(a.reasons.join(' '), /compacted 2 times.*limit of 1/);
  });

  it('says unknown when there is no log for the ID', () => {
    const a = adviceForConversation(ID, base());
    assert.equal(a.state, 'unknown');
  });

  it('names a watched file that changed after the conversation began', () => {
    writeLog({ type: 'user', timestamp: START });
    const rules = join(root, 'CLAUDE.md');
    const old = join(root, 'OLD.md');
    writeFileSync(rules, 'x');
    writeFileSync(old, 'x');
    utimesSync(rules, new Date('2026-01-11T00:00:00Z'), new Date('2026-01-11T00:00:00Z'));
    utimesSync(old, new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'));
    const a = adviceForConversation(ID, { ...base(), watched: [rules, old, join(root, 'missing.md')] });
    assert.equal(a.state, 'fresh');
    assert.match(a.reasons.join(' '), /CLAUDE\.md changed after it began/);
    assert.ok(!a.reasons.join(' ').includes('OLD.md'));
  });

  it('reaches the list a terminal shows', () => {
    writeLog({ type: 'user', timestamp: START }, compact, compact);
    const entry = { id: 't1', folder: 'f', label: 'l', started: START, agent: 'claude', conversation: ID };
    const view = listed(entry, true, 0, undefined, adviceForConversation(ID, base()));
    assert.equal(view.fresh?.state, 'fresh');
    assert.equal(listed(entry, true, 0).fresh, undefined);
  });
});
