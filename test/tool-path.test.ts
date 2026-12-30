import assert from 'node:assert/strict';
import { delimiter } from 'node:path';
import { test } from 'node:test';
import { gitCommandEnv } from '../src/tool-path.ts';

// B-436-T14: on Windows the search path is named Path, and process.env in a worker thread finds a name only letter for
// letter: git was looked for in Node's own folder alone and not found.
test('gitCommandEnv keeps the search path as Windows names it, Path, and gives only one', () => {
  const env = gitCommandEnv({ Path: ['/first', '/second'].join(delimiter), HOME: '/home' }, []);
  assert.deepEqual(env.PATH?.split(delimiter).slice(1), ['/first', '/second']);
  assert.deepEqual(
    Object.keys(env).filter((k) => k.toUpperCase() === 'PATH'),
    ['PATH'],
  );
});
