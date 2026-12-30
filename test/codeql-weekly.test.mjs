// @ts-check
// B-648: a merge to main cancelled the Swift job of the weekly CodeQL run, because both were in main's group.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/codeql.yml', import.meta.url), 'utf8');

test('the weekly CodeQL run is in no group a push or a pull request can cancel', () => {
  const group = /^concurrency:\n {2}group: \$\{\{ github\.workflow \}\}-\$\{\{ (.*) \}\}$/m.exec(workflow)?.[1];
  assert.ok(group, 'the group is one expression');
  const of = (github) =>
    new Function('github', `return ${group.replace('event.pull_request.number', 'event.pull_request?.number')}`)(
      github,
    );
  const main = { ref: 'refs/heads/main', event: {} };
  const weekly = of({ ...main, event_name: 'schedule', run_id: 1 });
  assert.notEqual(weekly, of({ ...main, event_name: 'push', run_id: 2 }));
  assert.notEqual(weekly, of({ ...main, event_name: 'schedule', run_id: 3 }));
  const pull = (run_id) => of({ ref: 'x', event_name: 'pull_request', run_id, event: { pull_request: { number: 5 } } });
  assert.equal(pull(4), pull(6), 'a newer push of a pull request still ends its older run');
});
