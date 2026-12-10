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
}

import { GAP_KEY } from './gap-decisions.ts';

const REPO = /^[a-z][a-z0-9-]{0,39}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

/** A request checked: a project ID and a one-line title of 3 to 120 characters, spaces collapsed, no table pipe. */
export function parseNewRecordRequest(value: unknown): NewRecordRequest {
  const v = value as Record<string, unknown> | null;
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => !['repo', 'title', 'gap'].includes(k))
  )
    throw new Error('A new record takes repo, title and, from the Gap review, gap.');
  if (typeof v.repo !== 'string' || !REPO.test(v.repo)) throw new Error('repo is a project ID.');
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
 * A JSON record's prose value, as the harness's tools/new.mjs writes it (12.8.2): one line, and refused when it starts
 * with `|`, holds a status line or, outside code, `<details>`, which check:work refuses in prose.
 */
function prose(value: string): string {
  const line = value.trim().replace(/\s*\n\s*/g, ' ');
  const outsideCode = line.replace(/\\`/g, '').replace(/`[^`\n]*`/g, '');
  if (/^\|/.test(line) || /Human action required/.test(line) || /<details>/.test(outsideCode))
    throw new Error(
      `"${line.slice(0, 60)}" holds what a JSON record's prose refuses (a leading |, a status line or <details>)`,
    );
  return line;
}

/**
 * The record and its first step, as the harness generator writes them (P3, no human action, 1 h). F-166-T17: from an
 * accepted Gap review proposal, the Issue cites its evidence. F-190-T01: for a project whose records are JSON (harness
 * 12.5.0 new.mjs), the record is its JSON fields plus prose (Issue, Reproduce, Check, Notes); derived values are not
 * written.
 */
export function draftRecord(
  id: string,
  title: string,
  date: string,
  evidence?: string,
  asJson = false,
): { record: string; json?: string; step: string } {
  const issue = evidence
    ? `Owner ${date} accepted a NERV Gap review proposal: "${title}". Evidence: ${evidence.replaceAll('|', '/')}`
    : `Owner ${date} in the NERV Workshop: "${title}" (a search found no open work with these words).`;
  const check = 'The record says what done looks like and its steps, each with an estimate.';
  const source = evidence ? 'Gap review' : 'Workshop search';
  const reproduce = `Not yet written: drafted from the ${source}.`;
  const next = `${date}: drafted from the NERV ${source}; first step ${id}-T01 plans it.`;
  const record = asJson
    ? `# ${id}\n\n## Issue\n\n${prose(issue)}\n\n## Reproduce\n\n${prose(reproduce)}\n\n## Check\n\n${prose(check)}\n\n## Notes\n\n${prose(next)}\n`
    : `### ${id}

**${title}**

| Signal | Priority | Status | Effort |
|:---:|---|---|---|
| 🔴 | 🔹 P3 | Open | 🟢 Small |

💻 **→ Human action required: No**<br />Next: from tasks.

| | |
|---|---|
| **Issue** | ${issue} |
| **Reproduce** | ${reproduce} |
| **Check** | ${check} |

<details>
<summary>Next action, estimates and evidence</summary>

**Next action / closure evidence:** ${next}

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
  const fields = { version: 1, id, kind: 'feature', title, priority: 'P3', opened: date, reviewed: date };
  return {
    record,
    ...(asJson ? { json: JSON.stringify(fields, null, 2) + '\n' } : {}),
    step: JSON.stringify(step, null, 2) + '\n',
  };
}
