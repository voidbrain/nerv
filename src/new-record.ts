/**
 * F-169-T07: an idea typed in the Workshop search box, which found nothing, becomes a draft record in the project the
 * owner picks: the record and its first step in the harness format (project-harness tools/new.mjs, F-119), written
 * by the gated job in solution-order-job.ts as one PR behind the Orange card. Plain TypeScript, no framework.
 */

export interface NewRecordRequest {
  repo: string;
  title: string;
  /** F-166-T17: an accepted Gap review proposal: its key (src/gap-decisions.ts) and evidence, for the record. */
  gap?: { key: string; evidence: string };
  /**
   * F-166-T18: the decisions on review findings sent from one Summary panel (multi-record form): each accepted finding
   * becomes a record with its first step, all in one PR; the declined ones, already kept in NERV, are listed in it.
   * The title is then "review findings".
   */
  findings?: { accepted: AcceptedFinding[]; declined: DeclinedFinding[] };
}

export interface AcceptedFinding {
  key: string;
  review: string;
  text: string;
  evidence: string | null;
}

export interface DeclinedFinding {
  key: string;
  review: string;
  text: string;
  reason: string;
}

import { GAP_KEY } from './gap-decisions.ts';
import { FINDING_KEY } from './finding-decisions.ts';

const REPO = /^[a-z][a-z0-9-]{0,39}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

/** A request checked: a project ID and a one-line title of 3 to 120 characters, spaces collapsed, no table pipe. */
export function parseNewRecordRequest(value: unknown): NewRecordRequest {
  const v = value as Record<string, unknown> | null;
  const keys = v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v) : null;
  const allowed = keys?.includes('findings') ? ['repo', 'findings'] : ['repo', 'title', 'gap'];
  if (!v || !keys || keys.some((k) => !allowed.includes(k)))
    throw new Error(
      'A new record takes repo, title and, from the Gap review, gap; or, from review findings, findings.',
    );
  if (typeof v.repo !== 'string' || !REPO.test(v.repo)) throw new Error('repo is a project ID.');
  if (keys.includes('findings')) return { repo: v.repo, title: 'review findings', findings: parseFindings(v.findings) };
  if (typeof v.title !== 'string' || CONTROL.test(v.title)) throw new Error('title is one line of text.');
  const title = v.title.trim().replace(/\s+/g, ' ');
  if (title.length < 3 || title.length > 120) throw new Error('title is 3 to 120 characters.');
  if (title.includes('|')) throw new Error('title cannot contain |.');
  if (v.gap === undefined) return { repo: v.repo, title };
  const g = v.gap as Record<string, unknown> | null;
  if (
    !g ||
    typeof g !== 'object' ||
    Array.isArray(g) ||
    Object.keys(g).some((k) => k !== 'key' && k !== 'evidence') ||
    typeof g.key !== 'string' ||
    !GAP_KEY.test(g.key) ||
    typeof g.evidence !== 'string' ||
    !g.evidence.trim() ||
    g.evidence.length > 2000
  )
    throw new Error('gap is a Gap review proposal: its key and evidence.');
  return { repo: v.repo, title, gap: { key: g.key, evidence: g.evidence.trim().replace(/\s+/g, ' ') } };
}

const ACCEPTED_MAX = 10;
const DECLINED_MAX = 20;
const FINDING_TEXT_MAX = 2000;
const REASON_MAX = 500;

/** F-166-T18: one panel's decisions: 1 to 10 accepted findings and up to 20 declined ones (the action body holds 40 kB), each named by its key. */
function parseFindings(value: unknown): { accepted: AcceptedFinding[]; declined: DeclinedFinding[] } {
  const v = value as Record<string, unknown> | null;
  const bad = (why: string) => new Error(`findings ${why}.`);
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => k !== 'accepted' && k !== 'declined')
  )
    throw bad('takes accepted and declined');
  if (!Array.isArray(v.accepted) || !v.accepted.length || v.accepted.length > ACCEPTED_MAX)
    throw bad(`accepts 1 to ${ACCEPTED_MAX} findings`);
  const declined = v.declined ?? [];
  if (!Array.isArray(declined) || declined.length > DECLINED_MAX) throw bad(`declines at most ${DECLINED_MAX}`);
  const item = (f: unknown, last: 'evidence' | 'reason') => {
    const x = f as Record<string, unknown> | null;
    if (!x || typeof x !== 'object' || Object.keys(x).some((k) => !['key', 'review', 'text', last].includes(k)))
      throw bad(`items take key, review, text and ${last}`);
    if (typeof x.key !== 'string' || !FINDING_KEY.test(x.key)) throw bad('items name a finding by its key');
    if (typeof x.review !== 'string' || !REPO.test(x.review)) throw bad('items name their review');
    const text = typeof x.text === 'string' ? x.text.trim().replace(/\s+/g, ' ') : '';
    if (!text || text.length > FINDING_TEXT_MAX) throw bad('items carry the finding text');
    return { key: x.key, review: x.review, text, x };
  };
  return {
    accepted: v.accepted.map((f) => {
      const { x, ...rest } = item(f, 'evidence');
      const evidence = x.evidence ?? null;
      if (evidence !== null && (typeof evidence !== 'string' || !evidence.trim() || evidence.length > 300))
        throw bad('evidence is a path, a URL or null');
      return { ...rest, evidence: evidence === null ? null : evidence.trim() };
    }),
    declined: declined.map((f) => {
      const { x, ...rest } = item(f, 'reason');
      const reason = x.reason === undefined ? '' : typeof x.reason === 'string' ? x.reason.trim() : null;
      if (reason === null || reason.length > REASON_MAX) throw bad(`reasons have at most ${REASON_MAX} characters`);
      return { ...rest, reason };
    }),
  };
}

