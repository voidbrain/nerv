import { checkedSettings } from './slice-settings.ts';
import { fileHash } from './printer-start-args.ts';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import { validatePrintPath } from './fleet.ts';
import {
  finishPrintPart,
  MAX_PART_FILE_BYTES,
  MAX_PLATE_COPIES,
  MAX_PLATE_PARTS,
  plateParts,
  readLibraryPart,
  sliceLibraryPartAsync,
  type PartContent,
  type PartSliceRequest,
  type PendingRemotePrint,
  type PlatePart,
  type PrintPartReply,
  type SlicedPlate,
} from './print-job.ts';
import type { SliceEstimate, SlicerExecAsyncFn } from './slicer.ts';
import { flat } from './outside-text.ts';
import { parsePlate, parseWarnings } from './print-plate.ts';
import { keepSlicedFile } from './sliced-file.ts';
import { validateLanPrinterConfig, type LanPrinterConfig } from './printer-lan.ts';

/**
 * F-121-T04: a print request carries the part file from the base holding the library (the Mac) to the slicing base
 * (NERV-02, Tabgha) over the Kaji line (`POST /kaji/print`, signed both ways like every Kaji message). The sender asks
 * first with the part identity only; the receiver slices a cached copy with the same SHA-256 or answers that it needs
 * the content, which the sender then sends as base64. The receiver checks it accepts the sender, the declared size, the
 * path shape and the hash before writing, writes only `<home>/prints-cache/<sha256>.<ext>`, and slices with its own
 * profile allowlist (`sliceLibraryPart`).
 */

/** config.json `prints`: `slicer` (on the Mac) names the base that slices; `accept` (on it) the bases it slices for. */
export interface PrintsConfig {
  slicer?: string;
  accept?: string[];
  /** F-087-T08: the Bambu Lab printer on this base's network, in Developer Mode (printer.start). */
  printer?: LanPrinterConfig;
  /** F-121-T07: the slicer's absolute path, when it is not on PATH or in its default install folder. */
  slicerBin?: string;
}

const BASE_ID = /^[A-Z0-9-]{2,16}$/;
const USAGE =
  'Invalid prints: {"slicer": "NERV-02"} on the base with the part library, {"accept": ["NERV-01"]} and optionally {"printer": {"host", "serial"}} and {"slicerBin": "<absolute path>"} on the slicing base.';

export function validatePrintsConfig(value: unknown): PrintsConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(USAGE);
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some((k) => !['slicer', 'accept', 'printer', 'slicerBin'].includes(k))) throw new Error(USAGE);
  const out: PrintsConfig = {};
  if ('slicer' in v) {
    if (typeof v.slicer !== 'string' || !BASE_ID.test(v.slicer)) throw new Error(USAGE);
    out.slicer = v.slicer;
  }
  if ('accept' in v) {
    const list = v.accept;
    if (
      !Array.isArray(list) ||
      list.length > 8 ||
      list.some((id) => typeof id !== 'string' || !BASE_ID.test(id)) ||
      new Set(list).size !== list.length
    )
      throw new Error(USAGE);
    out.accept = list as string[];
  }
  if ('printer' in v) out.printer = validateLanPrinterConfig(v.printer);
  if ('slicerBin' in v) {
    const bin = v.slicerBin;
    if (
      typeof bin !== 'string' ||
      bin.length > 500 ||
      /[\u0000-\u001f]/.test(bin) ||
      !(posix.isAbsolute(bin) || win32.isAbsolute(bin))
    )
      throw new Error(USAGE);
    out.slicerBin = bin;
  }
  return out;
}

/** The message on the wire: the slice request, and the part as base64 only when the receiver asked for it. */
export interface PartTransfer {
  version: 1;
  request: PartSliceRequest;
  content?: string;
  /** F-121-T06: the bytes of the plate's other parts as base64, in the request's order; sent with `content`. */
  others?: string[];
}

/** Sends one part message to a base; resolves with its signed answer or rejects with code EREFUSED or EUNREACHABLE. */
export type PartTransferSend = (base: string, message: PartTransfer) => Promise<unknown>;

export interface PartTransferAnswer {
  status: number;
  value: { need: 'content' } | { sliced: SlicedPlate } | { error: string };
}

const SHA256 = /^[0-9a-f]{64}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

const copiesOk = (n: unknown) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= MAX_PLATE_COPIES;

function parsePart(part: unknown): { file: string; sha256: string; bytes: number } | undefined {
  const p = part as Record<string, unknown> | undefined;
  if (
    !p ||
    typeof p !== 'object' ||
    typeof p.file !== 'string' ||
    p.file.length > 500 ||
    typeof p.sha256 !== 'string' ||
    !SHA256.test(p.sha256) ||
    !Number.isSafeInteger(p.bytes) ||
    (p.bytes as number) < 0
  )
    return undefined;
  return { file: p.file, sha256: p.sha256, bytes: p.bytes as number };
}

