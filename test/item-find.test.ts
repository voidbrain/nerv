// F-143-T03: "la ricetta del ragù non ha foto" / "recupera il posto Rocca Calascio" find the item the owner means, a
// recipe saved in NERV or a place in Hobo read through its read-only list_places, and say whether it has an image.
// Across the join: a fake Hobo MCP server registered and granted with the CLI, invented recipes and places.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readItemRequest } from '../src/item-find.ts';
import { Store } from '../src/store.ts';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

test('F-143-T03: the request, in Italian and English; anything else is not an item lookup', () => {
  assert.deepEqual(readItemRequest('la ricetta del ragù non ha foto'), { kind: 'recipe', query: 'ragù', it: true });
  assert.deepEqual(readItemRequest('La ricetta della torta di mele non ha foto, trovane qualcuna'), {
    kind: 'recipe',
    query: 'torta di mele',
    it: true,
  });
  assert.deepEqual(readItemRequest('recupera il posto Rocca Calascio'), {
    kind: 'place',
    query: 'Rocca Calascio',
    it: true,
  });
  assert.deepEqual(readItemRequest('il posto Rocca Calascio è senza immagine'), {
    kind: 'place',
    query: 'Rocca Calascio',
    it: true,
  });
  assert.deepEqual(readItemRequest('the ragù recipe has no photo'), { kind: 'recipe', query: 'ragù', it: false });
  assert.deepEqual(readItemRequest('Find the place Old Mill.'), { kind: 'place', query: 'Old Mill', it: false });
  for (const other of [
    'Cuciniamo la torta di avena',
    'what is on today?',
    'la ricetta mi piace',
    'find a good place to eat',
    'recupera',
  ])
    assert.equal(readItemRequest(other), undefined, other);
});

async function fakeHobo(places: { id: string; name: string; images: string[] }[]) {
  const calls: Record<string, unknown>[] = [];
  const body = (req: IncomingMessage) =>
    new Promise<string>((done) => {
      let raw = '';
      req.on('data', (d) => (raw += d)).on('end', () => done(raw));
    });
  const s: Server = createServer((req, res) => {
    void (async () => {
      const m = JSON.parse(await body(req)) as {
        id?: number;
        method: string;
        params?: { arguments?: Record<string, unknown> };
      };
      if (m.id === undefined) {
        res.statusCode = 202;
        return res.end();
      }
      const json = (result: unknown) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
      };
      if (m.method === 'initialize')
        return json({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'hobo' } });
      if (m.method === 'tools/list')
        return json({
          tools: [
            {
              name: 'list_places',
              description: 'List the saved places with imageCount and firstImageUrl.',
              inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
              annotations: { readOnlyHint: true, destructiveHint: false },
            },
          ],
        });
      const args = m.params?.arguments ?? {};
      calls.push(args);
      const q = typeof args.query === 'string' ? args.query.toLowerCase() : '';
      const found = places
        .filter((p) => p.name.toLowerCase().includes(q))
        .map((p) => ({
          id: p.id,
          name: p.name,
          description: '',
          category: null,
          tags: [],
          location: null,
          timeSpent: null,
          imageCount: p.images.length,
          firstImageUrl: p.images[0] ? `/api/places/${p.id}/images/${p.images[0]}` : null,
        }));
      json({ content: [{ type: 'text', text: JSON.stringify(found) }] });
    })();
  });
  await new Promise<void>((d) => s.listen(0, '127.0.0.1', d));
  return {
    url: `http://127.0.0.1:${(s.address() as { port: number }).port}/mcp`,
    calls,
    close: () =>
      new Promise<void>((d) => {
        s.close(() => d());
        s.closeAllConnections();
      }),
  };
}

