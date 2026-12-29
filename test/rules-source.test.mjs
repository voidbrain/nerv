// @ts-check
// F-278-T03: rules of docs/agents and README that a source read can refuse. Each test names the rule it keeps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');
const inside = (dir) =>
  readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.ts$/.test(e.name))
    .map((e) => join(e.parentPath, e.name).slice(root.length).split(sep).join('/'));

test('route health: only the local route has a probe, the cloud route is never probed', () => {
  const source = read('src/brain-process.ts');
  const probe = source.slice(source.indexOf('function probe()'), source.indexOf('\nload();'));
  assert.match(probe, /watch\.record\('local'/);
  assert.doesNotMatch(probe, /cloud/);
  assert.equal(source.match(/\bconnect\(/g)?.length, 1, 'a second socket would be a second probe');
});

test('push: the permission prompt is asked in one place, push-subscription.ts', () => {
  const callers = inside('web/src').filter((f) => /requestPermission\s*\(/.test(read(f)));
  assert.deepEqual(callers, ['web/src/push-subscription.ts']);
});

test('live views: innerHTML in web/src stays the five known uses', () => {
  const found = {};
  for (const f of inside('web/src')) {
    const n = read(f).match(/innerHTML/g)?.length;
    if (n) found[f] = n;
  }
  assert.deepEqual(found, {
    'web/src/job-changes.ts': 1,
    'web/src/live-index-search.ts': 1,
    'web/src/summary-panel.ts': 1,
    'web/src/work-graph.ts': 2,
  });
});

test('the loopback port: README and proxy.conf.json name the port of src/config.ts', () => {
  const port = read('src/config.ts').match(/export const defaults[^\n]*\bport: (\d+)/)?.[1];
  assert.ok(port, 'src/config.ts has no default port');
  assert.ok(read('README.md').includes(`127.0.0.1:${port}`), 'README.md');
  assert.ok(read('proxy.conf.json').includes(`127.0.0.1:${port}`), 'proxy.conf.json');
});

test('peer seats get the request alone: VerdictAsk has no "earlier" field', () => {
  const source = read('src/kaji-link.ts');
  const start = source.indexOf('export interface VerdictAsk {');
  const body = source.slice(start, source.indexOf('}', start));
  assert.deepEqual(
    [...body.matchAll(/^\s+(\w+)\??:/gm)].map((m) => m[1]),
    ['request', 'tool', 'args', 'effect'],
  );
});

test('model defaults: each known local model names the report or step its default comes from', () => {
  const source = read('src/model-setup.ts');
  const at = source.indexOf('export const MODEL_PARAMETER_DEFAULTS');
  const comment = source.slice(source.lastIndexOf('/**', at), at);
  const body = source.slice(at, source.indexOf('\n};', at));
  const models = [...body.matchAll(/^\s+'([^']+)':/gm)].map((m) => m[1]);
  assert.ok(models.length >= 2, 'the defaults were not found');
  for (const model of models) {
    // from the model's name to the end of its sentence
    const said = comment.slice(comment.indexOf(model.split(':')[0])).split('. ')[0];
    assert.ok(comment.includes(model.split(':')[0]), model);
    assert.match(said, /F-\d+-T\d+|night/, model);
  }
});
