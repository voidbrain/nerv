/**
 * F-181-T34 (with 🦺 Harness:F-145, "Approved mocks"): a feature's approved mock, from its record's `mock` field, beside
 * the latest side-by-side screenshot its done UI steps name in their evidence, read from a repository the owner
 * configured in `codingRepos`. Only images under `docs/design/` are read; they travel as data URLs, since the API
 * needs its bearer token and an `<img src>` cannot send one.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { insideWorktree } from './coding-job-view.ts';

const REPO = /^[a-z][a-z0-9-]{0,39}$/;
const RECORD = /^[BF]-\d{3}$/;
const IMAGE = /^docs\/design\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\.(png|jpe?g|webp)$/;
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

export interface MockImage {
  path: string;
  /** The picture as a data URL. */
  src: string;
}

export type FeatureMockView =
  | { state: 'none' }
  | { state: 'missing'; reason: string }
  | {
      state: 'ready';
      approved: string;
      by: string;
      source: string;
      pictures: MockImage[];
      /** The latest side-by-side screenshot of a done UI step, with the day its evidence names (null: undated). */
      shot: (MockImage & { step: string; day: string | null }) | null;
      /** The owner's acceptance step (owner-check, verified or closed): the build matches the mock. */
      accepted: { step: string } | null;
      matches: boolean;
    };

const DONE: readonly unknown[] = ['implemented', 'verified', 'closed'];

function readJson(checkout: string, file: string): Record<string, unknown> | null {
  if (!existsSync(join(checkout, file)) || !insideWorktree(checkout, file)) return null;
  try {
    const v = JSON.parse(readFileSync(join(checkout, file), 'utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function image(checkout: string, path: string): MockImage | null {
  if (!IMAGE.test(path) || !insideWorktree(checkout, path)) return null;
  const full = join(checkout, path);
  if (!statSync(full).isFile() || statSync(full).size > MAX_IMAGE_BYTES) return null;
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  return { path, src: `data:${MIME[ext]};base64,${readFileSync(full).toString('base64')}` };
}

/** The screenshot an evidence entry names beside one of the mock's pictures (Harness F-145-T02's rule), or null. */
function sideBySide(entry: string, pictures: string[], folder: string): string | null {
  const paths: string[] = entry.match(/docs\/design\/[\w./-]+\.(?:png|jpe?g|webp|gif|avif|svg)/g) ?? [];
  if (!/side-by-side/i.test(entry.replace(/docs\/design\/[\w./-]+/g, ''))) return null;
  if (!pictures.some((p) => paths.includes(p))) return null;
  return paths.find((p) => p.startsWith(folder) && !pictures.includes(p)) ?? null;
}

/**
 * B-521: the feature's final acceptance step is an owner-check with `effort.ownerKind` "procedure" that names one of
 * the mock's pictures (by file name); a closed decision owner-check never compared the build with the mock.
 */
function isFinalAcceptance(task: Record<string, unknown>, pictures: readonly MockImage[]): boolean {
  const effort = task.effort as { ownerKind?: unknown } | undefined;
  if (effort?.ownerKind !== 'procedure') return false;
  const text = [task.title, task.goal, ...(Array.isArray(task.acceptance) ? task.acceptance : [])]
    .filter((v): v is string => typeof v === 'string')
    .join('\n');
  return pictures.some((p) => text.includes(p.path.slice(p.path.lastIndexOf('/') + 1)));
}

export function readFeatureMock(
  repos: readonly { id: string; localPath: string }[],
  repo: unknown,
  record: unknown,
): FeatureMockView {
  if (typeof repo !== 'string' || !REPO.test(repo)) throw new Error('repo must be a short lowercase name.');
  if (typeof record !== 'string' || !RECORD.test(record))
    throw new Error('record must be a record ID, B- or F- with three digits.');
  const checkout = repos.find((r) => r.id === repo)?.localPath;
  if (!checkout) return { state: 'missing', reason: `${repo} is not a configured repository on this Mac` };
  const mock = readJson(checkout, `docs/work/records/${record}.json`)?.mock as Record<string, unknown> | undefined;
  if (!mock || typeof mock !== 'object') return { state: 'none' };
  const paths = Array.isArray(mock.picture) ? (mock.picture as unknown[]) : [mock.picture];
  const pictures = paths.map((p) => (typeof p === 'string' ? image(checkout, p) : null));
  const { approved, by, source } = mock;
  if (
    !pictures.length ||
    pictures.some((p) => !p) ||
    typeof approved !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(approved) ||
    typeof by !== 'string' ||
    typeof source !== 'string'
  )
    return { state: 'missing', reason: `${record}'s mock is not a valid picture under docs/design/` };
  const shown = pictures as MockImage[];
  const folder = shown[0]!.path.slice(0, shown[0]!.path.lastIndexOf('/') + 1);
  const tasksDir = join(checkout, 'docs/work/tasks');
  const files = existsSync(tasksDir)
    ? readdirSync(tasksDir).filter((f) => new RegExp(`^${record}-T\\d{2}\\.json$`).test(f))
    : [];
  let shot: (MockImage & { step: string; day: string | null }) | null = null;
  let accepted: { step: string } | null = null;
  for (const f of files.sort()) {
    const t = readJson(checkout, `docs/work/tasks/${f}`);
    if (!t || !DONE.includes(t.status)) continue;
    const step = f.slice(0, -5);
    if (t.category === 'owner-check' && t.status !== 'implemented' && isFinalAcceptance(t, shown)) accepted = { step };
    const entries = [
      ...(Array.isArray(t.acceptance) ? t.acceptance : []),
      ...(Array.isArray(t.prs) ? t.prs.map((p: { note?: unknown }) => p?.note) : []),
      t.review,
    ].filter((v): v is string => typeof v === 'string');
    for (const entry of entries) {
      const path = sideBySide(
        entry,
        shown.map((p) => p.path),
        folder,
      );
      const img = path ? image(checkout, path) : null;
      if (!img) continue;
      const day = /\b(\d{4}-\d{2}-\d{2})\b/.exec(entry)?.[1] ?? null;
      if (!shot || (day ?? '') >= (shot.day ?? '')) shot = { ...img, step, day };
    }
  }
  return {
    state: 'ready',
    approved,
    by,
    source,
    pictures: shown,
    shot,
    accepted,
    matches: shot !== null && accepted !== null,
  };
}
