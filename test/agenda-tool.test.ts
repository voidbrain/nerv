// F-171-T04: Misato reads the agenda. work.agenda is a Pattern Green read: the service reads F-171-T01's agenda (the
// tools process reads the live index) and passes it with the action to the executor in the scheduler process, which
// checks its shape; Misato answers "cosa c'è oggi?" / "what's on today?" from the result. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { builtinTools, execute, toolDocs, validateToolResult, type ReminderBackend } from '../src/executors.ts';

const AGENDA = {
  state: 'ready',
  agenda: {
    day: '2026-12-06',
    todo: [
      {
        id: 'alpha:F-001-T01',
        repo: 'alpha',
        title: 'Invented owner check',
        hours: 0.25,
        ownerKind: 'procedure',
        prs: [],
        paste: ['nerv doctor'],
      },
    ],
    done: [],
    merged: [{ repo: 'alpha', count: 2 }],
    running: [],
    inReview: [],
    next: [],
  },
  repos: [{ id: 'alpha', emoji: '🚦', label: 'Alpha' }],
  snapshot: '2026-12-06T08:00:00.000Z',
  commands: [],
};

test('work.agenda is a documented read with a checked result shape', () => {
  assert.equal(builtinTools.find((t) => t.name === 'work.agenda')?.effect, 'read');
  assert.ok(toolDocs.some((d) => d.name === 'work.agenda'));
  const out = execute({} as ReminderBackend, 'work.agenda', {}, { agenda: AGENDA }) as { day: string };
  assert.equal(out.day, '2026-12-06');
  assert.throws(
    () => execute({} as ReminderBackend, 'work.agenda', { day: 'x' }, { agenda: AGENDA }),
    /Arguments allowed: none/,
  );
  assert.throws(() => execute({} as ReminderBackend, 'work.agenda', {}, {}), /not available/);
  assert.throws(() => validateToolResult('work.agenda', { todo: [] }), /Malformed result from work\.agenda/);
});

async function fakeModel(script: string[]) {
  const misato: string[] = [];
  const s = createServer((req, res) => {
    let raw = '';
    req
      .on('data', (c) => (raw += c))
      .on('end', () => {
        const r = JSON.parse(raw) as { model: string; messages: { content: string }[] };
        const sys = r.messages[0]!.content;
        let out: string;
        if (sys.startsWith('You are Casper')) out = '{"vote":"approve","reason":"Matches.","confidence":0.9}';
        else {
          misato.push(r.messages.at(-1)!.content);
          out = script.shift() ?? '{"reply":"ok"}';
        }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ model: r.model, choices: [{ message: { content: out }, finish_reason: 'stop' }] }));
      });
  });
  await new Promise<void>((d) => s.listen(0, '127.0.0.1', d));
  return {
    url: `http://127.0.0.1:${(s.address() as { port: number }).port}/v1`,
    misato,
    close: () =>
      new Promise<void>((d) => {
        s.close(() => d());
        s.closeAllConnections();
      }),
  };
}

for (const [request, reply] of [
  ["cosa c'è oggi?", 'Oggi tocca a te: 🚦 Alpha:F-001-T01, incolla nerv doctor. Unite 2 PR.'],
  ["what's on today?", 'Today: 🚦 Alpha:F-001-T01 is yours, paste nerv doctor. 2 PRs merged.'],
] as const) {
  test(
    `the join: "${request}" runs work.agenda Green and Misato answers from its result`,
    { timeout: 30000 },
    async () => {
      const f = await fakeModel([`{"action":{"tool":"work.agenda","args":{}}}`, JSON.stringify({ reply })]);
      const { Runtime } = await import('../src/runtime.ts');
      const home = mkdtempSync(join(tmpdir(), 'nerv-agenda-tool-'));
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({ models: { local: { baseUrl: f.url, model: 'm' }, roles: { misato: { route: 'local' } } } }),
      );
      const r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
      await r.ready();
      // The live index is read by the tools process; here the service's agenda is the invented one.
      r.agenda = async () => AGENDA as unknown as Awaited<ReturnType<typeof r.agenda>>;
      try {
        const out = await r.chat(request);
        assert.equal(out.waiting.length, 0);
        assert.equal(out.steps[0]?.tool, 'work.agenda');
        assert.equal(out.steps[0]?.outcome, 'grant');
        assert.equal(out.reply, reply);
        const seen = JSON.parse(f.misato[1]!).steps[0].result as { todo: { id: string; paste: string[] }[] };
        assert.deepEqual(
          seen.todo.map((s) => [s.id, s.paste]),
          [['alpha:F-001-T01', ['nerv doctor']]],
        );
      } finally {
        await r.close();
        rmSync(home, { recursive: true, force: true });
        await f.close();
      }
    },
  );
}
