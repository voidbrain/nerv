import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, join, sep } from 'node:path';
import type { Duplex } from 'node:stream';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import { readSeatKey, writeSeatKey } from './config.ts';
import { readZipText } from './printability.ts';
import { underTestRunner } from './slicer.ts';

/**
 * F-087-T08: start one sliced print on the owner's Bambu Lab A1 over the local network, after the owner's approval card
 * (`printer.start`, Blue). The printer is in Developer Mode (owner 2026-12-16, F-087-T06): the plate goes up over the
 * printer's FTPS file service (port 990) and starts with the local MQTT `project_file` command (TLS, port 8883), on the
 * external spool with no AMS mapping. Before anything is sent, the printer must report that it runs no job and that
 * its external spool holds the material the job was sliced for. One print per call: nothing is queued or retried.
 * Every connection goes to the configured printer address only (an FTP passive reply's address is ignored), and the
 * printer's certificate must name the configured serial. The LAN access code stays in NERV's private key store.
 */

/** config.json `prints.printer` on the base on the printer's network (Tabgha). */
export interface LanPrinterConfig {
  host: string;
  serial: string;
}

/** Opens one connection to the configured printer on `port`; `reuse`: the control connection whose TLS session the
 * FTP data connection resumes (the printer's file service requires it). */
export type PrinterConnect = (port: number, reuse?: Duplex) => Promise<Duplex>;

export interface LanPrintResult {
  /** The start command went to the printer, once. */
  sent: true;
  /** The printer reported the job running within the wait. */
  printStarted: boolean;
  file: string;
  material: string;
  message: string;
}

const SERIAL = /^[0-9A-Z]{8,20}$/;
const ACCESS_CODE_ID = 'printer-access-code';
const STARTABLE = new Set(['IDLE', 'FINISH', 'FAILED']);
const RUNNING = new Set(['PREPARE', 'RUNNING', 'SLICING']);
const MAX_PLATE_BYTES = 256 * 1024 * 1024;
const USAGE =
  'Invalid prints.printer: {"host": "<the printer\'s private IPv4 address>", "serial": "<its serial number>"}.';

/** A private IPv4 literal (10/8, 172.16/12, 192.168/16): the printer is reached on the home network only. */
function privateIpv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number) as [number, number, number, number];
  if ([a, b, c, d].some((n) => n > 255) || d === 0 || d === 255) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function validateLanPrinterConfig(value: unknown): LanPrinterConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(USAGE);
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some((k) => k !== 'host' && k !== 'serial')) throw new Error(USAGE);
  if (typeof v.host !== 'string' || !privateIpv4(v.host)) throw new Error(USAGE);
  if (typeof v.serial !== 'string' || !SERIAL.test(v.serial)) throw new Error(USAGE);
  return { host: v.host, serial: v.serial };
}

/** The printer's LAN access code, in the private key store (`nerv printer code`); never in config.json. */
export function writePrinterAccessCode(home: string, code: string): void {
  const clean = code.trim();
  if (!/^[0-9A-Za-z]{8}$/.test(clean)) throw new Error('A LAN access code is 8 letters or digits: nothing was saved.');
  writeSeatKey(home, ACCESS_CODE_ID, clean);
}
export function readPrinterAccessCode(home: string): string | undefined {
  return readSeatKey(home, ACCESS_CODE_ID);
}

/** The one connection NERV opens to a printer: TLS to the configured address, the certificate naming its serial. */
export function tlsPrinterConnect(config: LanPrinterConfig): PrinterConnect {
  return (port, reuse) => {
    // A test never reaches a real printer: it injects a fake one.
    if (underTestRunner()) throw new Error('A test must inject a printer connection: this one reaches a real printer.');
    return new Promise((done, fail) => {
      const session = (reuse as TLSSocket | undefined)?.getSession?.();
      // The A1 presents a certificate from Bambu Lab's own authority, not a public one: the serial in it is checked.
      const socket = tlsConnect({
        host: config.host,
        port,
        rejectUnauthorized: false,
        ...(session ? { session } : {}),
      });
      const timer = setTimeout(() => {
        socket.destroy();
        fail(new Error(`The printer at ${config.host} did not answer on port ${port}.`));
      }, 10_000);
      socket.once('secureConnect', () => {
        clearTimeout(timer);
        const name = socket.getPeerCertificate()?.subject?.CN;
        if (name !== config.serial) {
          socket.destroy();
          fail(new Error(`The device at ${config.host} is not printer ${config.serial}: nothing was sent.`));
          return;
        }
        done(socket);
      });
      socket.once('error', (error) => {
        clearTimeout(timer);
        fail(new Error(`The printer at ${config.host} refused the connection: ${error.message.slice(0, 200)}`));
      });
    });
  };
}

