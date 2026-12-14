// A fake coordinator checkout for the F-150 tests: a git repository with .solution.json, an order file and the
// contract-faithful fake reorder job (reorder-job.mjs), plus a bare remote a PR branch can be pushed to. The home
// helper writes the config.json key the service reads (`solution.checkout`). Neutral invented data.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLiveIndexOrderAnswer, type SolutionOrderView } from '../../src/solution-order.ts';

/** F-164-T16: the order as the coordinator keeps it, `{ items: [{ ref, note }] }` (project-harness:F-124 schema). */
export function orderJson(items: readonly { ref: string; note?: string }[]): string {
  return JSON.stringify({ items: items.map(({ ref, note }) => (note ? { ref, note } : { ref })) }, null, 2) + '\n';
}

export const ORDER_TEXT = orderJson([
  { ref: 'alpha:F-001', note: 'first note' },
  { ref: 'beta:F-002' },
  { ref: 'alpha:F-003', note: 'third note' },
]);

/** F-164-T26: the solution area order the fake coordinator starts with. */
export const AREAS_TEXT =
  '{\n  "items": [\n    { "ref": "alpha:core", "note": "first" },\n    { "ref": "beta:core" },\n    { "ref": "alpha:docs" }\n  ]\n}\n';

const git = (args: string[], cwd?: string) => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' });

/**
 * A fresh fake coordinator checkout with a bare `origin` remote; the caller removes `root` when done. F-164-T16:
 * `named: false` leaves `order` out of the manifest, so the default file applies.
 */
export function makeFakeCoordinator({ named = true }: { named?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-solution-order-'));
  const checkout = join(root, 'coordinator');
  const remote = join(root, 'remote.git');
  git(['init', '-b', 'main', checkout]);
  git(['config', 'user.email', 'test@example.invalid'], checkout);
  git(['config', 'user.name', 'Test'], checkout);
  writeFileSync(
    join(checkout, '.solution.json'),
    JSON.stringify({
      id: 'solution',
      ...(named ? { order: 'docs/solution-order.json' } : {}),
      repositories: [{ id: 'alpha' }, { id: 'beta' }],
    }),
  );
  mkdirSync(join(checkout, 'docs'));
  writeFileSync(join(checkout, 'docs/solution-order.json'), ORDER_TEXT);
  writeFileSync(join(checkout, 'docs/solution-areas.json'), AREAS_TEXT);
  mkdirSync(join(checkout, 'tools'));
  cpSync(fileURLToPath(new URL('./reorder-job.mjs', import.meta.url)), join(checkout, 'tools/reorder.mjs'));
  git(['add', '.'], checkout);
  git(['commit', '-m', 'init'], checkout);
  git(['init', '--bare', '-b', 'main', remote]);
  git(['remote', 'add', 'origin', remote], checkout);
  git(['push', '-u', 'origin', 'main'], checkout);
  return {
    root,
    checkout,
    remote,
    orderFile: join(checkout, 'docs/solution-order.json'),
    areasFile: join(checkout, 'docs/solution-areas.json'),
  };
}

/** A NERV home whose config.json names the coordinator checkout. */
export function writeSolutionHome(root: string, checkout: string): string {
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ solution: { checkout } }));
  return home;
}

export function remoteHasBranch(remote: string, branch: string): boolean {
  return git(['ls-remote', '--heads', remote, branch]).trim() !== '';
}

/** F-164-T15: another clone merges an order change on origin, so the checkout's copy is behind; returns the text. */
export function advanceRemoteOrder(
  fake: { root: string; remote: string },
  text = orderJson([
    { ref: 'beta:F-002' },
    { ref: 'alpha:F-001', note: 'first note' },
    { ref: 'alpha:F-003', note: 'third note' },
  ]),
): string {
  const other = mkdtempSync(join(fake.root, 'other-'));
  git(['clone', '-q', fake.remote, other]);
  git(['config', 'user.email', 'test@example.invalid'], other);
  git(['config', 'user.name', 'Test'], other);
  writeFileSync(join(other, 'docs/solution-order.json'), text);
  git(['commit', '-qam', 'order changed elsewhere'], other);
  git(['push', '-q', 'origin', 'main'], other);
  return text;
}

