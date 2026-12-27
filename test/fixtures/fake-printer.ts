// F-087-T08: a fake A1 for the printer tests (an MQTT broker and an FTPS file-service double over in-memory streams).
import assert from 'node:assert/strict';
import { duplexPair, type Duplex } from 'node:stream';
import type { PrinterConnect } from '../../src/printer-lan.ts';

// Invented printer identity and code; the address is private because prints.printer takes no other.
export const PRINTER = { host: '192.168.0.50', serial: '00M00A000000000', ca: 'C:\\invented\\printer.cer' };
export const CODE = 'ab12cd34';
export const DATA_PORT = 4 * 256 + 1;

export interface FakeOptions {
  state?: string;
  tray?: string;
  /** The state the printer reports after the start command; none: it never confirms. */
  after?: string;
  /** More fields of the full status report (progress, layers, temperatures, errors). */
  report?: Record<string, unknown>;
  /** The state after a pause or resume command; none: it never reports one. */
  controlled?: string | ((command: string) => string);
  /** The broker drops the connection when the file service is asked to store. */
  dropOnStore?: boolean;
}

export interface FakePrinter {
  connect: PrinterConnect;
  ports: number[];
  starts: Record<string, unknown>[];
  /** Every other `print` command it got (pause, resume), whole. */
  commands: Record<string, unknown>[];
  files: Map<string, Buffer>;
  logins: string[];
  /** Someone at the printer changes what it does or prints. */
  set: (state: string, report?: Record<string, unknown>) => void;
}

function mqttPacket(type: number, body: Buffer): Buffer {
  const length: number[] = [];
  let n = body.length;
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 0x80;
    length.push(byte);
  } while (n > 0);
  return Buffer.concat([Buffer.from([type, ...length]), body]);
}
const mqttString = (text: string) => {
  const b = Buffer.from(text);
  return Buffer.concat([Buffer.from([b.length >> 8, b.length & 0xff]), b]);
};

/** A fake A1: its local broker answers pushall with `state` and the external spool's `tray`; its file service stores. */
export function fakePrinter(options: FakeOptions = {}): FakePrinter {
  const ports: number[] = [];
  const starts: Record<string, unknown>[] = [];
  const commands: Record<string, unknown>[] = [];
  let state = options.state ?? 'IDLE';
  const files = new Map<string, Buffer>();
  const logins: string[] = [];
  let storing: { name: string; done: (bytes: Buffer) => void } | undefined;
  let mqttServer: Duplex | undefined;
  const report = (server: Duplex, print: Record<string, unknown>) =>
    server.write(
      mqttPacket(
        0x30,
        Buffer.concat([mqttString(`device/${PRINTER.serial}/report`), Buffer.from(JSON.stringify({ print }))]),
      ),
    );
  const broker = (server: Duplex) => {
    mqttServer = server;
    let buffer = Buffer.alloc(0);
    server.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        let length = 0,
          shift = 0,
          at = 1;
        for (; at < buffer.length; at += 1) {
          length += (buffer[at]! & 0x7f) << shift;
          shift += 7;
          if ((buffer[at]! & 0x80) === 0) break;
        }
        if (buffer.length < at + 1 + length) return;
        const type = buffer[0]! >> 4;
        const body = buffer.subarray(at + 1, at + 1 + length);
        buffer = buffer.subarray(at + 1 + length);
        if (type === 1) {
          // CONNECT: protocol name (6), level, flags, keep-alive (4), then client id, user and password.
          let i = 10;
          const field = () => {
            const n = body.readUInt16BE(i);
            const value = body.toString('utf8', i + 2, i + 2 + n);
            i += 2 + n;
            return value;
          };
          field();
          const user = field();
          const password = field();
          logins.push(user);
          server.write(Buffer.from([0x20, 2, 0, user === 'bblp' && password === CODE ? 0 : 5]));
        } else if (type === 8) server.write(Buffer.from([0x90, 3, body[0]!, body[1]!, 0]));
        else if (type === 3) {
          const topicLength = body.readUInt16BE(0);
          assert.equal(body.toString('utf8', 2, 2 + topicLength), `device/${PRINTER.serial}/request`);
          const message = JSON.parse(body.subarray(2 + topicLength).toString('utf8'));
          if (message.pushing?.command === 'pushall') {
            // A partial update first: it has no external spool, so it decides nothing.
            report(server, { gcode_state: 'RUNNING' });
            report(server, { gcode_state: state, vt_tray: { tray_type: options.tray ?? 'TPU' }, ...options.report });
          }
          if (message.print?.command === 'project_file') {
            starts.push(message.print);
            if (options.after) report(server, { gcode_state: options.after });
          } else if (message.print) {
            commands.push(message.print);
            // A partial update that says nothing of the state comes first.
            report(server, { nozzle_temper: 219 });
            const next = options.controlled;
            if (next)
              report(server, { gcode_state: (state = typeof next === 'string' ? next : next(message.print.command)) });
          }
        }
      }
    });
  };
  const fileService = (server: Duplex) => {
    server.write('220-Welcome\r\n220 ready\r\n');
    let text = '';
    server.on('data', (chunk: Buffer) => {
      text += chunk.toString('utf8');
      let end: number;
      while ((end = text.indexOf('\r\n')) >= 0) {
        const line = text.slice(0, end);
        text = text.slice(end + 2);
        const [verb, ...rest] = line.split(' ');
        const arg = rest.join(' ');
        if (verb === 'USER') server.write('331 password\r\n');
        else if (verb === 'PASS') server.write(arg === CODE ? '230 in\r\n' : '530 no\r\n');
        else if (verb === 'PBSZ' || verb === 'PROT' || verb === 'TYPE') server.write('200 ok\r\n');
        // Another address in the reply: NERV must still connect to the configured printer only.
        else if (verb === 'PASV') server.write(`227 Entering Passive Mode (203,0,113,9,4,1)\r\n`);
        else if (verb === 'STOR') {
          if (options.dropOnStore) mqttServer?.destroy();
          storing = {
            name: arg,
            done: (bytes) => {
              files.set(arg, bytes);
              server.write('226 stored\r\n');
            },
          };
          server.write('150 go\r\n');
        } else if (verb === 'QUIT') server.write('221 bye\r\n');
      }
    });
  };
  const dataService = (server: Duplex) => {
    const chunks: Buffer[] = [];
    server.on('data', (chunk: Buffer) => chunks.push(chunk));
    server.on('end', () => {
      storing?.done(Buffer.concat(chunks));
      server.end();
    });
  };
  return {
    ports,
    starts,
    commands,
    files,
    logins,
    set: (now, more) => {
      state = now;
      if (more) options = { ...options, report: { ...options.report, ...more } };
    },
    connect: async (port) => {
      ports.push(port);
      const [client, server] = duplexPair();
      if (port === 8883) broker(server);
      else if (port === 990) fileService(server);
      else if (port === DATA_PORT) dataService(server);
      else throw new Error(`unexpected port ${port}`);
      return client;
    },
  };
}