/** F-166-T18: a record title from a finding's text: one line, no table pipe, at most 120 characters. */
export function findingTitle(text: string): string {
  const line = text.replaceAll('|', '/').replace(/\s+/g, ' ').trim();
  return line.length <= 120 ? line : `${line.slice(0, 119).trimEnd()}…`;
}

/**
 * The next F number no record or step file and no ledger or archive heading has used, so an ID is never reused.
 * `files` are the names in the record and task folders; `texts` the ledger and archive pages.
 */
export function nextRecordId(files: readonly string[], texts: readonly string[]): string {
  let max = 0;
  const see = (id: string | undefined) => {
    if (id?.startsWith('F-')) max = Math.max(max, Number(id.slice(2, 5)));
  };
  for (const f of files) see(/^F-\d{3}/.exec(f)?.[0]);
  for (const t of texts) for (const m of t.matchAll(/^#{2,4} (F-\d{3})\b/gm)) see(m[1]);
  return `F-${String(max + 1).padStart(3, '0')}`;
}

/**
 * The record and its first step, as the harness generator writes them (P3, no human action, 1 h). F-166-T17: from an
 * accepted Gap review proposal, the Issue cites its evidence. F-166-T18: from an accepted review finding, the title is
 * the finding's text shortened, and the Issue holds the whole finding and its evidence.
 */
export function draftRecord(
  id: string,
  title: string,
  date: string,
  evidence?: string,
  finding?: { review: string; text: string },
): { record: string; step: string } {
  if (finding) title = findingTitle(title);
  const source = finding ? 'a review finding' : evidence ? 'the Gap review' : 'the Workshop search';
  const fromNerv = finding ? 'a NERV review finding' : evidence ? 'the NERV Gap review' : 'the NERV Workshop search';
  const issue = finding
    ? `Owner ${date} accepted a finding of the NERV ${finding.review} review: "${finding.text.replaceAll('|', '/')}". Evidence: ${(evidence ?? 'none named').replaceAll('|', '/')}`
    : evidence
      ? `Owner ${date} accepted a NERV Gap review proposal: "${title}". Evidence: ${evidence.replaceAll('|', '/')}`
      : `Owner ${date} in the NERV Workshop: "${title}" (a search found no open work with these words).`;
  const check = 'The record says what done looks like and its steps, each with an estimate.';
  const record = `### ${id}

**${title}**

| Signal | Priority | Status | Effort |
|:---:|---|---|---|
| 🔴 | 🔹 P3 | Open | 🟢 Small |

💻 **→ Human action required: No**<br />Next: from tasks.

| | |
|---|---|
| **Issue** | ${issue} |
| **Reproduce** | Not yet written: drafted from ${source}. |
| **Check** | ${check} |

<details>
<summary>Next action, estimates and evidence</summary>

**Next action / closure evidence:** ${date}: drafted from ${fromNerv}; first step ${id}-T01 plans it.

**Estimates:** Estimated ${date} at agent speed; not a measurement.

| Field | Value |
|---|---|
| PR / evidence | — |
| Opened | ${date} |
| Verification | Pending |
| Reviewed | ${date} |

</details>

---
`;
  const step = {
    version: 1,
    id: `${id}-T01`,
    parent: id,
    title: `Plan: ${title}`,
    goal: title,
    status: 'planned',
    acceptance: [check],
    dependsOn: [],
    resources: ['AGENTS.md'],
    capabilities: ['bounded-edit'],
    privacy: 'Neutral content only; no secrets, tokens or personal data in Git. Fixtures are invented.',
    validation: ['The checks in AGENTS.md, "Checks before you finish"; CI'],
    escalation: ['Material scope growth or effort increase goes to the owner before adoption'],
    effort: {
      size: 'small',
      estimate: '1 h agent',
      basis: `Estimated ${date} at agent speed. Not a measurement.`,
      reviewed: date,
      agentHours: 1,
    },
  };
  return { record, step: JSON.stringify(step, null, 2) + '\n' };
}
