/**
 * F-169-T07: an idea typed in the Workshop search box, which found nothing, becomes a draft record in the project the
 * owner picks: the record and its first step in the harness format (project-harness tools/new.mjs, F-119), written
 * by the gated job in solution-order-job.ts as one PR behind the Orange card. Plain TypeScript, no framework.
 */

export interface NewRecordRequest {
  repo: string;
  title: string;
}

const REPO = /^[a-z][a-z0-9-]{0,39}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

/** A request checked: a project ID and a one-line title of 3 to 120 characters, spaces collapsed, no table pipe. */
export function parseNewRecordRequest(value: unknown): NewRecordRequest {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => !['repo', 'title'].includes(k)))
    throw new Error('A new record takes repo and title.');
  if (typeof v.repo !== 'string' || !REPO.test(v.repo)) throw new Error('repo is a project ID.');
  if (typeof v.title !== 'string' || CONTROL.test(v.title)) throw new Error('title is one line of text.');
  const title = v.title.trim().replace(/\s+/g, ' ');
  if (title.length < 3 || title.length > 120) throw new Error('title is 3 to 120 characters.');
  if (title.includes('|')) throw new Error('title cannot contain |.');
  return { repo: v.repo, title };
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

/** The record and its first step, as the harness generator writes them (P3, no human action, 1 h). */
export function draftRecord(id: string, title: string, date: string): { record: string; step: string } {
  const check = 'The record says what done looks like and its steps, each with an estimate.';
  const record = `### ${id}

**${title}**

| Signal | Priority | Status | Effort |
|:---:|---|---|---|
| 🔴 | 🔹 P3 | Open | 🟢 Small |

💻 **→ Human action required: No**<br />Next: from tasks.

| | |
|---|---|
| **Issue** | Owner ${date} in the NERV Workshop: "${title}" (a search found no open work with these words). |
| **Reproduce** | Not yet written: drafted from the Workshop search. |
| **Check** | ${check} |

<details>
<summary>Next action, estimates and evidence</summary>

**Next action / closure evidence:** ${date}: drafted from the NERV Workshop search; first step ${id}-T01 plans it.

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
