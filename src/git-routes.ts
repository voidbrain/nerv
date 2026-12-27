/** F-174-T16: the routes of the Git window (docs/decisions/coding-git-panel.md), for the sign-ins that may open a terminal. */
import type { IncomingMessage } from 'node:http';
import type { GitUse, GitUseEnd, GitUseStarted } from './git-ledger.ts';
import {
  gitBranch,
  gitCommit,
  gitFetch,
  gitPull,
  gitPush,
  GitRefused,
  gitStatus,
  gitSwitch,
  gitWorktree,
  type GitFolder,
} from './git-panel.ts';
import type { GitAction, GitPlace, GitStatus } from './git-view.ts';

export interface GitApi {
  folders: () => GitFolder[];
  record: { start(use: GitUse): Promise<GitUseStarted>; end(use: GitUseEnd): Promise<void> };
}

const ANSWER_MS = 300_000;
type Input = Record<string, unknown>;
interface Asked {
  /** The fields beside `place`, each a text unless `reads` says otherwise. */
  fields: readonly string[];
  /** What the ledger keeps of them. */
  kept?: (input: Input) => Pick<GitUse, 'branch' | 'files'>;
  run: (folder: GitFolder, input: Input) => Promise<GitStatus | { place: string }>;
}
const text = (input: Input, name: string): string => input[name] as string;
const ACTIONS: Record<GitAction, Asked> = {
  fetch: { fields: [], run: gitFetch },
  pull: { fields: [], run: gitPull },
  push: { fields: ['head'], run: (folder, input) => gitPush(folder, text(input, 'head')) },
  commit: {
    fields: ['list', 'files', 'message'],
    kept: (input) => ({ files: (input.files as unknown[]).length }),
    run: (folder, input) =>
      gitCommit(folder, {
        list: text(input, 'list'),
        files: input.files as number[],
        message: text(input, 'message'),
      }),
  },
  switch: {
    fields: ['branch'],
    kept: (input) => ({ branch: text(input, 'branch').slice(0, 200) }),
    run: (folder, input) => gitSwitch(folder, text(input, 'branch')),
  },
  branch: {
    fields: ['name'],
    kept: (input) => ({ branch: text(input, 'name').slice(0, 200) }),
    run: (folder, input) => gitBranch(folder, text(input, 'name')),
  },
  worktree: {
    fields: ['name'],
    kept: (input) => ({ branch: text(input, 'name').slice(0, 200) }),
    run: (folder, input) => gitWorktree(folder, text(input, 'name')),
  },
};

/** Exactly these fields, each of its kind. */
function checked(input: Input, fields: readonly string[]): void {
  const right = (name: string) =>
    name === 'files'
      ? Array.isArray(input.files) && input.files.length <= 1000 && input.files.every(Number.isInteger)
      : typeof input[name] === 'string' && !text(input, name).includes('\0');
  const names = ['place', ...fields];
  if (Object.keys(input).length !== names.length || !names.every(right)) throw new GitRefused('asked');
}

/**
 * `GET /api/git`: the places; `POST /api/git/status` and one route for each action. `who` is asked again once the request
 * has fully arrived, as for the Files window.
 */
export async function handleGitRoute(
  api: GitApi,
  req: IncomingMessage,
  path: string,
  who: () => { device: string } | undefined,
  readBody: (req: IncomingMessage) => Promise<Input>,
  reply: (status: number, value: unknown) => void,
): Promise<void> {
  try {
    // A pull is a fetch and a checkout; the server's own limit for a silent answer is far shorter.
    req.setTimeout(ANSWER_MS);
    if (!who()) throw new GitRefused('off');
    if (path === '/api/git' && req.method === 'GET') {
      const places = api.folders().map(({ id, label, kind }): GitPlace => ({ id, label, kind }));
      return reply(200, { places });
    }
    const what = path.slice('/api/git/'.length);
    const action = Object.hasOwn(ACTIONS, what) ? (what as GitAction) : undefined;
    if ((!action && what !== 'status') || req.method !== 'POST') return reply(404, { error: 'Unknown operation.' });
    const input = await readBody(req);
    const device = who()?.device;
    if (!device) throw new GitRefused('off');
    const asked = action && ACTIONS[action];
    checked(input, asked?.fields ?? []);
    const folder = api.folders().find((f) => f.id === input.place);
    if (!folder) throw new GitRefused('gone');
    if (!action || !asked) return reply(200, await gitStatus(folder));
    const started = await api.record
      .start({ action, label: folder.label.slice(0, 200), device, ...asked.kept?.(input) })
      .catch(() => {
        throw new GitRefused('rules');
      });
    let end: Pick<GitUseEnd, 'commit' | 'refused'> = { refused: 'failed' };
    let done: Awaited<ReturnType<typeof asked.run>>;
    try {
      done = await asked.run(folder, input);
      end = 'head' in done && done.head ? { commit: done.head } : {};
    } catch (e) {
      if (e instanceof GitRefused) end = { refused: e.code };
      throw e;
    } finally {
      // Before the answer, and never in its place: git has done its part, whatever the ledger says.
      await api.record
        .end({ ...started, action, ...end })
        .catch((e: unknown) =>
          console.error(`The end of git.${action} was not recorded: ${e instanceof Error ? e.message : String(e)}`),
        );
    }
    reply(200, done);
  } catch (e) {
    if (!(e instanceof GitRefused)) throw e;
    reply(e.status, { error: e.message, code: e.code, ...(e.detail && { detail: e.detail }) });
  }
}