/** What a sliced plate was sliced for: its one filament type (from Metadata/slice_info.config) and plate 1's G-code. */
export function slicedPlateMaterial(content: Buffer): string {
  const info = readZipText(content, /^Metadata\/slice_info\.config$/);
  if (info === undefined) throw new Error('The file is not a sliced plate (no Metadata/slice_info.config).');
  if (!/<metadata\s+key="index"\s+value="1"\s*\/>/.test(info))
    throw new Error('The sliced file has no plate 1 to print.');
  const types = [...info.matchAll(/<filament\b[^>]*\btype="([^"]*)"/g)].map((m) => m[1]!.trim().toUpperCase());
  if (types.length !== 1 || !types[0])
    throw new Error(`The plate uses ${types.length} filaments; the external spool holds one.`);
  return types[0];
}

/** The sliced file to print: a .gcode.3mf inside this base's `prints-out`, read once. */
function readPlate(home: string, path: string): { name: string; content: Buffer } {
  if (!path.endsWith('.gcode.3mf')) throw new Error('A LAN print needs a sliced .gcode.3mf file.');
  const out = join(home, 'prints-out');
  if (!existsSync(path) || !existsSync(out)) throw new Error(`Sliced file does not exist: ${path}`);
  const real = realpathSync(path);
  if (!real.startsWith(realpathSync(out) + sep))
    throw new Error("A LAN print takes only a file NERV sliced (this base's prints-out folder).");
  if (statSync(real).size > MAX_PLATE_BYTES) throw new Error('The sliced file is too large to send to the printer.');
  return { name: basename(real), content: readFileSync(real) };
}

// --- MQTT 3.1.1, the few packets the printer's local broker needs ----------------------------------------------------

const str = (text: string) => {
  const bytes = Buffer.from(text, 'utf8');
  const out = Buffer.alloc(2 + bytes.length);
  out.writeUInt16BE(bytes.length, 0);
  bytes.copy(out, 2);
  return out;
};
function packet(type: number, body: Buffer): Buffer {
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

/** Reads whole MQTT packets from a stream; `next` waits for one matching packet within the time left. */
class MqttReader {
  private buffer = Buffer.alloc(0);
  private packets: { type: number; body: Buffer }[] = [];
  private wake?: () => void;
  private closed?: Error;
  constructor(stream: Duplex) {
    stream.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      for (;;) {
        let length = 0,
          shift = 0,
          at = 1;
        for (; at < this.buffer.length && at < 5; at += 1) {
          length += (this.buffer[at]! & 0x7f) << shift;
          shift += 7;
          if ((this.buffer[at]! & 0x80) === 0) break;
        }
        if (at >= this.buffer.length || this.buffer.length < at + 1 + length) break;
        this.packets.push({ type: this.buffer[0]!, body: this.buffer.subarray(at + 1, at + 1 + length) });
        this.buffer = this.buffer.subarray(at + 1 + length);
      }
      this.wake?.();
    });
    const end = () => {
      this.closed = new Error('The printer closed the connection.');
      this.wake?.();
    };
    stream.on('close', end);
    stream.on('error', end);
  }
  async next(type: number, deadline: number, what: string): Promise<Buffer> {
    for (;;) {
      const i = this.packets.findIndex((p) => p.type >> 4 === type);
      if (i >= 0) return this.packets.splice(i, 1)[0]!.body;
      if (this.closed) throw this.closed;
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`The printer did not answer in time (${what}).`);
      await new Promise<void>((done) => {
        const timer = setTimeout(done, left);
        this.wake = () => {
          clearTimeout(timer);
          done();
        };
      });
    }
  }
  /** The next report's `print` object, as JSON. */
  async report(deadline: number): Promise<Record<string, unknown>> {
    for (;;) {
      const body = await this.next(3, deadline, 'printer status');
      const topicLength = body.readUInt16BE(0);
      try {
        const value = JSON.parse(body.subarray(2 + topicLength).toString('utf8')) as { print?: unknown };
        if (value.print && typeof value.print === 'object') return value.print as Record<string, unknown>;
      } catch {
        // A report that is not JSON says nothing about the printer's state: wait for the next one.
      }
    }
  }
}

