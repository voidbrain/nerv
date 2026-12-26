// F-130-T08: the Comms chat's words and answers, the same as the old dashboard's live.js. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMMAND_CATALOG } from '../src/chat-command.ts';
import {
  composerCommands,
  failureLine,
  freshLine,
  isCommand,
  newConversationId,
  pendingLine,
  replyLines,
  notShownYet,
  rememberedLines,
  savedConversation,
  speaker,
  withContext,
} from '../src/comms-view.ts';

test('the command catalog becomes composer commands in the page language; malformed entries are left out', () => {
  const en = composerCommands({ commands: COMMAND_CATALOG }, 'en');
  assert.equal(en.length, COMMAND_CATALOG.length);
  assert.deepEqual(en[0], { name: 'help', usage: '/help', summary: 'List available commands', hasArgs: false });
  assert.equal(en.find((c) => c.name === 'why')?.hasArgs, true);
  assert.equal(composerCommands({ commands: COMMAND_CATALOG }, 'it')[0].summary, 'Elenca i comandi disponibili');
  assert.deepEqual(composerCommands({ commands: [{ name: 1 }, null, { name: 'x' }] }, 'en'), []);
  assert.deepEqual(composerCommands(null, 'en'), []);
  assert.deepEqual(composerCommands({ commands: 'help' }, 'en'), []);
});

test('a slash command is checked, a request is planned', () => {
  assert.equal(isCommand('/status'), true);
  assert.equal(isCommand('ask NERV-02 /status'), true);
  assert.equal(isCommand('summarise my mail'), false);
  assert.deepEqual(pendingLine('/cards', 'en'), { who: 'misato', text: 'Checking command…', tone: 'none' });
  assert.equal(pendingLine('ciao', 'it').text, 'Misato sta pianificando');
});

test('answers: a command reply comes from Maya, a dispatched one names the base, cards that wait are said', () => {
  assert.deepEqual(replyLines({ command: true, reply: 'Available commands: …', steps: [], waiting: [] }, 'en'), [
    { who: 'maya', text: 'Available commands: …', tone: 'ok' },
  ]);
  assert.deepEqual(replyLines({ command: true, error: 'Unknown command' }, 'en'), [
    { who: 'maya', text: 'Unknown command', tone: 'danger' },
  ]);
  assert.equal(replyLines({ command: true }, 'it')[0].text, 'Nessun risultato del comando');
  assert.deepEqual(replyLines({ base: { name: 'NERV-02' }, reply: 'Done.', waiting: [{}] }, 'en'), [
    {
      who: 'misato',
      text: "Done. · answered by NERV-02; decide its card in Misato's apartment or on NERV-02's dashboard",
      tone: 'ok',
    },
  ]);
  assert.deepEqual(replyLines({ base: { name: 'NERV-02' }, error: 'offline' }, 'en'), [
    { who: 'misato', text: 'Could not finish: offline · answered by NERV-02', tone: 'danger' },
  ]);
  assert.deepEqual(replyLines({ sortieId: 'S-1', reply: 'Here is the summary.', waiting: [{}, {}] }, 'en'), [
    { who: 'misato', text: 'Here is the summary.', tone: 'ok' },
    { who: 'misato', text: "2 card(s) wait for you in Misato's apartment.", tone: 'warn' },
  ]);
  assert.deepEqual(replyLines({ sortieId: 'S-1', error: 'model offline' }, 'it'), [
    { who: 'misato', text: 'Non è riuscita a finire: model offline', tone: 'danger' },
  ]);
  assert.deepEqual(replyLines(null, 'en'), []);
});

test('failures, a fresh conversation and the speakers in both languages', () => {
  assert.deepEqual(failureLine('Service not reached.', 'en'), {
    who: 'misato',
    text: 'Misato could not answer: Service not reached.',
    tone: 'danger',
  });
  assert.equal(freshLine('it').text, 'Nuova conversazione: Misato non vede più i messaggi precedenti.');
  assert.equal(freshLine('en').who, 'maya');
  assert.deepEqual(
    (['you', 'misato', 'maya'] as const).map((w) => speaker(w, 'it')),
    ['Tu', 'Misato', 'Maya'],
  );
  assert.equal(speaker('you', 'en'), 'You');
});

test('the conversation id: a kept one is reused only when valid; a new one is dashboard:<base36>', () => {
  assert.equal(savedConversation('dashboard:ab12'), 'dashboard:ab12');
  assert.equal(savedConversation('dashboard:AB'), null);
  assert.equal(savedConversation('telegram:1'), null);
  assert.equal(savedConversation(null), null);
  const id = newConversationId(new Uint8Array([0, 35, 255]));
  assert.equal(id, 'dashboard:000z73');
  assert.equal(savedConversation(id), id);
});

test('F-250-T01: what Misato still sees reads as it was said', () => {
  assert.deepEqual(rememberedLines({ exchanges: [{ request: 'when?', reply: 'Soon.' }, { request: 'thanks' }] }), [
    { who: 'you', text: 'when?', tone: 'none' },
    { who: 'misato', text: 'Soon.', tone: 'ok' },
    { who: 'you', text: 'thanks', tone: 'none' },
  ]);
  assert.deepEqual(rememberedLines(null), []);
});

test('F-164-T57: the Workshop chat sends the selected step as an About line before the message, a command as typed', () => {
  assert.equal(
    withContext('when will the fix be on?', 'nerv:F-164-T49'),
    'About: nerv:F-164-T49\nwhen will the fix be on?',
  );
  assert.equal(withContext('what step is the counter panel?', ''), 'what step is the counter panel?');
});

test('B-563: what was read is shown once, and the same words said twice both stay', () => {
  const read = rememberedLines({
    exchanges: [
      { request: 'again', reply: 'Yes.', sortieId: 'S-1' },
      { request: 'again', reply: 'Yes.', sortieId: 'S-2' },
      { request: 'again', sortieId: 'S-3' },
    ],
  });
  const you = (exchange?: string) => ({ who: 'you' as const, text: 'again', tone: 'none' as const, exchange });
  const reply = (text: string, exchange: string) => ({ who: 'misato' as const, text, tone: 'ok' as const, exchange });
  const left = (...shown: Parameters<typeof notShownYet>[1][number][]) =>
    notShownYet(read, shown).map((l) => l.exchange);
  assert.deepEqual(left(), ['S-1', 'S-1', 'S-2', 'S-2', 'S-3']);
  assert.deepEqual(left(you('S-2'), reply('Yes.', 'S-2')), ['S-1', 'S-1', 'S-3'], 'answered here');
  assert.deepEqual(left(you('S-2'), reply('Yes. · answered by Alpha', 'S-2')), ['S-1', 'S-1', 'S-3'], 'by a base');
  assert.deepEqual(left(you()), ['S-1', 'S-1', 'S-2', 'S-2'], 'the one that waits');
  assert.deepEqual(left(you(), you()), ['S-1', 'S-1', 'S-2', 'S-2'], 'an answered one is never taken for it');
  assert.deepEqual(left(you('')), ['S-1', 'S-1', 'S-2', 'S-2', 'S-3'], 'a request that failed has none');
  // An answer to her question belongs to the first request: those words stay.
  assert.deepEqual(left({ ...you('S-1'), text: 'the red one' }, reply('Yes.', 'S-1')), ['S-1', 'S-2', 'S-2', 'S-3']);
});
