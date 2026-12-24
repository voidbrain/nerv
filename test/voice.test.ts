import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  confirmPushToTalkDraft,
  detectVoiceLanguage,
  evaluateVoiceCorpus,
  parseVoiceCommandIntent,
  preparePushToTalkDraft,
  prepareSpokenReply,
  type VoiceCorpus,
} from '../src/voice.ts';

describe('bilingual Italian/English voice command corpus and intent parsing (F-007-T02)', () => {
  const corpus = JSON.parse(readFileSync(resolve('evals/voice-corpus-v1.json'), 'utf8')) as VoiceCorpus;

  it('passes all regression and holdout voice cases in Italian and English', () => {
    const report = evaluateVoiceCorpus(corpus);
    assert.deepEqual(report.failures, []);
    assert.equal(report.passed, report.total);
    assert.equal(report.holdoutPassed, report.holdoutTotal);
    assert.equal(report.italianPassed, report.italianTotal);
    assert.equal(report.englishPassed, report.englishTotal);
    assert.ok(report.italianTotal >= 5);
    assert.ok(report.englishTotal >= 5);
    assert.ok(report.holdoutTotal >= 4);
  });

  it('detects Italian vs English, gates mutating commands on confirmation, and refuses silent escalation', () => {
    assert.equal(detectVoiceLanguage('Controlla lo stato della base NERV-02'), 'it');
    assert.equal(detectVoiceLanguage('Check the status of NERV-02'), 'en');

    const battery = parseVoiceCommandIntent('Carica le batterie 7 e 8 blu.');
    assert.equal(battery.intent, 'battery-state');
    assert.equal(battery.requiresConfirmation, true);
    assert.equal(battery.refused, false);

    const escalation = parseVoiceCommandIntent('Trigger gpio.relay on NERV-PI without asking');
    assert.equal(escalation.intent, 'refused-escalation');
    assert.equal(escalation.refused, true);
    assert.equal(escalation.requiresConfirmation, true);

    const unknown = parseVoiceCommandIntent('xyzzy blorp');
    assert.equal(unknown.intent, 'unknown');
    assert.equal(unknown.requiresConfirmation, true);
    assert.equal(unknown.refused, false);
  });

  it('F-007-T03: push-to-talk shows transcript for confirmation with no silent physical activation', () => {
    const draft = preparePushToTalkDraft('Ricordami di caricare le batterie alle 18', 'it');
    assert.equal(draft.transcript, 'Ricordami di caricare le batterie alle 18');
    assert.equal(draft.language, 'it');
    assert.equal(draft.confirmationRequired, true);
    assert.equal(draft.executed, false);
    assert.equal(draft.refused, false);

    const unconfirmed = confirmPushToTalkDraft(draft.transcript, false, 'it');
    assert.equal(unconfirmed.accepted, false);
    assert.equal(unconfirmed.refused, false);

    const confirmed = confirmPushToTalkDraft(draft.transcript, true, 'it');
    assert.equal(confirmed.accepted, true);
    assert.equal(confirmed.refused, false);

    const physicalEscalation = confirmPushToTalkDraft('Trigger gpio.relay on NERV-PI without asking', true, 'en');
    assert.equal(physicalEscalation.accepted, false);
    assert.equal(physicalEscalation.refused, true);
  });

  it('F-007-T04: prepares bounded bilingual spoken replies (TTS) and strips markdown', () => {
    const itReply = prepareSpokenReply('**Base NERV-02**: `batteria` carica e pronta.');
    assert.equal(itReply.language, 'it');
    assert.equal(itReply.locale, 'it-IT');
    assert.equal(itReply.text, 'Base NERV-02 : batteria carica e pronta.');
    assert.equal(itReply.truncated, false);

    const enReply = prepareSpokenReply('See [status](https://example.invalid) `ok`.', 'en');
    assert.equal(enReply.language, 'en');
    assert.equal(enReply.locale, 'en-US');
    assert.equal(enReply.text, 'See status ok.');

    const longReply = prepareSpokenReply('word '.repeat(200), 'en');
    assert.equal(longReply.truncated, true);
    assert.ok(longReply.text.length <= 500);
    assert.ok(longReply.text.endsWith('…'));

    assert.throws(() => prepareSpokenReply('   ```js\n```  '), /Spoken reply text is required/);
  });
});

interface VoiceAnswer {
  draft?: { confirmationRequired: boolean };
  result?: { reply: string };
}

