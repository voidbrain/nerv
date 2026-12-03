import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  JobOutput,
  OUTPUT_BOUND,
  readOutputEvents,
  redactOutput,
} from '../src/coding-job-output.ts';

// F-090-T10: a coding job's live output, bounded, redacted, read-only. Invented secrets only (never real ones).
describe('F-090-T10 redaction', () => {
  it('hides tokens, keys and secrets but keeps the rest of the line', () => {
    const lines = [
      'push with ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 now',
      'export ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789',
      'Authorization: Bearer abcdef1234567890abcdef1234567890',
      '{"token": "c3VwZXItc2VjcmV0LXZhbHVlLWZvci10ZXN0cw=="}',
      'password=hunter2-invented',
      'aws AKIAABCDEFGHIJKLMNOP key',
      '-----BEGIN OPENSSH PRIVATE KEY-----',
    ].join('\n');
    const out = redactOutput(lines);
    for (const secret of [
      'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
      'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789',
      'abcdef1234567890abcdef1234567890',
      'c3VwZXItc2VjcmV0LXZhbHVlLWZvci10ZXN0cw==',
      'hunter2-invented',
      'AKIAABCDEFGHIJKLMNOP',
    ])
      assert.ok(!out.includes(secret), `redacted: ${secret}`);
    assert.match(out, /push with \[redacted\] now/);
    assert.match(out, /PRIVATE KEY/);
    assert.equal(redactOutput('npm test: 12 passing'), 'npm test: 12 passing');
  });

  it('never leaks a secret split across two chunks', () => {
    const out = new JobOutput();
    out.append('token ghp_ABCDEFGHIJKLM');
    out.append('NOPQRSTUVWXYZ0123456789 end\n');
    assert.ok(!out.read(0).text.includes('NOPQRSTUVWXYZ'));
    assert.match(out.read(0).text, /token \[redacted\] end/);
  });
});

describe('F-090-T10 bound and reconnect', () => {
  it('keeps only the newest output up to the bound and says what was dropped', () => {
    const out = new JobOutput();
    for (let i = 0; i < 2000; i++) out.append(`line ${i} ${'x'.repeat(60)}\n`);
    const all = out.read(0);
    assert.ok(all.text.length <= OUTPUT_BOUND);
    assert.equal(all.truncated, true);
    assert.match(all.text, /line 1999 /);
  });

  it('a reconnect from an offset gets only what came after it; done ends the stream', () => {
    const out = new JobOutput();
    out.append('first\n');
    const a = out.read(0);
    out.append('second\n');
    const b = out.read(a.offset);
    assert.equal(b.text, 'second\n');
    assert.equal(b.done, false);
    out.end();
    out.append('ignored after end\n');
    assert.deepEqual(out.read(b.offset), { text: '', offset: b.offset, truncated: false, done: true });
  });

  it('the dashboard reads output and end events from the stream in any chunking', () => {
    const wire = 'event: output\ndata: {"text":"a\\n","offset":2}\n\n: heartbeat\n\nevent: end\ndata: {}\n\n';
    let pending = '';
    const events: { event: string; data: unknown }[] = [];
    for (const ch of wire) {
      const r = readOutputEvents(pending, ch);
      pending = r.pending;
      events.push(...r.events);
    }
    assert.deepEqual(events, [
      { event: 'output', data: { text: 'a\n', offset: 2 } },
      { event: 'end', data: {} },
    ]);
  });
});
