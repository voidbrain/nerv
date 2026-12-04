// A fake coordinator checkout for the F-150 tests: a git repository with .solution.json, an order file and the
// contract-faithful fake reorder job (reorder-job.mjs), plus a bare remote a PR branch can be pushed to. The home
// helper writes the config.json key the service reads (`solution.checkout`). Neutral invented data.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLiveIndexOrderAnswer, type SolutionOrderView } from '../../src/solution-order.ts';

export const ORDER_TEXT = `# Solution order

The owner's order of work, top = next.

<!-- order:start -->
1. alpha:F-001 — first note
2. beta:F-002
3. alpha:F-003 — third note
<!-- order:end -->
`;

/** F-164-T26: the solution area order the fake coordinator starts with. */
export const AREAS_TEXT =
  '{\n  "items": [\n    { "ref": "alpha:core", "note": "first" },\n    { "ref": "beta:core" },\n    { "ref": "alpha:docs" }\n  ]\n}\n';

const git = (args: string[], cwd?: string) => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' });

/** A fresh fake coordinator checkout with a bare `origin` remote; the caller removes `root` when done. */
export function makeFakeCoordinator() {
  const root = mkdtempSync(join(tmpdir(), 'nerv-solution-order-'));
  const checkout = join(root, 'coordinator');
  const remote = join(root, 'remote.git');
  git(['init', '-b', 'main', checkout]);
  git(['config', 'user.email', 'test@example.invalid'], checkout);
  git(['config', 'user.name', 'Test'], checkout);
  writeFileSync(
    join(checkout, '.solution.json'),
    JSON.stringify({ id: 'solution', order: 'docs/solution-order.md', repositories: [{ id: 'alpha' }, { id: 'beta' }] }),
  );
  mkdirSync(join(checkout, 'docs'));
  writeFileSync(join(checkout, 'docs/solution-order.md'), ORDER_TEXT);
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
    orderFile: join(checkout, 'docs/solution-order.md'),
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
  text = ORDER_TEXT.replace('1. alpha:F-001 — first note\n2. beta:F-002', '1. beta:F-002\n2. alpha:F-001 — first note'),
): string {
  const other = mkdtempSync(join(fake.root, 'other-'));
  git(['clone', '-q', fake.remote, other]);
  git(['config', 'user.email', 'test@example.invalid'], other);
  git(['config', 'user.name', 'Test'], other);
  writeFileSync(join(other, 'docs/solution-order.md'), text);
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
  for (const f of ['.solution.json', 'docs/solution-order.md'])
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
