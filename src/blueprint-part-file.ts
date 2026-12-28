import { createHash } from 'node:crypto';
import { validatePrintPath } from './fleet.ts';
import type { PrintPartReply } from './print-job.ts';
import { italianName, type PartFile } from './print-part-names.ts';

/** Slicer input in order of preference; Blueprints may also keep drawings and photos beside it. */
const PRINTABLE = ['.3mf', '.stl', '.obj', '.step'];
/** B-412-T03: only these say that the size is the reason; a small reply that cannot be read keeps its own. */
const TOO_LARGE = /IPC bound|too large to read/;
const notSliced = (reply: string): { reply: PrintPartReply } => ({ reply: { handled: true, sliced: false, reply } });

/** One part's printable file from Blueprints, its bytes checked against the SHA-256 Blueprints lists. */
export async function readPartFile(
  part: PartFile,
  target: { blueprint: string; version: string },
  who: string,
  read: (server: string, tool: string, args: Record<string, unknown>) => Promise<unknown>,
  lang: 'it' | 'en',
): Promise<{ reply: PrintPartReply } | { path: string; sha256: string; content: Buffer; name: string }> {
  const it = lang === 'it';
  const name = it ? italianName(part) : part.name;
  const file = PRINTABLE.map((ext) => part.files.find((f) => f.name.toLowerCase().endsWith(ext))).find(Boolean);
  if (!file)
    return notSliced(
      it
        ? `${name} di ${who} non ha un file stampabile (.3mf, .stl, .obj o .step) in Blueprints.`
        : `${name} for ${who} has no printable file (.3mf, .stl, .obj or .step) in Blueprints.`,
    );
  if (!part.printProfile)
    return notSliced(
      it
        ? `${name} di ${who} non ha un profilo di stampa in Blueprints; indicane uno lì.`
        : `${name} for ${who} has no print profile in Blueprints; name one there.`,
    );
  let path: string;
  try {
    path = validatePrintPath(`blueprints/${target.blueprint}/${file.name}`);
  } catch (e) {
    return notSliced(`${name} ${it ? 'di' : 'for'} ${who}: ${(e as Error).message}`);
  }
  let withBytes: PartFile;
  try {
    withBytes = (await read('blueprints', 'part_file', { ...target, part: part.part, bytesOf: file.name })) as PartFile;
  } catch (e) {
    // A file past the tools reply bound (4 MB as base64) arrives as a bound error, or with its structured answer
    // dropped, so its text cannot be read: either way the owner reads the size, not the IPC wording.
    if (TOO_LARGE.test((e as Error).message))
      return notSliced(
        it
          ? `${file.name} è troppo grande per essere letto tramite Blueprints (limite circa 3 MB); non ho affettato niente.`
          : `${file.name} is too large to read through Blueprints (limit about 3 MB); nothing was sliced.`,
      );
    throw e;
  }
  const base64 = withBytes.files.find((f) => f.name === file.name)?.base64;
  if (!base64)
    return notSliced(
      it
        ? `Blueprints non ha mandato i byte di ${file.name}; non ho affettato niente.`
        : `Blueprints sent no bytes for ${file.name}; nothing was sliced.`,
    );
  const content = Buffer.from(base64, 'base64');
  const sha256 = createHash('sha256').update(content).digest('hex');
  if (`sha256:${sha256}` !== file.sha256)
    return notSliced(
      it
        ? `${file.name} da Blueprints non corrisponde al suo SHA-256; non ho affettato niente.`
        : `${file.name} from Blueprints does not match its SHA-256; nothing was sliced.`,
    );
  return { path, sha256, content, name: file.name };
}
