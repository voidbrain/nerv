/** A home folder with invented files, as the drop search sees one (src/terminal-drop.ts). */
import type { TestContext } from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export function mac(t: TestContext) {
  // As the search names it: on Windows only the native form turns a short name (RUNNER~1) into the long one.
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'nerv-drop-home-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const when = new Date('2026-12-01T10:00:00.250Z');
  const put = (path: string, text = 'invented') => {
    const at = join(home, path);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, text);
    utimesSync(at, when, when);
    return at;
  };
  const dropped = (name: string, text = 'invented') => ({
    name,
    size: Buffer.byteLength(text),
    modified: when.getTime(),
  });
  const folders = [
    { id: 'home', label: '~', path: home },
    {
      id: 'relay/fix',
      label: 'relay · fix',
      path: join(home, 'code/relay.worktrees/fix'),
      repo: join(home, 'code/relay'),
    },
    { id: 'install/.nerv-app', label: '.nerv-app', path: join(home, '.nerv-app'), readOnly: true as const },
    { id: 'relay', label: 'relay', path: join(home, 'code/relay'), readOnly: true as const },
  ];
  return { home, put, dropped, folders };
}
