/** F-174-T13: the requests of the Coding page about folders and files; src/files.ts decides what they may show. */
import type { IncomingMessage } from 'node:http';
import { MAX_TEXT } from './coding-job-output.ts';
import { FILE_PAGE_PATH, type FilePages } from './file-page.ts';
import { handleFileUpload } from './file-upload.ts';
import { asked, filePlaces, filesApart, FilesRefused, type FileRoots } from './files.ts';
import { isHtml, type FileRead, type FileSave } from './files-view.ts';
import { recorded, type Recorder } from './joined-record.ts';
import { linkTargets } from './linked-files.ts';
import { cleanPage } from './page-clean.ts';
import { isRemote, type RemoteFiles } from './remote-files.ts';

/** The longest text, where JSON takes six bytes for one, and where it goes. */
const WRITE_LIMIT = 6 * MAX_TEXT + 32_768;

/**
 * `/api/files`: the places; the others take theirs in the body, since addresses of refused requests are
 * kept. `who` is asked again once the request has fully arrived: the sign-in or the terminals may have ended meanwhile.
 */
export async function handleFilesRoute(
  roots: FileRoots,
  req: IncomingMessage,
  path: string,
  who: () => { device: string } | undefined,
  readBody: (req: IncomingMessage, limit?: number) => Promise<Record<string, unknown>>,
  reply: (status: number, value: unknown) => void,
  remote?: RemoteFiles,
  saves?: Recorder<FileSave>,
  pages?: FilePages,
  /** B-655: selects a path in Finder; only for a page of the dashboard on this very Mac. */
  finder?: (path: string) => Promise<void>,
): Promise<void> {
  const input = async (limit?: number) => {
    const value = await readBody(req, limit);
    if (!who()) throw new FilesRefused('off');
    return value;
  };
  const look = async (what: 'list' | 'read') => {
    const value = await input();
    return (await (remote && isRemote(value.place)
      ? remote.look(what, value)
      : filesApart(what, roots, value))) as FileRead;
  };
  try {
    if (!who()) throw new FilesRefused('off');
    if (path === '/api/files' && req.method === 'GET')
      reply(200, { places: [...filePlaces(roots), ...(remote?.places() ?? [])] });
    else if (path === '/api/files/list' && req.method === 'POST') reply(200, await look('list'));
    else if (path === '/api/files/read' && req.method === 'POST') reply(200, await look('read'));
    else if (path === '/api/files/picture' && req.method === 'POST') {
      const value = await input();
      // On another computer a picture is a file that is no text.
      if (isRemote(value.place)) throw new FilesRefused('not-shown');
      reply(200, await filesApart('picture', roots, value));
    } else if (path === '/api/files/find' && req.method === 'POST') {
      const value = await input();
      const targets = linkTargets(value.targets);
      const from = value.from === undefined ? undefined : asked(value.from as Record<string, unknown>);
      reply(200, await filesApart('find', roots, { place: 'home', path: '', targets, from }));
    } else if (path === '/api/files/finder' && req.method === 'POST') {
      const value = await input();
      if (!finder) throw new FilesRefused('not-shown');
      const targets = linkTargets(value.targets);
      const from = value.from === undefined ? undefined : asked(value.from as Record<string, unknown>);
      const at = (await filesApart('where', roots, { place: 'home', path: '', targets, from })) as { path?: string };
      if (!who()) throw new FilesRefused('off');
      if (at.path)
        await finder(at.path).catch(() => {
          throw new FilesRefused('finder');
        });
      // The same for a path that is not there: what is in a closed folder is not told.
      reply(200, {});
    } else if (path === FILE_PAGE_PATH && req.method === 'POST' && pages) {
      const read = await look('read');
      if (!isHtml(read.name) || !('text' in read)) throw new FilesRefused('not-shown');
      const { page, asText } = await cleanPage(read.text);
      if (!who()) throw new FilesRefused('off');
      reply(200, { ticket: pages.keep(page), asText });
    } else if (path === '/api/files/write' && req.method === 'POST' && saves) {
      const value = await input(WRITE_LIMIT);
      const device = who()!.device;
      const label = roots.projects.find((p) => `project:${p.id}` === value.place)?.label.slice(0, 200) ?? 'NERV';
      const note = (ok: boolean) =>
        recorded(saves, { label, path: String(value.path), size: Buffer.byteLength(String(value.text)), device, ok })
          // The file is saved either way, and the page must hear that.
          .catch((e: Error) => console.error(`A saved file is not in the ledger: ${e.message}`));
      try {
        const saved = await filesApart('write', roots, value);
        await note(true);
        reply(200, saved);
      } catch (e) {
        if (e instanceof FilesRefused && e.code === 'silent') await note(false);
        throw e;
      }
    } else if (path === '/api/files/upload' && req.method === 'POST' && saves) {
      await handleFileUpload(roots, req, who, readBody, reply, saves);
    } else reply(404, { error: 'Unknown operation.' });
  } catch (e) {
    if (!(e instanceof FilesRefused)) throw e;
    const offer = finder && path === '/api/files/find' && e.code === 'not-shown';
    reply(e.status, { error: e.message, code: e.code, ...(offer && { finder: true }) });
  }
}
