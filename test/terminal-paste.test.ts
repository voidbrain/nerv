import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PasteMode } from '../src/terminal-paste.ts';

const bytes = (s: string) => new TextEncoder().encode(s);

test('a paste gets its marks once the shell asked for them, so a line break in it does not run', () => {
  const mode = new PasteMode();
  assert.equal(mode.text('one\ntwo\r\nthree'), 'one\rtwo\rthree', 'a program without marks gets the plain text');
  mode.see(bytes('$ \x1b[?2004h'));
  assert.equal(mode.text('one\ntwo'), '\x1b[200~one\rtwo\x1b[201~');
  assert.equal(mode.text('a\x1b[201~\nrm b'), '\x1b[200~a[201~\rrm b\x1b[201~', 'the text cannot end the marks');
  mode.see(bytes('\x1b[?2004l'));
  assert.equal(mode.text('one\n'), 'one\r');
});

test('the wish is read when split over frames, set together with others, and cleared by a reset', () => {
  const mode = new PasteMode();
  mode.see(bytes('text \x1b[?20'));
  mode.see(bytes('04h more'));
  assert.match(mode.text('x'), /200~/);
  mode.see(bytes('\x1bc'));
  assert.equal(mode.text('x'), 'x');
  mode.see(bytes('\x1b[?1049;2004h\x1b[?25l'));
  assert.match(mode.text('x'), /200~/);
});

test('F-174-T04: a dropped path goes only between marks, never as keys', () => {
  const mode = new PasteMode();
  assert.equal(mode.path("'/tmp/a' "), undefined, 'the program asked for none');
  mode.see(bytes('\x1b[?2004h'));
  assert.equal(mode.path("'/tmp/a' "), "\x1b[200~'/tmp/a' \x1b[201~");
  mode.see(bytes('\x1b[?2004l'));
  assert.equal(mode.path("'/tmp/a' "), undefined);
});
