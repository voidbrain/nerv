// F-256-T18: what the lander, the reviews and the updater say comes out whole in Italian, reasons included. The words of
// those parts are read from their sources, so a new one with no Italian fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { landingNotice, runNotice } from '../src/lander-words.ts';
import { Lander } from '../src/lander.ts';
import { inItalian, inLanguage, PHRASES } from '../src/notice-italian.ts';
import type { ReviewRow } from '../src/pr-reviews.ts';
import { missingReview } from '../src/review-gate.ts';
import { budgetNotice, failedNotice, lateNotice, manyNotice } from '../src/review-words.ts';

test('every phrase has its Italian with the same gaps, and is found again', () => {
  for (const [en, it] of PHRASES) {
    const gaps = (s: string) => [...s.matchAll(/\{\d\}/g)].map(String).sort();
    assert.deepEqual(gaps(en), gaps(it), en);
    const filled = (s: string) => s.replace(/\{(\d)\}/g, 'x$1');
    assert.equal(inItalian(filled(en)), filled(it), en);
  }
  assert.equal(inLanguage('changes requested', 'en'), 'changes requested');
  assert.equal(inItalian('invented words'), 'invented words');
});

test('a notice with its reasons, one inside the other', () => {
  assert.equal(
    inItalian(landingNotice({ repo: 'alpha', pr: 1, reason: 'check failed: build' }, null)),
    'alpha#1 (di nessun job di codice) non è stata integrata: controllo fallito: build.',
  );
  assert.equal(
    inItalian(runNotice('alpha', 3, [1], [2])),
    'Il lander per alpha ha integrato #1; non integrate: #2 (uscita 3: un controllo è fallito).',
  );
  assert.equal(
    inItalian('NERV is back at aaa: with bbb, The page does not answer: HTTP 500. No queue starts anything any more.'),
    'NERV è tornato a aaa: con bbb, La pagina non risponde: HTTP 500. Nessuna coda avvia più niente.',
  );
});

test('what the lander says of a pull request, with where its repair is', () => {
  for (const [en, it] of [
    ['a check known to be unsteady runs once more', 'un controllo noto per essere instabile gira ancora una volta'],
    ['given to the lander', 'affidata al lander'],
    [
      'check failed: build; the project keeper has it repaired',
      'controllo fallito: build; la fa riparare il custode del progetto',
    ],
  ] as const)
    assert.equal(inItalian(en), it);
});

