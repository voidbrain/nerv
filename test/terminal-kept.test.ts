/** Kept terminal output runs with the size (cols, rows) the terminal had when each piece was printed. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEEP_BYTES, KeptOutput } from '../src/terminal-kept.ts';

const buf = (s: string) => Buffer.from(s);

test('nothing kept gives no runs and sends no message', () => {
  const kept = new KeptOutput();
  assert.deepEqual(kept.runs(), []);
  kept.add(Buffer.alloc(0), { cols: 120, rows: 30 });
  assert.deepEqual(kept.runs(), []);
  const frames: (string | Buffer)[] = [];
  kept.send((f) => frames.push(f), true);
  kept.send((f) => frames.push(f), false);
  assert.deepEqual(frames, []);
});

test('pieces of one size form one run, and a new size starts a new run', () => {
  const kept = new KeptOutput();
  const size = { cols: 120, rows: 30 };
  kept.add(buf('hello '), size);
  kept.add(buf('world'), { cols: 120, rows: 30 });
  size.cols = 40;
  kept.add(buf('narrow'), { cols: 70, rows: 30 });
  kept.add(buf('!'), { cols: 70, rows: 30 });
  kept.add(buf('short'), { cols: 70, rows: 20 });
  kept.add(buf('back'), { cols: 120, rows: 30 });

  assert.deepEqual(
    kept.runs().map((r) => [r.size, r.data.toString()]),
    [
      [{ cols: 120, rows: 30 }, 'hello world'],
      [{ cols: 70, rows: 30 }, 'narrow!'],
      [{ cols: 70, rows: 20 }, 'short'],
      [{ cols: 120, rows: 30 }, 'back'],
    ],
  );

  const drawnFrames: string[] = [];
  kept.send((f) => drawnFrames.push(Buffer.isBuffer(f) ? `bin:${f.toString()}` : f), true);
  assert.deepEqual(drawnFrames, [
    '{"drawn":{"cols":120,"rows":30}}',
    'bin:hello world',
    '{"drawn":{"cols":70,"rows":30}}',
    'bin:narrow!',
    '{"drawn":{"cols":70,"rows":20}}',
    'bin:short',
    '{"drawn":{"cols":120,"rows":30}}',
    'bin:back',
    '{"drawn":null}',
  ]);

  const plainFrames: string[] = [];
  kept.send((f) => plainFrames.push(Buffer.isBuffer(f) ? `bin:${f.toString()}` : f), false);
  assert.deepEqual(plainFrames, ['bin:hello worldnarrow!shortback']);
});

test('trimming to the limit keeps the newest bytes and their size', () => {
  const kept = new KeptOutput(10);
  kept.add(buf('abc'), { cols: 120, rows: 30 });
  kept.add(buf('def'), { cols: 120, rows: 30 });
  kept.add(buf('123456'), { cols: 70, rows: 24 });
  assert.deepEqual(
    kept.runs().map((r) => [r.size, r.data.toString()]),
    [
      [{ cols: 120, rows: 30 }, 'cdef'],
      [{ cols: 70, rows: 24 }, '123456'],
    ],
  );

  kept.add(buf('7890ab'), { cols: 70, rows: 24 });
  assert.deepEqual(
    kept.runs().map((r) => [r.size, r.data.toString()]),
    [[{ cols: 70, rows: 24 }, '34567890ab']],
  );

  kept.add(buf('0123456789xyz'), { cols: 90, rows: 25 });
  assert.deepEqual(
    kept.runs().map((r) => [r.size, r.data.toString()]),
    [[{ cols: 90, rows: 25 }, '3456789xyz']],
  );

  const full = new KeptOutput();
  full.add(Buffer.alloc(KEEP_BYTES, 'a'), { cols: 120, rows: 30 });
  full.add(buf('tail'), { cols: 70, rows: 24 });
  assert.deepEqual(
    full.runs().map((r) => [r.size, r.data.length, r.data.subarray(-4).toString()]),
    [
      [{ cols: 120, rows: 30 }, KEEP_BYTES - 4, 'aaaa'],
      [{ cols: 70, rows: 24 }, 4, 'tail'],
    ],
  );
});

test('B-647-T08: modes a program set before the kept part are sent first, without its text', () => {
  const kept = new KeptOutput(20);
  const size = { cols: 120, rows: 30 };
  kept.add(buf('\x1b[?1049h\x1b[?1000;1006h\x1b[?2004hsecret start'), size);
  kept.add(buf('\x1b[?2004l'), size);
  kept.add(buf('x'.repeat(20)), size);
  const frames: string[] = [];
  kept.send((f) => frames.push(Buffer.isBuffer(f) ? f.toString() : f), false);
  assert.equal(frames.length, 1);
  assert.equal(frames[0], `\x1b[?1049h\x1b[?1000h\x1b[?1006h${'x'.repeat(20)}`);
  assert.ok(!frames[0]!.includes('secret'));
});

test('B-647: ten thousand full lines, all that a page can hold, come back', () => {
  const kept = new KeptOutput();
  const lines = Array.from({ length: 10_000 }, (_, i) => `line ${i + 1} `.padEnd(120, '.'));
  for (const line of lines) kept.add(buf(`${line}\r\n`), { cols: 120, rows: 30 });
  assert.equal(kept.runs()[0]!.data.toString(), lines.map((line) => `${line}\r\n`).join(''));
});
