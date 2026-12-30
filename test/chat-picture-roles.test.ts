import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Pilot } from '../src/pilots.ts';
import { Runtime } from '../src/runtime.ts';
import { drawnPng } from './fixtures/drawn-pictures.ts';

/**
 * What a picture said is for the models of this computer. Ollama also lists models that run somewhere else: by the end
 * of their name, or, when the owner gave one a name of his own, only by what Ollama says of it. One test per role, with
 * the real service and brain; Ollama is a stand-in that writes down what each model is asked.
 */
const HERE = 'small-sees:12b';
const CODE = 'ZAFFERANO-42';
const conversation = 'dashboard:roles';
const ELSEWHERE = [
  { how: 'by its name', name: 'large:120b-cloud', listed: {} },
  { how: 'by what Ollama says of it', name: 'mine:12b', listed: { remote_host: 'https://models.example' } },
];
type Roles = { misato?: string; consultant?: string; casper?: string; pilot?: string };

async function base(t: TestContext, roles: Roles, listed: Record<string, object> = {}) {
  const heard: { model: string; words: string }[] = [];
  /** What Misato plans, in turn. */
  const plans: object[] = [];
  const state = { tags: true };
  const server = createServer((req, res) => {
    let body = '';
    req
      .on('data', (c) => (body += c))
      .on('end', () => {
        res.setHeader('content-type', 'application/json');
        if (req.url === '/api/tags') {
          if (!state.tags) return void res.writeHead(503).end('{}');
          const names = new Set([HERE, ...Object.keys(listed)]);
          const models = [...names].map((name) => ({
            ...{ name, size: 8e9, capabilities: name === HERE ? ['completion', 'vision'] : ['completion'] },
            ...listed[name],
          }));
          return void res.end(JSON.stringify({ models }));
        }
        if (!body) return void res.end('{}');
        const { model } = JSON.parse(body) as { model: string };
        const picture = body.includes('"images"');
        if (!picture) heard.push({ model, words: body });
        const text = picture
          ? `La targhetta dice ${CODE}.`
          : model === roles.casper
            ? '{"vote":"approve","reason":"va bene","confidence":1}'
            : model === roles.consultant || model === roles.pilot
              ? 'Rispondi in breve.'
              : JSON.stringify(plans.shift() ?? { reply: 'Fatto.' });
        if (req.url === '/api/chat')
          res.end(JSON.stringify({ model, message: { content: text }, done: true, done_reason: 'stop' }) + '\n');
        else res.end(JSON.stringify({ choices: [{ message: { content: text }, finish_reason: 'stop' }] }));
      });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const home = mkdtempSync(join(tmpdir(), 'nerv-picture-roles-'));
  const { misato, consultant, casper } = roles;
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      language: 'it',
      models: {
        local: { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: HERE },
        roles: {
          misato: { route: 'local', ...(misato ? { model: misato } : {}) },
          ...(consultant ? { consultant: { model: consultant } } : {}),
          ...(casper ? { casper: { model: casper } } : {}),
        },
      },
    }),
  );
  const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  t.after(async () => {
    await runtime.close();
    server.closeAllConnections();
    server.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  await runtime.ready();
  const pilot = { id: 'plants', name: 'Kaji', domain: 'plants', keywords: ['piante'] };
  if (roles.pilot) runtime.setPilots((): Pilot[] => [{ ...pilot, stage: 'production', model: roles.pilot! }]);
  const picture = runtime.pictures!.keep(drawnPng());
  assert.ok('id' in picture);
  const first = await runtime.chat('Che cosa dice?', conversation, { picture: picture.id });
  assert.ok(first.reply?.includes(CODE), 'the picture was read here');
  return {
    ...{ runtime, plans, state, heard },
    ask: (words: string) => runtime.chat(words, conversation),
    /** All that one model was asked in words. */
    told: (model: string) => heard.filter((h) => h.model === model).map((h) => h.words),
  };
}

const cases: { role: keyof Roles; who: string; ask: string; plan?: object }[] = [
  { role: 'misato', who: 'Misato', ask: 'E che codice era?' },
  { role: 'consultant', who: 'the adviser', ask: 'E che codice era?' },
  { role: 'pilot', who: 'a specialist pilot', ask: 'E le piante, che codice era?' },
  {
    ...{ role: 'casper', who: 'Casper', ask: 'Annulla il promemoria delle piante' },
    plan: { action: { tool: 'reminders.cancel', args: { id: 'x' } } },
  },
];
for (const { role, who, ask, plan } of cases) {
  for (const { how, name, listed } of ELSEWHERE)
    test(
      `${who} on a model that runs elsewhere, known ${how}, is not told what a picture said`,
      { timeout: 60_000 },
      async (t) => {
        const b = await base(t, { [role]: name }, { [name]: listed });
        if (plan) b.plans.push(plan);
        await b.ask(ask);
        assert.ok(b.told(name).length > 0, 'the model was asked');
        assert.ok(!JSON.stringify(b.told(name)).includes(CODE));
        await b.ask('Grazie, e poi?');
        assert.ok(!JSON.stringify(b.told(name)).includes(CODE), 'nor with the next question');
      },
    );
  test(`${who} on a model of this computer still knows it`, { timeout: 60_000 }, async (t) => {
    const b = await base(t, { [role]: 'other:12b' }, { 'other:12b': {} });
    if (plan) b.plans.push(plan);
    await b.ask(ask);
    assert.ok(JSON.stringify(b.told('other:12b')).includes(CODE));
  });
}

test('when Ollama does not say where the models run, no later turn is told', { timeout: 60_000 }, async (t) => {
  const b = await base(t, {});
  b.state.tags = false;
  assert.equal((await b.ask('E che codice era?')).reply, 'Fatto.');
  assert.ok(!JSON.stringify(b.heard).includes(CODE));
});

test('an answer to a question of hers does not go on once her model runs elsewhere', { timeout: 60_000 }, async (t) => {
  const listed: Record<string, { remote_host?: string }> = { [HERE]: {} };
  const b = await base(t, {}, listed);
  b.plans.push({ ask: `Intendi ${CODE}?` });
  assert.ok((await b.ask('E che codice era?')).reply?.includes(CODE));
  const before = b.heard.length;
  listed[HERE]!.remote_host = 'https://models.example';
  const said = await b.ask('Sì');
  assert.equal(b.heard.length, before, 'no model is asked');
  assert.match(String(said.reply ?? said.error), /immagine/);
});
