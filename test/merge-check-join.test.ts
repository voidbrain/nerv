// F-191-T26: the lander's tool asks NERV of each pull request just before it merges it. Across the join: this repository's
// own setting, the tool's own question and NERV's own answer; only the verdicts are invented.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { defaults } from '../src/config.ts';
import { answerMergeCheck, MERGE_CHECK_PATH, type MergeCheckApi } from '../src/review-gate.ts';
// @ts-expect-error the harness's tool has no types
import { landingServices } from '../tools/landing-service.mjs';

const settings = readFileSync(new URL('../.harness.json', import.meta.url), 'utf8');
const url = (JSON.parse(settings) as { landing: { mergeCheck?: string } }).landing.mergeCheck;
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
/** 7 is approved at A; 8 is refused. */
const nerv: MergeCheckApi = {
  mayMerge: async (_repo, prs) => prs.map(({ pr }) => ({ pr, head: A, why: pr === 7 ? null : 'changes requested' })),
};
const server = createServer((req, res) => {
  let text = '';
  req.on('data', (d: Buffer) => (text += d.toString()));
  req.on('end', () => {
    if (req.url !== MERGE_CHECK_PATH) return void res.writeHead(404).end();
    void answerMergeCheck(nerv, req, async () => JSON.parse(text) as Record<string, unknown>).then((a) =>
      res.writeHead(a.status, { 'content-type': 'application/json' }).end(JSON.stringify(a.value)),
    );
  });
});
let port = 0;
before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as AddressInfo).port;
});
after(() => server.close());

const refusals = async (asked: { pr: number; head: string }[], at = port): Promise<Map<string, string>> => {
  const tool = landingServices({
    repo: 'voidbrain/nerv',
    every: 0,
    settings: () => settings.replaceAll(`:${defaults.port}/`, `:${at}/`),
    handed: undefined,
  }) as { refusals(asked: { pr: number; head: string; base: string }[]): Promise<Map<string, string>> };
  return tool.refusals(asked.map((a) => ({ ...a, base: 'main' })));
};

test('this repository names the address where NERV answers', () => {
  assert.equal(url, `http://127.0.0.1:${defaults.port}${MERGE_CHECK_PATH}`);
});

test('an approved one may merge; a refused one is kept out with the reason', async () => {
  const no = await refusals([
    { pr: 7, head: A },
    { pr: 8, head: A },
  ]);
  assert.deepEqual([...no], [['8', 'changes requested']]);
});

test('an approval of another commit is none', async () => {
  assert.deepEqual([...(await refusals([{ pr: 7, head: B }])).keys()], ['7']);
});

test('no answer keeps it out', async () => {
  assert.deepEqual([...(await refusals([{ pr: 7, head: A }], 1)).keys()], ['7']);
});
