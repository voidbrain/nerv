import { test } from 'node:test';
import assert from 'node:assert/strict';
import { updateArgs, updateCommand } from '../src/update-cli.ts';

// B-270-T01: `nerv update [--check | --release-stop FENCE]`. Only one exact positive fence releases a stop; anything
// else is the usage line, before any host, git or lifecycle is touched.
test('B-270-T01: nerv update parses --check and --release-stop FENCE', () => {
  assert.deepEqual(updateArgs([]), { check: false });
  assert.deepEqual(updateArgs(['--check']), { check: true });
  assert.deepEqual(updateArgs(['--release-stop', '299']), { check: false, releaseStop: 299 });
});

test('B-270-T01: nerv update refuses a missing, malformed or combined --release-stop before touching anything', async () => {
  for (const args of [
    ['--release-stop'],
    ['--release-stop', '0'],
    ['--release-stop', '-3'],
    ['--release-stop', '1.5'],
    ['--release-stop', '0x12'],
    ['--release-stop', 'fence'],
    ['--release-stop', '99999999999999999999'],
    ['--release-stop', '12', '--check'],
    ['--check', '--release-stop', '12'],
    ['--release-stop', '12', '13'],
    ['--force'],
  ]) {
    assert.throws(
      () => updateArgs(args),
      /^Error: Usage: nerv update \[--check \| --release-stop FENCE \| --background \| --cancel-drain\]$/,
      args.join(' '),
    );
    await assert.rejects(updateCommand(args, '/nonexistent/neutral-home'), /Usage: nerv update/, args.join(' '));
  }
});
