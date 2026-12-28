import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, sep } from 'node:path';
import type { Duplex } from 'node:stream';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import { readConfig, readSeatKey, writeSeatKey } from './config.ts';
import { readZipText } from './printability.ts';
import { commandRefused, type PrinterCommand, type PrinterControl, type RefusedCode } from './printer-control.ts';
import { recordStartedPrint, refuseChangedFile } from './printer-start-args.ts';
import { spoolChanged, word, type Spool } from './printer-spools.ts';
import { printerReading, type PausedPrint, type PrinterProblemCode, type PrinterReading } from './printer-status.ts';
import { underTestRunner } from './slicer.ts';

/**
 * F-087-T08: start one sliced print on the owner's Bambu Lab A1 over the local network, after the owner's approval card
 * (`printer.start`, Blue). The printer is in Developer Mode (owner 2026-12-16, F-087-T06): the plate goes up over the
 * printer's FTPS file service (port 990) and starts with the local MQTT `project_file` command (TLS, port 8883), from the
 * external spool or the AMS spool the card names (F-087-T21). Before anything is sent, the printer must report that it
 * runs no job and that this spool holds the material the job was sliced for. One print per call: nothing is queued or retried.
 * Every connection goes to the configured printer address only (an FTP passive reply's address is ignored), and the
 * printer's certificate must name the configured serial. The LAN access code stays in NERV's private key store.
 */

/** config.json `prints.printer` on the base on the printer's network (Tabgha). */
export interface LanPrinterConfig {
  host: string;
  serial: string;
  /** The certificate authority file Bambu Studio ships for its printers (resources/cert/printer.cer). */
  ca: string;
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
/** The A1's model id in a sliced file's slice_info.config. */
const A1_MODEL_ID = 'N2S';
const A1_PRINTER_MODEL = 'Bambu Lab A1';
/** The executor's bound is 180 s (LATE_EXECUTOR_MS): the start is never sent after 140 s, and the run ends by 170 s. */
const SEND_BY_MS = 140_000;
const END_BY_MS = 170_000;
const MAX_PACKET_BYTES = 1024 * 1024;
const USAGE =
  'Invalid prints.printer: {"host": "<the printer\'s private IPv4 address>", "serial": "<its serial number>", "ca": "<path to Bambu Studio\'s resources/cert/printer.cer>"}.';

/** A private IPv4 literal (10/8, 172.16/12, 192.168/16): the printer is reached on the home network only. */
export function privateIpv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number) as [number, number, number, number];
  if ([a, b, c, d].some((n) => n > 255) || d === 0 || d === 255) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function validateLanPrinterConfig(value: unknown): LanPrinterConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(USAGE);
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some((k) => k !== 'host' && k !== 'serial' && k !== 'ca')) throw new Error(USAGE);
  if (typeof v.host !== 'string' || !privateIpv4(v.host)) throw new Error(USAGE);
  if (typeof v.serial !== 'string' || !SERIAL.test(v.serial)) throw new Error(USAGE);
  if (typeof v.ca !== 'string' || !v.ca.trim() || v.ca.length > 500) throw new Error(USAGE);
  return { host: v.host, serial: v.serial, ca: v.ca };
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

/**
 * B-456-T01: why a TLS connection is not the configured printer, or undefined when it is. Its certificate
 * must name the serial; a resumed session may show no certificate (the FTPS data connection resumes the control
 * connection's session), and is accepted only when `controlVerified`: the session it resumes is one whose certificate
 * this module already checked. The reason reaches the chat and the model: it never holds the address, the serial or the
 * name the device sent.
 */
export function printerIdentityError(
  config: LanPrinterConfig,
  peer: { cn?: string; resumed: boolean },
  controlVerified: boolean,
): string | undefined {
  if (peer.cn === config.serial) return undefined;
  if (!peer.cn && peer.resumed && controlVerified) return undefined;
  const seen = peer.cn
    ? 'its certificate names another device'
    : peer.resumed
      ? 'no certificate on a resumed session'
      : 'no certificate';
  return `The device that answers is not the configured printer (${seen}): nothing was sent.`;
}

