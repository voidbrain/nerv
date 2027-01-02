// The real brain process, which also writes every address it connects to in `calls.txt` of its data folder: a test can
// then say that a picture went nowhere else, also by a way that no stand-in would hear.
import { appendFileSync } from 'node:fs';
import { Socket } from 'node:net';
import { join } from 'node:path';

const connect = Socket.prototype.connect;
Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
  const [first] = args.flat() as { host?: string; port?: number | string }[];
  appendFileSync(join(process.argv[2]!, 'calls.txt'), `${first?.host ?? 'localhost'}:${first?.port}\n`);
  return Reflect.apply(connect, this, args) as Socket;
} as typeof connect;
await import('../../src/brain-process.ts');
