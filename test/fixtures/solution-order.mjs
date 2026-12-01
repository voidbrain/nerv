// @ts-check
// A fake coordinator checkout for the F-150 tests: a git repository with .solution.json, an order file and the
// contract-faithful fake reorder job (reorder-job.mjs), plus a bare remote a PR branch can be pushed to. The home
// helper writes the config.json key the service reads (`solution.checkout`). Neutral invented data.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ORDER_TEXT = `# Solution order

The owner's order of work, top = next.

<!-- order:start -->
1. alpha:F-001 — first note
2. beta:F-002
3. alpha:F-003 — third note
<!-- order:end -->
`;

/**
 * @param {string[]} args
 * @param {string} [cwd]
 */
const git = (args, cwd) => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' });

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
  mkdirSync(join(checkout, 'tools'));
  cpSync(fileURLToPath(new URL('./reorder-job.mjs', import.meta.url)), join(checkout, 'tools/reorder.mjs'));
  git(['add', '.'], checkout);
  git(['commit', '-m', 'init'], checkout);
  git(['init', '--bare', '-b', 'main', remote]);
  git(['remote', 'add', 'origin', remote], checkout);
  git(['push', '-u', 'origin', 'main'], checkout);
  return { root, checkout, remote, orderFile: join(checkout, 'docs/solution-order.md') };
}

/**
 * A NERV home whose config.json names the coordinator checkout.
 * @param {string} root
 * @param {string} checkout
 */
export function writeSolutionHome(root, checkout) {
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ solution: { checkout } }));
  return home;
}

/**
 * @param {string} remote
 * @param {string} branch
 */
export function remoteHasBranch(remote, branch) {
  return git(['ls-remote', '--heads', remote, branch]).trim() !== '';
}