/** The connections whose certificate named the serial: a data connection may resume only one of their sessions. */
const verified = new WeakSet<object>();

/**
 * B-456-T01: the check on a connected socket. `reuse`: the control socket whose session was offered; the socket is
 * resumed only when one was. A socket whose certificate names the serial is remembered as checked.
 */
export function checkPrinterSocket(
  config: LanPrinterConfig,
  socket: { getPeerCertificate(): { subject?: { CN?: string } } | undefined; isSessionReused(): boolean },
  reuse?: object,
): string | undefined {
  const cn = socket.getPeerCertificate()?.subject?.CN;
  const resumed = reuse !== undefined && socket.isSessionReused();
  const problem = printerIdentityError(config, { ...(cn ? { cn } : {}), resumed }, resumed && verified.has(reuse));
  if (!problem && cn === config.serial) verified.add(socket);
  return problem;
}

/** F-087-T11: nothing answers at the printer's address: it is off or not on the network. */
export class PrinterOffline extends Error {}
/** F-087-T11: a fixed reason (`why`, in words in src/printer-status.ts) for a printer that could not be read. */
class PrinterProblem extends Error {
  readonly why: PrinterProblemCode;
  constructor(why: PrinterProblemCode, message: string) {
    super(message);
    this.why = why;
  }
}
const AWAY = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'EHOSTDOWN', 'ENETUNREACH', 'ETIMEDOUT']);

/**
 * Review of #2385: what a failed connection says. Node's own error holds the address, the certificate's names or a path,
 * and this text reaches the chat, the Kaji line and the model: only the kind of failure is kept.
 */
export function printerConnectError(error: unknown): Error {
  if (error instanceof PrinterOffline || error instanceof PrinterProblem) return error;
  const code = String((error as NodeJS.ErrnoException | undefined)?.code ?? '');
  if (AWAY.has(code))
    return new PrinterOffline('The printer does not answer (it is off or not on the network): nothing was sent.');
  // The authority file cannot be read, is not a certificate, or is not the one the printer's certificate chains to.
  if (/^(?:ENOENT|EACCES|EPERM|EISDIR|ENOTDIR|ERR_OSSL_.*)$|CERT|SIGNATURE|ISSUER/.test(code))
    return new PrinterProblem(
      'CA_FILE',
      "The printer's certificate cannot be verified: check the file named by prints.printer.ca on the printer's base: nothing was sent.",
    );
  return new PrinterProblem('CONNECTION', 'The secure connection to the printer failed: nothing was sent.');
}

/** Every connection to the printer goes through here, so no raw connection error leaves this module. */
async function reach(connect: PrinterConnect, port: number, reuse?: Duplex): Promise<Duplex> {
  try {
    return await connect(port, reuse);
  } catch (error) {
    throw printerConnectError(error);
  }
}

/**
 * The one connection NERV opens to a printer: TLS to the configured address. The certificate must chain to the
 * Bambu Lab authority in `ca` (not the public ones) and name the configured serial (an IP address is not in it).
 */
export function tlsPrinterConnect(config: LanPrinterConfig): PrinterConnect {
  return (port, reuse) => {
    // A test never reaches a real printer: it injects a fake one.
    if (underTestRunner()) throw new Error('A test must inject a printer connection: this one reaches a real printer.');
    const ca = readFileSync(config.ca);
    return new Promise((done, fail) => {
      const session = (reuse as TLSSocket | undefined)?.getSession?.();
      const socket = tlsConnect({
        host: config.host,
        port,
        ca,
        rejectUnauthorized: true,
        // Node calls this on a full handshake only; a resumed one is judged on secureConnect.
        checkServerIdentity: (_host, cert) => {
          const problem = printerIdentityError(config, { cn: cert.subject?.CN, resumed: false }, false);
          return problem ? new PrinterProblem('CERTIFICATE', problem) : undefined;
        },
        ...(session ? { session } : {}),
      });
      const timer = setTimeout(() => {
        socket.destroy();
        fail(new PrinterOffline('The printer did not answer in time: nothing was sent.'));
      }, 10_000);
      socket.once('secureConnect', () => {
        clearTimeout(timer);
        const problem = checkPrinterSocket(config, socket, session ? reuse : undefined);
        if (problem) {
          socket.destroy();
          fail(new PrinterProblem('CERTIFICATE', problem));
          return;
        }
        done(socket);
      });
      socket.once('error', (error) => {
        clearTimeout(timer);
        fail(printerConnectError(error));
      });
    });
  };
}