/** F-121-T06: the plate's other parts, each with 1 to 50 copies, at most 50 models on the plate in all. */
function parseOthers(value: unknown, copies: number): PlatePart[] | undefined | null {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.length || value.length >= MAX_PLATE_PARTS) return null;
  const others: PlatePart[] = [];
  for (const other of value) {
    const part = parsePart(other);
    const n = (other as { copies?: unknown }).copies;
    if (!part || !copiesOk(n)) return null;
    others.push({ ...part, copies: n as number });
  }
  return others.reduce((sum, o) => sum + o.copies, copies) > MAX_PLATE_COPIES ? null : others;
}

function parseRequest(value: unknown): PartSliceRequest | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const r = value as Record<string, unknown>;
  const part = parsePart(r.part);
  if (
    r.version !== 1 ||
    !part ||
    (r.copies !== undefined && !copiesOk(r.copies)) ||
    typeof r.profileName !== 'string' ||
    !r.profileName.trim() ||
    r.profileName.length > 200 ||
    !Number.isInteger(r.prints) ||
    (r.prints as number) < 1 ||
    (r.prints as number) > 100
  )
    return undefined;
  // F-087-T05: the orientation is one rotation the slicer knows, or none.
  const o = r.orientation as Record<string, unknown> | undefined;
  const orientation =
    o === undefined
      ? undefined
      : o && typeof o === 'object' && Object.keys(o).length === 1 && [90, -90, 180].includes(o.rotateX as number)
        ? { rotateX: o.rotateX as 90 | -90 | 180 }
        : o && typeof o === 'object' && Object.keys(o).length === 1 && [90, -90].includes(o.rotateY as number)
          ? { rotateY: o.rotateY as 90 | -90 }
          : null;
  if (orientation === null) return undefined;
  const copies = (r.copies as number | undefined) ?? 1;
  const others = parseOthers(r.others, copies);
  if (others === null) return undefined;
  const settings = checkedSettings(r.settings);
  return {
    version: 1,
    part,
    profileName: r.profileName,
    prints: r.prints as number,
    ...(orientation ? { orientation } : {}),
    ...(r.copies !== undefined ? { copies } : {}),
    ...(others ? { others } : {}),
    ...(settings ? { settings } : {}),
  };
}

const sha256 = (content: Buffer) => createHash('sha256').update(content).digest('hex');

/**
 * F-121-T04: one slicer at a time per data home, and at most one request waiting behind it. The request stays a
 * plain signed request and reply (no 202 and later result): the slicer is killed at its 120 s timeout, so the longest
 * wait (one running, one queued, plus the transfer) stays inside the sender's 5 min timeout; a third request is told
 * the base is busy (503) instead of waiting longer.
 */
const MAX_WAITING = 1;
const lanes = new Map<string, { tail: Promise<unknown>; waiting: number }>();

const laneFull = (home: string) => (lanes.get(home)?.waiting ?? 0) > MAX_WAITING;

function inLane<T>(home: string, work: () => Promise<T>): Promise<T> | undefined {
  if (laneFull(home)) return undefined;
  const lane = lanes.get(home) ?? { tail: Promise.resolve(), waiting: 0 };
  lane.waiting += 1;
  lanes.set(home, lane);
  const run = lane.tail.then(work, work);
  lane.tail = run.then(
    () => undefined,
    () => undefined,
  );
  void lane.tail.then(() => {
    lane.waiting -= 1;
    if (lane.waiting === 0 && lanes.get(home) === lane) lanes.delete(home);
  });
  return run;
}

/**
 * The slicing base's side of `POST /kaji/print`. Nothing is written unless the sender is accepted and the content
 * matches the declared size and hash; a cached copy with the same hash is sliced without the content being sent.
 */
