// F-185-T25: how the page says a step's and a batch's model tier, in English and Italian. Invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RunSettings } from '../src/queue-runs.ts';
import { cardWords, tierLevel, tierTitle, withTier } from '../web/src/step-tier-words.ts';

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
      note: 'as it was',
      level: { value: 1, label: 'small tier · gemini-4-hydrogen-medium' },
    });
  });

  it('the model the owner chose for the queue is the one named', () => {
    assert.equal(lead('strong', settings('claude', 'claude-haiku-5-5')).level?.label, 'strong tier · claude-haiku-5-5');
  });

  it('an agent without a model for the tier says that its default runs', () => {
    assert.equal(lead('small', settings('codex')).level?.label, "small tier · the agent's default");
    assert.equal(lead('small', settings('codex'), 'it').level?.label, "livello piccolo · predefinito dell'agente");
  });

  it('a queue without a run names no model', () => {
    assert.equal(lead('small', settings('codex'), 'en', 7).level?.label, 'small tier');
  });

  it('a batch without a tier is as before', () => {
    assert.deepEqual(lead(null, settings('claude')), { note: 'as it was' });
  });

  it('a band whose first line is its own keeps it, the tier on a line apart', () => {
    const own = { noteLead: 'Steps finished', note: 'lands soon' };
    assert.deepEqual(withTier(own, { queue: 1, tier: 'small' }, settings('claude'), 0, 'en'), {
      ...own,
      level: { value: 1, label: 'small tier · claude-haiku-5-5' },
    });
  });

  it('the bars are one, two or three of three, with the whole words', () => {
    assert.deepEqual(tierLevel('small', 'en'), { value: 1, label: 'Model tier: small' });
    assert.deepEqual(tierLevel('middle', 'it'), { value: 2, label: 'Livello del modello: medio' });
    assert.deepEqual(tierLevel('strong', 'en'), { value: 3, label: 'Model tier: strong' });
    assert.equal(tierLevel(null, 'en'), undefined);
    assert.equal(tierLevel(undefined, 'en'), undefined);
  });

  it('a started batch says what its start card says, whatever the setting is now', () => {
    const of = (card: { tier: 'small' | null; model: string } | undefined, told = true, zone = 'running') =>
      withTier({}, { queue: 1, tier: 'strong', zone }, settings('claude'), 0, 'en', { card, told }).level?.label;
    assert.equal(of({ tier: 'small', model: 'claude-haiku-5-5' }), 'small tier · claude-haiku-5-5');
    assert.equal(of({ tier: null, model: 'default' }), undefined);
    assert.equal(
      of({ tier: 'small', model: 'claude-haiku-5-5' }, true, 'queued'),
      'strong tier · claude-opus-5-6',
      'the card is not the next batch’s',
    );
    assert.equal(of(undefined), 'strong tier · claude-opus-5-6');
    assert.equal(of(undefined, false), "strong tier · the agent's default", 'its Save did not say the words');
  });
});