/**
 * F-121-T08: Bambu Studio's CLI leaves printer_model_id empty (the id lives in the machine model file, not the
 * preset); its Metadata/project_settings.config still names the preset's printer_model.
 */
function slicedPrinterModel(content: Buffer): unknown {
  const settings = readZipText(content, /^Metadata\/project_settings\.config$/);
  try {
    return settings === undefined ? undefined : (JSON.parse(settings) as { printer_model?: unknown }).printer_model;
  } catch {
    return undefined;
  }
}

/** What a sliced plate was sliced for: the A1, one plate, and its one filament type (Metadata/slice_info.config). */
export function slicedPlateMaterial(content: Buffer): string {
  const info = readZipText(content, /^Metadata\/slice_info\.config$/);
  if (info === undefined) throw new Error('The file is not a sliced plate (no Metadata/slice_info.config).');
  const model = /<metadata\s+key="printer_model_id"\s+value="([^"]*)"/.exec(info)?.[1];
  if (model !== A1_MODEL_ID && !(model === '' && slicedPrinterModel(content) === A1_PRINTER_MODEL))
    throw new Error('The file was not sliced for the A1: nothing was sent.');
  if ((info.match(/<plate[\s>]/g) ?? []).length !== 1 || !/<metadata\s+key="index"\s+value="1"\s*\/>/.test(info))
    throw new Error('The sliced file must hold exactly one plate, plate 1.');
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

/** B-497-T03: the material of a file in this base's own `prints-out`, named by its plain path; undefined for any other. */
export function ownPlateMaterial(home: string, path: string): string | undefined {
  const out = join(home, 'prints-out');
  try {
    if (path !== join(out, basename(path)) && path !== join(realpathSync(out), basename(path))) return undefined;
    return slicedPlateMaterial(readPlate(home, path).content);
  } catch {
    return undefined;
  }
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
      if (this.buffer.length > MAX_PACKET_BYTES) {
        stream.destroy();
        return;
      }
      for (;;) {
        let length = 0,
          shift = 0,
          at = 1;
        for (; at < this.buffer.length && at < 5; at += 1) {
          length += (this.buffer[at]! & 0x7f) << shift;
          shift += 7;
          if ((this.buffer[at]! & 0x80) === 0) break;
        }
        if (at >= 5) {
          stream.destroy();
          return;
        }
        if (at >= this.buffer.length || this.buffer.length < at + 1 + length) break;
        this.packets.push({ type: this.buffer[0]!, body: this.buffer.subarray(at + 1, at + 1 + length) });
        this.buffer = this.buffer.subarray(at + 1 + length);
      }
      this.wake?.();
    });
    const end = () => {
      this.closed = new Error('The connection to the printer dropped.');
      this.wake?.();
    };
    stream.on('end', end);
    stream.on('close', end);
    stream.on('error', end);
  }
  get open(): boolean {
    return !this.closed;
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
      if (this.text.length > 64 * 1024) stream.destroy();
      this.wake?.();
    });
    const end = () => {
      this.closed = new Error('The printer closed the file connection.');
      this.wake?.();
    };
    stream.on('end', end);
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