test('the notices of the reviews and of the lander are in the owner’s language', () => {
  const row = { repo: 'alpha', pr: 1, tries: 3, note: 'the reader was not done in 25 minutes' } as ReviewRow;
  for (const words of [lateNotice(row, 'it'), failedNotice(row, 'it'), manyNotice('late', [row], 'it')])
    assert.match(words, /il lettore non ha finito in 25 minuti/);
  assert.match(budgetNotice(26e6, 25e6, 'it'), /ultime 24 ore hanno usato 26 milioni di token, più dei 25/);
  // One try is said as one.
  const once = { ...row, tries: 1 };
  assert.match(failedNotice(once, 'en'), /^The review of alpha#1 failed: the reader was not done/);
  assert.match(failedNotice(once, 'it'), /^La revisione di alpha#1 non è riuscita: il lettore non ha finito/);
  assert.match(failedNotice(row, 'en'), /failed in 3 tries/);
  const now = new Date('2030-01-08T09:00:00Z');
  const missing = (tries: number) => missingReview({ ...row, tries, state: 'failed' }, undefined, now);
  assert.match(missing(1), /^its review failed: the reader/);
  assert.match(missing(2), /^its review failed 2 times: the reader/);
  assert.equal(inItalian(missing(1)), 'la sua revisione non è riuscita: il lettore non ha finito in 25 minuti');
  const said: string[] = [];
  const db = new DatabaseSync(':memory:');
  const lander = new Lander({ db, checkout: () => '/x', notify: (m) => void said.push(m), language: () => 'it' });
  db.prepare("INSERT INTO landing_notices(repo,prs,wait,level,message) VALUES('alpha','[1]',0,'info',?)").run(
    landingNotice({ repo: 'alpha', pr: 1, reason: 'changes requested' }, 'job-1'),
  );
  lander.resume();
  lander.stop();
  assert.deepEqual(said, ['alpha#1 (job di codice job-1) non è stata integrata: sono chieste modifiche.']);
});

/** Where a reason or a notice is written in a source, each with the sources it is read from. */
const PLACES: [RegExp, string[]][] = [
  [/\bNoVerdict\(\s*(?:why \?\? )?(['"`])(.+?)\1/g, ['review-run', 'review-jobs']],
  [/throw new Error\((['"`])(its .+?)\1/g, ['review-run']],
  [/return (['"`])([a-zA-Z{$].* .*?)\1;/g, ['review-start', 'review-gate', 'landing-service', 'landing-prs']],
  [/\bno\((['"`])(.+?)\1/g, ['review-gate']],
  [/\bnone\(repo, (['"`])(.+?)\1/g, ['landing-service']],
  [/said\((['"`])(.+?)\1/g, ['updater-units']],
  [/wrong\.push\((['"`])([^$].+?|\$\{repo\}.+?)\1/g, ['updater-units']],
  [/(?:notify|end)\((?:'\w+', )?(['"`])(.+?)\1/g, ['updater-role']],
  [/return (['"`])(I[a-z]+ .+?)\1;/g, ['updater-units', 'updater-start']],
  [/(?:\bwaits\(|\bwhy: |\? |: |: `)(['"`])([a-z$][^'"`]*? [^'"`]*?)\1/g, ['landing-duty']],
];
test('no reason of those parts is without its Italian', () => {
  const missing: string[] = [];
  let read = 0;
  for (const [place, files] of PLACES)
    for (const file of files) {
      const source = readFileSync(`src/${file}.ts`, 'utf8');
      for (const [, , words] of source.matchAll(place)) {
        read++;
        // A gap that is a word of its own counts as a name.
        // A state is no phrase; the one with a template in it ends in the middle here, and is among the phrases above.
        if (/^\w+$|\?\s*$/.test(words!)) continue;
        const said = `${words!.replace('${note}', '')}${String(place).startsWith('/said') ? ': x1.' : ''}`
          .replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, 'x1')
          .replaceAll('\\n', ' ')
          .replace(/^x1 (?=[A-Z])/, 'x1. ');
        if (inItalian(said) === said) missing.push(`${file}: ${words}`);
      }
    }
  assert.ok(read > 40, `only ${read} were read`);
  assert.deepEqual(missing, []);
});

test('no finding, question or reason of the project keepers is without its Italian', () => {
  const missing: string[] = [];
  let read = 0;
  const sources = [
    'keeper',
    'keeper-prs',
    'keeper-readers',
    'keeper-service',
    'keeper-outcomes',
    'landing-rounds',
    'late-looks',
  ];
  const places: [RegExp, string[]][] = [
    [/\bwhat: (['"`])(.+?)\1,?$/gm, [...sources, 'step-actuals']],
    [/\bconst what = (['"`])(.+?)\1;$/gm, sources],
    [/\bowner: (['"`])(.+?)\1/g, ['keeper-evidence']],
    [/\b(?:unread: |Unread\()(['"`])(.+?)\1/g, ['keeper-evidence']],
    [/this\.miss\([^,]+, (['"`])(.+?)\1/g, ['keeper-round']],
    [/^\s+\? '[^']+'\n\s+: (['"`])(.+?)\1/gm, ['keeper']],
  ];
  for (const [place, files] of places)
    for (const file of files)
      for (const [, , words] of readFileSync(`src/${file}.ts`, 'utf8').matchAll(place)) {
        // The words of a gap; the end that a review has or has not is tried below.
        if (!/ /.test(words!.replace(/\$\{[^}]*\}/g, '').trim()) || /^\$\{g\.kind\}|\$\{r\.last/.test(words!)) continue;
        read++;
        const said = words!
          .replace(/\$\{[^}]*\? '(\w+)' : '\w+'\}/g, '$1')
          .replace(/\$\{(?:[^{}`]|\{[^{}]*\}|`[^`]*`)*\}/g, 'x1');
        if (inItalian(said) === said) missing.push(`${file}: ${words}`);
      }
  assert.ok(read > 15, `only ${read} were read`);
  assert.deepEqual(missing, []);
  assert.equal(inItalian('Off: the audit check.'), 'Spento: il controllo delle revisioni.');
  assert.match(inItalian('The security review is late; none was done yet.'), /è in ritardo; non ne è ancora/);
});

test('the last sentences of the keepers that stood in English', () => {
  for (const said of [
    'It was tried twice.',
    'It ended with nothing to show.',
    'It changed nothing: the oven was off',
    'Its work is done and the finding is still there.',
    'Its pull request was closed and not merged.',
    'It was interrupted three times.',
    'Approved and in no step: docs/a.md.',
    "#7 waits for the owner's answer: F-001-T01",
    'A second model did not confirm that there is nothing to change.',
    'The lander has not looked at this project yet.',
    'Its proof is not on main: docs/a.md.',
    'It names a step that is not open: alpha:F-001-T01.',
  ])
    assert.notEqual(inItalian(said), said, said);
});