// --- FTPS (implicit TLS) upload, the commands the printer's file service needs --------------------------------------

class FtpReader {
  private text = '';
  private wake?: () => void;
  private closed?: Error;
  constructor(stream: Duplex) {
    stream.on('data', (chunk: Buffer) => {
      this.text += chunk.toString('utf8');
      this.wake?.();
    });
    const end = () => {
      this.closed = new Error('The printer closed the file connection.');
      this.wake?.();
    };
    stream.on('close', end);
    stream.on('error', end);
  }
  /** The next complete reply (its last line "NNN text"). */
  async reply(deadline: number): Promise<{ code: number; text: string }> {
    for (;;) {
      const m = /^(?:.*\r?\n)*?(\d{3}) ([^\r\n]*)\r?\n/.exec(this.text);
      if (m) {
        this.text = this.text.slice(m[0].length);
        return { code: Number(m[1]), text: m[2]! };
      }
      if (this.closed) throw this.closed;
      const left = deadline - Date.now();
      if (left <= 0) throw new Error('The printer file service did not answer in time.');
      await new Promise<void>((done) => {
        const timer = setTimeout(done, left);
        this.wake = () => {
          clearTimeout(timer);
          done();
        };
      });
    }
  }
}

async function upload(connect: PrinterConnect, code: string, name: string, content: Buffer): Promise<void> {
  const deadline = Date.now() + 120_000;
  const control = await connect(990);
  try {
    const replies = new FtpReader(control);
    const expect = async (codes: number[], step: string) => {
      const r = await replies.reply(deadline);
      // The reply text is the printer's; the access code is never part of what is sent back.
      if (!codes.includes(r.code))
        throw new Error(`The printer refused the upload at ${step}: ${r.code} ${r.text.slice(0, 120)}`);
      return r;
    };
    const send = (line: string) => control.write(`${line}\r\n`);
    await expect([220], 'greeting');
    send('USER bblp');
    await expect([331], 'login');
    send(`PASS ${code}`);
    await expect([230], 'login');
    send('PBSZ 0');
    await expect([200], 'protection');
    send('PROT P');
    await expect([200], 'protection');
    send('TYPE I');
    await expect([200], 'binary mode');
    send('PASV');
    const pasv = await expect([227], 'passive mode');
    const p = /(\d+),(\d+),(\d+),(\d+),(\d+),(\d+)/.exec(pasv.text);
    if (!p) throw new Error('The printer gave no data port.');
    // Only the port is taken from the reply: the data connection goes to the configured printer address.
    const data = await connect(Number(p[5]) * 256 + Number(p[6]), control);
    send(`STOR ${name}`);
    await expect([125, 150], 'store');
    await new Promise<void>((done, fail) => {
      data.once('error', fail);
      data.end(content, () => done());
    });
    await expect([226], 'transfer');
    send('QUIT');
  } finally {
    control.destroy();
  }
}

/**
 * Starts one print of a sliced plate on the configured printer. Refuses, with nothing sent, unless the printer runs no
 * job (IDLE, FINISH or FAILED) and its external spool holds the material the plate was sliced for, which must also be
 * the `material` the owner's card showed. Never retries: after the start command it only watches for the printer to
 * report the job.
 */
