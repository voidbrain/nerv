import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.ts';
import { databasePath, initialize, pinKajiRoot, readConfig } from '../src/config.ts';
import {
  Registry,
  baseKey,
  createRootKey,
  unlockRootKey,
  signRecord,
  ROOT_KEY_FILE,
  canonical,
  type SignedRecord,
} from '../src/kaji.ts';
import {
  planRootMigration,
  applyRootMigration,
  rootMigrationStatus,
  assertRootMigrationReady,
  rootMigrationCommand,
} from '../src/root-migration.ts';
const pub = () => generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const pass = 'neutral-invented-passphrase';
async function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-root-'))),
    home = join(root, 'data');
  mkdirSync(home, { mode: 0o700 });
  initialize(home, { id: 'BASE-01', name: 'Harbor' });
  // B-204-T02: a free port below every ephemeral range (Linux from 32768), so another test's listen(0) cannot take it.
  let port = 0;
  while (!port) {
    const server = createServer();
    const tried = 20000 + Math.floor(Math.random() * 12768);
    port = await new Promise<number>((done) => {
      server.once('error', () => done(0));
      server.listen(tried, '127.0.0.1', () => server.close(() => done(tried)));
    });
  }
  const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ ...config, port }), { mode: 0o600 });
  const old = createRootKey(pass),
    next = createRootKey(pass),
    oldPrivate = unlockRootKey(old.file, pass).privateKey,
    nextPrivate = unlockRootKey(next.file, pass).privateKey;
  pinKajiRoot(home, old.publicKey);
  writeFileSync(join(home, ROOT_KEY_FILE), old.file, { mode: 0o600 });
  const key = baseKey(home).publicKey;
  const entries = [
    { baseId: 'BASE-01', name: 'Harbor', publicKey: key, address: '127.0.0.1:14520' },
    { baseId: 'BASE-02', name: 'Garden', publicKey: pub(), address: '127.0.0.1:14521' },
  ];
  const issued = '2026-11-10T09:00:00Z';
  const store = new Store(join(home, 'nerv.sqlite'));
  const registry = new Registry(store.db, old.publicKey);
  let serial = 0;
  for (const e of entries) registry.add(signRecord(oldPrivate, { kind: 'enrol', serial: ++serial, ...e, issued }));
  registry.add(signRecord(oldPrivate, { kind: 'main', serial: serial + 1, baseId: 'BASE-01', issued }));
  registry.seen({ 'BASE-02': issued });
  store.db.exec(
    "INSERT INTO reminders VALUES('retained','Neutral reminder','2030-01-01T00:00:00Z','2020-01-01T00:00:00Z',NULL,NULL)",
  );
  const before = registry.records();
  store.close();
  const records: SignedRecord[] = entries.map((e, i) =>
    signRecord(nextPrivate, { kind: 'enrol', serial: i + 1, ...e, issued }),
  );
  records.push(signRecord(nextPrivate, { kind: 'main', serial: 3, baseId: 'BASE-01', issued }));
  const bundle = { root: next.publicKey, records };
  const keyPath = join(root, 'replacement.enc');
  writeFileSync(keyPath, next.file, { mode: 0o600 });
  const plan = planRootMigration(home, bundle, keyPath);
  return { root, home, port, old, next, oldPrivate, nextPrivate, bundle, before, plan, keyPath };
}
const options = (confirm: string) => ({ confirm, confirmedStopped: true, backupConfirmed: true });

// B-074: a CLI start takes 0.2-0.3 s here, but the Windows suite runs 5-6x slower (374-480 s vs 66-77 s) under load, and a
// 5 s bound killed the import child there (status null). Spawned CLIs get 30 s.
const CLI_TIMEOUT_MS = 30000;

