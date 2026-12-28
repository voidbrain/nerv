import { MAX_UPLOAD_BYTES, type FileInPlace, type FileUploaded } from '../../src/files-view.ts';
import type { Language } from './language.ts';
import { notReached, RequestError, type Session } from './session.ts';

type Words = ReturnType<Language['t']>;

export interface UploadTarget {
  place: string;
  path: string;
  pathInTree: string;
  name: string;
}

/** Whether a drag carries files from outside the page, not a tree row dragged to a terminal (F-174-T85). */
export function isExternalFileDrag(dt: DataTransfer | null, internalType: string): boolean {
  if (!dt) return false;
  const types = Array.from(dt.types);
  return types.includes('Files') && !types.includes(internalType);
}

/** Files dropped on a folder, separated from any dropped folders (which are refused). */
export function droppedUploadFiles(dt: DataTransfer | null): { files: File[]; folders: boolean } {
  if (!dt) return { files: [], folders: false };
  const items = [...(dt.items ?? [])].filter((i) => i.kind === 'file');
  if (items.length) {
    const files: File[] = [];
    let folders = false;
    for (const item of items) {
      if (item.webkitGetAsEntry()?.isDirectory) folders = true;
      else {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    return { files, folders };
  }
  return { files: Array.from(dt.files ?? []), folders: false };
}

/** Encodes bytes to base64 in 32 KB chunks so large files never overflow the argument stack. */
export function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** A name without what turns the reading direction, which would turn the words around it too. */
const plain = (name: string): string => name.replace(/\p{Bidi_Control}/gu, '');

/** Why one file was not uploaded, in the owner's words. */
function uploadProblem(e: unknown, t: Words, name: string): string {
  const fill = (text: string) => text.replace('{name}', () => name);
  if (!(e instanceof RequestError)) return fill(t.fuNotUploaded);
  if (notReached(e.status)) return t.feMaybe;
  const byCode: Record<string, string> = {
    'not-shown': t.fuNotShown,
    'read-only': t.fuReadOnly,
    'packages': t.fuPackages,
    'protected': t.fuProtected,
    'too-big': t.fuTooBig,
    'bad-name': t.fuBadName,
    'is-folder': t.fuIsFolder,
    'changed': t.fuChanged,
    'saving': t.feSaving,
    'unsaved': t.feUnsaved,
    'silent': t.feMaybe,
    'gone': t.fwGone,
    'unread': t.fwUnread,
  };
  return fill(byCode[e.code ?? ''] ?? (e.status === 0 ? t.tmOffline : t.fuNotUploaded));
}

/** The question before a file takes another one's place: also that it can be run, or that tools run it. */
function replaceQuestion(t: Words, name: string, { runs, tools }: FileInPlace): string {
  return `${(runs ? t.fuReplaceRuns : t.fuReplace).replace('{name}', () => name)}${tools ? ` ${t.feTools}` : ''}`;
}

async function sendOne(
  session: Session,
  target: UploadTarget,
  name: string,
  data: string,
  hooks: { t: () => Words; gone: () => boolean; askReplace: (question: string) => Promise<boolean> },
): Promise<'uploaded' | 'tools' | 'kept' | string> {
  const post = (version?: string) =>
    session.request(
      'files/upload',
      {
        method: 'POST',
        body: JSON.stringify({
          place: target.place,
          path: target.path,
          name,
          data,
          ...(version !== undefined && { version }),
        }),
      },
      true,
    );
  const done = (value: unknown) => ((value as FileUploaded).tools ? 'tools' : 'uploaded');
  try {
    return done(await post());
  } catch (e) {
    if (e instanceof RequestError && e.code === 'exists' && e.version) {
      const yes = await hooks.askReplace(replaceQuestion(hooks.t(), name, e.inPlace));
      if (!yes || hooks.gone()) return 'kept';
      try {
        return done(await post(e.version));
      } catch (second) {
        return uploadProblem(second, hooks.t(), name);
      }
    }
    return uploadProblem(e, hooks.t(), plain(name));
  }
}

/** Uploads files into a folder one after another, reporting progress and asking before replacing existing names. */
export async function runFileUploads(
  session: Session,
  target: UploadTarget,
  files: File[],
  hadFolders: boolean,
  hooks: {
    t: () => Words;
    gone: () => boolean;
    note: (text: string) => void;
    askReplace: (question: string) => Promise<boolean>;
    refresh: () => Promise<void>;
  },
): Promise<void> {
  const notes: string[] = [];
  if (hadFolders) notes.push(hooks.t().fuFolderRefused);
  let uploaded = 0;
  let lastName = '';
  let tools = false;
  for (let i = 0; i < files.length; i++) {
    if (hooks.gone()) return;
    const file = files[i]!;
    const words = hooks.t();
    const name = plain(file.name);
    hooks.note(
      files.length === 1
        ? words.fuUploadingOne.replace('{name}', () => name)
        : words.fuUploadingMany
            .replace('{name}', () => name)
            .replace('{n}', String(i + 1))
            .replace('{total}', String(files.length)),
    );
    if (file.size > MAX_UPLOAD_BYTES) {
      notes.push(words.fuTooBig.replace('{name}', () => name));
      continue;
    }
    let data: string;
    try {
      data = toBase64(await file.arrayBuffer());
    } catch {
      notes.push(words.fuNotUploaded.replace('{name}', () => name));
      continue;
    }
    if (hooks.gone()) return;
    const outcome = await sendOne(session, target, file.name, data, hooks);
    if (hooks.gone()) return;
    if (outcome === 'uploaded' || outcome === 'tools') {
      tools ||= outcome === 'tools';
      uploaded++;
      lastName = name;
    } else if (outcome === 'kept') {
      notes.push(hooks.t().fuKept.replace('{name}', () => name));
    } else {
      notes.push(outcome);
    }
  }
  if (uploaded > 0) {
    await hooks.refresh();
    if (hooks.gone()) return;
    const words = hooks.t();
    notes.unshift(
      uploaded === 1
        ? words.fuDoneOne.replace('{name}', () => lastName).replace('{folder}', () => target.name)
        : words.fuDoneMany.replace('{n}', String(uploaded)).replace('{folder}', () => target.name),
    );
    if (tools) notes.splice(1, 0, words.feTools);
  }
  hooks.note(notes.join(' '));
}