export async function receivePartTransfer(
  home: string,
  accept: readonly string[],
  from: string,
  body: unknown,
  /** `lanPrinter`: this base starts prints on its LAN printer (prints.printer, F-087-T08). */
  options: { exec?: SlicerExecAsyncFn; maxBytes?: number; lanPrinter?: boolean } = {},
): Promise<PartTransferAnswer> {
  if (!accept.includes(from)) return { status: 403, value: { error: `this base does not slice parts for ${from}` } };
  const message = body as Partial<PartTransfer> | null;
  const request =
    message && typeof message === 'object' && message.version === 1 ? parseRequest(message.request) : undefined;
  const others = message?.others;
  const base64 = (text: unknown) => typeof text === 'string' && BASE64.test(text);
  if (
    !request ||
    (message!.content !== undefined && !base64(message!.content)) ||
    // F-121-T06: the other parts' bytes come with the first part's, one per other part, or not at all.
    (others !== undefined &&
      (message!.content === undefined ||
        !Array.isArray(others) ||
        others.length !== (request.others?.length ?? 0) ||
        !others.every(base64))) ||
    (message!.content !== undefined && request.others?.length && others === undefined)
  ) {
    return { status: 400, value: { error: 'invalid part transfer' } };
  }
  const parts = [request.part, ...(request.others ?? [])];
  const files: string[] = [];
  try {
    for (const part of parts) files.push(validatePrintPath(part.file));
  } catch (error) {
    return { status: 400, value: { error: (error as Error).message.slice(0, 300) } };
  }
  const maxBytes = options.maxBytes ?? MAX_PART_FILE_BYTES;
  if (parts.reduce((sum, part) => sum + part.bytes, 0) > maxBytes) {
    return { status: 413, value: { error: `Part file is larger than ${formatBytes(maxBytes)}; nothing was written.` } };
  }
  let contents: Buffer[];
  if (message!.content === undefined) {
    // Only cached copies are sliced without the files; asking is answered at once, never queued behind a slicer.
    contents = [];
    for (const [i, part] of parts.entries()) {
      const file = files[i]!;
      const cached = join(home, 'prints-cache', `${part.sha256}${file.slice(file.lastIndexOf('.')).toLowerCase()}`);
      const copy = existsSync(cached) ? readFileSync(cached) : undefined;
      if (!copy || sha256(copy) !== part.sha256) return { status: 200, value: { need: 'content' } };
      contents.push(copy);
    }
  } else {
    // A full lane refuses before the content is decoded or hashed.
    if (laneFull(home)) return BUSY;
    contents = [message!.content, ...((others as string[] | undefined) ?? [])].map((text) =>
      Buffer.from(text, 'base64'),
    );
    if (contents.reduce((sum, content) => sum + content.length, 0) > maxBytes) {
      return {
        status: 413,
        value: { error: `Part file is larger than ${formatBytes(maxBytes)}; nothing was written.` },
      };
    }
    for (const [i, part] of parts.entries()) {
      if (contents[i]!.length !== part.bytes || sha256(contents[i]!) !== part.sha256) {
        return {
          status: 422,
          value: { error: `Part file prints/${files[i]} does not match its SHA-256; nothing was written.` },
        };
      }
    }
  }
  // F-121-T11: a file that was sliced already is kept as it is, with no slicer and no profile.
  if (files[0]!.toLowerCase().endsWith('.gcode.3mf')) {
    if (request.others) return { status: 400, value: { error: 'invalid part transfer' } };
    try {
      return { status: 200, value: { sliced: keepSlicedFile(home, contents[0]!, Boolean(options.lanPrinter)) } };
    } catch (error) {
      return { status: 422, value: { error: (error as Error).message.slice(0, 500) } };
    }
  }
  const sliceIt = request.others ? contents : contents[0]!;
  const queued = inLane(home, async (): Promise<PartTransferAnswer> => {
    try {
      const result = await sliceLibraryPartAsync(home, request, sliceIt, options.exec);
      return {
        status: 200,
        value: {
          sliced: {
            outputPath: result.outputPath,
            profileName: result.profile.name,
            estimate: result.estimate,
            plate: result.plate,
            ...(result.settings ? { settings: result.settings } : {}),
            ...(result.warnings.length ? { warnings: result.warnings } : {}),
            ...(options.lanPrinter ? { lanPrinter: true as const } : {}),
            ...fileHash(result.outputPath),
          },
        },
      };
    } catch (error) {
      return { status: 422, value: { error: (error as Error).message.slice(0, 500) } };
    }
  });
  return queued ?? BUSY;
}

const BUSY: PartTransferAnswer = {
  status: 503,
  value: { error: 'This base is busy slicing other parts; ask again in a few minutes.' },
};

/** A message larger than this carries the file; a smaller one only asks (the request alone is under 2 KB). */
const ASKING_BYTES = 64 * 1024;

/**
 * Before the body is read (`/kaji/print`): refuse a sender this base does not slice for, and a file while the lane is
 * full. The sender id here is the unverified header; the signed check after the body still decides everything else.
 */
export function admitPartTransfer(
  home: string,
  accept: readonly string[],
  claimedFrom: string,
  declaredBytes: number,
): { status: number; error: string } | undefined {
  if (!accept.includes(claimedFrom)) return { status: 403, error: 'this base does not slice parts for that base' };
  if (declaredBytes > ASKING_BYTES && laneFull(home))
    return { status: 503, error: (BUSY.value as { error: string }).error };
  return undefined;
}