test('root activation scopes trusted records/last-seen by root and preserves immutable old history, business data and keys', async () => {
  const f = await fixture();
  try {
    const beforeBase = readFileSync(join(f.home, 'base-key'));
    const result = await applyRootMigration(f.plan, options(f.plan.digest));
    assert.equal(result.state, 'completed');
    assert.equal(readConfig(f.home).kaji?.root, f.next.publicKey);
    assert.equal(readFileSync(join(f.home, ROOT_KEY_FILE), 'utf8'), f.next.file);
    assert.deepEqual(readFileSync(join(f.home, 'base-key')), beforeBase);
    assert.equal(unlockRootKey(readFileSync(join(f.home, ROOT_KEY_FILE), 'utf8'), pass).publicKey, f.next.publicKey);
    const store = new Store(join(f.home, 'nerv.sqlite')),
      current = new Registry(store.db, f.next.publicKey),
      old = new Registry(store.db, f.old.publicKey);
    assert.deepEqual(current.records(), f.bundle.records);
    assert.deepEqual(old.records(), f.before);
    assert.equal(current.main(), 'BASE-01');
    assert.deepEqual(current.lastSeen(), {});
    assert.equal(old.lastSeen()['BASE-02'], '2026-11-10T09:00:00.000Z');
    assert.equal(store.db.prepare('SELECT title FROM reminders WHERE id=?').get('retained')!.title, 'Neutral reminder');
    assert.equal(store.doctor().schema!.user_version, 6);
    const revoke = signRecord(f.oldPrivate, {
      kind: 'revoke',
      serial: 100,
      baseId: 'BASE-01',
      publicKey: f.plan.identity,
      issued: new Date().toISOString(),
    });
    old.add(revoke);
    assert.equal(current.bases().find((b) => b.baseId === 'BASE-01')!.status, 'enrolled');
    assert.throws(() => current.add(revoke), /not signed/);
    assert.throws(() => store.db.exec('DELETE FROM registry'), /append-only/);
    assert.throws(() => store.db.exec('UPDATE registry_roots SET root=root'), /immutable/);
    assert.throws(() => store.db.exec('DELETE FROM registry_roots'), /immutable/);
    store.close();
    const backup = join(f.home, '.root-migrations', f.plan.digest);
    assert.equal(readFileSync(join(backup, ROOT_KEY_FILE), 'utf8'), f.old.file);
    const db = new DatabaseSync(join(backup, 'database.sqlite'), { readOnly: true });
    assert.deepEqual(new Registry(db, f.old.publicKey).records(), f.before);
    db.close();
    const replay = await applyRootMigration(f.plan, options(f.plan.digest));
    assert.deepEqual(replay, result);
    assertRootMigrationReady(f.home);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

// B-204-T02: CI run 49117214810 (Linux, 2026-12-13): the interruption child failed its first port reservation (status 1,
// "port is in use"): the fixture freed an ephemeral port and another test file's listen(0) was handed it. A port below
// every ephemeral range (Linux from 32768, macOS and Windows from 49152) is never handed out by listen(0).
test('B-204-T02: the fixture runtime port is below every ephemeral range, so no listen(0) elsewhere can take it', async () => {
  const f = await fixture();
  try {
    assert.ok(f.port >= 1024 && f.port < 32768, `port ${f.port}`);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('activation requires exact digest, independent backup/stopped attestations and an unused runtime port', async () => {
  const f = await fixture();
  try {
    for (const o of [
      { ...options(f.plan.digest), confirm: 'wrong' },
      { ...options(f.plan.digest), confirmedStopped: false },
      { ...options(f.plan.digest), backupConfirmed: false },
    ])
      await assert.rejects(applyRootMigration(f.plan, o), /Confirm/);
    assert.deepEqual(rootMigrationStatus(f.home, f.plan.digest), { state: 'absent' });
    const server = createServer();
    await new Promise<void>((done) => server.listen(f.port, '127.0.0.1', done));
    try {
      await assert.rejects(applyRootMigration(f.plan, options(f.plan.digest)), /port is in use/);
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
    assert.equal(readConfig(f.home).kaji?.root, f.old.publicKey);
    assert.equal(existsSync(join(f.home, '.root-migrations')), false);
    await assert.rejects(applyRootMigration({ ...f.plan, port: f.port + 1 }, options(f.plan.digest)), /differs/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('plans refuse foreign membership/main changes, wrong key envelopes, revoked key resurrection and pending effects', async () => {
  const f = await fixture();
  try {
    assert.throws(() => planRootMigration(f.home, f.bundle), /root-holder/);
    assert.throws(
      () => planRootMigration(f.home, { root: f.old.publicKey, records: f.before }, f.keyPath),
      /different/,
    );
    const issued = new Date().toISOString();
    const bad = {
      root: f.next.publicKey,
      records: [
        signRecord(f.nextPrivate, {
          kind: 'enrol',
          serial: 1,
          baseId: 'BASE-01',
          name: 'Other',
          publicKey: f.plan.identity,
          address: '127.0.0.1:14520',
          issued,
        }),
      ],
    };
    assert.throws(() => planRootMigration(f.home, bad, f.keyPath), /retain/);
    writeFileSync(f.keyPath, f.old.file, { mode: 0o600 });
    assert.throws(() => planRootMigration(f.home, f.bundle, f.keyPath), /does not match/);
    writeFileSync(f.keyPath, f.next.file, { mode: 0o600 });
    const store = new Store(join(f.home, 'nerv.sqlite'));
    store.db.exec(
      "INSERT INTO kaji_outbox(id,sortie_id,base,tool,args,request,created) VALUES('pending','s','BASE-02','reminders.list','{}','neutral','2020-01-01')",
    );
    store.close();
    assert.throws(() => planRootMigration(f.home, f.bundle, f.keyPath), /pending\/uncertain/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

for (const phase of ['accepted', 'backup', 'registry', 'key', 'config'])
  test(
    'real process interruption at ' +
      phase +
      ' retains ownership; explicit stopped resume is fenced and completes once',
    async () => {
      const f = await fixture();
      try {
        const planFile = join(f.root, 'plan.json');
        writeFileSync(planFile, JSON.stringify(f.plan), { mode: 0o600 });
        const script = `import {readFileSync} from 'node:fs';import {applyRootMigration} from ${JSON.stringify(pathToFileURL(resolve('src/root-migration.ts')).href)};const plan=JSON.parse(readFileSync(process.argv[1],'utf8'));await applyRootMigration(plan,{confirm:plan.digest,confirmedStopped:true,backupConfirmed:true,onPhase:p=>{if(p===process.argv[2])process.exit(19);}});`;
        const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, planFile, phase], {
          encoding: 'utf8',
          // B-204: this child had its own 15 s bound, which B-074's shared bound missed; Windows CI killed it (status null).
          timeout: CLI_TIMEOUT_MS,
        });
        assert.equal(child.status, 19, child.stderr);
        const interrupted = rootMigrationStatus(f.home, f.plan.digest);
        assert.equal(interrupted.state, 'applying');
        assert.throws(() => assertRootMigrationReady(f.home), /unresolved/);
        assert.throws(() => new Store(join(f.home, 'nerv.sqlite')), /unresolved/);
        const cached = await applyRootMigration(f.plan, options(f.plan.digest));
        assert.equal(cached.state, 'applying');
        await assert.rejects(
          applyRootMigration(f.plan, { ...options(f.plan.digest), resume: true, reason: 'x' }),
          /reason/,
        );
        const result = await applyRootMigration(f.plan, {
          ...options(f.plan.digest),
          resume: true,
          reason: 'Verified old handler and descendants stopped; inspected partial state.',
        });
        assert.equal(result.state, 'completed');
        if ('fence' in interrupted) assert.ok(result.fence > interrupted.fence);
        const db = new DatabaseSync(join(f.home, 'nerv.sqlite'), { readOnly: true });
        assert.equal((db.prepare('SELECT count(*) AS n FROM registry').get() as { n: number }).n, 6);
        assert.deepEqual(new Registry(db, f.old.publicKey).records(), f.before);
        db.close();
        assert.equal(readConfig(f.home).kaji?.root, f.next.publicKey);
      } finally {
        rmSync(f.root, { recursive: true, force: true });
      }
    },
  );

test('recovery refuses a still-live handler and changed replacement/config snapshots without replaying effects', async () => {
  const f = await fixture();
  try {
    await assert.rejects(
      applyRootMigration(f.plan, {
        ...options(f.plan.digest),
        onPhase: (p) => {
          if (p === 'registry') throw Error('neutral-fault');
        },
      }),
      /neutral-fault/,
    );
    assert.equal(rootMigrationStatus(f.home, f.plan.digest).state, 'uncertain');
    await assert.rejects(
      applyRootMigration(f.plan, {
        ...options(f.plan.digest),
        resume: true,
        reason: 'Neutral stopped evidence for negative test.',
      }),
      /confirmed stopped/,
    );
    assert.equal(readConfig(f.home).kaji?.root, f.old.publicKey);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('B-531-T02: a migration interrupted on another NERV version is refused with the way out; a changed plan is not', async () => {
  const f = await fixture();
  try {
    await assert.rejects(
      applyRootMigration(f.plan, {
        ...options(f.plan.digest),
        onPhase: (p) => {
          if (p === 'registry') throw Error('neutral-fault');
        },
      }),
      /neutral-fault/,
    );
    // The same plan as another version of the handler writes it: intact, its digest its own.
    const { digest: _, ...body } = { ...f.plan, handlerHash: '0'.repeat(64) };
    const other = { ...body, digest: createHash('sha256').update(canonical(body)).digest('hex') };
    const path = join(f.root, 'other-version.json');
    writeFileSync(path, JSON.stringify(other), { mode: 0o600 });
    const resume = (file: string, confirm: string) =>
      rootMigrationCommand(f.home, [
        ...['apply', '--plan', file, '--confirm', confirm, '--confirmed-stopped', '--backup-confirmed'],
        ...['--resume', '--reason', 'Neutral stopped evidence for this test.'],
      ]);
    await assert.rejects(
      resume(path, other.digest),
      /made by another NERV version.*interrupted.*--resume with the version that made the plan.*not applied yet.*new plan/,
    );
    const changed = join(f.root, 'changed.json');
    writeFileSync(changed, JSON.stringify({ ...other, port: other.port + 1 }), { mode: 0o600 });
    await assert.rejects(resume(changed, other.digest), /differs from the reviewed digest/);
    assert.equal(rootMigrationStatus(f.home, f.plan.digest).state, 'uncertain');
    assert.equal(readConfig(f.home).kaji?.root, f.old.publicKey);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('CLI wrapper keeps private plan files exclusive, rejects unknown flags and binds selected data home', async () => {
  const f = await fixture();
  try {
    const bundle = join(f.root, 'bundle.json'),
      output = join(f.root, 'review.json');
    writeFileSync(bundle, JSON.stringify(f.bundle));
    await rootMigrationCommand(f.home, ['plan', '--bundle', bundle, '--new-key', f.keyPath, '--out', output]);
    assert.equal(JSON.parse(readFileSync(output, 'utf8')).digest, f.plan.digest);
    await assert.rejects(
      rootMigrationCommand(f.home, ['plan', '--bundle', bundle, '--new-key', f.keyPath, '--out', output]),
      /EEXIST/,
    );
    await assert.rejects(
      rootMigrationCommand(f.home, ['apply', '--plan', output, '--confirm', f.plan.digest, '--force']),
      /Invalid/,
    );
    const other = join(f.root, 'other');
    mkdirSync(other);
    await assert.rejects(
      rootMigrationCommand(other, [
        'apply',
        '--plan',
        output,
        '--confirm',
        f.plan.digest,
        '--confirmed-stopped',
        '--backup-confirmed',
      ]),
      /different data home/,
    );
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('a new root cannot resurrect a previously revoked public key or change the main-base choice', async () => {
  const f = await fixture();
  try {
    const changed = {
      ...f.bundle,
      records: [
        ...f.bundle.records.slice(0, 2),
        signRecord(f.nextPrivate, { kind: 'main', serial: 3, baseId: 'BASE-02', issued: new Date().toISOString() }),
      ],
    };
    assert.throws(() => planRootMigration(f.home, changed, f.keyPath), /selected main/);
    const store = new Store(join(f.home, 'nerv.sqlite'));
    const registry = new Registry(store.db, f.old.publicKey),
      peer = registry.bases().find((b) => b.baseId === 'BASE-02')!;
    registry.add(
      signRecord(f.oldPrivate, {
        kind: 'revoke',
        serial: 4,
        baseId: peer.baseId,
        publicKey: peer.publicKey,
        issued: new Date().toISOString(),
      }),
    );
    store.close();
    assert.throws(() => planRootMigration(f.home, f.bundle, f.keyPath), /resurrect/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('peer activation transfers no encrypted root key, and a changed config is never overwritten', async () => {
  const f = await fixture();
  try {
    const { unlinkSync } = await import('node:fs');
    unlinkSync(join(f.home, ROOT_KEY_FILE));
    const peerPlan = planRootMigration(f.home, f.bundle);
    const configFile = join(f.home, 'config.json'),
      before = JSON.parse(readFileSync(configFile, 'utf8'));
    writeFileSync(configFile, JSON.stringify({ ...before, language: 'it' }), { mode: 0o600 });
    await assert.rejects(applyRootMigration(peerPlan, options(peerPlan.digest)), /changed/);
    assert.equal(readConfig(f.home).language, 'it');
    assert.equal(readConfig(f.home).kaji?.root, f.old.publicKey);
    const fresh = planRootMigration(f.home, f.bundle);
    await applyRootMigration(fresh, options(fresh.digest));
    assert.equal(existsSync(join(f.home, ROOT_KEY_FILE)), false);
    assert.equal(readConfig(f.home).language, 'it');
    assert.equal(readConfig(f.home).kaji?.root, f.next.publicKey);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('legacy unscoped signed rows are bound without rewriting history during activation', async () => {
  const f = await fixture();
  try {
    const { canonical } = await import('../src/kaji.ts');
    const db = new DatabaseSync(join(f.home, 'nerv.sqlite'));
    const record = signRecord(f.oldPrivate, {
        kind: 'main',
        serial: 12,
        baseId: 'BASE-01',
        issued: new Date().toISOString(),
      }),
      id = createHash('sha256').update(canonical(record)).digest('hex');
    db.prepare('INSERT INTO registry VALUES(?,?,?,?,?,?,?)').run(
      id,
      12,
      'main',
      'BASE-01',
      canonical(record.body),
      record.signature,
      new Date().toISOString(),
    );
    assert.equal(db.prepare('SELECT 1 FROM registry_roots WHERE id=?').get(id), undefined);
    const before = new Registry(db, f.old.publicKey).records();
    db.close();
    const plan = planRootMigration(f.home, f.bundle, f.keyPath);
    await applyRootMigration(plan, options(plan.digest));
    const after = new DatabaseSync(join(f.home, 'nerv.sqlite'), { readOnly: true });
    assert.deepEqual(new Registry(after, f.old.publicKey).records(), before);
    assert.equal(after.prepare('SELECT root FROM registry_roots WHERE id=?').get(id)!.root, f.old.publicKey);
    assert.equal(new Registry(after, f.next.publicKey).records().length, 3);
    after.close();
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('concurrent root activation processes cannot acquire two resources or append duplicate effects', async () => {
  const f = await fixture();
  try {
    const { spawn } = await import('node:child_process');
    const path = join(f.root, 'plan.json');
    writeFileSync(path, JSON.stringify(f.plan), { mode: 0o600 });
    const script = `import {readFileSync} from 'node:fs';import {applyRootMigration} from ${JSON.stringify(pathToFileURL(resolve('src/root-migration.ts')).href)};const p=JSON.parse(readFileSync(process.argv[1],'utf8'));try{console.log(JSON.stringify(await applyRootMigration(p,{confirm:p.digest,confirmedStopped:true,backupConfirmed:true})));}catch{process.exitCode=2;}`;
    const run = () =>
      new Promise<{ status: number | null; out: string }>((done, fail) => {
        const child = spawn(process.execPath, ['--input-type=module', '-e', script, path], {
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let out = '';
        child.stdout.on('data', (chunk) => (out += chunk));
        child.once('error', fail);
        child.once('close', (status) => done({ status, out }));
      });
    const results = await Promise.all([run(), run()]);
    assert.ok(results.some((r) => r.status === 0 && JSON.parse(r.out).state === 'completed'));
    assert.ok(results.every((r) => r.status === 0 || r.status === 2));
    const db = new DatabaseSync(join(f.home, 'nerv.sqlite'), { readOnly: true });
    assert.equal(db.prepare('SELECT count(*) AS n FROM registry').get()!.n, 6);
    assert.equal(db.prepare('SELECT count(*) AS n FROM root_migration_resource').get()!.n, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM root_migrations').get()!.n, 1);
    db.close();
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

// Linux lets two sockets bind one port (libuv sets SO_REUSEADDR) and marks each listening before it checks for the other,
// so two listen() calls at the same moment are both refused (inet_csk_listen_start, "There is race window here"; 13 of
// 20000 paired calls on Linux 6.8). The preload stretches that moment: a listen that meets another one still open in
// its window is refused, and so is the other; one alone goes on to the real listen.
test('two activations that reserve the port at the same moment are never both refused', async () => {
  const f = await fixture();
  try {
    const { spawn } = await import('node:child_process');
    const path = join(f.root, 'plan.json'),
      windows = join(f.root, 'listening'),
      preload = join(f.root, 'listen-window.mjs');
    mkdirSync(windows);
    writeFileSync(path, JSON.stringify(f.plan), { mode: 0o600 });
    writeFileSync(
      preload,
      `import {Server} from 'node:net';import {readdirSync,rmSync,writeFileSync} from 'node:fs';
const dir=${JSON.stringify(windows)},mine=dir+'/'+process.pid,listen=Server.prototype.listen;
Server.prototype.listen=function(...args){
  writeFileSync(mine,'');
  const end=Date.now()+1500,timer=setInterval(()=>{
    if(readdirSync(dir).length>1){clearInterval(timer);this.emit('error',Object.assign(Error('listen EADDRINUSE'),{code:'EADDRINUSE'}));}
    else if(Date.now()>end){clearInterval(timer);const closed=()=>rmSync(mine,{force:true});this.once('listening',closed);this.once('error',closed);listen.apply(this,args);}
  },10);
  return this;
};`,
    );
    const script = `import {readFileSync} from 'node:fs';import {applyRootMigration} from ${JSON.stringify(pathToFileURL(resolve('src/root-migration.ts')).href)};const p=JSON.parse(readFileSync(process.argv[1],'utf8'));try{console.log(JSON.stringify(await applyRootMigration(p,{confirm:p.digest,confirmedStopped:true,backupConfirmed:true})));}catch(e){console.error(e.message);process.exitCode=2;}`;
    const run = () =>
      new Promise<{ status: number | null; out: string; err: string }>((done, fail) => {
        const child = spawn(
          process.execPath,
          ['--import', pathToFileURL(preload).href, '--input-type=module', '-e', script, path],
          { stdio: ['ignore', 'pipe', 'pipe'] },
        );
        let out = '',
          err = '';
        child.stdout.on('data', (chunk) => (out += chunk));
        child.stderr.on('data', (chunk) => (err += chunk));
        child.once('error', fail);
        child.once('close', (status) => done({ status, out, err }));
      });
    const results = await Promise.all([run(), run()]);
    assert.ok(
      results.some((r) => r.status === 0 && JSON.parse(r.out).state === 'completed'),
      JSON.stringify(results),
    );
    assert.equal(rootMigrationStatus(f.home, f.plan.digest).state, 'completed');
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('a taken runtime port is refused with the database left unlocked and unchanged', async () => {
  const f = await fixture();
  const runtime = createServer();
  await new Promise<void>((done) => runtime.listen(f.port, '127.0.0.1', done));
  const db = new DatabaseSync(join(f.home, 'nerv.sqlite'));
  try {
    await assert.rejects(applyRootMigration(f.plan, options(f.plan.digest)), /runtime port is in use/);
    db.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE; ROLLBACK');
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='root_migrations'").get()!.n, 0);
  } finally {
    db.close();
    await new Promise((done) => runtime.close(done));
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('review regression: a rotated-away historically revoked key cannot be re-enrolled under another base ID', async () => {
  const f = await fixture();
  try {
    const historical = pub(),
      issued = new Date().toISOString(),
      store = new Store(join(f.home, 'nerv.sqlite')),
      old = new Registry(store.db, f.old.publicKey),
      current = old.bases().find((b) => b.baseId === 'BASE-02')!;
    old.add(
      signRecord(f.oldPrivate, {
        kind: 'enrol',
        serial: 4,
        baseId: 'BASE-02',
        name: current.name,
        publicKey: historical,
        address: current.address,
        issued,
      }),
    );
    old.add(signRecord(f.oldPrivate, { kind: 'revoke', serial: 5, baseId: 'BASE-02', publicKey: historical, issued }));
    old.add(
      signRecord(f.oldPrivate, {
        kind: 'enrol',
        serial: 6,
        baseId: 'BASE-02',
        name: current.name,
        publicKey: current.publicKey,
        address: current.address,
        issued,
      }),
    );
    store.close();
    const bundle = {
      ...f.bundle,
      records: [
        ...f.bundle.records,
        signRecord(f.nextPrivate, {
          kind: 'enrol',
          serial: 4,
          baseId: 'BASE-03',
          name: 'Workshop',
          publicKey: historical,
          address: '127.0.0.1:14522',
          issued,
        }),
      ],
    };
    assert.throws(() => planRootMigration(f.home, bundle, f.keyPath), /revoked|resurrect/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('migration enables root binding, guards downgrade and ordinary root-init/repin bypasses', async () => {
  const f = await fixture();
  try {
    assert.throws(() => pinKajiRoot(f.home, f.next.publicKey), /cannot be repinned/);
    assert.equal(readConfig(f.home).kaji?.root, f.old.publicKey);
    const attempted = join(f.root, 'unexpected-root.enc'),
      child = spawnSync(process.execPath, ['src/cli.ts', 'key', 'init', '--out', attempted, '--passphrase-stdin'], {
        env: { ...process.env, NERV_HOME: f.home },
        input: pass,
        encoding: 'utf8',
        timeout: CLI_TIMEOUT_MS,
      });
    assert.notEqual(child.status, 0);
    assert.equal(existsSync(attempted), false);
    await applyRootMigration(f.plan, options(f.plan.digest));
    assert.equal(readConfig(f.home).kaji?.rootBinding, true);
    const path = join(f.home, 'config.json'),
      config = JSON.parse(readFileSync(path, 'utf8'));
    delete config.kaji.rootBinding;
    writeFileSync(path, JSON.stringify(config), { mode: 0o600 });
    assert.throws(() => assertRootMigrationReady(f.home), /root-bound/);
    assert.throws(() => new Store(join(f.home, 'nerv.sqlite'), undefined, { home: f.home }), /root-bound/);
    assert.equal(rootMigrationStatus(f.home, f.plan.digest).state, 'completed');
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('replacement roots use canonical encoding rather than aliases of an existing key', async () => {
  const f = await fixture();
  try {
    assert.throws(() => planRootMigration(f.home, { ...f.bundle, root: f.bundle.root + '=' }, f.keyPath), /canonical/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('revocation history remains effective across a later replacement-root migration', async () => {
  const f = await fixture();
  try {
    const historical = pub(),
      issued = new Date().toISOString(),
      store = new Store(join(f.home, 'nerv.sqlite')),
      registry = new Registry(store.db, f.old.publicKey),
      peer = registry.bases().find((b) => b.baseId === 'BASE-02')!;
    registry.add(
      signRecord(f.oldPrivate, {
        kind: 'enrol',
        serial: 4,
        baseId: peer.baseId,
        name: peer.name,
        publicKey: historical,
        address: peer.address,
        issued,
      }),
    );
    registry.add(
      signRecord(f.oldPrivate, { kind: 'revoke', serial: 5, baseId: peer.baseId, publicKey: historical, issued }),
    );
    registry.add(
      signRecord(f.oldPrivate, {
        kind: 'enrol',
        serial: 6,
        baseId: peer.baseId,
        name: peer.name,
        publicKey: peer.publicKey,
        address: peer.address,
        issued,
      }),
    );
    store.close();
    const first = planRootMigration(f.home, f.bundle, f.keyPath);
    await applyRootMigration(first, options(first.digest));
    const third = createRootKey(pass),
      key = unlockRootKey(third.file, pass).privateKey,
      path = join(f.root, 'third.enc');
    writeFileSync(path, third.file, { mode: 0o600 });
    const records = f.bundle.records.map((r) => signRecord(key, r.body));
    records.push(
      signRecord(key, {
        kind: 'enrol',
        serial: 4,
        baseId: 'BASE-03',
        name: 'Workshop',
        publicKey: historical,
        address: '127.0.0.1:14522',
        issued,
      }),
    );
    assert.throws(() => planRootMigration(f.home, { root: third.publicKey, records }, path), /historically revoked/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('wildcard revocation is not erased by re-enrolling its base with another key in the replacement bundle', async () => {
  const f = await fixture();
  try {
    const store = new Store(join(f.home, 'nerv.sqlite')),
      registry = new Registry(store.db, f.old.publicKey),
      issued = new Date().toISOString();
    registry.add(
      signRecord(f.oldPrivate, {
        kind: 'enrol',
        serial: 4,
        baseId: 'BASE-03',
        name: 'Workshop',
        publicKey: pub(),
        address: '127.0.0.1:14522',
        issued,
      }),
    );
    registry.add(signRecord(f.oldPrivate, { kind: 'revoke', serial: 5, baseId: 'BASE-03', issued }));
    store.close();
    const bundle = {
      ...f.bundle,
      records: [
        ...f.bundle.records,
        signRecord(f.nextPrivate, {
          kind: 'enrol',
          serial: 4,
          baseId: 'BASE-03',
          name: 'Workshop',
          publicKey: pub(),
          address: '127.0.0.1:14522',
          issued,
        }),
      ],
    };
    assert.throws(() => planRootMigration(f.home, bundle, f.keyPath), /wildcard-revoked/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('real CLI export/import propagates migrated root binding to a new profile without private root material', async () => {
  const f = await fixture();
  try {
    await applyRootMigration(f.plan, options(f.plan.digest));
    const bundle = join(f.root, 'public.json'),
      env = { ...process.env, NERV_HOME: f.home };
    const exported = spawnSync(process.execPath, ['src/cli.ts', 'kaji', 'export', bundle], {
      env,
      encoding: 'utf8',
      timeout: CLI_TIMEOUT_MS,
    });
    assert.equal(exported.status, 0, exported.stderr);
    const data = JSON.parse(readFileSync(bundle, 'utf8'));
    assert.equal(data.rootBinding, 1);
    assert.deepEqual(data.records, f.bundle.records);
    const home = join(f.root, 'fresh');
    mkdirSync(home, { mode: 0o700 });
    initialize(home, { id: 'BASE-03', name: 'Workshop' });
    const { fingerprint } = await import('../src/kaji.ts');
    const imported = spawnSync(
      process.execPath,
      ['src/cli.ts', 'kaji', 'import', bundle, '--root', fingerprint(f.next.publicKey)],
      { env: { ...process.env, NERV_HOME: home }, encoding: 'utf8', timeout: CLI_TIMEOUT_MS },
    );
    assert.equal(imported.status, 0, imported.stderr);
    assert.equal(readConfig(home).kaji?.rootBinding, true);
    assert.equal(existsSync(join(home, ROOT_KEY_FILE)), false);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('review regression: noncanonical revoked base-key aliases cannot bypass migration validation', async () => {
  const f = await fixture();
  try {
    const historical = pub(),
      issued = new Date().toISOString(),
      store = new Store(join(f.home, 'nerv.sqlite')),
      old = new Registry(store.db, f.old.publicKey),
      current = old.bases().find((b) => b.baseId === 'BASE-02')!;
    old.add(
      signRecord(f.oldPrivate, {
        kind: 'enrol',
        serial: 4,
        baseId: current.baseId,
        name: current.name,
        publicKey: historical,
        address: current.address,
        issued,
      }),
    );
    old.add(
      signRecord(f.oldPrivate, { kind: 'revoke', serial: 5, baseId: current.baseId, publicKey: historical, issued }),
    );
    old.add(
      signRecord(f.oldPrivate, {
        kind: 'enrol',
        serial: 6,
        baseId: current.baseId,
        name: current.name,
        publicKey: current.publicKey,
        address: current.address,
        issued,
      }),
    );
    store.close();
    const records = [
      ...f.bundle.records,
      signRecord(f.nextPrivate, {
        kind: 'enrol',
        serial: 4,
        baseId: 'BASE-03',
        name: 'Workshop',
        publicKey: historical + '=',
        address: '127.0.0.1:14522',
        issued,
      }),
    ];
    assert.throws(() => planRootMigration(f.home, { ...f.bundle, records }, f.keyPath), /canonical|revoked/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('review regression: legacy alias spelling in a revocation still revokes its decoded key identity', async () => {
  const f = await fixture();
  try {
    const historical = pub(),
      issued = new Date().toISOString(),
      store = new Store(join(f.home, 'nerv.sqlite')),
      old = new Registry(store.db, f.old.publicKey),
      current = old.bases().find((b) => b.baseId === 'BASE-02')!;
    old.add(
      signRecord(f.oldPrivate, {
        kind: 'enrol',
        serial: 4,
        baseId: current.baseId,
        name: current.name,
        publicKey: historical,
        address: current.address,
        issued,
      }),
    );
    old.add(
      signRecord(f.oldPrivate, {
        kind: 'revoke',
        serial: 5,
        baseId: current.baseId,
        publicKey: historical + '=',
        issued,
      }),
    );
    old.add(
      signRecord(f.oldPrivate, {
        kind: 'enrol',
        serial: 6,
        baseId: current.baseId,
        name: current.name,
        publicKey: current.publicKey,
        address: current.address,
        issued,
      }),
    );
    store.close();
    const records = [
      ...f.bundle.records,
      signRecord(f.nextPrivate, {
        kind: 'enrol',
        serial: 4,
        baseId: 'BASE-03',
        name: 'Workshop',
        publicKey: historical,
        address: '127.0.0.1:14522',
        issued,
      }),
    ];
    assert.throws(() => planRootMigration(f.home, { ...f.bundle, records }, f.keyPath), /revoked/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

async function legacyAliasFixture() {
  const f = await fixture();
  const { renameSync } = await import('node:fs');
  const { canonical } = await import('../src/kaji.ts');
  renameSync(join(f.home, 'nerv.sqlite'), join(f.root, 'modern-fixture.sqlite'));
  const db = new DatabaseSync(join(f.home, 'nerv.sqlite'));
  db.exec(
    "CREATE TABLE registry(id TEXT PRIMARY KEY,serial INTEGER NOT NULL,kind TEXT NOT NULL,base_id TEXT NOT NULL,body TEXT NOT NULL,signature TEXT NOT NULL,received TEXT NOT NULL);CREATE TRIGGER registry_no_update BEFORE UPDATE ON registry BEGIN SELECT RAISE(ABORT,'registry records are append-only');END;CREATE TABLE kaji_seen(base_id TEXT PRIMARY KEY,last_seen TEXT NOT NULL);PRAGMA user_version=5;",
  );
  for (const r of f.before)
    db.prepare('INSERT INTO registry VALUES(?,?,?,?,?,?,?)').run(
      createHash('sha256').update(canonical(r)).digest('hex'),
      r.body.serial,
      r.body.kind,
      r.body.baseId,
      canonical(r.body),
      r.signature,
      new Date().toISOString(),
    );
  db.close();
  const file = join(f.home, 'config.json'),
    config = JSON.parse(readFileSync(file, 'utf8'));
  config.kaji.root = f.old.publicKey + '=';
  writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
  return f;
}
test('review regression: a legacy alias of the current root is not a fresh replacement root', async () => {
  const f = await legacyAliasFixture();
  try {
    writeFileSync(f.keyPath, f.old.file, { mode: 0o600 });
    assert.throws(
      () => planRootMigration(f.home, { root: f.old.publicKey, records: f.before }, f.keyPath),
      /different|fresh|canonical/,
    );
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
test('review regression: historical root reuse is rejected even when its stored root label used an alias', async () => {
  const f = await legacyAliasFixture();
  try {
    const first = planRootMigration(f.home, f.bundle, f.keyPath);
    await applyRootMigration(first, options(first.digest));
    const path = join(f.root, 'retired-root.enc');
    writeFileSync(path, f.old.file, { mode: 0o600 });
    assert.throws(
      () => planRootMigration(f.home, { root: f.old.publicKey, records: f.before }, path),
      /historical.*reuse|fresh/,
    );
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

// B-048: every CLI command runs this check first; while serve opens the database and switches it to WAL, it holds a
// write lock, so the check waits for it like Store does instead of failing at once with "database is locked".
test('the root-migration check waits for a brief database lock instead of failing', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-rm-lock-'));
  try {
    const file = databasePath(home);
    new DatabaseSync(file).close();
    const holder = spawn(
      process.execPath,
      [
        '-e',
        "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.argv[1]);d.exec('BEGIN EXCLUSIVE');" +
          "console.log('locked');setTimeout(()=>{d.exec('COMMIT');d.close();},400);",
        file,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    const exited = new Promise((done) => holder.once('exit', done));
    await new Promise<void>((done) => holder.stdout.once('data', () => done()));
    assert.doesNotThrow(() => assertRootMigrationReady(home));
    await exited;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// B-422-T01 review (#1836): the migration's config.json replacement takes the same lock as every config.json save, so a
// save in another process (a CLI command) is never lost between its hash check and its rename.
test('the migration waits for a config.json save in another process before it replaces config.json', async () => {
  const f = await fixture();
  try {
    const lock = join(f.home, 'config.json.lock'),
      released = join(f.root, 'released');
    // Another process holds the config lock for 800 ms, then says when it let go.
    const holder = spawn(process.execPath, [
      '-e',
      `const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(lock)},String(process.pid),{flag:'wx'});setTimeout(()=>{fs.rmSync(${JSON.stringify(lock)});fs.writeFileSync(${JSON.stringify(released)},String(Date.now()));},800);`,
    ]);
    const exited = new Promise((done) => holder.on('exit', done));
    while (!existsSync(lock)) await new Promise((r) => setTimeout(r, 10));
    const result = await applyRootMigration(f.plan, options(f.plan.digest));
    const replacedAt = Date.now();
    await exited;
    assert.equal(result.state, 'completed');
    assert.ok(existsSync(released), 'the holder let go before the migration replaced config.json');
    assert.ok(Number(readFileSync(released, 'utf8')) <= replacedAt);
    assert.equal(readConfig(f.home).kaji?.root, f.next.publicKey);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