async function upload(
  connect: PrinterConnect,
  code: string,
  name: string,
  content: Buffer,
  deadline: number,
): Promise<void> {
  const control = await reach(connect, 990);
  let data: Duplex | undefined;
  try {
    const replies = new FtpReader(control);
    const expect = async (codes: number[], step: string) => {
      const r = await replies.reply(deadline);
      // Only the number is shown: the reply's text is the printer's and may name its address.
      if (!codes.includes(r.code)) throw new Error(`The printer refused the upload at ${step} (code ${r.code}).`);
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
    const channel = (data = await reach(connect, Number(p[5]) * 256 + Number(p[6]), control));
    send(`STOR ${name}`);
    await expect([125, 150], 'store');
    await new Promise<void>((done, fail) => {
      const timer = setTimeout(
        () => fail(new Error('The upload to the printer did not finish in time.')),
        Math.max(0, deadline - Date.now()),
      );
      channel.once('error', (error) => {
        clearTimeout(timer);
        fail(printerConnectError(error));
      });
      channel.end(content, () => {
        clearTimeout(timer);
        done();
      });
    });
    await expect([226], 'transfer');
    send('QUIT');
  } finally {
    data?.destroy();
    control.destroy();
  }
}

interface LanPrinter {
  config: LanPrinterConfig;
  accessCode: string;
  connect: PrinterConnect;
  /** F-087-T16: names the last command NERV sent (`PrinterLog`); a resume card is tied to it. */
  turn?: string;
}

/** Logs in to the printer's local broker and listens to its reports; `close` ends the connection. */
async function openPrinter({ config: { serial }, accessCode, connect }: LanPrinter) {
  const mqtt = await reach(connect, 8883);
  const reader = new MqttReader(mqtt);
  const close = () => {
    mqtt.write(Buffer.from([0xe0, 0]));
    mqtt.destroy();
  };
  try {
    const login = Buffer.concat([
      str('MQTT'),
      Buffer.from([4, 0xc2, 0, 60]),
      str(`nerv-${randomUUID().slice(0, 8)}`),
      str('bblp'),
      str(accessCode),
    ]);
    mqtt.write(packet(0x10, login));
    const ack = await reader.next(2, Date.now() + 10_000, 'login');
    if (ack[1] !== 0)
      throw new PrinterProblem('CODE', 'The printer refused the LAN access code: check it with nerv printer code.');
    mqtt.write(packet(0x82, Buffer.concat([Buffer.from([0, 1]), str(`device/${serial}/report`), Buffer.from([0])])));
    await reader.next(9, Date.now() + 10_000, 'subscribe');
  } catch (error) {
    close();
    throw error;
  }
  const publish = (command: object) =>
    mqtt.write(packet(0x30, Buffer.concat([str(`device/${serial}/request`), Buffer.from(JSON.stringify(command))])));
  return { mqtt, reader, publish, close };
}

type FullReport = Record<string, unknown> & { gcode_state: string; vt_tray: Record<string, unknown> };

/** Asks for the full status and waits for it: a partial update without the external spool is not enough. */
async function fullReport(reader: MqttReader, publish: (command: object) => void): Promise<FullReport> {
  publish({ pushing: { sequence_id: '1', command: 'pushall' } });
  const deadline = Date.now() + 15_000;
  for (;;) {
    const report = await reader.report(deadline);
    if (typeof report.gcode_state === 'string' && report.vt_tray && typeof report.vt_tray === 'object')
      return report as FullReport;
  }
}

/**
 * Starts one print of a sliced plate on the configured printer. Refuses, with nothing sent, unless the printer runs no
 * job (IDLE, FINISH or FAILED) and the card's spool still holds the material the plate was sliced for, which must also be
 * the `material` the owner's card showed. Never retries: after the start command it only watches for the printer to
 * report the job.
 */
export async function startLanPrint(
  input: { home: string; gcode3mfPath: string; material: string; fileSha256?: string; spool?: Spool },
  printer: LanPrinter & { confirmMs?: number },
): Promise<LanPrintResult> {
  const t0 = Date.now();
  const plate = readPlate(input.home, input.gcode3mfPath);
  const material = (refuseChangedFile(plate.content, input.fileSha256), slicedPlateMaterial(plate.content));
  if (input.material.trim().toUpperCase() !== material)
    throw new Error(`The card says ${input.material}, but the file was sliced for ${material}: nothing was sent.`);
  const slot = input.spool?.slot ?? 'external';
  if (input.spool && input.spool.material !== material)
    throw new Error(`The card's spool holds ${input.spool.material}, the plate needs ${material}: nothing was sent.`);
  const name = `nerv-${createHash('sha256').update(plate.content).digest('hex').slice(0, 16)}.gcode.3mf`;
  const { mqtt, reader, publish, close } = await openPrinter(printer);
  try {
    const report = await fullReport(reader, publish);
    const state = word(report.gcode_state);
    if (!STARTABLE.has(state)) throw new Error(`The printer is busy (${state}): nothing was sent.`);
    const changed = spoolChanged(input.spool, material, report);
    if (changed) throw new Error(`${changed}: nothing was sent.`);
    // MQTT keep-alive while the file goes up, so the broker keeps the connection for the start command.
    const ping = setInterval(() => mqtt.write(Buffer.from([0xc0, 0])), 20_000);
    try {
      await upload(printer.connect, printer.accessCode, name, plate.content, t0 + SEND_BY_MS);
    } catch (error) {
      const why = error instanceof Error ? error.message : 'The upload failed.';
      throw new Error(`${why.replace(/[:.] nothing was sent\.$|\.$/i, '')}; the print was not started.`);
    } finally {
      clearInterval(ping);
    }
    // Past the send-by time the executor may already be recorded as failed: never start then.
    if (Date.now() > t0 + SEND_BY_MS) throw new Error('The upload took too long; the print was not started.');
    if (!reader.open)
      throw new Error('The connection to the printer dropped during the upload; the print was not started.');
    // F-087-T16: a new print, so a resume card of an earlier pause no longer holds, even for the same file.
    writeLog(input.home, { turn: randomUUID() });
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
        use_ams: slot !== 'external',
        ams_mapping: slot === 'external' ? '' : [slot - 1],
      },
    });
    recordStartedPrint(input.home, plate.content); // F-087-T07: the end notice says the slice's grams. Sent once; never again.
    const until = Math.min(Date.now() + (printer.confirmMs ?? 30_000), t0 + END_BY_MS);
    try {
      for (;;) {
        const report = await reader.report(until);
        const now = typeof report.gcode_state === 'string' ? word(report.gcode_state) : undefined;
        if (now && RUNNING.has(now))
          return {
            sent: true,
            printStarted: true,
            file: name,
            material,
            message: `The printer started ${name} in ${material} from ${slot === 'external' ? 'the external spool' : `AMS spool ${slot}`} (${now}).`,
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
    close();
  }
}

/** F-087-T11: the printer's state now, from its own full report. A read: only the status request is sent. */
export async function readPrinter(printer: LanPrinter): Promise<PrinterReading> {
  const { reader, publish, close } = await openPrinter(printer);
  try {
    const report = await fullReport(reader, publish);
    return printerReading(word(report.gcode_state), report, printer.turn);
  } finally {
    close();
  }
}

/** The printers a command is going to now: a second one at the same moment sends nothing. */
const commanding = new Set<string>();
/** Past this the executor may already be recorded as failed (LATE_EXECUTOR_MS): nothing is sent. */
const COMMAND_BY_MS = 50_000;

/**
 * F-087-T16: pauses or resumes the print. Reads the state first and sends nothing unless the print runs (pause), or is
 * paused with no error reported and is still the print of the card (resume, `print`). The command goes
 * out once; `confirmed` only when the printer then reports the new state. `onSend` runs just before it goes out. The
 * commands are the community's record of the local protocol (docs/decisions/bambu-print-handoff.md).
 */
export async function controlPrinter(
  command: PrinterCommand,
  printer: LanPrinter & { confirmMs?: number; print?: PausedPrint; onSend?: () => void },
): Promise<PrinterControl> {
  const { serial } = printer.config;
  const refused = (why: RefusedCode, reading: PrinterReading = { state: 'REFUSED' }): PrinterControl => ({
    ...reading,
    refused: why,
    sent: false,
    confirmed: false,
  });
  if (commanding.has(serial)) return refused('busy');
  commanding.add(serial);
  const sendBy = Date.now() + COMMAND_BY_MS;
  try {
    const { reader, publish, close } = await openPrinter(printer);
    try {
      const report = await fullReport(reader, publish);
      const reading = printerReading(word(report.gcode_state), report, printer.turn);
      if (commandRefused(command, reading)) return { ...reading, sent: false, confirmed: false };
      if (command === 'resume' && !reading.print) return refused('unnamed', reading);
      if (
        command === 'resume' &&
        (reading.print?.id !== printer.print?.id || reading.print?.name !== printer.print?.name)
      )
        return refused('changed', reading);
      if (!reader.open || Date.now() > sendBy) return refused('late');
      try {
        printer.onSend?.();
      } catch {
        return refused('log');
      }
      // Sent once. From here on nothing says "not sent", and watching for the new state never sends it again.
      const wanted = command === 'pause' ? 'PAUSE' : 'RUNNING';
      const { print: _before, ...known } = reading;
      try {
        publish({ print: { sequence_id: '2', command, param: '' } });
        const until = Date.now() + (printer.confirmMs ?? 20_000);
        for (;;) {
          const next = await reader.report(until);
          if (typeof next.gcode_state === 'string' && word(next.gcode_state) === wanted)
            return { ...known, state: wanted, sent: true, confirmed: true };
        }
      } catch {
        return { ...known, sent: true, confirmed: false };
      }
    } finally {
      close();
    }
  } finally {
    commanding.delete(serial);
  }
}

/**
 * F-087-T16: what NERV remembers of its commands to this base's printer, across restarts: `turn` changes with every
 * command sent, `used` are the requests already taken (a request sent twice acts once).
 */
interface PrinterLog {
  turn: string;
  used: string[];
}
const LOG_FILE = 'printer-commands.json';
const USED_KEPT = 500;
function readLog(home: string): PrinterLog {
  try {
    const { turn, used } = JSON.parse(readFileSync(join(home, LOG_FILE), 'utf8')) as Partial<PrinterLog>;
    if (typeof turn === 'string' && Array.isArray(used)) return { turn, used };
  } catch {
    // None yet, or not readable: the next write starts it again.
  }
  return { turn: '', used: [] };
}
function writeLog(home: string, change: Partial<PrinterLog>): void {
  const path = join(home, LOG_FILE);
  writeFileSync(`${path}.tmp`, JSON.stringify({ ...readLog(home), ...change }), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

/** This base's printer (`prints.printer`) for `use`, or the state that says why there is none or it cannot be used. */
async function withBasePrinter<T>(
  home: string,
  connect: PrinterConnect | undefined,
  use: (printer: LanPrinter) => Promise<T>,
): Promise<T | PrinterReading> {
  const config = readConfig(home).prints?.printer;
  if (!config) return { state: 'NONE' };
  const accessCode = readPrinterAccessCode(home);
  if (!accessCode) return { state: 'NOCODE' };
  try {
    return await use({ config, accessCode, connect: connect ?? tlsPrinterConnect(config), turn: readLog(home).turn });
  } catch (error) {
    if (error instanceof PrinterOffline) return { state: 'OFFLINE' };
    return { state: 'UNREADABLE', why: error instanceof PrinterProblem ? error.why : 'SILENT' };
  }
}

/** F-087-T11: the reading of this base's printer, or the state that says why there is none. */
export const readBasePrinter = (home: string, connect?: PrinterConnect): Promise<PrinterReading> =>
  withBasePrinter(home, connect, readPrinter);

/**
 * F-087-T16: the command to this base's printer. `request` names the owner's request: a second one with the same name
 * only reads. `print` is the paused print a resume card names. An error here always came before the command was sent.
 */
export async function controlBasePrinter(
  home: string,
  command: PrinterCommand,
  options: { connect?: PrinterConnect; request?: string; print?: PausedPrint } = {},
): Promise<PrinterControl> {
  const { connect, request, print } = options;
  const none = { sent: false, confirmed: false };
  if (request) {
    const { used } = readLog(home);
    if (used.includes(request)) return { ...(await readBasePrinter(home, connect)), refused: 'repeated', ...none };
    try {
      writeLog(home, { used: [...used, request].slice(-USED_KEPT) });
    } catch {
      return { state: 'REFUSED', refused: 'log', ...none };
    }
  }
  const onSend = () => writeLog(home, { turn: randomUUID() });
  const result = await withBasePrinter(home, connect, (printer) =>
    controlPrinter(command, { ...printer, onSend, ...(print ? { print } : {}) }),
  );
  return 'sent' in result ? result : { ...result, ...none };
}
