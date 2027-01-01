// What leaves for Telegram, another base or a cloud model asks first whether its request stays on this computer
// (src/kept-here.ts). This walks the source: a new sender, or a new place that opens a request, fails here until it asks,
// or until it is listed with the reason why it holds no words of a request.
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';
import { communicationGraph } from '../src/rpc.ts';

const parse = (file: string, text = readFileSync(file, 'utf8')) =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}
const sources = globSync('src/*.ts').map((file) => file.replaceAll('\\', '/'));
const flat = (node: ts.Node) => node.getText().replace(/\s+/g, ' ');
/** The name of the function, method or property that holds a node. */
function holder(node: ts.Node): string {
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent)
    if (ts.isVariableDeclaration(at) && at.parent.parent.parent === node.getSourceFile()) return at.name.getText();
    else if (
      (ts.isMethodDeclaration(at) || ts.isFunctionDeclaration(at) || ts.isPropertyAssignment(at)) &&
      at.name &&
      (ts.isMethodDeclaration(at) || ts.isFunctionDeclaration(at) || ts.isFunctionLike(at.initializer))
    )
      return at.name.getText();
  return '';
}
const callsIn = (root: ts.Node, wanted: (callee: string, call: ts.CallExpression) => boolean) => {
  const found: ts.CallExpression[] = [];
  walk(root, (n) => {
    if (ts.isCallExpression(n) && wanted(flat(n.expression), n)) found.push(n);
  });
  return found;
};

// Telegram ----------------------------------------------------------------------------------------------------------

/** Texts that NERV writes itself, or that were asked before: nothing else may go through `own`. */
const OWN: Record<string, string> = {
  text: 'relayed by another base: that base asked, before its `out` passed it on (`forRelay`); this one cannot',
  'outcome.slice(0, 180)': 'the answer of another base to a decision, which asked before it answered',
  '`🛰 ${far[1]} · ${outcome}`': 'the same answer',
  'w.applyingShort': 'fixed',
  'w.applying': 'fixed',
  '`🛰 ${far[1]} · ${w.applying}`': 'fixed, with the name of the base',
  'tap.said': "NERV's line about a choice",
  'said || `Decision: ${result.decision}`': 'the decision alone',
  "'I was offline when you sent that; send it again if it still matters.'": 'fixed',
  'read.said': "NERV's line about a photo it could not take",
  "'Aoba here. Write what you need; actions that need you arrive with buttons.'": 'fixed',
  '`List "${name}" not found.`': "the owner's own words on Telegram",
  packTextReply: "a pack's answer to a command given on Telegram, with no request",
  "lang === 'it' ? 'Nessuna scheda in attesa.' : 'No pending approval cards.'": 'fixed',
  "lang === 'it' ? 'Nessuna sortita attiva o in attesa da fermare.' : 'No active or waiting sortie to stop.'": 'fixed',
  "'The agent loop is not available.'": 'fixed',
  'formatQueuedMessage(ahead, lang)': 'fixed',
  'formatQueueFullMessage(e.maxQueued, lang)': 'fixed',
  "lang === 'it' ? 'Richiesta annullata in coda.' : 'Queued request cancelled.'": 'fixed',
  'codingNoticeText(item.notice)': 'a coding job that the owner approved',
  'codingNoticeHtml(item.notice)': 'the same',
  'plainKind(item.kind) ? item.message : `⏰ ${item.message}`':
    'the inbox: not asked here, and not by all who write to it; INBOX below says who asks and what the others send',
  "'The list changed.'": 'fixed',
  "toggled.item.done ? 'Checked.' : 'Unchecked.'": 'fixed',
  'tap.toast': "NERV's line about a choice",
  "'Unknown button.'": 'fixed',
  'part.text': 'held for the morning: asked when it was held',
  'n.text': 'the same, from another base',
};
/** The ones of `own(…)` in this source that are not in the list. */
const unlisted = (source: ts.SourceFile) =>
  callsIn(source, (callee) => callee === 'own')
    .map((call) => flat(call.arguments[0]!).replace(/,$/, ''))
    .filter((said) => !Object.hasOwn(OWN, said));

test('nothing is sent on Telegram that did not ask, or is not in the list of what needs not', () => {
  const telegram = parse('src/telegram.ts');
  assert.deepEqual(unlisted(telegram), []);
  const said = callsIn(telegram, (callee) => callee === 'own').map((call) => flat(call.arguments[0]!));
  assert.deepEqual(
    Object.keys(OWN).filter((text) => !said.includes(text)),
    [],
    'the list has no line that is no longer there',
  );
  // The type that only `own` and `asks` make is what every method that sends takes.
  const takes: Record<string, string> = {};
  walk(telegram, (n) => {
    if ((ts.isMethodDeclaration(n) || ts.isMethodSignature(n)) && n.parameters[0])
      takes[n.name.getText()] = n.parameters[0].type?.getText() ?? '';
  });
  for (const name of ['out', 'sendLocal', 'sendMessage']) assert.equal(takes[name], 'Leaves', name);
  assert.equal(takes.relay, 'Relayed', 'another base gets only what may go there too');
  const body = readFileSync('src/telegram.ts', 'utf8');
  assert.equal(body.match(/\bas (unknown as )?Relayed\b/g)?.length, 1, 'a page of a text that `forRelay` passed');
  assert.match(body, /const relays = forRelay\(text\);/);
  assert.match(takes.sendCard!, /text: Leaves/);
  const casts = sources.filter((file) => /\bas (unknown as )?Leaves\b/.test(readFileSync(file, 'utf8')));
  assert.deepEqual(casts, ['src/kept-asks.ts']);
});

