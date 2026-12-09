// F-169-T06: Explain on a step that waits on the owner: the local model gets only the step, its record and its linked
// procedure, and answers in a few plain sentences in the owner's language; it never decides, writes or starts anything;
// a failed or slow model says so in words; the answer is kept until the record changes. Unit tests with a fake model,
// and the join through HTTP. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ExplainCache, explainGap, explainPrompt, explainStep, type ExplainSources } from '../src/step-explain.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const STEP = JSON.stringify({
  id: 'F-001-T02',
  parent: 'F-001',
  title: 'Owner decision: paint the shed green or blue',
  ownerKind: 'decision',
  ownerLink: 'docs/procedures/paint.md',
});
const RECORD = '### F-001\n\n**Paint the shed**\n\nThe shed needs a colour before winter.';
const PROCEDURE = '# Choosing paint\n\nGreen hides moss; blue fades in sun.';

function sources(over: Partial<ExplainSources> = {}): ExplainSources & { asked: { system: string; prompt: string }[] } {
  const asked: { system: string; prompt: string }[] = [];
  return {
    asked,
    record: async (ref) => (ref === 'alpha:F-001-T02' ? STEP : ref === 'alpha:F-001' ? RECORD : null),
    procedure: (repo, file) => (repo === 'alpha' && file === 'docs/procedures/paint.md' ? PROCEDURE : null),
    ask: async (a) => {
      asked.push({ system: a.system ?? '', prompt: a.prompt });
      assert.equal(a.privacy, 'local-only');
      return { text: '  It asks you to pick a colour.  ' };
    },
    ...over,
  };
}

describe('F-169-T06 the prompt holds only the step, its record and its procedure', () => {
  it('names the four questions, the language, and that the model decides nothing', () => {
    const { system, prompt } = explainPrompt({
      language: 'it',
      ref: 'alpha:F-001-T02',
      step: STEP,
      record: RECORD,
      procedure: PROCEDURE,
    });
    assert.match(system, /Italian/);
    assert.match(system, /what it is/i);
    assert.match(system, /why it waits on the owner/i);
    assert.match(system, /what each choice changes/i);
    assert.match(system, /if nothing is done/i);
    assert.match(system, /never decide/i);
    for (const part of [STEP, RECORD, PROCEDURE]) assert.ok(prompt.includes(part));
    assert.doesNotMatch(
      explainPrompt({ language: 'en', ref: 'a:F-001-T01', step: '{}', record: '', procedure: null }).prompt,
      /Procedure/,
    );
  });

  it('cuts each part to a bound', () => {
    const { prompt } = explainPrompt({
      language: 'en',
      ref: 'a:F-001-T01',
      step: 'x'.repeat(50000),
      record: '',
      procedure: null,
    });
    assert.ok(prompt.length < 20000);
  });
});

describe('F-169-T06 explainStep', () => {
  it('reads the step, its record and its procedure, asks the local model, and keeps the answer', async () => {
    const s = sources();
    const cache = new ExplainCache();
    const first = await explainStep(s, { ref: 'alpha:F-001-T02', language: 'en' }, cache);
    assert.deepEqual(first, { state: 'ready', text: 'It asks you to pick a colour.', cached: false });
    assert.equal(s.asked.length, 1);
    assert.ok(s.asked[0]!.prompt.includes(PROCEDURE));
    assert.deepEqual(await explainStep(s, { ref: 'alpha:F-001-T02', language: 'en' }, cache), {
      ...first,
      cached: true,
    });
    assert.equal(s.asked.length, 1, 'kept: not asked again');
    // Another language, or a changed record, asks again.
    await explainStep(s, { ref: 'alpha:F-001-T02', language: 'it' }, cache);
    assert.equal(s.asked.length, 2);
    const changed = sources({ record: async (ref) => (ref === 'alpha:F-001' ? RECORD + ' Now urgent.' : STEP) });
    await explainStep({ ...changed, ask: s.ask }, { ref: 'alpha:F-001-T02', language: 'en' }, cache);
    assert.equal(s.asked.length, 3);
  });

  it('says in words when the model fails, is slow, answers nothing, or the step cannot be read', async () => {
    const cache = new ExplainCache();
    const failed = await explainStep(
      sources({ ask: async () => Promise.reject(new Error('connection refused')) }),
      { ref: 'alpha:F-001-T02', language: 'en' },
      cache,
    );
    assert.deepEqual(failed, { state: 'failed', reason: 'The local model did not answer: connection refused' });
    const slow = await explainStep(
      sources({ ask: () => new Promise(() => {}) }),
      { ref: 'alpha:F-001-T02', language: 'en' },
      cache,
      50,
    );
    assert.deepEqual(slow, { state: 'failed', reason: 'The local model did not answer in time.' });
    const empty = await explainStep(
      sources({ ask: async () => ({ text: ' ' }) }),
      { ref: 'alpha:F-001-T02', language: 'en' },
      cache,
    );
    assert.deepEqual(empty, { state: 'failed', reason: 'The local model answered nothing.' });
    const gone = await explainStep(
      sources({ record: async () => null }),
      { ref: 'alpha:F-001-T02', language: 'en' },
      cache,
    );
    assert.deepEqual(gone, { state: 'failed', reason: 'alpha:F-001-T02 could not be read.' });
    // A failure is never kept.
    assert.equal((await explainStep(sources(), { ref: 'alpha:F-001-T02', language: 'en' }, cache)).state, 'ready');
  });

  it('refuses a record ref, an unknown language and unknown keys', async () => {
    for (const bad of [
      { ref: 'alpha:F-001', language: 'en' },
      { ref: 'alpha:F-001-T02', language: 'fr' },
      { ref: 'alpha:F-001-T02', language: 'en', extra: 1 },
    ])
      await assert.rejects(explainStep(sources(), bad, new ExplainCache()), Error, JSON.stringify(bad));
  });
});

describe('F-169-T06 the join: POST /api/live-index/explain', () => {
  it('answers through the store, and refuses a bad body', async () => {
    const store = new Store(':memory:', undefined, {});
    const cache = new ExplainCache();
    Object.assign(store, {
      explainStep: (input: unknown) => explainStep(sources(), input, cache),
      explainGap: (input: unknown) => explainGap(sources(), input, cache),
    });
    const token = 'x'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const post = async (body: unknown) => {
      const res = await fetch(origin + '/api/live-index/explain', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: res.status, data: (await res.json()) as Record<string, unknown> };
    };
    try {
      assert.deepEqual((await post({ ref: 'alpha:F-001-T02', language: 'en' })).data, {
        state: 'ready',
        text: 'It asks you to pick a colour.',
        cached: false,
      });
      assert.equal((await post({ ref: 'alpha:F-001', language: 'en' })).status, 400);
      const gapRes = await fetch(origin + '/api/live-index/gap-explain', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({
          ref: 'alpha:F-001',
          kind: 'No next step',
          evidence: 'F-001 has no open step',
          language: 'en',
        }),
      });
      assert.equal(gapRes.status, 200);
      assert.deepEqual(await gapRes.json(), {
        state: 'ready',
        text: 'It asks you to pick a colour.',
        cached: false,
      });
      const badGap = await fetch(origin + '/api/live-index/gap-explain', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ ref: 'bad', kind: 'No next step', evidence: 'x', language: 'en' }),
      });
      assert.equal(badGap.status, 400);
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      store.close();
    }
  });
});
