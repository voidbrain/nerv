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

/** What a page that joins now gets, in one piece. */
const joined = (kept: KeptOutput): string => {
  const frames: Buffer[] = [];
  kept.send((f) => frames.push(Buffer.from(f)), false);
  return Buffer.concat(frames).toString();
};

test('B-647-T08: a code that the limit cuts, one byte at a time, is not lost, and a page that joins inside it gets it whole', () => {
  const kept = new KeptOutput(4);
  const size = { cols: 120, rows: 30 };
  const on = '\x1b[?1049h\x1b[?1000;1006h';
  for (const c of on + '....') kept.add(buf(c), size);
  assert.equal(joined(kept), '\x1b[?1049h\x1b[?1000h\x1b[?1006h....');
  // The page joins while the code that ends the own screen is cut in two: its first part goes out before the rest.
  for (const c of '\x1b[?1049l') kept.add(buf(c), size);
  assert.equal(joined(kept), '\x1b[?1049h\x1b[?1000h\x1b[?1006h\x1b[?1049l');
  for (const c of '....') kept.add(buf(c), size);
  assert.equal(joined(kept), '\x1b[?1000h\x1b[?1006h....');
  const drawn: string[] = [];
  for (const c of '\x1b[?2004h') kept.add(buf(c), size);
  kept.send((f) => drawn.push(f.toString()), true);
  assert.deepEqual(drawn.slice(0, 3), ['\x1b[?1000h\x1b[?1006h', '{"drawn":{"cols":120,"rows":30}}', '\x1b[?2004h']);
});

test('B-647-T08: a full reset forgets the modes, and one of a kind replaces the other', () => {
  const size = { cols: 120, rows: 30 };
  const after = (codes: string) => {
    const kept = new KeptOutput(4);
    kept.add(buf(codes), size);
    kept.add(buf('....'), size);
    return joined(kept).slice(0, -4);
  };
  assert.equal(after('\x1b[?1049h\x1b[?1003h\x1bc'), '');
  assert.equal(after('\x1b[?47h\x1b[?1049l'), '');
  assert.equal(after('\x1b[?1003h\x1b[?1000h'), '\x1b[?1000h');
  assert.equal(after('\x1b[?1000h\x1b[?1002h\x1b[?1002l'), '');
  assert.equal(after('\x1b[?1004h\x1b[?25l'), '\x1b[?1004h');
});

test('B-647: ten thousand full lines, all that a page can hold, come back', () => {
  const kept = new KeptOutput();
  const lines = Array.from({ length: 10_000 }, (_, i) => `line ${i + 1} `.padEnd(120, '.'));
  for (const line of lines) kept.add(buf(`${line}\r\n`), { cols: 120, rows: 30 });
  assert.equal(kept.runs()[0]!.data.toString(), lines.map((line) => `${line}\r\n`).join(''));
});