/**
 * F-164-T15: the order as the live index serves it for this fake checkout. The real index computes base with the
 * reorder job's own function (coordinator:F-032-T05); here the fake job's `show` stands in for it.
 */
export function fakeLiveIndexOrder(checkout: string): SolutionOrderView {
  // Like the real index, it reads the order as origin has it, not the checkout's working copy.
  git(['fetch', '-q', 'origin'], checkout);
  const dir = mkdtempSync(join(tmpdir(), 'nerv-fake-index-'));
  mkdirSync(join(dir, 'docs'));
  for (const f of ['.solution.json', 'docs/solution-order.json'])
    writeFileSync(join(dir, f), git(['show', `origin/main:${f}`], checkout));
  const shown = JSON.parse(
    execFileSync(process.execPath, [join(checkout, 'tools/reorder.mjs'), 'show', '--checkout', dir], {
      encoding: 'utf8',
    }),
  ) as { refs: { ref: string; note: string }[]; base: string };
  rmSync(dir, { recursive: true, force: true });
  return {
    state: 'ready',
    ...readLiveIndexOrderAnswer({
      items: shown.refs.map((r, i) => ({ rank: i + 1, ...r, known: true })),
      base: shown.base,
      problem: null,
    }),
  };
}

/**
 * F-164-T27: a fake solution for the area-edit job: the coordinator (manifest with the project's path, the area order,
 * the fake tools/area-edit.mjs) and one project, `alpha`, with its area list and two tagged steps; each repository has
 * a bare `origin`. The caller removes `root` when done. F-185-T03: with `beta`, a second project with a step on a
 * runner outside the runner list, a closed step and an owner step.
 */
export function makeFakeSolution({ beta = false }: { beta?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-area-edit-'));
  const repo = (name: string, files: Record<string, string>) => {
    const dir = join(root, name);
    const remote = join(root, `${name}.git`);
    git(['init', '-q', '-b', 'main', dir]);
    git(['config', 'user.email', 'test@example.invalid'], dir);
    git(['config', 'user.name', 'Test'], dir);
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    git(['add', '.'], dir);
    git(['commit', '-qm', 'init'], dir);
    git(['init', '-q', '--bare', '-b', 'main', remote]);
    git(['remote', 'add', 'origin', remote], dir);
    git(['push', '-q', '-u', 'origin', 'main'], dir);
    return { dir, remote };
  };
  const json = (v: unknown) => JSON.stringify(v, null, 2) + '\n';
  const coordinator = repo('coordinator', {
    '.solution.json': json({
      id: 'solution',
      repositories: [{ id: 'alpha', path: '../alpha' }, ...(beta ? [{ id: 'beta', path: '../beta' }] : [])],
    }),
    'docs/solution-areas.json': json({ items: [{ ref: 'alpha:core' }, { ref: 'alpha:docs' }] }),
    'tools/area-edit.mjs': readFileSync(fileURLToPath(new URL('./area-edit-job.mjs', import.meta.url)), 'utf8'),
  });
  const alpha = repo('alpha', {
    'docs/areas.json': json({ areas: [{ id: 'core', title: 'Core' }, { id: 'docs', title: 'Docs' }] }),
    'docs/work/tasks/F-001-T01.json': json({ id: 'F-001-T01', status: 'planned', areas: ['core'] }),
    'docs/work/tasks/F-001-T02.json': json({ id: 'F-001-T02', status: 'planned', areas: ['docs'] }),
  });
  const second = beta
    ? repo('beta', {
        'docs/work/tasks/F-002-T01.json': json({ id: 'F-002-T01', status: 'planned', runner: 'agent' }),
        'docs/work/tasks/F-002-T02.json': json({ id: 'F-002-T02', status: 'closed' }),
        'docs/work/tasks/F-002-T03.json': json({ id: 'F-002-T03', status: 'planned', runner: 'owner' }),
      })
    : undefined;
  return { root, coordinator, alpha, beta: second };
}
