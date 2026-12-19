// F-241-T02: post a review verdict on a PR as one marked comment.
// Usage: node tools/post-review.mjs <PR> --verdict APPROVE|CHANGES --head <commit> --kind quick|design|security \
//          [--findings TEXT | --findings-file PATH]   Needs an authenticated gh. --dry-run prints the comment only.
// Reviewer agents (the coordinator's and NERV's own) post through this, so the comment has one shape NERV can read.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const MARKER = '<!-- nerv-review-verdict -->';
export const VERDICTS = ['APPROVE', 'CHANGES'];
export const KINDS = ['quick', 'design', 'security'];

/**
 * The comment text; throws on a missing or unknown verdict, kind or head commit.
 * @param {{ verdict?: string, head?: string, kind?: string, findings?: string }} review
 */
export function buildComment({ verdict, head, kind, findings }) {
  if (!VERDICTS.includes(verdict)) throw new Error(`verdict must be one of ${VERDICTS.join(', ')}`);
  if (!KINDS.includes(kind)) throw new Error(`kind must be one of ${KINDS.join(', ')}`);
  if (typeof head !== 'string' || !/^[0-9a-f]{7,40}$/i.test(head)) throw new Error('head must be a commit hash');
  const text = String(findings ?? '').trim();
  return [
    MARKER,
    `**Review verdict: ${verdict}**`,
    '',
    `- Reviewed head: \`${head.toLowerCase()}\``,
    `- Reviewer: ${kind}`,
    '',
    '**Findings**',
    '',
    text || 'None.',
    '',
  ].join('\n');
}

/** Reads a comment back: null when it carries no marker or is malformed. */
export function parseComment(body) {
  if (typeof body !== 'string' || !body.startsWith(MARKER)) return null;
  const verdict = /^\*\*Review verdict: (APPROVE|CHANGES)\*\*$/m.exec(body)?.[1];
  const head = /^- Reviewed head: `([0-9a-f]{7,40})`$/m.exec(body)?.[1];
  const kind = /^- Reviewer: (quick|design|security)$/m.exec(body)?.[1];
  const findings = /\*\*Findings\*\*\n\n([\s\S]*)$/.exec(body)?.[1].trim();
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

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`post-review: ${e.message}`);
    process.exit(1);
  }
}
