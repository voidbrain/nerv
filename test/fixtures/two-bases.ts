// Two real data homes, the main and its standby base, joined by a Kaji line on a real port (F-016-T20).
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after } from 'node:test';
import { runKajiCommand } from '../../src/cli-kaji.ts';
import { readCoordinatorFencingState } from '../../src/coordinator-authority.ts';
import { registryPort } from '../../src/coordinator-epoch.ts';
import { applyCoordinatorLease } from '../../src/coordinator-lease.ts';
import { STANDBY_DB_FILE } from '../../src/coordinator-relocation.ts';
import { coordinatorLeaseService } from '../../src/coordinator-serve.ts';
import { COORDINATOR_STATE_SCHEMA } from '../../src/coordinator-snapshot.ts';
import { pinKajiRoot, readConfig, setBase } from '../../src/config.ts';
import { KajiLink } from '../../src/kaji-link.ts';
import { Registry, baseKey, signRecord, type RegistryBody } from '../../src/kaji.ts';
import { Store } from '../../src/store.ts';

export const X = 'NERV-01';
export const B = 'NERV-02';
export const ISSUED = '2026-11-24T10:00:00.000Z';
export const OUT_1 = '00000000-0000-4000-8000-0000000000d1';
export const OUT_2 = '00000000-0000-4000-8000-0000000000d2';

export async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = (srv.address() as { port: number }).port;
      srv.close(() => resolve(p));
    });
  });
}

export function outboxRow(db: DatabaseSync, id: string) {
  db.prepare('INSERT INTO kaji_outbox VALUES(?,?,?,?,?,?,?,?,?)').run(
    id,
    '00000000-0000-4000-8000-0000000000c1',
    B,
    'neutral.tool',
    '{}',
    'Neutral request',
    ISSUED,
    null,
    null,
  );
}

export function readStandby<T>(home: string, fn: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(join(home, STANDBY_DB_FILE));
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

export const headOf = (db: DatabaseSync) =>
  db.prepare('SELECT coordinator_epoch, head_seq, state_digest FROM coordinator_state WHERE id = 1').get() as {
    coordinator_epoch: number;
    head_seq: number;
    state_digest: string | null;
  };

// Windows CI: two homes with keys, stores and signed records cost seconds there; built once, copied per test.
let template: { dir: string; rootPub: string; rootKey: KeyObject; serial: number } | undefined;
after(() => {
  if (template) rmSync(template.dir, { recursive: true, force: true });
});

async function buildTemplate() {
  if (template) return template;
  const dir = mkdtempSync(join(tmpdir(), 'nerv-ship-template-'));
  const root = generateKeyPairSync('ed25519');
  const rootPub = root.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const ports: Record<string, number> = { [X]: await freePort(), [B]: await freePort() };
  const keys: Record<string, string> = {};
  for (const id of [X, B]) {
    const home = join(dir, id);
    mkdirSync(home, { recursive: true });
    setBase(home, { id, name: id });
    pinKajiRoot(home, rootPub, true);
    keys[id] = baseKey(home).publicKey;
  }
  let serial = 0;
  const records = [
    ...[X, B].map((id) => ({
      kind: 'enrol',
      baseId: id,
      name: id,
      publicKey: keys[id],
      address: `127.0.0.1:${ports[id]}`,
    })),
    { kind: 'main', baseId: X, coordinatorEpoch: 2 },
  ].map((body) =>
    signRecord(root.privateKey, { ...body, serial: ++serial, issued: ISSUED } as unknown as RegistryBody),
  );
  for (const id of [X, B]) {
    const home = join(dir, id);
    const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
    const reg = new Registry(store.db, rootPub);
    for (const r of records) reg.add(r, new Date(ISSUED));
    if (id === X) {
      store.db.exec(COORDINATOR_STATE_SCHEMA);
      store.db
        .prepare(
          `INSERT INTO coordinator_state(id, coordinator_epoch, coordinator_fence, replication_mode, head_seq, lease_expires_at)
           VALUES (1, 2, 3, 'active', 0, 0)`,
        )
        .run();
      outboxRow(store.db, OUT_1);
    }
    store.close();
  }
  template = { dir, rootPub, rootKey: root.privateKey, serial };
  return template;
}

export interface Side {
  readonly id: string;
  readonly home: string;
  readonly store: Store;
  readonly lease: ReturnType<typeof coordinatorLeaseService>;
  link: KajiLink;
}

export async function twoBases() {
  const t = await buildTemplate();
  const dir = mkdtempSync(join(tmpdir(), 'nerv-ship-'));
  cpSync(t.dir, dir, { recursive: true });
  const sides: Record<string, Side> = {};
  let serial = t.serial;
  const linkFor = (s: Omit<Side, 'link'>) =>
    new KajiLink({
      ...s.lease.kajiOptions(),
      trust: { root: t.rootPub, required: true },
      baseId: s.id,
      key: baseKey(s.home).privateKey,
      publicKey: baseKey(s.home).publicKey,
      registry: registryPort(new Registry(s.store.db, t.rootPub)),
      log: () => {},
    });
  for (const id of [X, B]) {
    const home = join(dir, id);
    const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
    const lease = coordinatorLeaseService({
      home,
      databasePath: join(home, 'nerv.sqlite'),
      baseId: id,
      root: t.rootPub,
      ownPublicKey: baseKey(home).publicKey,
    });
    const side = { id, home, store, lease } as Side;
    side.link = linkFor(side);
    sides[id] = side;
  }
  // X holds a live lease (as if B had acked it a moment ago).
  applyCoordinatorLease(sides[X]!.store.db, {
    coordinatorEpoch: 2,
    reqStartedWallMs: Date.now(),
    reqStartedMonoNs: process.hrtime.bigint(),
  });
  await sides[B]!.link.start(600_000);
  return {
    dir,
    rootPub: t.rootPub,
    /** The owner signs a record with the root key. */
    sign: (body: Record<string, unknown>) =>
      signRecord(t.rootKey, { ...body, serial: ++serial, issued: ISSUED } as unknown as RegistryBody),
    x: sides[X]!,
    b: sides[B]!,
    /** B's serve restarts its Kaji line (same port, same handlers). */
    async restartB() {
      await sides[B]!.link.stop();
      sides[B]!.link = linkFor(sides[B]!);
      await sides[B]!.link.start(600_000);
    },
    async close() {
      for (const s of Object.values(sides)) {
        await s.link.stop();
        await s.lease.stopAsync();
        s.store.close();
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export const modeOf = (db: DatabaseSync) => readCoordinatorFencingState(db)?.replicationMode;

export async function kaji(home: string, store: Store, args: string[]): Promise<string> {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.join(' '));
  try {
    await runKajiCommand(args, home, store, readConfig(home), {
      readSecret: async () => '',
      flag: () => undefined,
    });
  } finally {
    console.log = log;
  }
  return lines.join('\n');
}
