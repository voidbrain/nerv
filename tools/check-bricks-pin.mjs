// F-178-T18, B-571 (the pinned file still exists): NERV may pin @voidbrain/bricks to a Bricks next build (the next-<shortsha> GitHub prerelease of
// bricks:F-087-T01, never on npm) for at most 3 days; the owner-approved npm release is the reconcile step that switches
// the pin back to ^x.y.z. The pin date is the author date of the commit that last switched package.json to that
// tarball, so a rebase or amend keeps it. An undated next-build pin fails in CI and once HEAD holds it.
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_NEXT_DAYS = 3;
const NEXT_URL = /^https:\/\/github\.com\/voidbrain\/bricks\/releases\/download\/next-([0-9a-f]{7,40})\/[^/]+\.tgz$/;
const RELEASE = /^[~^]?\d+\.\d+\.\d+$/;

export function parseBricksPin(spec) {
  if (typeof spec !== 'string') return { kind: 'other' };
  if (RELEASE.test(spec)) return { kind: 'release' };
  const next = NEXT_URL.exec(spec);
  return next ? { kind: 'next', sha: next[1] } : { kind: 'other' };
}

export function nextBuildPinnedAt(cwd, spec) {
  const run = (args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const commits = run(['log', '--format=%H %aI', `-S${spec}`, '--', 'package.json']).trim().split('\n');
    for (const line of commits) {
      const [hash, date] = line.split(' ');
      if (hash && run(['show', `${hash}:package.json`]).includes(spec)) return Date.parse(date);
    }
  } catch {
    // not a Git checkout: no pin date
  }
  return undefined;
}

export function headHoldsPin(cwd, spec) {
  try {
    return execFileSync('git', ['show', 'HEAD:package.json'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).includes(spec);
  } catch {
    return false;
  }
}

export function checkBricksPin({ spec, pinnedAt, now, headHasPin = false, ci = false, maxDays = MAX_NEXT_DAYS }) {
  const pin = parseBricksPin(spec);
  if (pin.kind === 'release') return { ok: true, message: `@voidbrain/bricks ${spec}: a release.` };
  if (pin.kind === 'other') {
    return {
      ok: false,
      message: `@voidbrain/bricks ${spec}: neither a release range nor a next-<sha> tarball of a Bricks next build.`,
    };
  }
  if (pinnedAt === undefined && (headHasPin || ci)) {
    return {
      ok: false,
      message: `@voidbrain/bricks next-${pin.sha}: no commit dates this pin (${headHasPin ? 'HEAD holds it' : 'in CI'}); check the Git history.`,
    };
  }
  if (pinnedAt === undefined) return { ok: true, message: `@voidbrain/bricks next-${pin.sha}: pinned, not committed yet.` };
  const days = (now - pinnedAt) / (24 * 60 * 60 * 1000);
  if (days <= maxDays) {
    return { ok: true, message: `@voidbrain/bricks next-${pin.sha}: pinned ${days.toFixed(1)} day(s) ago (limit ${maxDays}).` };
  }
  return {
    ok: false,
    message:
      `@voidbrain/bricks next-${pin.sha}: on a next build for ${days.toFixed(1)} days (limit ${maxDays}). ` +
      'Reconcile: adopt the Bricks npm release that contains this commit (^x.y.z), or ask the owner to approve one.',
  };
}

/** B-571: false when GitHub says the pinned file is gone, true when it is there, undefined when that cannot be told. */
export async function pinnedFileExists(spec) {
  try {
    const { ok, status } = await fetch(spec, { method: 'HEAD', signal: AbortSignal.timeout(10_000) });
    return ok || (status === 404 || status === 410 ? false : undefined);
  } catch {
    return undefined; // offline or too slow
  }
}

const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) {
  const cwd = process.cwd();
  const spec = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).dependencies?.['@voidbrain/bricks'];
  const next = parseBricksPin(spec).kind === 'next';
  const result = checkBricksPin({
    spec,
    pinnedAt: next ? nextBuildPinnedAt(cwd, spec) : undefined,
    headHasPin: next && headHoldsPin(cwd, spec),
    ci: Boolean(process.env.CI),
    now: Date.now(),
  });
  console.log(result.message);
  if (!result.ok) process.exitCode = 1;
  const exists = next ? await pinnedFileExists(spec) : true;
  if (exists === undefined) console.log('The check could not ask GitHub whether the pinned Bricks build still exists.');
  if (exists === false) {
    console.log(
      `${spec} (@voidbrain/bricks next-${parseBricksPin(spec).sha}) no longer exists: npm ci fails without a cached copy. Pin a build that exists, or have it published again.`,
    );
    process.exitCode = 1;
  }
}