test('a text put together from a request is refused by that list', () => {
  const sample = parse('sample.ts', 'send(own(reply.reply)); send(own(`${a.card.reason}`)); send(own(part.text));');
  assert.deepEqual(unlisted(sample), ['reply.reply', '`${a.card.reason}`']);
});

test('Telegram is reached only from these places', () => {
  const reach = sources.flatMap((file) =>
    callsIn(
      parse(file),
      (callee, call) =>
        /(^|\.)api\.send$/.test(callee) ||
        (/\.call$/.test(callee) &&
          /^'(send(?!ChatAction)|edit|copy|forward|answer)/.test(call.arguments[0]?.getText() ?? '')),
    ).map((call) => `${file} ${holder(call)}`),
  );
  assert.deepEqual([...new Set(reach)].sort(), [
    // handle: the marks of a saved list, on the message that shows it. markup: its buttons.
    'src/telegram.ts handle',
    'src/telegram.ts markup',
    'src/telegram.ts send',
    'src/telegram.ts sendChecklist',
    'src/telegram.ts sendMessage',
    'src/telegram.ts toast',
  ]);
  const made = sources.filter((file) => /new TelegramApi\(/.test(readFileSync(file, 'utf8')));
  // cli: the channel above. cli-commands: the first setup. updater-notice: the end of an update.
  assert.deepEqual(made, ['src/cli-commands.ts', 'src/cli.ts', 'src/updater-notice.ts']);
});

// Another base ------------------------------------------------------------------------------------------------------

/** What another base may ask here, or is sent: how it asks, or why it has no words of a request. */
const PORTS: Record<string, string> = {
  onChat: 'asks',
  onDecide: 'asks',
  onSortie: 'asks',
  onRelay: 'receives: the sender asked',
  onChannel: 'state only',
  onDashboard: 'an address',
  onHealth: 'numbers',
  onOffers: 'tool names',
  onFeatures: 'feature names',
  onPilots: "receives the other base's pilots",
  onOperator: 'the entry of its owner',
  onVerdict: 'receives an action to judge',
  onPendingApprovals: 'IDs only',
  onAttack: 'a log line here',
  onReachable: 'IDs only',
  onBackup: 'receives an encrypted copy',
  onPartTransfer: 'receives a part file',
  onPrinterAsk: 'the printer',
  onPrinterPause: "the owner's own words, received",
  onReplicate: 'receives; the sender takes the words out (test/standby-picture-blanks.test.ts)',
  onSeed: 'the same',
  onLeaseRenew: 'no words',
};

test('what another base may ask answers after the question, and a new port is listed first', () => {
  const ports: string[] = [];
  walk(parse('src/kaji-link.ts'), (n) => {
    if (ts.isPropertySignature(n) && /^on[A-Z]/.test(n.name.getText())) ports.push(n.name.getText());
  });
  assert.deepEqual([...new Set(ports)].sort(), Object.keys(PORTS).sort());
  const handlers = new Map<string, string>();
  walk(parse('src/peer-handlers.ts'), (n) => {
    if (ts.isPropertyAssignment(n) && /^on[A-Z]/.test(n.name.getText())) handlers.set(n.name.getText(), flat(n));
  });
  assert.deepEqual([...handlers.keys()].sort(), ['onChat', 'onDecide', 'onRelay', 'onSortie']);
  for (const [name, body] of handlers)
    if (PORTS[name] === 'asks') assert.match(body, /keptOf\(deps\.kept, /, `${name} asks`);
  // A result of an action that another base sent here, and what a standby is given.
  assert.match(readFileSync('src/worker-jobs.ts', 'utf8'), /forBase\(this\.db, /);
  for (const file of ['src/coordinator-shipping.ts', 'src/coordinator-snapshot.ts'])
    assert.match(readFileSync(file, 'utf8'), /rowsForBase\(/, file);
});

// A cloud model -----------------------------------------------------------------------------------------------------

test('every question to a model has its way to stay here', () => {
  const asked = communicationGraph.filter((edge) => edge.to === 'brain').flatMap((edge) => [...edge.methods]);
  const how: Record<string, string> = {
    'runtime.ping': 'no words',
    'models.reload': 'no words',
    'models.discover': 'no words',
    'model.warm': 'no words',
    'orchestration.abort': 'no words',
    'misato.picture': 'only a model on this computer',
    'misato.step': 'the route of the request (test/chat-picture-turn.test.ts)',
    'consultant.advise': 'the route of the request',
    'casper.verdict': 'the judges of the request (test/local-question-judges.test.ts)',
    'instrumentality.digest': 'without such requests (test/chat-picture-turn.test.ts)',
    'orchestration.turn': 'refused for such a piece (test/orchestration-turns.test.ts)',
    'model.complete': 'a text given to it directly, with no request',
  };
  assert.deepEqual([...new Set(asked)].sort(), Object.keys(how).sort());
});

// The mark ----------------------------------------------------------------------------------------------------------

/** Where a request is opened, how often, and whether it is made from another one. */
const OPENED: Record<string, [number, string]> = {
  'src/kept-here.ts': [1, 'passes the mark on: `from`'],
  'src/runtime-pilots.ts': [4, 'the first from what the owner asked: `from`; the others from the pilots alone'],
  'src/store-sorties.ts': [3, '"Send again" passes it on; an outside text and a press on the page are new'],
  'src/runtime-chat.ts': [2, 'a question: its own mark, with `of`; the log setting'],
  'src/picture-turn.ts': [1, 'a question about a picture: its own mark'],
  'src/ledger.ts': [1, 'a run by itself; a piece of a plan passes it on in src/orchestration-turns.ts'],
  'src/cli-commands.ts': [1, 'a command'],
  'src/database-ledger.ts': [1, "the owner's own act on a page"],
  'src/file-ledger.ts': [1, "the owner's own act on a page"],
  'src/git-ledger.ts': [1, "the owner's own act on a page"],
  'src/quick-command-run.ts': [1, "the owner's own act on a page"],
  'src/runtime-instrumentality.ts': [1, 'from the night summary, which has no such request'],
  'src/runtime-routes.ts': [1, 'a setting'],
  'src/runtime.ts': [2, "the owner's own act on a page"],
  'src/store.ts': [6, "about a coding job or a queue; a setting: the owner's own act on a page"],
  'src/sweep-pr.ts': [1, 'about pull requests'],
  'src/terminal-ledger.ts': [2, 'a terminal'],
};

test('a new place that opens a request says whether it is made from another one', () => {
  const opened: Record<string, number> = {};
  for (const file of sources) {
    const calls = callsIn(
      parse(file),
      (callee, call) => /(^|\.)openSortie$/.test(callee) || call.arguments[0]?.getText() === "'sorties.open'",
    );
    if (calls.length) opened[file] = calls.length;
  }
  assert.deepEqual(opened, Object.fromEntries(Object.entries(OPENED).map(([file, [count]]) => [file, count])));
  for (const [file, by] of [
    ['src/store-sorties.ts', /keepWith\(this\.host\.ledger, id, \[sortieId\]\)/],
    ['src/store-sorties.ts', /keepWith\(this\.host\.ledger, sortieId, read\)/],
    ['src/orchestration-turns.ts', /keepWith\(/],
    ['src/runtime-pilots.ts', /from: \[/],
  ] as const)
    assert.match(readFileSync(file, 'utf8'), by, file);
});

/** Every place that writes a line of the inbox, which goes on to Telegram, the phone and a standby. */
const INBOX: Record<string, string> = {
  'src/batteries.ts deliverDueResistancePrompts': 'does not ask: the name of a battery he saved',
  'src/lane-jobs.ts deliverNotices': 'does not ask: a queue of coding jobs that he approved',
  'src/plan-cards.ts send': 'asks, then calls addInboxQuestion',
  'src/store-alerts.ts ingest': 'does not ask: an alarm of NERV about itself',
  'src/store-inbox.ts addBrief':
    "does not ask: a request's line comes through queueNotice, the brief or a plan's question, which ask",
  'src/store-reminders.ts tick': 'does not ask: a reminder that he saved (Outside the promise)',
  'src/store-sorties.ts deliverApproval': 'a fixed line, without the card',
  'src/store.ts addCodingJobNotice': 'does not ask: the title and summary of a job he approved (Outside the promise)',
};

test('every place that writes to the inbox is known, with what it sends', () => {
  const writes = new Set<string>();
  for (const file of sources)
    walk(parse(file), (n) => {
      const sql = ts.isStringLiteralLike(n) && /INTO deliveries\b/.test(n.text);
      const calls = ts.isCallExpression(n) && /\.addInboxQuestion$/.test(flat(n.expression));
      if (sql || calls) writes.add(`${file} ${holder(n)}`);
    });
  assert.deepEqual([...writes].sort(), Object.keys(INBOX).sort());
  assert.match(readFileSync('src/plan-cards.ts', 'utf8'), /isKept\(db, id\)/);
});

test('the mark is read in one file, and a line for the inbox is queued in one place', () => {
  const reads = sources.filter((file) => /\$\.kept\b|payload\.kept\b/.test(readFileSync(file, 'utf8')));
  // picture-turn: only whether a request that waited may go on, from the events it has.
  assert.deepEqual(reads, ['src/kept-here.ts', 'src/picture-turn.ts']);
  const queued = sources.flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/INSERT OR IGNORE INTO watch_notices (VALUES|SELECT)/g)].map(
      ([, how]) => `${file} ${how}`,
    ),
  );
  // SELECT: the fixed line of a check that was interrupted.
  assert.deepEqual(queued, ['src/store-watch.ts VALUES', 'src/store-watch.ts SELECT']);
});
