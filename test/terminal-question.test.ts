/** Where a line the owner sent is marked in a terminal: from the keys and the escape codes, never from words. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QuestionPlace } from '../src/terminal-question.ts';

const bytes = (s: string) => new TextEncoder().encode(s);
const type = (place: QuestionPlace, text: string) => {
  for (const key of text) place.typed(key);
};

test('a shell: the mark stands before what follows Return, once', () => {
  const place = new QuestionPlace();
  type(place, 'ls');
  assert.equal(place.see(bytes('ls')), undefined, 'nothing was sent yet');
  type(place, '\r');
  assert.equal(place.see(bytes('\x1b[?2004l\r\r\n')), 0);
  assert.equal(place.see(bytes('file\r\n')), undefined);
});

test('a program with its own field: the mark stands where it goes up to and writes the line', () => {
  // The codes Claude Code 2.1.358 sent after Return in its classic renderer, with an invented question.
  const codes = '\x1b[14D\x1b[3B\r\x1b[4A\x1b[48;5;236m\x1b[38;5;248m';
  const place = new QuestionPlace();
  type(place, 'a question\r');
  assert.equal(place.see(bytes('\x1b]0;a title\x07')), undefined, 'a title writes nothing');
  assert.equal(place.see(bytes(`${codes}> a question\r\n`)), codes.length);

  type(place, 'next\r');
  assert.equal(place.see(bytes('\x1b[4A')), undefined);
  assert.equal(place.see(bytes('\r\n\r\n> next')), 4, 'also in two pieces, and after going down again');
});

test('only a Return with text typed or pasted leaves a mark', () => {
  const none = (...keys: string[]) => {
    const place = new QuestionPlace();
    for (const key of keys) place.typed(key);
    assert.equal(place.see(bytes('\r\n')), undefined, JSON.stringify(keys));
  };
  none('\r');
  none('\x1b[B', '\r');
  none('a', '\x03', '\r');
  none('a', '\x15', '\r');
  none('a', '\x1b\r');
  none('\x1b[?1;2c', '\r');
  none('');
  const place = new QuestionPlace();
  place.typed('two\rlines', true);
  assert.equal(place.see(bytes('two')), undefined, 'a Return inside a paste is not one');
  place.typed('\r');
  assert.equal(place.see(bytes('\x1b(B\x1bP0$r\x1b\\\r\n')), 0);
});
