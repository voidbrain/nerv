import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { adviseFresh, readSessionLog, type FreshContext } from '../src/session-fresh.ts';

const line = (o: object) => JSON.stringify(o);
const log = (...lines: object[]) => lines.map(line).join('\n') + '\n';

const START = '2026-01-10T08:00:00.000Z';
const NOW = Date.parse('2026-01-10T12:00:00Z');
const ctx = (over: Partial<FreshContext> = {}): FreshContext => ({
  maxCompactions: 3,
  finished: false,
  claudeVersion: '2.1.0',
  changedAfterStart: [],
  ...over,
});

const assistant = (at: string, tokens: number, version = '2.1.0', extra: object = {}) => ({
  type: 'assistant',
  timestamp: at,
  version,
  message: { usage: { input_tokens: 10, cache_read_input_tokens: tokens - 10, output_tokens: 5 } },
  ...extra,
});
const compact = (at: string) => ({ type: 'system', subtype: 'compact_boundary', timestamp: at });

describe('readSessionLog', () => {
  it('counts compactions, fullness and the start, and keeps no text', () => {
    const facts = readSessionLog(
      log(
        { type: 'user', timestamp: START, version: '2.1.0', message: { content: 'secret words' } },
        assistant('2026-01-10T09:00:00.000Z', 100_000),
        compact('2026-01-10T09:30:00.000Z'),
        compact('2026-01-10T10:00:00.000Z'),
        assistant('2026-01-10T11:00:00.000Z', 370_000),
      ),
    );
    assert.equal(facts.readable, true);
    assert.equal(facts.compactions, 2);
    assert.equal(facts.contextTokens, 370_000);
    assert.equal(facts.startedAt, START);
    assert.equal(facts.startVersion, '2.1.0');
    assert.ok(!JSON.stringify(facts).includes('secret'));
  });

  it('says a log that cannot be read is unreadable, never zero', () => {
    assert.equal(readSessionLog('not json at all\n{broken').readable, false);
    assert.equal(readSessionLog('').readable, false);
  });

  it('says a log in a form it does not know is unreadable, not fine', () => {
    assert.equal(readSessionLog(log({ hello: 'world' }, [1, 2], { kind: 'other' })).readable, false);
    assert.equal(adviseFresh(readSessionLog(log({ hello: 'world' })), ctx()).state, 'unknown');
  });

  it('skips a damaged line and still counts the rest', () => {
    const facts = readSessionLog(`${line(compact(START))}\n{oops\n${line(assistant(START, 50))}\n`);
    assert.equal(facts.readable, true);
    assert.equal(facts.compactions, 1);
  });

  it("does not count a helper agent's lines as the conversation's own fullness", () => {
    const facts = readSessionLog(
      log(
        assistant('2026-01-10T09:00:00.000Z', 120_000),
        assistant('2026-01-10T09:05:00.000Z', 900, '2.1.0', { isSidechain: true }),
      ),
    );
    assert.equal(facts.contextTokens, 120_000);
  });
});

describe('adviseFresh', () => {
  const facts = (over = {}) => ({
    readable: true,
    compactions: 0,
    contextTokens: 50_000,
    startedAt: START,
    startVersion: '2.1.0',
    ...over,
  });

  it('advises nothing for a young, small conversation', () => {
    const a = adviseFresh(facts(), ctx());
    assert.equal(a.state, 'fine');
    assert.deepEqual(a.reasons, []);
  });

  it('advises a fresh start when compacted more often than the limit', () => {
    const a = adviseFresh(facts({ compactions: 4 }), ctx());
    assert.equal(a.state, 'fresh');
    assert.match(a.reasons.join(' '), /compacted 4 times.*limit of 3/);
  });

  it('does not advise at exactly the limit', () => {
    assert.equal(adviseFresh(facts({ compactions: 3 }), ctx()).state, 'fine');
  });

  it('advises a fresh start when its task is finished', () => {
    const a = adviseFresh(facts(), ctx({ finished: true }));
    assert.equal(a.state, 'fresh');
    assert.match(a.reasons.join(' '), /task is finished/);
  });

  it('advises a fresh start when Claude Code changed after it began', () => {
    const a = adviseFresh(facts(), ctx({ claudeVersion: '2.2.0' }));
    assert.equal(a.state, 'fresh');
    assert.match(a.reasons.join(' '), /Claude Code.*2\.1\.0.*2\.2\.0/);
  });

  it('does not compare versions when the installed one is not known', () => {
    assert.equal(adviseFresh(facts(), ctx({ claudeVersion: '' })).state, 'fine');
  });

  it('names each rules, skill or settings file changed after it began', () => {
    const a = adviseFresh(facts(), ctx({ changedAfterStart: ['AGENTS.md', 'settings.json'] }));
    assert.equal(a.state, 'fresh');
    assert.match(a.reasons.join(' '), /AGENTS\.md/);
    assert.match(a.reasons.join(' '), /settings\.json/);
  });

  it('gives every reason, not only the first', () => {
    const a = adviseFresh(facts({ compactions: 9 }), ctx({ finished: true }));
    assert.equal(a.reasons.length, 2);
  });

  it('says unknown, never fine, for a log it cannot read', () => {
    const a = adviseFresh(readSessionLog('garbage'), ctx());
    assert.equal(a.state, 'unknown');
    assert.match(a.reasons.join(' '), /cannot read/);
  });

  it('still advises on a finished task even when the log is unreadable', () => {
    assert.equal(adviseFresh(readSessionLog('garbage'), ctx({ finished: true })).state, 'fresh');
  });

  it('says how long it has run', () => {
    assert.equal(adviseFresh(facts(), ctx(), NOW).runningHours, 4);
  });
});
