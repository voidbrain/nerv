/** F-174-T04: a dropped path in a real shell on a real terminal; on the macOS list (tools/macos-node-tests.mjs). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTerminalHost } from '../src/terminal-host.ts';
import { PasteMode } from '../src/terminal-paste.ts';
import { askSpotlight, quotePath } from '../src/terminal-drop.ts';

test(
  'in a real zsh, with no language set, a dropped path stands at the prompt and nothing in it runs',
  { skip: process.platform !== 'darwin' && 'node-pty ships no Linux program' },
  async (t) => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-drop-zsh-')));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const mode = new PasteMode();
    let out = '';
    const host = startTerminalHost((e) => {
      if (e.type !== 'data') return;
      out += e.data.toString();
      mode.see(e.data);
      host.send({ type: 'taken', id: 'a', bytes: e.data.length });
    });
    t.after(() => host.stop());
    const until = async (ok: () => boolean, what: string) => {
      const end = Date.now() + 15_000;
      while (!ok()) {
        if (Date.now() > end) throw new Error(`Timed out: ${what}: ${JSON.stringify(out.slice(-300))}`);
        await new Promise((done) => setTimeout(done, 20));
      }
    };
    const env = { PATH: '/usr/bin:/bin', HOME: cwd, TERM: 'xterm-256color' };
    host.send({ type: 'open', id: 'a', cwd, command: ['/bin/zsh', '-f'], env, cols: 200, rows: 40 });
    const type = (text: string) => host.send({ type: 'input', id: 'a', data: Buffer.from(text) });
    // The second byte of this letter is a key of its own to bash 3.2: "expand this line", which runs what stands in it.
    for (const name of ['$(touch ran)\u00c5\u00c5x', "it's `touch ran` caff\u00e8 !!"]) {
      await until(() => mode.asked, 'the prompt');
      const path = `/tmp/${name}`;
      type("printf '<%s>' ");
      type(mode.path(`${quotePath(path, '/bin/zsh')} `)!);
      await until(() => out.includes('touch ran'), 'the path at the prompt');
      await new Promise((done) => setTimeout(done, 300));
      assert.equal(existsSync(join(cwd, 'ran')), false, 'nothing ran at the drop');
      out = '';
      type('\r');
      await until(() => out.includes(`<${path}>`), 'zsh reads the path as it is');
      assert.equal(existsSync(join(cwd, 'ran')), false, 'nothing ran at Enter');
      out = '';
    }
  },
);

test(
  'B-654: Spotlight takes any name as a name, and runs nothing',
  { skip: process.platform !== 'darwin' && 'Spotlight is on a Mac' },
  async (t) => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-drop-spotlight-')));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const ran = join(cwd, 'ran');
    // A busy Mac may take longer than a drop waits; what is asked here is not the time.
    const SLOW = 30_000;
    for (const name of [`$(touch ${ran})`, `"; touch ${ran}; "`, '" || kMDItemFSName == "*', '-onlyin', "it's\n\\"])
      assert.deepEqual(await askSpotlight(`nerv-invented ${name}`, SLOW), [], name);
    assert.equal(existsSync(ran), false);
    await assert.rejects(askSpotlight('a\0b'), 'no name of a file');
    // Not every Mac has an index: then it names nothing, and the walk follows.
    const found = await askSpotlight('Calculator.app', SLOW);
    t.diagnostic(`an app that every Mac has: ${found.length ? 'found' : 'not found, no index here'}`);
    for (const path of found) assert.match(path, /^\/.*Calculator\.app$/);
  },
);
