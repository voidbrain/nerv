// B-443 (owner decision 2026-12-17, option 1): a tainted memory Lilith recalls into a request the owner typed adds
// context but does not block tools; every action still passes the gate as for any owner request. A request from an
// untrusted source, and a tainted input that is not a recalled memory, stay blocked as before.
// The 2026-12-17 shape: sorties S-B381 and S-9CAE, "stampa il foot sx di Smoke", episodes about Smoke recalled tainted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TAINTED_ISOLATION } from '../src/policy.ts';
import { Store } from '../src/store.ts';
import { compactToolCatalogue, formatSubjectLine } from '../src/tool-index.ts';
import { formatToolDoc, misatoAsk } from '../src/misato.ts';
import { toolDocs } from '../src/executors.ts';

const READ = { name: 'fixture.get_drone', effect: 'read', eva: 'eva-00' } as const;
const SEND = { name: 'fixture.send', effect: 'write-external' } as const;
const PHYSICAL = { name: 'fixture.arm', effect: 'physical' } as const;

function ownerRequest(store: Store, text = 'stampa il foot sx di Smoke'): string {
  const id = store.ledger.openSortie('misato', text, 'trusted');
  store.ledger.note(id, 'misato.request', { text, conversation: 'dashboard:k3x9a2b7' });
  return id;
}

test('B-443: a trusted owner request with a tainted recalled episode runs its tools, still through the gate', () => {
  const store = new Store(':memory:');
  try {
    store.ledger.setExternal([READ, SEND, PHYSICAL]);
    const id = ownerRequest(store);
    store.ledger.intake(id, 'memory:7cd5facf', 'tainted');
    store.ledger.intake(id, 'memory:e6937af4', 'tainted');
    // The sortie stays tainted for everything else in the taint model: cloud privacy, provenance of what it produces.
    assert.equal(store.ledger.trust(id), 'tainted');
    assert.equal(store.ledger.preview(id, SEND.name).cloudAllowed, false);
    // The gate treats the request as the owner's: an outside write is Orange, a physical effect Blue, the read runs.
    assert.equal(store.ledger.preview(id, SEND.name).pattern, 'orange');
    assert.equal(store.ledger.preview(id, PHYSICAL.name).pattern, 'blue');
    const arm = store.runAction(id, {
      tool: PHYSICAL.name,
      args: {},
      stage: 'production',
      casper: { seat: 'casper', vote: 'approve', reason: 'Intent matches', confidence: 1 },
    });
    assert.equal(arm.outcome, 'approval', arm.reason);
    const read = store.runAction(id, { tool: READ.name, args: {}, stage: 'production' });
    assert.equal(read.outcome, 'grant', read.reason);
    // Its result is outside data: from here on the request is tainted for the gate too, as before.
    assert.equal(store.ledger.gateTrust(id), 'tainted');
  } finally {
    store.close();
  }
});

test('B-443: a request from an untrusted source with a tainted recalled episode stays blocked', () => {
  const store = new Store(':memory:');
  try {
    store.ledger.setExternal([READ]);
    for (const source of ['instrumentality', 'hyuga', 'marduk']) {
      const id = store.ledger.openSortie(source, 'Fixture request about Smoke', 'trusted');
      store.ledger.intake(id, 'memory:7cd5facf', 'tainted');
      assert.equal(store.ledger.gateTrust(id), 'tainted', source);
      const r = store.runAction(id, { tool: READ.name, args: {}, stage: 'production' });
      assert.equal(r.outcome, 'reject', source);
      assert.equal(r.blocked, 'isolation', source);
    }
    // An owner request that also carries an outside input (a mail) stays blocked, whatever memory adds.
    const mail = ownerRequest(store);
    store.ledger.intake(mail, 'memory:7cd5facf', 'tainted');
    store.ledger.intake(mail, 'email:fixture', 'tainted');
    assert.equal(store.ledger.gateTrust(mail), 'tainted');
    assert.ok(
      store.runAction(mail, { tool: READ.name, args: {}, stage: 'production' }).reason.endsWith(TAINTED_ISOLATION),
    );
    // A sortie opened tainted has no recalled-memory exception.
    const opened = store.ledger.openSortie('misato', 'Fixture request', 'tainted');
    store.ledger.intake(opened, 'memory:7cd5facf', 'tainted');
    assert.equal(store.ledger.gateTrust(opened), 'tainted');
  } finally {
    store.close();
  }
});

test('B-443: a tainted input that is not a recalled memory still taints the owner request as before', () => {
  const store = new Store(':memory:');
  try {
    store.ledger.setExternal([READ]);
    for (const source of ['mcp:fpvbuddy.get_drone', 'tool:gmail.read', 'conversation:legacy', 'instrumentality']) {
      const id = ownerRequest(store);
      store.ledger.intake(id, source, 'tainted');
      assert.equal(store.ledger.gateTrust(id), 'tainted', source);
      const r = store.runAction(id, { tool: READ.name, args: {}, stage: 'production' });
      assert.equal(r.blocked, 'isolation', source);
      assert.ok(r.reason.endsWith(TAINTED_ISOLATION), source);
    }
  } finally {
    store.close();
  }
});

