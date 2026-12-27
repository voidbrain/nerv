// F-185-T25: how the page says a step's and a batch's model tier, in English and Italian. Invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RunSettings } from '../src/queue-runs.ts';
import { cardWords, tierTitle, withTier } from '../web/src/step-tier-words.ts';

const settings = (runner: string, model = 'default') =>
  ({ queues: 1, runs: [{ runner, model, start: 'now' }] }) as unknown as RunSettings;
const lead = (tier: 'small' | 'middle' | 'strong' | null, s: RunSettings, language: 'en' | 'it' = 'en', queue = 1) =>
  withTier({ note: 'as it was' }, { queue, tier }, s, 0, language);

describe('F-185-T25 the words of a model tier', () => {
  it('a step says its tier, and nothing when it has none', () => {
    assert.equal(cardWords('strong', 'en', ['code', 'to do']), 'code · to do · strong tier');
    assert.equal(cardWords('small', 'it', []), 'livello piccolo');
    assert.equal(cardWords(null, 'en', ['code', 'to do']), 'code · to do');
    assert.equal(cardWords(undefined, 'en', []), '');
    assert.equal(tierTitle('middle', 'en'), 'Model tier: middle');
    assert.equal(tierTitle('middle', 'it'), 'Livello del modello: medio');
  });

  it("a batch says its tier and its queue's model for it", () => {
    assert.deepEqual(lead('small', settings('antigravity')), {
      noteLead: 'Model tier: small · gemini-4-hydrogen-medium',
      note: 'as it was',
    });
  });

  it('the model the owner chose for the queue is the one named', () => {
    assert.equal(
      lead('strong', settings('claude', 'claude-haiku-5-5')).noteLead,
      'Model tier: strong · claude-haiku-5-5',
    );
  });

  it('an agent without a model for the tier says that its default runs', () => {
    assert.equal(lead('small', settings('codex')).noteLead, "Model tier: small · the agent's default");
    assert.equal(
      lead('small', settings('codex'), 'it').noteLead,
      "Livello del modello: piccolo · predefinito dell'agente",
    );
  });

  it('a queue without a run names no model', () => {
    assert.equal(lead('small', settings('codex'), 'en', 7).noteLead, 'Model tier: small');
  });

  it('a batch without a tier, or with a first line of its own, is as before', () => {
    const own = { noteLead: 'Steps finished', note: 'lands soon' };
    assert.deepEqual(lead(null, settings('claude')), { note: 'as it was' });
    assert.deepEqual(withTier(own, { queue: 1, tier: 'small' }, settings('claude'), 0, 'en'), own);
  });
});
