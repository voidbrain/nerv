import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  codingPilots,
  offeredPilots,
  pilotCallVerdict,
  pilotMayUseWeb,
  pilotTools,
  type CodingPilot,
} from '../src/coding-pilots.ts';
import { buildAgentCommand } from '../src/coding-agents.ts';
import { jobTools } from '../src/job-tools.ts';

const WT = '/work/job-x';
const pilot = (id: string, own?: Record<string, unknown>): CodingPilot => {
  const found = codingPilots(own).pilots.find((p) => p.id === id);
  assert.ok(found, id);
  return found;
};
const only = (rights: string[], runner = 'claude') =>
  pilot('x', { x: { name: 'X', runner, model: 'default', rights, takes: ['ordinary'] } });
const ok = (p: CodingPilot, tool: string, input: Record<string, unknown> = {}) =>
  pilotCallVerdict(p, tool, input, WT).ok;

describe('F-193-T19 the rights of a pilot are enforced before each call', () => {
  it('refuses a pilot without read every Read', () => {
    const p = only(['change']);
    assert.equal(ok(p, 'Read', { file_path: `${WT}/a.ts` }), false);
    assert.equal(ok(only(['read']), 'Read', { file_path: `${WT}/a.ts` }), true);
  });

  it('refuses a pilot without search Glob and Grep', () => {
    const p = only(['read']);
    assert.equal(ok(p, 'Grep', { pattern: 'a', path: WT }), false);
    assert.equal(ok(p, 'Glob', { pattern: '*.ts', path: WT }), false);
    assert.equal(ok(only(['search']), 'Grep', { pattern: 'a', path: WT }), true);
  });

  it('refuses a pilot without change Edit and Write', () => {
    const p = only(['read', 'search', 'commands', 'tests']);
    assert.equal(ok(p, 'Edit', { file_path: `${WT}/a.ts` }), false);
    assert.equal(ok(p, 'Write', { file_path: `${WT}/a.ts` }), false);
    assert.equal(ok(only(['change']), 'Write', { file_path: `${WT}/a.ts` }), true);
  });

  it('refuses a pilot without commands or tests every Bash call, and one with only tests any other command', () => {
    assert.equal(ok(only(['read', 'change']), 'Bash', { command: 'npm test' }), false);
    const testing = only(['tests']);
    assert.equal(ok(testing, 'Bash', { command: 'npm test' }), true);
    assert.equal(ok(testing, 'Bash', { command: 'npm run lint' }), false);
    assert.equal(ok(only(['commands']), 'Bash', { command: 'npm run lint' }), true);
  });

  it('refuses a pilot without the web WebSearch and WebFetch, and a pilot with it may use them', () => {
    const p = only(['read', 'search']);
    assert.equal(pilotMayUseWeb(p), false);
    assert.equal(ok(p, 'WebSearch', { query: 'a' }), false);
    assert.equal(ok(p, 'WebFetch', { url: 'https://example.com' }), false);
    assert.equal(pilotMayUseWeb(pilot('scout')), true);
    assert.equal(ok(pilot('scout'), 'WebSearch', { query: 'a' }), true);
  });

  it('refuses a pilot without helper the search helper', () => {
    const call = { subagent_type: 'Explore' };
    assert.equal(ok(only(['read']), 'Agent', call), false);
    assert.equal(ok(only(['helper']), 'Agent', call), true);
  });

  it('never gives more than a job may do, whatever the rights ask', () => {
    const all = only(['read', 'search', 'web', 'change', 'commands', 'tests', 'helper']);
    assert.equal(ok(all, 'Read', { file_path: '/etc/passwd' }), false);
    assert.equal(ok(all, 'Bash', { command: 'curl https://example.com' }), false);
    assert.equal(ok(all, 'Agent', { subagent_type: 'general-purpose' }), false);
    assert.equal(ok(all, 'Skill', {}), false);
  });

  it('starts a program with only the tools of the rights', () => {
    const job = jobTools(undefined);
    assert.deepEqual(pilotTools(pilot('reviewer'), job), ['Read', 'Glob', 'Grep', 'Bash']);
    assert.ok(!pilotTools(pilot('reviewer'), job).includes('Edit'));
    assert.ok(pilotTools(pilot('scout'), job).includes('WebSearch'));
    assert.ok(!pilotTools(pilot('builder'), job).includes('WebSearch'));
  });

  it("starts the program with the pilot's tools and its rights in the hook", () => {
    const { args } = buildAgentCommand('claude', { prompt: 'x', worktree: WT, pilot: pilot('reviewer') });
    assert.equal(args[args.indexOf('--tools') + 1], 'Read,Glob,Grep,Bash');
    const settings = args[args.indexOf('--settings') + 1];
    assert.match(settings, /"rights\\":\[\\"read\\",\\"search\\",\\"tests\\"\]/);
    assert.match(settings, /Edit\|Write\|WebSearch\|WebFetch/);
    const plain = buildAgentCommand('claude', { prompt: 'x', worktree: WT }).args;
    assert.doesNotMatch(plain[plain.indexOf('--settings') + 1], /rights/);
  });

  it('does not offer a program without a tool list for a pilot it cannot keep the rights of', () => {
    const list = codingPilots({
      reader: { name: 'Reader', runner: 'codex', model: 'default', rights: ['read', 'search'], takes: ['explain'] },
    }).pilots;
    const ids = offeredPilots(list).map((p) => p.id);
    assert.ok(!ids.includes('reader'));
    assert.ok(ids.includes('fixer'));
    assert.ok(ids.includes('reviewer'));
  });
});