const formatBytes = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${Math.round(bytes / 1024 / 1024)} MB` : `${bytes} bytes`;

function parseEstimate(value: unknown): SliceEstimate | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const e = value as Record<string, unknown>;
  if (typeof e.printTimeText !== 'string' || e.printTimeText.length > 100) return undefined;
  const number = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined);
  const grams = number(e.filamentGrams),
    meters = number(e.filamentMeters);
  return {
    printTimeText: e.printTimeText,
    ...(grams !== undefined ? { filamentGrams: grams } : {}),
    ...(meters !== undefined ? { filamentMeters: meters } : {}),
  };
}

/** The slicing base's answer, checked: the sliced file is only ever named back to that base, in the hand-off. */
function parseAnswer(value: unknown): { need: 'content' } | { sliced: SlicedPlate } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Record<string, unknown>;
  if (v.need === 'content') return { need: 'content' };
  const s = v.sliced as Record<string, unknown> | undefined;
  const estimate = s ? parseEstimate(s.estimate) : undefined;
  if (
    !s ||
    !estimate ||
    typeof s.outputPath !== 'string' ||
    s.outputPath.length > 1000 ||
    flat(s.outputPath, 1000) !== s.outputPath ||
    !s.outputPath.endsWith('.gcode.3mf') ||
    typeof s.profileName !== 'string' ||
    s.profileName.length > 200
  )
    return undefined;
  const plate = parsePlate(s.plate);
  const warnings = parseWarnings(s.warnings);
  const settings = checkedSettings(s.settings);
  return {
    sliced: {
      outputPath: s.outputPath,
      profileName: s.profileName,
      estimate,
      ...(plate ? { plate } : {}),
      ...(warnings.length ? { warnings } : {}),
      ...(settings ? { settings } : {}),
      ...(s.lanPrinter === true ? { lanPrinter: true as const } : {}),
      ...(typeof s.fileSha256 === 'string' && SHA256.test(s.fileSha256) ? { fileSha256: s.fileSha256 } : {}),
    },
  };
}

/** Why a print did not reach the slicer: one sentence, nothing sliced and no hand-off proposed. */
function notSliced(pending: PendingRemotePrint, why: string): PrintPartReply {
  return finishPrintPart(pending.prepared, new Error(why));
}

/**
 * The sending side, in the coordinator: read the library part again, check it is still the file the request hashed,
 * ask the slicing base, send the content only when it does not have it, and build the reply from its answer.
 */
export async function completeRemotePrint(
  home: string,
  pending: PendingRemotePrint,
  send: PartTransferSend | undefined,
  /**
   * F-121-T05: a part read from Blueprints, already checked against its SHA-256; not in the print library.
   * F-121-T06: for a plate, every part's bytes in the request's order.
   */
  content?: PartContent,
  /** B-497-T01: the slicing base's printer.start takes the parts, drone and sha256 labels (print-labels-v1). */
  labels = false,
  /** B-497-T05: it takes the colour too (print-colour-v1). */
  colours = false,
): Promise<PrintPartReply> {
  const { base, prepared } = pending;
  const { request } = prepared;
  let parts: Buffer[];
  try {
    parts = content ? plateParts(request, content).map((p) => p.content) : [];
  } catch (error) {
    return notSliced(pending, (error as Error).message);
  }
  const read = content
    ? { status: 'ok' as const, content: parts[0]!, sha256: request.part.sha256 }
    : readLibraryPart(home, request.part.file);
  if (read.status !== 'ok') return notSliced(pending, read.reason);
  if (read.sha256 !== request.part.sha256 || read.content.length !== request.part.bytes) {
    return notSliced(
      pending,
      `prints/${request.part.file} changed since it was read; ask again to slice the new file.`,
    );
  }
  if (!send) return notSliced(pending, `${base} slices parts, and the Kaji line is not running here.`);
  try {
    let answer = parseAnswer(await send(base, { version: 1, request }));
    if (answer && 'need' in answer) {
      answer = parseAnswer(
        await send(base, {
          version: 1,
          request,
          content: read.content.toString('base64'),
          ...(request.others?.length ? { others: parts.slice(1).map((b) => b.toString('base64')) } : {}),
        }),
      );
    }
    if (!answer || !('sliced' in answer)) return notSliced(pending, `${base} gave an answer NERV does not understand.`);
    return finishPrintPart(prepared, answer.sliced, base, labels, colours);
  } catch (error) {
    const e = error as { code?: string; message?: string };
    if (e.code === 'EREFUSED') return notSliced(pending, `${base} refused the part: ${e.message ?? 'refused'}`);
    return notSliced(
      pending,
      `${base} could not be reached; nothing was sliced and nothing goes to Bambu Connect. Ask again when ${base} is online.`,
    );
  }
}
