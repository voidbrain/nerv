// F-241-T02: post a review verdict on a PR as one marked comment.
// Usage: node tools/post-review.mjs <PR> --verdict APPROVE|CHANGES --head <commit> --kind quick|design|security \
//          [--findings TEXT | --findings-file PATH]   Needs an authenticated gh. --dry-run prints the comment only.
// Reviewer agents (the coordinator's and NERV's own) post through this, so the comment has one shape NERV can read.
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const MARKER = '<!-- nerv-review-verdict -->';
export const VERDICTS = ['APPROVE', 'CHANGES'];
export const KINDS = ['quick', 'design', 'security'];

/**
 * The comment text, in the shape the lander reads (src/queue-land.ts): the first line `Review verdict: X`, then
 * `head <40-hex>` and `Reviewer: <kind>` on lines of their own, then the marker and the findings. Throws on a missing
 * or unknown verdict or kind, or a head that is not a full 40-hex commit.
 * @param {{ verdict?: string, head?: string, kind?: string, findings?: string }} review
 */
export function buildComment({ verdict, head, kind, findings }) {
  if (!VERDICTS.includes(verdict)) throw new Error(`verdict must be one of ${VERDICTS.join(', ')}`);
  if (!KINDS.includes(kind)) throw new Error(`kind must be one of ${KINDS.join(', ')}`);
  if (typeof head !== 'string' || !/^[0-9a-f]{40}$/i.test(head)) throw new Error('head must be a full 40-hex commit');
  const text = String(findings ?? '').trim();
  return [
    `Review verdict: ${verdict}`,
    `head ${head.toLowerCase()}`,
    `Reviewer: ${kind}`,
    '',
    MARKER,
    'Findings',
    '',
    text || 'None.',
    '',
  ].join('\n');
}

/** Reads a comment back: null when its first line is no verdict or a field is missing or malformed. */
export function parseComment(body) {
  if (typeof body !== 'string') return null;
  const verdict = /^Review verdict: (APPROVE|CHANGES)$/.exec(body.split('\n', 1)[0])?.[1];
  const head = /^head ([0-9a-f]{40})$/m.exec(body)?.[1];
  const kind = /^Reviewer: (quick|design|security)$/m.exec(body)?.[1];
  const findings = body.includes(MARKER) ? /^Findings\n\n([\s\S]*)$/m.exec(body)?.[1].trim() : undefined;
  return verdict && head && kind && findings !== undefined ? { verdict, head, kind, findings } : null;
}

function main(argv) {
  const pr = argv[0];
  const opt = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (!pr || !/^\d+$/.test(pr)) throw new Error('first argument must be the PR number');
  const file = opt('findings-file');
  const body = buildComment({
    verdict: opt('verdict'),
    head: opt('head'),
    kind: opt('kind'),
    findings: file ? readFileSync(file, 'utf8') : opt('findings'),
  });
  if (argv.includes('--dry-run')) return console.log(body);
  execFileSync('gh', ['pr', 'comment', pr, '--body', body], { stdio: ['ignore', 'inherit', 'inherit'] });
}

const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`post-review: ${e.message}`);
    process.exit(1);
  }
}