export async function startLanPrint(
  input: { home: string; gcode3mfPath: string; material: string },
  printer: { config: LanPrinterConfig; accessCode: string; connect: PrinterConnect; confirmMs?: number },
): Promise<LanPrintResult> {
  const plate = readPlate(input.home, input.gcode3mfPath);
  const material = slicedPlateMaterial(plate.content);
  const asked = input.material.trim().toUpperCase();
  if (asked !== material)
    throw new Error(`The card says ${input.material}, but the file was sliced for ${material}: nothing was sent.`);
  const { serial } = printer.config;
  const name = `nerv-${createHash('sha256').update(plate.content).digest('hex').slice(0, 16)}.gcode.3mf`;
  const mqtt = await printer.connect(8883);
  const reader = new MqttReader(mqtt);
  try {
    const connect = Buffer.concat([
      str('MQTT'),
      Buffer.from([4, 0xc2, 0, 60]),
      str(`nerv-${randomUUID().slice(0, 8)}`),
      str('bblp'),
      str(printer.accessCode),
    ]);
    mqtt.write(packet(0x10, connect));
    const ack = await reader.next(2, Date.now() + 10_000, 'login');
    if (ack[1] !== 0) throw new Error('The printer refused the LAN access code: check it with nerv printer code.');
    mqtt.write(packet(0x82, Buffer.concat([Buffer.from([0, 1]), str(`device/${serial}/report`), Buffer.from([0])])));
    await reader.next(9, Date.now() + 10_000, 'subscribe');
    const publish = (command: object) =>
      mqtt.write(packet(0x30, Buffer.concat([str(`device/${serial}/request`), Buffer.from(JSON.stringify(command))])));
    publish({ pushing: { sequence_id: '1', command: 'pushall' } });
    const deadline = Date.now() + 15_000;
    let state: string | undefined;
    let loaded: string | undefined;
    while (state === undefined) {
      const report = await reader.report(deadline);
      if (typeof report.gcode_state === 'string') {
        state = report.gcode_state.toUpperCase();
        const tray = report.vt_tray as Record<string, unknown> | undefined;
        loaded = typeof tray?.tray_type === 'string' ? tray.tray_type.trim().toUpperCase() : '';
      }
    }
    if (!STARTABLE.has(state)) throw new Error(`The printer is busy (${state}): nothing was sent.`);
    if (!loaded) throw new Error('The printer reports no filament on the external spool: nothing was sent.');
    if (loaded !== material)
      throw new Error(`The external spool holds ${loaded}, the plate needs ${material}: nothing was sent.`);
    await upload(printer.connect, printer.accessCode, name, plate.content);
    publish({
      print: {
        sequence_id: '2',
        command: 'project_file',
        param: 'Metadata/plate_1.gcode',
        url: `file:///sdcard/${name}`,
        md5: createHash('md5').update(plate.content).digest('hex'),
        subtask_name: name,
        project_id: '0',
        profile_id: '0',
        task_id: '0',
        subtask_id: '0',
        bed_type: 'auto',
        bed_leveling: true,
        flow_cali: false,
        vibration_cali: false,
        layer_inspect: false,
        timelapse: false,
        use_ams: false,
        ams_mapping: '',
      },
    });
    // Sent once. Watching for the start never sends it again.
    const until = Date.now() + (printer.confirmMs ?? 30_000);
    try {
      for (;;) {
        const report = await reader.report(until);
        const now = typeof report.gcode_state === 'string' ? report.gcode_state.toUpperCase() : undefined;
        if (now && RUNNING.has(now))
          return {
            sent: true,
            printStarted: true,
            file: name,
            material,
            message: `The printer started ${name} in ${material} from the external spool (${now}).`,
          };
      }
    } catch {
      return {
        sent: true,
        printStarted: false,
        file: name,
        material,
        message: `Sent ${name} to the printer once; it has not reported the print yet. Check the printer before asking again.`,
      };
    }
  } finally {
    mqtt.write(Buffer.from([0xe0, 0]));
    mqtt.destroy();
  }
}