test('B-443: the next turn of a conversation tainted only by recalled memories is not blocked; one tainted by a tool result is', () => {
  const store = new Store(':memory:');
  try {
    store.ledger.setExternal([READ]);
    const first = ownerRequest(store);
    store.ledger.intake(first, 'memory:7cd5facf', 'tainted');
    store.ledger.close(first, 'done');
    const next = ownerRequest(store, 'e quello dx');
    store.ledger.intake(next, 'conversation:' + first, 'tainted');
    assert.equal(store.ledger.gateTrust(next), 'trusted');
    assert.equal(store.runAction(next, { tool: READ.name, args: {}, stage: 'production' }).outcome, 'grant');

    const read = ownerRequest(store);
    store.ledger.intake(read, 'mcp:fpvbuddy.get_drone', 'tainted');
    store.ledger.close(read, 'done');
    const after = ownerRequest(store, 'e quello dx');
    store.ledger.intake(after, 'conversation:' + read, 'tainted');
    assert.equal(store.ledger.gateTrust(after), 'tainted');
  } finally {
    store.close();
  }
});

test('B-443: the planner input points an Italian print request at fleet.print, not an FPVBuddy read', () => {
  const { tools, index } = compactToolCatalogue(toolDocs, []);
  const fleet = index.find((e) => e.subject === 'fleet')!;
  assert.ok(fleet.tools.includes('fleet.print'));
  // The one line the planner sees before reading the subject says the fleet prints parts.
  assert.match(formatSubjectLine(fleet), /print|stampa/i);
  const doc = formatToolDoc(toolDocs.find((d) => d.name === 'fleet.print')!);
  assert.match(doc, /stampa il foot sx di Smoke/);
  assert.match(doc, /fpvbuddy\.get_drone/);
  for (const request of ['stampa il foot sx di Smoke', 'stampa un piedino sx e uno dx per Smoke']) {
    const ask = misatoAsk(
      { request, history: [], tools, subjects: index, now: '2030-02-02T09:00:00.000Z', timeZone: 'UTC' },
      'local',
    );
    assert.ok(ask.system!.includes(formatSubjectLine(fleet)), request);
  }
});

test('B-443: an earlier turn that later gets an untrusted input, or is not the owner’s, still blocks the next turn', () => {
  const store = new Store(':memory:');
  try {
    store.ledger.setExternal([READ]);
    const late = ownerRequest(store);
    store.ledger.intake(late, 'memory:7cd5facf', 'tainted');
    store.ledger.close(late, 'done');
    store.ledger.taintLate(late, 'kaji:fixture-base:fixture.read');
    const afterLate = ownerRequest(store, 'e quello dx');
    store.ledger.intake(afterLate, 'conversation:' + late, 'tainted');
    assert.equal(store.ledger.gateTrust(afterLate), 'tainted');
    assert.equal(store.runAction(afterLate, { tool: READ.name, args: {}, stage: 'production' }).blocked, 'isolation');

    const foreign = store.ledger.openSortie('instrumentality', 'Fixture digest', 'trusted');
    store.ledger.intake(foreign, 'memory:7cd5facf', 'tainted');
    store.ledger.close(foreign, 'done');
    const afterForeign = ownerRequest(store, 'e quello dx');
    store.ledger.intake(afterForeign, 'conversation:' + foreign, 'tainted');
    assert.equal(store.ledger.gateTrust(afterForeign), 'tainted');
  } finally {
    store.close();
  }
});

test('B-443: a conversation cycle or a chain deeper than 3 earlier turns fails closed', () => {
  const store = new Store(':memory:');
  try {
    const a = ownerRequest(store);
    const b = ownerRequest(store);
    store.ledger.intake(a, 'conversation:' + b, 'tainted');
    store.ledger.intake(b, 'conversation:' + a, 'tainted');
    assert.equal(store.ledger.gateTrust(a), 'tainted');
    assert.equal(store.ledger.gateTrust(b), 'tainted');

    const chain = [ownerRequest(store)];
    store.ledger.intake(chain[0]!, 'memory:7cd5facf', 'tainted');
    for (let i = 1; i <= 4; i++) {
      chain.push(ownerRequest(store, 'e poi'));
      store.ledger.intake(chain[i]!, 'conversation:' + chain[i - 1], 'tainted');
    }
    assert.equal(store.ledger.gateTrust(chain[3]!), 'trusted', 'three earlier turns are followed');
    assert.equal(store.ledger.gateTrust(chain[4]!), 'tainted', 'a fourth earlier turn is too deep');
  } finally {
    store.close();
  }
});
