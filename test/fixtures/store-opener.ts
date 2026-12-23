// B-444-T12: a real second process for test/startup-tables.test.ts. `open` opens a Store on the path and closes it;
// `hold` keeps the write lock of a new database for 300 ms, as another process does while it creates the first table.
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../../src/store.ts';

process.on('message', ({ what, home, path }: { what: 'open' | 'hold'; home: string; path: string }) => {
  if (what === 'hold') {
    const db = new DatabaseSync(path);
    db.exec('BEGIN IMMEDIATE; CREATE TABLE held(id TEXT)');
    process.send!('held');
    setTimeout(() => {
      db.exec('COMMIT');
      db.close();
    }, 300);
    return;
  }
  try {
    new Store(path, undefined, { home }).close();
    process.send!('ok');
  } catch (e) {
    process.send!((e as Error).message);
  }
});
process.send!('ready');