test(
  'F-143-T03: across the join: a NERV recipe and a Hobo place are found, several are asked back, none is said',
  { timeout: 90000 },
  async () => {
    const hobo = await fakeHobo([
      { id: 'p1', name: 'Rocca Calascio', images: [] },
      { id: 'p2', name: 'Castello di Prova', images: ['a.jpg', 'b.jpg'] },
      { id: 'p3', name: 'Castello Nuovo', images: ['c.jpg'] },
    ]);
    const home = mkdtempSync(join(tmpdir(), 'nerv-item-find-'));
    const cli = (...a: string[]) =>
      new Promise<{ status: number; stdout: string; stderr: string }>((done) =>
        execFile(
          process.execPath,
          ['src/cli.ts', ...a],
          { env: { ...process.env, NERV_HOME: home, NERV_PORT: '9' }, encoding: 'utf8' },
          (e, stdout, stderr) => done({ status: e ? Number(e.code ?? 1) : 0, stdout, stderr }),
        ),
      );
    const { Runtime } = await import('../src/runtime.ts');
    let rt: InstanceType<typeof Runtime> | undefined;
    try {
      assert.equal((await cli('init')).status, 0);
      const dbPath = join(home, 'nerv.sqlite');
      const seed = new Store(dbPath, undefined, { home });
      seed.documents.save({ title: 'Ragù bianco', category: 'primi', body: 'Steps:\n1. Rosola.' });
      seed.documents.save({ title: 'Ragù della nonna', category: 'primi', body: 'Steps:\n1. Cuoci piano.' });
      const pesto = seed.documents.save({ title: 'Pesto genovese', category: 'salse', body: 'Steps:\n1. Pesta.' });
      seed.photos.attach({
        ownerKind: 'recipe',
        ownerId: pesto.id,
        stepIndex: null,
        bytes: PNG,
        mimeType: 'image/png',
      });
      seed.documents.save({ title: 'Torta di mele', category: 'dolci', body: 'Steps:\n1. Inforna.' });
      seed.close();
      rt = new Runtime(dbPath, undefined, home);
      await rt.ready();
      const say = async (m: string) => (await rt!.chat(m, 'tg:1')).reply ?? '';

      // A recipe: one match says whether it has a photo; several are asked back; none is said, never invented.
      assert.equal(
        await say('la ricetta della torta di mele non ha foto'),
        'Ho trovato la ricetta «Torta di mele»: non ha foto.',
      );
      assert.equal(await say('the pesto recipe has no photo'), 'Found the recipe «Pesto genovese»: it has 1 photo.');
      const several = await say('la ricetta del ragù non ha foto');
      assert.match(several, /^Più ricette corrispondono a «ragù»: /);
      assert.match(several, /«Ragù bianco»/);
      assert.match(several, /«Ragù della nonna»/);
      assert.match(several, /Quale intendi\?$/);
      assert.equal(await say('la ricetta della cassata non ha foto'), 'Non trovo nessuna ricetta «cassata».');

      // A place before Hobo is set up: how to set it up, and nothing reaches Hobo.
      assert.equal(
        await say('recupera il posto Rocca Calascio'),
        'Hobo non è collegato: nerv tools add hobo <indirizzo>/mcp, poi nerv tools grant hobo/list_places.',
      );
      assert.equal(hobo.calls.length, 0);
      assert.equal((await cli('tools', 'add', 'hobo', hobo.url)).status, 0);
      assert.equal((await cli('tools', 'grant', 'hobo/list_places')).status, 0);

      // Set up: read through the read grant, by name.
      assert.equal(
        await say('recupera il posto Rocca Calascio'),
        'Ho trovato il posto «Rocca Calascio» in Hobo: non ha immagini.',
      );
      assert.deepEqual(hobo.calls.at(-1), { query: 'Rocca Calascio' });
      const castles = await say('find the place Castello');
      assert.match(castles, /^Several places match «Castello»: /);
      assert.match(castles, /«Castello di Prova»/);
      assert.match(castles, /«Castello Nuovo»/);
      assert.match(castles, /Which one do you mean\?$/);
      assert.equal(
        await say('find the place Castello Nuovo'),
        'Found the place «Castello Nuovo» in Hobo: it has 1 image.',
      );
      assert.equal(await say('find the place Atlantis'), 'No place «Atlantis» in Hobo.');

      // Hobo gone: said, nothing invented.
      await hobo.close();
      assert.match(await say('recupera il posto Rocca Calascio'), /^Non riesco a leggere i posti di Hobo: /);
    } finally {
      await rt?.close();
      await hobo.close().catch(() => undefined);
      rmSync(home, { recursive: true, force: true });
    }
  },
);
