// @ts-check
// F-278-T03: rules of docs/agents about who may call what, what a template says and what the Mac app keeps. Each has a
// scan of the repository, which must find no breach, and a seeded breach, which it must find.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTemplate } from '@angular/compiler';
import ts from 'typescript';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (/** @type {string} */ path) => readFileSync(join(root, path), 'utf8');
/** The files under `dir` that end in `end`, by path from the root, with their text. */
const texts = (/** @type {string} */ dir, /** @type {string} */ end) =>
  Object.fromEntries(
    readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith(end) && !f.includes('.build'))
      .map((f) => [`${dir}/${f.split('\\').join('/')}`, read(`${dir}/${f}`)]),
  );
/** @param {string} text @param {(node: ts.Node) => void} look */
const walk = (text, look) => {
  const visit = (/** @type {ts.Node} */ node) => {
    look(node);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true));
};
const src = texts('src', '.ts');

// "Every agent action goes through Ledger.propose and every executor call through Ledger.authorize": the function that
// runs a tool is imported by the one file that authorizes first. The others import the tools' lists and limits.
const RUNS_TOOLS = ['src/store-sorties.ts'];
const executorCallers = (/** @type {Record<string, string>} */ files) =>
  Object.keys(files).filter((f) => {
    let found = false;
    walk(files[f], (n) => {
      if (!ts.isImportDeclaration(n) || !/\/executors\.ts'$/.test(n.moduleSpecifier.getText())) return;
      const names = n.importClause?.namedBindings;
      if (!names) return;
      if (ts.isNamespaceImport(names)) found = true;
      else if (names.elements.some((e) => (e.propertyName ?? e.name).text === 'execute')) found = true;
    });
    return found;
  });
test('only the file that authorizes an action runs a tool', () => {
  assert.deepEqual(executorCallers(src), RUNS_TOOLS);
  const text = src['src/store-sorties.ts'];
  const run = text.indexOf('raw = execute(');
  assert.ok(run > 0 && text.lastIndexOf('.authorize(', run) > 0, 'the run stands after Ledger.authorize');
  assert.deepEqual(executorCallers({ 'a.ts': "import { execute as go } from './executors.ts';" }), ['a.ts']);
  assert.deepEqual(executorCallers({ 'a.ts': "import * as e from './executors.ts';" }), ['a.ts']);
  assert.deepEqual(executorCallers({ 'a.ts': "import { toolDocs } from './executors.ts';" }), []);
});

// "Code that runs an action reads its arguments with Ledger.argsOf, never from actions.args": the statements that read
// the kept ones, counted. A new one either goes through argsOf or, when it only shows, finds or counts, is added here.
const READS_KEPT_ARGS = {
  'src/at-work.ts': 1,
  'src/auto-land.ts': 1,
  'src/chronicle.ts': 1,
  'src/ended-job.ts': 1,
  'src/grant-pushes.ts': 1,
  'src/job-pr.ts': 1,
  'src/ledger-approvals.ts': 1,
  'src/ledger-queries.ts': 1,
  'src/ledger.ts': 4,
  'src/orchestration-turns.ts': 1,
  'src/outside-records.ts': 1,
  'src/pr-limit.ts': 2,
  'src/queue-close.ts': 1,
  'src/queue-start.ts': 1,
  'src/queue-supervisor.ts': 1,
  'src/review-gate.ts': 1,
  // B-516-T08: finds the newest Open PR card of a job's branch.
  'src/step-holds.ts': 1,
  'src/step-taken.ts': 1,
  'src/store-sorties.ts': 6,
  'src/store.ts': 2,
  'src/unrun-approval.ts': 1,
};
const keptArgs = (/** @type {Record<string, string>} */ files) => {
  /** @type {Record<string, number>} */
  const found = {};
  for (const [f, text] of Object.entries(files))
    walk(text, (n) => {
      if (!ts.isStringLiteralLike(n) && !ts.isTemplateExpression(n)) return;
      const sql = n.getText().replace(/\bINSERT[\s\S]*/, '');
      if (/\b(FROM|JOIN)\s+actions\b/i.test(sql) && /\bargs\b/.test(sql)) found[f] = (found[f] ?? 0) + 1;
    });
  return found;
};
test('no new statement reads the kept arguments of an action', () => {
  assert.deepEqual(keptArgs(src), READS_KEPT_ARGS);
  assert.deepEqual(keptArgs({ 'a.ts': "db.prepare('SELECT x.args FROM actions x WHERE x.id=?')" }), { 'a.ts': 1 });
  for (const f of ['src/grant-pushes.ts', 'src/store-sorties.ts', 'src/ledger-approvals.ts'])
    assert.match(src[f], /argsOf\(/, `${f} runs actions, so it reads their arguments with argsOf`);
});

// "Every sender of a proactive notice passes a level, listed in the notice list".
const NOTICE_LIST = 'docs/design/telegram-notice-levels.md';
// These hand on what a listed sender says, or are no notice to the owner.
const HANDS_ON = {
  'src/cli.ts': 'connects the senders to the service',
  'src/runtime.ts': 'Runtime.notice itself, and the senders it starts',
  'src/nervous-process.ts': 'writes the notice into the inbox',
  'src/mcp.ts': 'the notifications of the MCP protocol',
  'src/retention.ts': 'inbox only: no level',
};
const SENDS = /^(addBrief|addCodingJobNotice|notice|notify)$/;
const senders = (/** @type {Record<string, string>} */ files) =>
  Object.keys(files).filter((f) => {
    let found = false;
    walk(files[f], (n) => {
      if (!ts.isCallExpression(n)) return;
      const e = n.expression;
      const name = ts.isPropertyAccessExpression(e) ? e.name.text : ts.isIdentifier(e) ? e.text : '';
      if (SENDS.test(name)) found = true;
    });
    return found;
  });
const unlisted = (/** @type {Record<string, string>} */ files, /** @type {string} */ list) =>
  senders(files).filter((f) => !(f in HANDS_ON) && !list.includes(basename(f)));
test('every sender of a notice is in the notice list, and its level is required', () => {
  assert.deepEqual(unlisted(src, read(NOTICE_LIST)), []);
  assert.deepEqual(unlisted({ 'src/new-sender.ts': "deps.notify('Hello')" }, read(NOTICE_LIST)), ['src/new-sender.ts']);
  assert.match(
    src['src/runtime.ts'],
    /async notice\(message: string, options: \{ beforeStop\?: boolean \} & NoticeWay\)/,
  );
  assert.match(
    src['src/notice-level.ts'],
    /NoticeWay = \{ level: NoticeLevel; inboxOnly\?: boolean \} \|/,
    'a level is asked for',
  );
});

// "English is the default UI language with Italian switching": a template's words come from the catalogue. Names, units
// and samples of what to type are the same in both.
const SAME_IN_BOTH = new Set([
  'NERV',
  'Misato',
  'CRT',
  'ssh',
  'Claude API',
  'Italiano',
  'English',
  'Lingua / Language',
  'nerv models key',
  'XXXX-XXXX',
  'LiPo 6S',
  'Tattu',
  'mAh',
  'blu',
  'AGENCY',
  'TACTICAL COMMAND',
  'SEELE SCROLLS ENFORCED // CENTRAL DOGMA LEDGER · LILITH MEMORY',
]);
const SAID = /^(aria-label|title|placeholder|alt|label|text|heading|hint)$/;
const literalWords = (/** @type {Record<string, string>} */ files) => {
  /** @type {string[]} */
  const found = [];
  for (const [f, text] of Object.entries(files))
    walk(text, (n) => {
      if (!ts.isPropertyAssignment(n) || n.name.getText() !== 'template' || !ts.isStringLiteralLike(n.initializer))
        return;
      const say = (/** @type {string} */ t) => {
        const words = t.replace(/^[\s·:,.()/]+|[\s·:,.()/]+$/g, '');
        if (/[A-Za-z]{3,}/.test(words) && !SAME_IN_BOTH.has(words)) found.push(`${f}: ${words}`);
      };
      const look = (/** @type {any} */ x) => {
        if (!x || typeof x !== 'object') return;
        if (Array.isArray(x)) return x.forEach(look);
        if (typeof x.value === 'string' && x.sourceSpan && !x.name) say(x.value);
        x.value?.ast?.strings?.forEach(say);
        for (const a of x.attributes ?? []) if (SAID.test(a.name) && typeof a.value === 'string') say(a.value);
        for (const k of ['children', 'branches', 'cases', 'groups', 'empty', 'placeholder', 'loading', 'error'])
          look(x[k]);
      };
      look(parseTemplate(n.initializer.text, f, { preserveWhitespaces: false }).nodes);
    });
  return found;
};
test('a template says nothing outside the catalogue of both languages', () => {
  assert.deepEqual(literalWords(texts('web/src', '.ts')), []);
  assert.deepEqual(literalWords({ 'a.ts': "@Component({ template: '<b>Save it</b>' })" }), ['a.ts: Save it']);
  assert.deepEqual(literalWords({ 'a.ts': `@Component({ template: '<b title="Close">{{ x }}</b>' })` }), [
    'a.ts: Close',
  ]);
});

// The Mac app. Its own Swift tests run after each merge (native.yml); what a read of the source can refuse is refused here,
// before it.
const app = texts('native/NervMenuBar/Sources', '.swift');
const swiftTests = texts('native/NervMenuBar/Tests', '.swift');
const KEPT_SETTINGS = ['nerv.language', 'nerv.notifications'];
const LOG_LINE = 'log("Inbox item \\(entry.sequence) skipped: its approval data is missing, not valid or repeated.")';
/** What the app would keep or write where a credential must never be. */
const leaks = (/** @type {Record<string, string>} */ files) => {
  /** @type {string[]} */
  const found = [];
  for (const [f, text] of Object.entries(files)) {
    for (const m of text.matchAll(/UserDefaults[^\n]*?forKey: *([^)\n]+)\)/g))
      if (!KEPT_SETTINGS.includes(m[1].replaceAll('"', ''))) found.push(`${f}: keeps ${m[1]}`);
    for (const m of text.matchAll(/\b(?:print|NSLog|os_log|debugPrint)\([^\n]*/g)) found.push(`${f}: ${m[0]}`);
    for (const m of text.matchAll(/(?<![\w.])log\("[^\n]*/g)) if (m[0].trim() !== LOG_LINE) found.push(`${f}: ${m[0]}`);
    if (/\bLogger\(/.test(text) && basename(f) !== 'Notifications.swift') found.push(`${f}: a logger of its own`);
  }
  return found;
};
test('the Mac app keeps two settings, and logs a position, never a credential or a text', () => {
  assert.deepEqual(leaks(app), []);
  assert.equal(leaks({ 'a.swift': 'UserDefaults.standard.set(token, forKey: "nerv.token")' }).length, 1);
  assert.equal(leaks({ 'a.swift': 'print(session.credential)' }).length, 1);
  assert.equal(leaks({ 'a.swift': 'log("refused \\(token)")' }).length, 1);
});

/** Calls that change the Mac's services or login items, or ask for a permission, outside the one file each has. */
const systemCalls = (/** @type {Record<string, string>} */ files) =>
  Object.entries(files).flatMap(([f, text]) => [
    ...(/\bProcess\(\)|\/bin\/launchctl|\.(?:un)?register\(\)/.test(text) && basename(f) !== 'OSControls.swift'
      ? [`${f}: a system command outside OSControls.swift`]
      : []),
    ...(/requestAuthorization\(/.test(text) && basename(f) !== 'Notifications.swift'
      ? [`${f}: asks for a permission outside Notifications.swift`]
      : []),
  ]);
/** A test that would use the real service, login item or notification centre. */
const realInTests = (/** @type {Record<string, string>} */ files) =>
  Object.keys(files).filter((f) =>
    /SystemServiceRunner\(|SystemLoginItem\(\)|SMAppService\.mainApp|UNUserNotificationCenter\.current|(?<!func )requestPermission\(/.test(
      files[f],
    ),
  );
test('the Mac app runs only fixed service commands, and its tests use none of the real ones', () => {
  assert.deepEqual(systemCalls(app), []);
  assert.deepEqual(realInTests(swiftTests), []);
  const controls = app['native/NervMenuBar/Sources/NervMenuBar/OSControls.swift'];
  assert.match(controls, /process\.arguments = command\.arguments/, 'the arguments come from a fixed command');
  assert.match(controls, /asyncAfter\(deadline: \.now\(\) \+ 10\)/, 'a command has a time limit');
  assert.match(app['native/NervMenuBar/Sources/NervMenuBar/NervMenuBar.swift'], /isPresented: \$confirmStop\)/);
  assert.equal(systemCalls({ 'a.swift': 'let p = Process()' }).length, 1);
  assert.equal(realInTests({ 't.swift': 'try SystemLoginItem().setEnabled(true)' }).length, 1);
});

// The promises about banners and checkpoints, each with the Swift test that breaks it. native.yml runs them.
const BANNER_TESTS = {
  'a baseline, and no old reminder replayed': 'testChangedHistoryResetsWithoutReplayingOldMessages',
  'a checkpoint is private, atomic and refused when corrupt':
    'testPrivateAtomicCheckpointSurvivesNewStoreAndRejectsCorruption',
  'nothing moves on when macOS refuses': 'testOSFailureDoesNotAdvanceCheckpoint',
  'a crash after macOS took it is reconciled': 'testCrashAfterOSAcceptanceReconcilesBeforeRetry',
  'a malformed page posts nothing': 'testMalformedPageNeverPartiallyPosts',
  'one bad item is skipped, the rest goes on': 'testMalformedApprovalMetadataIsSkippedAndTheRestGoesOn',
  'a skipped item is logged without its text': 'testSkippedItemIsLoggedWithoutItsText',
  'a new kind is shown': 'testUnknownKindIsShown',
  'inbox only is silent': 'testInboxOnlyBriefIsSilent',
  'the history warning stays visible': 'testTheHistoryWarningStaysAfterGoodAndFailedReads',
};
const missingTests = (/** @type {string} */ text) =>
  Object.entries(BANNER_TESTS)
    .filter(([, name]) => !new RegExp(`func ${name}\\(`).test(text))
    .map(([what]) => what);
test('each promise about banners keeps its Swift test, and CI runs them', () => {
  assert.deepEqual(missingTests(Object.values(swiftTests).join('\n')), []);
  assert.equal(missingTests('').length, Object.keys(BANNER_TESTS).length);
  assert.match(read('.github/workflows/native.yml'), /^\s+swift test --package-path native\/NervMenuBar$/m);
});