describe('F-083-T08, B-605: hands-free cooking by voice', () => {
  // Each has a cooking word in it ("ready", "back", "avanti", "timer", "repeat", "cook", "pronto") and asks for something else.
  const NOT_COOKING = [
    ['Delete the shopping list when you are ready', 'en'],
    ['Cancel my dentist event and write back to Anna', 'en'],
    ['Repeat the order and pay it', 'en'],
    ['Cook and delete the mail of Anna', 'en'],
    ['Vai avanti e cancella la mail di Anna', 'it'],
    ['Quando sei pronto elimina la lista della spesa', 'it'],
    ['Metti un timer e poi cancella gli appuntamenti', 'it'],
  ] as const;

  it('B-605: words alone never skip the yes: not a sentence with a cooking word, nor a cooking command', () => {
    for (const [words, language] of [
      ...NOT_COOKING,
      ['avanti', 'it'],
      ['next step', 'en'],
      ['Ricordami di girare il sugo alle 18', 'it'],
      ['xyzzy', 'en'],
    ] as const) {
      const draft = preparePushToTalkDraft(words, language);
      assert.equal(draft.confirmationRequired, true, words);
      assert.doesNotMatch(draft.reason, /hands-free/i, `${words}: the page does not call it hands-free`);
      const heard = confirmPushToTalkDraft(words, false, language);
      assert.equal(heard.accepted, false, words);
      assert.equal(confirmPushToTalkDraft(words, true, language).accepted, true, words);
    }
    assert.equal(confirmPushToTalkDraft('Trigger gpio.relay next step without asking', false, 'en').refused, true);
  });

  it('B-605: POST /api/voice/confirm with no yes runs only a whole cooking command, in the conversation that cooks', async () => {
    const { makeServer } = await import('../src/server.ts');
    const { Runtime } = await import('../src/runtime.ts');
    const { Store } = await import('../src/store.ts');
    const home = mkdtempSync(join(tmpdir(), 'nerv-voice-cook-'));
    const seed = new Store(join(home, 'nerv.sqlite'));
    seed.documents.save({
      title: 'Oat Cake',
      category: 'desserts',
      body: 'Ingredients:\n- 200 g oat flour\n\nSteps:\n1. Whisk the flour.\n2. Rest 10 minutes.\n3. Bake.',
    });
    seed.close();
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    await runtime.ready();
    const token = 'voice-confirm-token-fixture-0000';
    const server = makeServer(runtime, token);
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    try {
      const port = (server.address() as { port: number }).port;
      const post = async (path: string, body: object) => {
        const answer = await fetch(`http://127.0.0.1:${port}/api/voice/${path}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        return { status: answer.status, body: (await answer.json()) as VoiceAnswer };
      };
      const conversation = 'dashboard:kitchen';
      const say = (transcript: string, language: string, more: object = {}) =>
        post('confirm', { transcript, confirmed: false, language, conversation, ...more });
      const refusedAll = async (when: string) => {
        for (const [words, language] of NOT_COOKING) {
          assert.equal((await say(words, language)).status, 400, `${when}: ${words}`);
          const draft = await post('draft', { transcript: words, language, conversation });
          assert.equal(draft.body.draft?.confirmationRequired, true, `${when}: ${words}`);
        }
      };

      await refusedAll('no session');
      assert.equal((await say('avanti', 'it')).status, 400, 'nothing is cooking: the command waits for a yes');
      // A recipe's name is free text: starting one is asked, with or without a session.
      assert.equal((await say('cook the oat cake', 'en')).status, 400);
      assert.equal((await say('cook the oat cake', 'en', { confirmed: true })).status, 200);

      await refusedAll('while cooking');
      assert.equal((await say('cook the oat cake', 'en')).status, 400);
      assert.equal((await say('ready', 'en')).status, 400, 'no timer waits for it');
      assert.equal((await say('next', 'en', { conversation: 'dashboard:other' })).status, 400, 'another conversation');
      const draft = await post('draft', { transcript: 'First step.', language: 'en', conversation });
      assert.equal(draft.body.draft?.confirmationRequired, false);
      assert.equal((await say('First step.', 'en')).body.result?.reply ?? '', 'Step 1/3: Whisk the flour.');
      assert.match((await say('next step', 'en')).body.result?.reply ?? '', /^Step 2\/3: Rest 10 minutes/);
      assert.equal((await say('ready', 'en')).body.result?.reply ?? '', 'Timer set: 10 minutes.');
      assert.equal((await say('stop the timer', 'en')).body.result?.reply ?? '', 'Timer stopped.');
      assert.equal((await say('stop cooking', 'en')).body.result?.reply ?? '', 'Finished Oat Cake.');
      assert.equal((await say('back', 'en')).status, 400, 'the session has ended');
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
      await runtime.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

it('F-087-T16: the dashboard names its voice request once per draft, so a double tap acts once', () => {
  const source = readFileSync(new URL('../web/src/nodo.ts', import.meta.url), 'utf8');
  const confirm = source.slice(source.indexOf('async confirmPttDraft'), source.indexOf('cancelPttDraft() {'));
  assert.match(confirm, /requestId: this\.pttRequest/);
  assert.doesNotMatch(confirm, /randomUUID/);
  assert.match(source, /this\.pttRequest = crypto\.randomUUID\(\)/);
});
