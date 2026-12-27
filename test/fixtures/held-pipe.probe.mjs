// @ts-check
// B-606: test files whose child process has ended while a process it started still holds its stderr. Not part of the
// suite; test/held-pipe.test.ts runs them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { browser } from './browser.mjs';

test('uses the browser helper', async () => {
  await browser(async ({ evaluate }) => assert.equal(await evaluate('1'), 'ok'));
});

test('leaves its pipe open', async () => {
  const child = spawn(String(process.env.CHROME_BIN), [], { stdio: ['ignore', 'ignore', 'pipe'] });
  await new Promise((done) => child.stderr.once('data', done));
  child.kill();
  await new Promise((done) => child.once('exit', done));
});

test('leaves one timer', () => {
  setTimeout(() => {}, 40_000);
});
