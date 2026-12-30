import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertPrivateFile } from './fixtures/posix.ts';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:https';
import { NativeAuth, initializeNativeTLS, loadNativeTLS } from '../src/native-auth.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
test('single-use, expiring invitations; hashed credentials persist and revoke without changing runtime identity', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-auth-'));
  let auth = new NativeAuth(dir);
  try {
    const identity = auth.runtimeId;
    const ticket = auth.issue('Mac', 1000);
    const claim = auth.claim(ticket.ticket, 2000);
    assert.equal(auth.authenticate(claim.token, 3000), true);
    assert.throws(() => auth.claim(ticket.ticket, 3000));
    const expired = auth.issue('Expired', 3000);
    assert.throws(() => auth.claim(expired.ticket, 123001));
    assert.equal(auth.authenticate(claim.token, claim.expiresAt), false);
    auth.close();
    auth = new NativeAuth(dir);
    assert.equal(auth.runtimeId, identity);
    assert.equal(auth.authenticate(claim.token, 4000), true);
    assert.equal(auth.revoke(claim.clientId), true);
    assert.equal(auth.authenticate(claim.token, 4001), false);
    assert.doesNotMatch(readFileSync(join(dir, 'native-auth.sqlite')).toString('latin1'), new RegExp(claim.token));
    assertPrivateFile(join(dir, 'native-auth.sqlite'));
    assert.ok(!JSON.stringify(auth.clients()).includes('hash'));
  } finally {
    auth.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test('native TLS pairing enforces trust, read-only scope, revocation and browser rejection', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-tls-'));
  const other = mkdtempSync(join(tmpdir(), 'nerv-other-'));
  const tls = initializeNativeTLS(dir);
  const again = initializeNativeTLS(dir);
  assert.equal(again.fingerprint, tls.fingerprint);
  assertPrivateFile(join(dir, 'native-key.pem'));
  const store = new Store(':memory:'),
    auth = new NativeAuth(dir),
    root = 'r'.repeat(32);
  assert.throws(() =>
    makeServer(store, root, { native: { auth, fingerprint: tls.fingerprint, port: 4319, webPort: 4317 } }),
  );
  const server = makeServer(store, root, {
    tls,
    native: { auth, fingerprint: tls.fingerprint, port: 4319, webPort: 4317 },
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const call = (
    path: string,
    method = 'GET',
    token?: string,
    payload?: object,
    origin?: string,
    ca = tls.cert,
  ): Promise<{ status: number; value: Record<string, unknown> }> =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: '127.0.0.1',
          port: addr.port,
          path,
          method,
          ca,
          headers: {
            ...(token ? { Authorization: 'Bearer ' + token } : {}),
            'Content-Type': 'application/json',
            ...(origin ? { Origin: origin } : {}),
          },
        },
        (res) => {
          let data = '';
          res.on('data', (v) => (data += v));
          res.on('end', () => resolve({ status: res.statusCode!, value: JSON.parse(data) }));
        },
      );
      req.on('error', reject);
      req.end(payload ? JSON.stringify(payload) : undefined);
    });
  try {
    assert.equal((await call('/api/pairing/tickets', 'POST', undefined, { label: 'Mac' })).status, 401);
    const ticket = await call('/api/pairing/tickets', 'POST', root, { label: 'Mac' });
    assert.equal(ticket.status, 201);
    const claim = await call('/api/pairing/claim', 'POST', undefined, { ticket: ticket.value.ticket });
    assert.equal(claim.status, 201);
    const token = claim.value.token as string;
    const sortie = store.ledger.openSortie('native-test', 'Review reminder', 'trusted');
    const approval = store.runAction(sortie, {
      tool: 'reminders.add',
      args: { title: 'Neutral reminder', due: '2099-01-01T00:00:00Z' },
      stage: 'prototype',
    });
    assert.ok(approval.approvalId);
    const notices = await call('/api/inbox/page?after=0&limit=5', 'GET', token);
    assert.equal(notices.status, 200);
    const notice = (notices.value.items as { kind: string; approval: { id: string; pending: boolean } }[])[0]!;
    assert.equal(notice.kind, 'approval');
    assert.equal(notice.approval.id, approval.approvalId);
    assert.equal(notice.approval.pending, true);
    // B-149 review: marking an inbox item read is a write: refused without sign-in and for a read-only native peer.
    const readPath = '/api/inbox/' + (notice as unknown as { id: string }).id + '/read';
    assert.equal((await call(readPath, 'POST')).status, 401);
    assert.equal((await call(readPath, 'POST', token)).status, 403);
    // F-268-T03: a queue's Save and Resume are the owner's, never a read-only client's.
    const setting = { queues: 1, runs: [], seen: {}, save: [{ queue: 1, grant: null, agent: 'claude' }] };
    assert.equal((await call('/api/live-index/queue-setting', 'PUT', token, setting)).status, 403);
    assert.equal((await call('/api/queues/controls', 'POST', token, { queue: 1, action: 'resume' })).status, 403);
    // F-110-T09: clearing a base setting override is a write: refused for a read-only native peer.
    assert.equal((await call('/api/settings/common/overrides/timeZone', 'DELETE', token)).status, 403);
    // F-004-T11 review: answering an inbox question is a write too: refused for a read-only native peer.
    const answerPath = '/api/inbox/' + (notice as unknown as { id: string }).id + '/answer';
    assert.equal((await call(answerPath, 'POST', token, { answer: { result: 'pass', note: null } })).status, 403);
    assert.equal(
      store.inbox().every((d) => (d as { read_at: unknown }).read_at === null),
      true,
    );
    const path = '/api/approvals/' + approval.approvalId;
    const preview = await call('/api/approvals?limit=5', 'GET', token);
    assert.equal(preview.status, 200);
    assert.deepEqual(preview.value, store.approvals());
    assert.doesNotMatch(JSON.stringify(preview.value), /grantId/);
    for (const decision of ['approve', 'reject', 'edit'])
      assert.equal((await call(path, 'POST', token, { decision })).status, 403);
    assert.equal(store.approvals().length, 1);
    assert.equal(store.pendingReminders().length, 0);
    assert.equal((await call(path, 'POST', root, { decision: 'approve' })).status, 200);
    assert.equal(store.pendingReminders().length, 1);
    assert.deepEqual((await call('/api/approvals?limit=5', 'GET', token)).value, []);
    assert.equal((await call(path, 'POST', root, { decision: 'approve' })).status, 200);
    assert.equal(store.pendingReminders().length, 1, 'another channel decision is still once-only');
    const settledNotice = (await call('/api/inbox/page?after=0&limit=5', 'GET', token)).value.items as {
      approval: { pending: boolean };
    }[];
    assert.equal(settledNotice[0]!.approval.pending, false);
    assert.equal((await call('/api/pairing/claim', 'POST', undefined, { ticket: ticket.value.ticket })).status, 400);
    assert.equal((await call('/api/doctor', 'GET', token)).value.runtimeId, auth.runtimeId);
    assert.equal(
      (await call('/api/reminders', 'POST', token, { title: 'No', due: '2099-01-01T00:00:00Z' })).status,
      403,
    );
    assert.equal((await call('/api/clients', 'GET', token)).status, 403);
    // F-250-T01: a conversation with Misato is the owner's, not a read-only client's.
    assert.equal((await call('/api/chat?conversation=dashboard:a1', 'GET', token)).status, 403);
    assert.equal(
      (await call('/api/pairing/claim', 'POST', undefined, { ticket: ticket.value.ticket }, 'http://evil.test')).status,
      403,
    );
    auth.revoke(claim.value.clientId as string);
    assert.equal((await call('/api/doctor', 'GET', token)).status, 401);
    const wrong = initializeNativeTLS(other);
    await assert.rejects(() => call('/api/doctor', 'GET', root, undefined, undefined, wrong.cert));
    assert.equal(loadNativeTLS(dir)!.fingerprint, tls.fingerprint);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    auth.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  }
});

test('B-072: a slow openssl is reported as a timeout, a missing one as missing, and leaves no partial TLS files', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-tls-slow-'));
  try {
    assert.throws(
      () => initializeNativeTLS(join(dir, 'missing'), { openssl: 'nerv-no-such-openssl' }),
      /openssl was not found/,
    );
    if (process.platform === 'win32') return t.skip('the slow fake openssl is a POSIX shell script');
    const slow = join(dir, 'slow-openssl');
    writeFileSync(slow, '#!/bin/sh\nfor a in "$@"; do last="$a"; done\necho partial > "$last"\nsleep 5\n', {
      mode: 0o700,
    });
    const home = join(dir, 'home');
    assert.throws(() => initializeNativeTLS(home, { openssl: slow, timeoutMs: 300 }), /timed out after 0\.3 s/);
    assert.ok(!existsSync(join(home, 'native-key.pem')) && !existsSync(join(home, 'native-cert.pem')));
    // A retry is not blocked by "Incomplete native TLS files".
    assert.ok(initializeNativeTLS(home).fingerprint);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
