import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
// The cue kind from the generated Procedures and Decisions cells (8.0.0); undefined for any other content.
// F-071 (8.8.0): 🧑‍🔧 in Procedures and 🤔 in Decisions read like 🧑, so ledgers on either release check.
const kindOf = (pair) => {
  // B-156: ⏳ before the face marks an owner step that still waits; it reads like the face.
  const [p, d] = pair.map((c, i) => (c.replace(/^⏳ /, '') === ['🧑‍🔧', '🤔'][i] ? '🧑' : c));
  return ['🧑', '—'].includes(p) && ['🧑', '—'].includes(d)
    ? { '🧑🧑': 'Both', '🧑—': 'Procedure', '—🧑': 'Decision', '——': 'No' }[p + d]
    : undefined;
};

// F-096-T04: with workItems.views "built" the ledger is a build output: build it from the sources before reading it.
// F-123-T02: with workItems.views "live" too; then the record and step sources stand in for the default branch's ledger.
const items = (() => {
  try {
    const w = JSON.parse(readFileSync(new URL('../.harness.json', import.meta.url), 'utf8')).workItems;
    return w?.enabled ? w : null;
  } catch {
    return null;
  }
})();
const builtViews = Boolean(items) && (items.views ?? 'built') === 'built'; // F-140-T01: unset means built
const liveViews = items?.views === 'live';
if (builtViews || liveViews)
  (await import('./work-items.mjs')).buildView(fileURLToPath(new URL('..', import.meta.url)));
const text = readFileSync(new URL('../docs/BACKLOG.md', import.meta.url), 'utf8');
// 8.16.0 (F-081): the generated Done steps table is a <details> block of its own; record checks read the ledger without it.
const records = text.replace(/^<details><summary>Done steps \(\d+\)<\/summary>\n[\s\S]*?^<\/details>\n\n/gm, '');
const cells = (line) =>
  line
    .split(/(?<!\\)\|/)
    .slice(1, -1)
    .map((value) => value.trim());
let width;
for (const line of text.split('\n')) {
  if (!line.startsWith('|')) {
    width = undefined;
    continue;
  }
  width ??= cells(line).length;
  assert.equal(cells(line).length, width, `Table width: ${line}`);
}
const root = fileURLToPath(new URL('..', import.meta.url));
// B-188: a published ledger grows past Node's 1 MiB default; a read that still overflows fails, never reads as missing
const git = (...args) => {
  try {
    return execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 256 * 1024 * 1024,
    });
  } catch (e) {
    if (e.code === 'ENOBUFS') throw Error(`git ${args.join(' ')}: the output is over 256 MiB, too large to read`);
    return null;
  }
};
let stamp = {};
try {
  stamp = JSON.parse(readFileSync(new URL('../.harness.json', import.meta.url), 'utf8'));
} catch {
  /* no stamp: defaults */
}
const branch =
  stamp.defaultBranch ??
  git('symbolic-ref', '--short', 'refs/remotes/origin/HEAD')
    ?.trim()
    .replace(/^origin\//, '') ??
  'main';
// Built views are not on the default branch: its published build on backlog-views stands in for it (F-096-T04). Live
// views are published nowhere: the default branch's record and step sources stand in (F-123-T02).
const sourceDirs = liveViews ? [items.records, items.tasks].filter(Boolean) : [];
// A step's JSON is read as its string values, one per line, so a quoted value is not taken for a quoted mention.
const strings = (v) =>
  typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [];
const sourceLines = (file, text) => {
  if (!file.endsWith('.json')) return text;
  try {
    return strings(JSON.parse(text)).join('\n');
  } catch {
    return text;
  }
};
// [file, line] pairs, so an error names the source file a line is in
const pairs = (file, text) =>
  sourceLines(file, text)
    .split('\n')
    .map((line) => [file, line]);
const sourcesAt = (ref) =>
  (git('ls-tree', '-r', '--name-only', ref, '--', ...sourceDirs) ?? '')
    .split('\n')
    .filter(Boolean)
    .map((f) => sourceLines(f, git('show', `${ref}:${f}`) ?? ''))
    .join('\n');
const mainText = liveViews
  ? sourcesAt(`origin/${branch}`)
  : (git('show', builtViews ? 'origin/backlog-views:docs/BACKLOG.md' : `origin/${branch}:docs/BACKLOG.md`) ?? '');
if (builtViews && !mainText)
  console.warn(
    'No origin/backlog-views ledger (not published yet, or not fetched: CI needs fetch-depth: 0): the checks that compare with the default branch see nothing there.',
  );
// docs/BACKLOG-RULES.md is the procedure this enforces; an empty ledger is valid.
const HEADING_RE = /^### (?:<a id="[fb]-\d+"><\/a>)?(?:\[(?:✨|🐞) )?([BF]-\d+)(?:\]\(#top\))?$/;
const headings = [...records.matchAll(new RegExp(HEADING_RE.source, 'gm'))];
const ids = new Set();
// Evidence the rules ask for once a record is done (BACKLOG-RULES, Record and evidence requirements): it
// fails, and only for a record this branch makes done (Verified or Closed here, not on the default branch), so records
// finished under older rules are not flagged. The evidence sits in the PR / evidence or Verification cell, with a value,
// not a placeholder ("Test: …", "Test: <file>").
const warnings = [];
const doneOnMain = new Set(
  mainText
    .split(/(?=^### (?:<a id="[fb]-\d+"><\/a>)?(?:\[(?:✨|🐞) )?[BF]-\d+(?:\]\(#top\))?$)/m)
    .slice(1)
    .filter((b) => /^\| \S+ \| \S+ P\d \| (?:Verified|Closed) \|/m.test(b))
    .map((b) => HEADING_RE.exec(b.slice(0, b.indexOf('\n')))?.[1])
    .filter(Boolean),
);
const evidence = (cellsText, labels) =>
  new RegExp(`(?:^|[\\s;(*])(?:${labels})(?:\\*\\*)?:(?:\\*\\*)?\\s*(?![…<\\s])\\S`).test(cellsText);
// F-063: the generated ledger merges Signal into Status ("🔴 Open"); read such a row in the authored column order.
const unmerge = (c) => {
  const m = /^(🔴|🟠|🟡|🟢|🟣|🔵) (Open|Investigate|Implemented|Verified|Blocked|Closed)$/.exec(c[0] ?? '');
  return m ? [m[1], c[1], m[2], ...c.slice(2)] : c;
};
const cues = { Open: '🔴', Investigate: '🟠', Implemented: '🟡', Verified: '🟢', Blocked: '🟣', Closed: '🔵' };
for (let i = 0; i < headings.length; i++) {
  const id = headings[i][1];
  assert(!ids.has(id), `Duplicate ${id}`);
  ids.add(id);
  const block = records.slice(headings[i].index, headings[i + 1]?.index ?? records.length);
  const row = block
    .split('\n')
    .find((line) => line.startsWith('|') && Object.values(cues).includes(unmerge(cells(line))[0]));
  assert(row, `${id}: missing summary`);
  const [signal, priority, status, effort] = unmerge(cells(row));
  // Authored records have four columns; the generated ledger (F-059) adds Remaining, Depends on / Unlocks when the
  // dependency helper is adopted, and the Procedures and Decisions cells (8.0.0; headed Decision until 8.3.0, still
  // read), which then replace the label of the human-action line; F-063 merges its Signal into Status.
  const lines = block.split('\n');
  const header = cells(lines[lines.indexOf(row) - 2] ?? '');
  const generated = header.length > 4;
  assert(
    generated
      ? [
          'Status|Priority|Effort|Remaining|Procedures|Decisions',
          'Status|Priority|Effort|Remaining|Depends on|Unlocks|Procedures|Decisions',
          // F-073 (8.10.0): an Agent cell before the human cells.
          'Status|Priority|Effort|Remaining|Agent|Procedures|Decisions',
          'Status|Priority|Effort|Remaining|Depends on|Unlocks|Agent|Procedures|Decisions',
        ].includes(header.join('|').replace(/\|Decision$/, '|Decisions')) &&
          cells(row).length === header.length &&
          cells(row)[0] !== signal
      : cells(row).length === 4,
    `${id}: summary needs four columns, or the generated Status / Priority / Effort / Remaining / Depends on / Unlocks / Procedures / Decisions columns (an older generated ledger: run work-items build; remove completion percentages)`,
  );
  assert(/^\*\*[^\n]+\*\*$/m.test(block.slice(0, block.indexOf('|'))), `${id}: missing visible bold title`);
  assert(
    ['🟢 Small', '🟡 Medium', '🔴 Large', '🟣 Very large'].includes(effort),
    `${id}: effort needs colour and word`,
  );
  assert.equal(signal, cues[status], `${id}: status cue mismatch`);
  const level = priority.match(/P([123])$/)?.[1];
  assert(level, `${id}: missing priority`);
  const marker = ['Closed', 'Blocked'].includes(status) ? '◻️' : { 1: '🔺', 2: '🔶', 3: '🔹' }[level];
  assert.equal(priority, `${marker} P${level}`, `${id}: priority cue mismatch`);
  // 8.0.0: the cue names the kind of human action (Procedure, Decision or Both) instead of Yes.
  assert(
    !/^🧑 \*\*→ Human action required: Yes\*\*/m.test(block),
    `${id}: human-action cue Yes is replaced by Procedure, Decision or Both (8.0.0)`,
  );
  const human = generated
    ? [...block.matchAll(/^(🧑|💻) \*\*→\*\* .+/gm)].map((m) => Object.assign(m, { 2: kindOf(cells(row).slice(-2)) }))
    : [...block.matchAll(/^(🧑|💻) \*\*→ Human action required: (Procedure|Decision|Both|No)\*\*<br \/>.+/gm)];
  assert.equal(human.length, 1, `${id}: missing visible human action/cue`);
  if (generated) assert(human[0][2], `${id}: Procedures and Decisions cells need 🧑‍🔧 / 🤔 (or 🧑) or —`);
  // F-068: in the generated ledger a 💻 line may stand under 🧑 cells (a ready owner step beside agent work); a 🧑 line
  // always needs one.
  assert(
    generated && human[0][1] === '💻' ? true : human[0][1] === (human[0][2] === 'No' ? '💻' : '🧑'),
    `${id}: human-action cue mismatch`,
  );
  const humanAt = block.indexOf(human[0][0]);
  const after = block
    .slice(block.indexOf(human[0][0]) + human[0][0].length)
    .split('\n')
    .slice(1, 7);
  const rows = after.slice(3).map(cells);
  assert(
    after[0] === '' &&
      after[1] === '| | |' &&
      after[2] === '|---|---|' &&
      ['**Issue**', '**Reproduce**', '**Check**'].every((k, r) => rows[r]?.[0] === k && rows[r]?.[1]),
    `${id}: every record needs the visible Issue / Reproduce / Check table`,
  );
  const detail = block.match(/<details>\s*<summary>[^<]+<\/summary>([\s\S]*?)<\/details>/);
  assert(detail, `${id}: missing/broken metadata details`);
  const compact = generated && /\[Full notes & evidence\]\([^)]+\)/.test(detail[1]);
  if (!compact) {
    assert.equal(
      (block.match(/^\*\*Next action \/ closure evidence:\*\* .+/gm) ?? []).length,
      1,
      `${id}: next action must occur exactly once`,
    );
    assert(
      block.indexOf('**Next action') > block.indexOf('<details>') &&
        block.indexOf('**Next action') < block.indexOf('</details>'),
      `${id}: next action must be inside details`,
    );
    assert(/\*\*Estimates:\*\* .+/.test(detail[1]), `${id}: explain remaining effort and its rationale in details`);
  }
  const visible = block.slice(0, block.indexOf('<details>'));
  assert(
    ['**Issue**', '**Reproduce**', '**Check**'].every((k) => visible.includes(k)),
    `${id}: recap must stay visible`,
  );
  assert(humanAt < block.indexOf('<details>'), `${id}: human action hidden in details`);
  if (!compact) assert(humanAt < block.indexOf('**Next action'), `${id}: human action must precede next action`);
  assert(/<\/details>\n\n---\n/.test(block), `${id}: end the record with a --- line after its details`);
  for (const field of ['PR / evidence', 'Opened', 'Verification', 'Reviewed']) {
    const value = detail[1]
      .split('\n')
      .filter((line) => line.startsWith('|'))
      .map(cells)
      .find((row) => row[0] === field)?.[1];
    assert(value, `${id}: missing ${field}`);
    if (['Opened', 'Reviewed'].includes(field)) assert(/^\d{4}-\d{2}-\d{2}$/.test(value), `${id}: invalid ${field}`);
  }
  if (['Verified', 'Closed'].includes(status) && !doneOnMain.has(id)) {
    const cited = detail[1]
      .split('\n')
      .filter((line) => line.startsWith('|'))
      .map(cells)
      .filter((row) => ['PR / evidence', 'Verification'].includes(row[0]))
      .map((row) => row[1])
      .join('\n');
    // F-173-T09: refused since 15.0.0; warnings were read by nobody.
    assert(
      !id.startsWith('B-') || evidence(cited, 'No test|Test'),
      `${id}: a done bug names its failing-first test ("Test: …") or why none can show it ("No test: …"); BACKLOG-RULES, "A bug fix starts with a failing test"`,
    );
    assert(
      level !== '1' || evidence(cited, 'No review|Review'),
      `${id}: a done P1 record cites its independent review ("Review: …") or why it needs none ("No review: …"); pull requests, "Independent review"`,
    );
  }
}
assert.equal((records.match(/<details>/g) ?? []).length, headings.length, 'Metadata details count');
assert.equal((records.match(/<\/details>/g) ?? []).length, headings.length, 'Unbalanced metadata details');
// Archives only grow: every line the archives have on the published default branch is still in one of them, unchanged,
// so a rewrite that drops or edits history fails here instead of on review. A record may move from one archive file to
// another (a file's own title and section headings may go with it); a correction is a dated note added, never an edit.
// The folder's README describes it and is not evidence. Skipped without git or a published branch.
const archiveDir = new URL('../docs/archive/', import.meta.url);
const localArchives = existsSync(archiveDir)
  ? readdirSync(archiveDir).filter((f) => f.endsWith('.md') && f !== 'README.md')
  : [];
// A generated closure index may change only after exact derivation; record history still never changes.
const recapMarker = '<!-- archive-recap:start -->';
async function history(text, validate) {
  if (!text.includes(recapMarker)) return text;
  const tool = new URL('./archive-recap.mjs', import.meta.url);
  assert(existsSync(tool), 'Archives with recaps require the optional archive-recap.mjs tool');
  const { stripArchiveRecap } = await import(tool.href);
  return stripArchiveRecap(text, validate);
}
const have = new Map(); // line -> how many times the local archives hold it
for (const f of localArchives)
  for (const line of (await history(readFileSync(new URL(f, archiveDir), 'utf8'), true)).split('\n'))
    have.set(line, (have.get(line) ?? 0) + 1);
// B-133: compared with the newest published commit this checkout contains (the merge base), so a checkout behind the
// default branch (a tag build, an older branch) is not read as removing the lines added there since.
const base = git('merge-base', 'HEAD', `origin/${branch}`)?.trim() || `origin/${branch}`;
const published =
  git('ls-tree', '--name-only', base, 'docs/archive/')
    ?.split('\n')
    .filter((f) => f.endsWith('.md') && !f.endsWith('/README.md')) ?? [];
for (const file of published) {
  const was = (await history(git('show', `${base}:${file}`) ?? '', false)).split('\n');
  const left = new Map(have); // counted per published file: two files merged into one may share a line once
  was.forEach((line, i) => {
    if (!line.trim() || /^#{1,2} /.test(line)) return; // blank lines and file/section headings may change with a move
    const n = left.get(line) ?? 0;
    if (n) {
      left.set(line, n - 1);
      return;
    }
    const record = was
      .slice(0, i + 1)
      .findLast((l) => /^### [BF]-\d+$/.test(l))
      ?.slice(4);
    assert.fail(
      `${file}: line ${i + 1} on ${branch}${record ? ` (in ${record})` : ''} is changed or missing from every archive here: "${line.slice(0, 80)}". Archives only grow; add a dated correction instead`,
    );
  });
}
// A year's archive (backlog-<year>.md) holds the records that closed that year: the last "closed <date>" of a record names it.
for (const f of localArchives) {
  const year = f.match(/^backlog-(\d{4})\.md$/)?.[1];
  if (!year) continue;
  const blocks = readFileSync(new URL(f, archiveDir), 'utf8')
    .split(/^(?=### [BF]-\d+$)/m)
    .slice(1);
  for (const block of blocks) {
    const closed = [...block.matchAll(/\bclosed (\d{4})-\d{2}-\d{2}/gi)].at(-1)?.[1];
    assert(
      !closed || closed === year,
      `docs/archive/${f}: ${block.slice(4, block.indexOf('\n'))} closed in ${closed}; it belongs in backlog-${closed}.md`,
    );
  }
}
// B-219: two entries added at the same place merge without a conflict and the lines they share are kept once, so the
// first loses its details block and the second holds the closing lines of both. An entry with an Issue table has one
// details block (older formats may have none); no entry has two "Next action" lines or two Opened rows.
function splitEntries(text) {
  const own = text.replace(/^ {0,3}(`{3,}(?!.*`)|~{3,})[^\n]*\n(?:[\s\S]*?\n)?? {0,3}\1[`~]*[ \t]*$/gm, ''); // a code block is text
  return own.split(/^(?=#{2,3} )/m).flatMap((entry) => {
    const id = /^### ([BF]-\d+)\s*$/m.exec(entry.split('\n')[0])?.[1];
    if (!id) return [];
    const count = (line) => entry.match(line)?.length ?? 0;
    const opens = count(/^<details>/gm),
      closes = count(/^<\/details>/gm),
      next = count(/^\*\*Next action \/ closure evidence:\*\*/gm),
      opened = count(/^\| Opened \|/gm);
    const signs = [
      (opens !== closes || opens > 1 || (!opens && count(/^\| \*\*Issue\*\* \|/gm))) &&
        `${opens} details blocks${opens === closes ? '' : `, ${closes} closed`}`,
      next > 1 && `${next} "Next action" lines`,
      opened > 1 && `${opened} Opened rows`,
    ].filter(Boolean);
    return signs.length ? [`${id}: ${signs.join(', ')}`] : [];
  });
}
// what the default branch already holds is named, not failed; so is everything when that branch cannot be read
const readable = Boolean(git('rev-parse', '--verify', '--quiet', `${base}^{commit}`));
const splitBefore = new Set(published.flatMap((file) => splitEntries(git('show', `${base}:${file}`) ?? '')));
for (const f of localArchives) {
  const found = splitEntries(readFileSync(new URL(f, archiveDir), 'utf8'));
  const repair = `A merge of entries added at the same place moved lines from one into the next: rebuild that region from each side's own additions (git show <parent>:docs/archive/${f} for both parents of the merge), keeping every line (B-219)`;
  const added = readable ? found.filter((x) => !splitBefore.has(x)) : [];
  assert(!added.length, `docs/archive/${f}: ${added.join('; ')}. ${repair}`);
  if (found.length)
    warnings.push(
      `docs/archive/${f}, ${readable ? `already on ${branch}` : 'not compared'}: ${found.join('; ')}. ${repair}`,
    );
}
// "this PR" in a line already on the default branch is a placeholder its PR left behind: once merged, a record names
// the PR (#N) instead, or nobody knows which change it meant and the record waits for a closure no one reconciles.
const mainBacklog = new Set(mainText.split('\n'));
// a quoted mention ("this PR", `this PR`) talks about the placeholder, it is not one
const placeholder = /(?<!["“`'])\bthis PR\b(?!["”`'])/i;
// F-123-T02: with live views the placeholder is looked for in the sources, where it is written
const sourcePairs = liveViews
  ? sourceDirs.flatMap((d) =>
      existsSync(resolve(root, d))
        ? readdirSync(resolve(root, d)).flatMap((f) =>
            pairs(`${d.replace(/\/$/, '')}/${f}`, readFileSync(resolve(root, d, f), 'utf8')),
          )
        : [],
    )
  : text.split('\n').map((line) => ['docs/BACKLOG.md', line]);
const stale = sourcePairs.filter(([, line]) => placeholder.test(line) && mainBacklog.has(line));
assert(
  !stale.length,
  `${stale[0]?.[0]}: ${stale.length} line(s) already on ${branch} still say "this PR": name the merged PR instead (BACKLOG-RULES, Review procedure 7). First: "${stale[0]?.[1].slice(0, 100)}"`,
);
// On a PR's CI run the number is known: a placeholder the branch adds fails there, before it can reach the default
// branch, where it would fail every other PR (openbando, twice). Write the number right after opening the PR.
const prNumber = process.env.PR_NUMBER || process.env.GITHUB_REF?.match(/^refs\/pull\/(\d+)\//)?.[1];
if (prNumber) {
  const added = sourcePairs.filter(([, line]) => placeholder.test(line) && !mainBacklog.has(line));
  assert(
    !added.length,
    `${added[0]?.[0]}: ${added.length} line(s) this branch adds say "this PR": write #${prNumber} instead (BACKLOG-RULES, Review procedure 7). First: "${added[0]?.[1].slice(0, 100)}"`,
  );
}
// Keep "## Other changes" concise (BACKLOG-RULES, "When to update and review"): at most 2 paragraphs and 1000 chars
// (a link to docs/archive/reconciliation-<year>.md and at most the latest entry); move older entries to the log.
const otherSection = text.match(/^## Other changes[ \t]*\n([\s\S]*?)(?=\n## |(?![\s\S]))/m)?.[1]?.trim() ?? '';
const otherParagraphs = otherSection ? otherSection.split(/\n{2,}/).filter((p) => p.trim()) : [];
// F-123-T02: live views have no ledger and so no Other changes section to keep short
assert(
  liveViews || (otherParagraphs.length <= 2 && otherSection.length <= 1000),
  `docs/BACKLOG.md: ## Other changes has ${otherParagraphs.length} paragraph(s) (${otherSection.length} chars); keep at most 2 paragraphs and 1000 chars and move older entries to docs/archive/reconciliation-<year>.md (BACKLOG-RULES, "When to update and review")`,
);
// F-077-T05: a record over its size budget (rules.budgets.record, tokens as characters ÷ 4) is a warning: its older
// evidence belongs in a step's evidence field (BACKLOG-RULES, "Record and evidence requirements"). The authored
// source is measured when the project keeps one (docs/work/records/<ID>.md, or workItems.records), else the record's
// block in the ledger.
const recordBudget = stamp.rules?.budgets?.record ?? 1500;
for (let i = 0; i < headings.length; i++) {
  const id = headings[i][1];
  const recordsPath = stamp.workItems?.records ?? 'docs/work/records';
  const source = new URL(`../${recordsPath}/${id}.md`, import.meta.url);
  // B-189: a record's note fragments (the notes folder beside the records folder) count toward its size
  const notes = new URL(`../${recordsPath}/../notes/${id}/`, import.meta.url);
  const body =
    (existsSync(source)
      ? readFileSync(source, 'utf8')
      : records.slice(headings[i].index, headings[i + 1]?.index ?? records.length)) +
    (existsSync(notes)
      ? readdirSync(notes)
          .map((f) => readFileSync(new URL(f, notes), 'utf8'))
          .join('')
      : '');
  const tokens = Math.ceil(body.length / 4);
  if (tokens > recordBudget)
    warnings.push(
      `${id}: about ${tokens.toLocaleString('en')} tokens, over the ${recordBudget.toLocaleString('en')}-token record budget (rules.budgets.record): move evidence older than the last reconciliation to the step's evidence field (docs/work/tasks/<step>.json, entries date, text, link; not before your solution's coordinator accepts it, Harness upgrade note 14-13; BACKLOG-RULES, "Record and evidence requirements")`,
    );
}
// F-137-T01 (nerv docs/decisions/workshop-v2.md §7): a fenced proposals block in a record source or a document a task
// names is a JSON list; each proposal has an id unique in its file, a title and a status; accepted or declined names
// the day it was decided (the owner's words optional), postponed the day it waits for. A task's proposals field is
// <path>#<anchor> to a document with a block.
const proposalProblems = [];
// a real day: 2026-02-31 does not pass (review of #457)
const day = (v) =>
  typeof v === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  !Number.isNaN(Date.parse(v)) &&
  new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const filled = (v) => typeof v === 'string' && v.trim() !== '';
const proposalBlocks = (text) => [...text.matchAll(/^```proposals[ \t]*\n([\s\S]*?)^```[ \t]*$/gm)].map((m) => m[1]);
const checkProposals = (file, text) => {
  const seen = new Set();
  const blocks = proposalBlocks(text);
  if (blocks.length > 1) proposalProblems.push(`${file}: more than one proposals block`);
  for (const body of blocks) {
    let list;
    try {
      list = JSON.parse(body);
    } catch {
      list = null;
    }
    if (!Array.isArray(list) || list.some((p) => !p || typeof p !== 'object' || Array.isArray(p))) {
      proposalProblems.push(`${file}: a proposals block is not a JSON list of proposals`);
      continue;
    }
    for (const p of list) {
      const id = filled(p.id) ? p.id : null,
        at = `${file}: ${id ?? 'a proposal'}`;
      if (!id) proposalProblems.push(`${file}: a proposal in a proposals block is missing id`);
      else if (seen.has(id)) proposalProblems.push(`${at}: repeated id`);
      if (id) seen.add(id);
      const unknown = Object.keys(p).filter(
        (k) => !['id', 'title', 'detail', 'doc', 'status', 'decided', 'evidence', 'until'].includes(k),
      );
      if (unknown.length) proposalProblems.push(`${at}: unknown field ${unknown.join(', ')}`);
      if (!filled(p.title)) proposalProblems.push(`${at}: missing title`);
      for (const k of ['detail', 'doc'])
        if (p[k] !== undefined && !filled(p[k])) proposalProblems.push(`${at}: ${k} is text`);
      if (!['open', 'accepted', 'declined', 'postponed'].includes(p.status))
        proposalProblems.push(`${at}: unknown status ${p.status}`);
      // the owner's words are optional: declining needs only the click (nerv workshop-v2.md §7; review of #457)
      if (['accepted', 'declined'].includes(p.status) && !day(p.decided))
        proposalProblems.push(`${at}: ${p.status} needs decided (the date)`);
      if (p.evidence !== undefined && !filled(p.evidence)) proposalProblems.push(`${at}: evidence is text`);
      if (p.status === 'postponed' && !day(p.until)) proposalProblems.push(`${at}: postponed needs until (a date)`);
    }
  }
};
// F-155-T02: a step's evidence ({ date, text, link? }) and results ({ date, by, kind: owner | live, result, link? }) are
// dated JSON entries, at most 200 of each, with the limits work-items.mjs (taskCatalog) has. F-155-T06: so is its PR and
// landing history ({ date, text, pr?, train?, commit? }).
const proofProblems = [];
const PROOF = {
  evidence: { keys: ['date', 'text', 'link'], texts: ['text'] },
  results: { keys: ['date', 'by', 'kind', 'result', 'link'], texts: ['by', 'result'] },
  history: { keys: ['date', 'text', 'pr', 'train', 'commit'], texts: ['text'] },
};
const checkProof = (id, task) => {
  for (const [field, { keys, texts }] of Object.entries(PROOF)) {
    const list = task?.[field];
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      proofProblems.push(`${id}: ${field} is a list of entries`);
      continue;
    }
    if (list.length > 200) proofProblems.push(`${id}: ${field} has more than 200 entries`);
    list.forEach((e, i) => {
      const at = `${id}: ${field}[${i}]`;
      if (!e || typeof e !== 'object' || Array.isArray(e)) return proofProblems.push(`${at} is not an entry`);
      const unknown = Object.keys(e).filter((k) => !keys.includes(k));
      if (unknown.length) proofProblems.push(`${at} has unknown field ${unknown.join(', ')}`);
      if (!day(e.date)) proofProblems.push(`${at} needs date (YYYY-MM-DD)`);
      for (const k of texts)
        if (!filled(e[k])) proofProblems.push(`${at} needs ${k}`);
        else if (e[k].length > 2000) proofProblems.push(`${at} ${k} is over 2000 characters`);
      if (field === 'results' && !['owner', 'live'].includes(e.kind)) proofProblems.push(`${at} kind is owner or live`);
      if (field === 'history') {
        for (const k of ['pr', 'train'])
          if (e[k] !== undefined && !(Number.isSafeInteger(e[k]) && e[k] > 0))
            proofProblems.push(`${at} ${k} is a PR number`);
        if (e.commit !== undefined && !(typeof e.commit === 'string' && /^[0-9a-f]{7,40}$/.test(e.commit)))
          proofProblems.push(`${at} commit is a commit id`);
      }
      if (e.link !== undefined && (!filled(e.link) || /\s/.test(e.link)))
        proofProblems.push(`${at} link is one path or URL`);
      else if (e.link?.length > 500) proofProblems.push(`${at} link is over 500 characters`);
    });
  }
};
// The entries only grow: one already on the default branch is neither changed nor removed. Every step file published
// there is compared, one deleted or renamed here too: its entries must then be among those another step file gained.
const checkProofGrows = () => {
  const tasksPath = 'docs/work/tasks/';
  const list = (...args) =>
    git(...args)
      ?.split('\n')
      .filter((f) => f.endsWith('.json')) ?? [];
  const onBase = new Set(list('ls-tree', '--name-only', base, tasksPath));
  const changed = list('diff', '--name-only', '--no-renames', base, '--', tasksPath).filter((f) => onBase.has(f));
  const parse = (text) => {
    try {
      return JSON.parse(text);
    } catch {
      return null; // check:work reports a task file that is not JSON
    }
  };
  const here = (f) => (existsSync(resolve(root, f)) ? parse(readFileSync(resolve(root, f), 'utf8')) : null);
  const was = new Map(changed.map((f) => [f, parse(git('show', `${base}:${f}`))]));
  const added = existsSync(resolve(root, tasksPath))
    ? readdirSync(resolve(root, tasksPath))
        .filter((f) => f.endsWith('.json') && !onBase.has(tasksPath + f))
        .map((f) => tasksPath + f)
    : [];
  for (const field of Object.keys(PROOF)) {
    const entries = (task) => (Array.isArray(task?.[field]) ? task[field] : []);
    const gained = new Map(); // the entries step files here have beyond their published ones
    const take = (counts, e) => {
      const key = JSON.stringify(e),
        n = counts.get(key) ?? 0;
      if (n) counts.set(key, n - 1);
      return n > 0;
    };
    const lost = [];
    for (const f of [...changed.filter((f) => existsSync(resolve(root, f))), ...added]) {
      const left = new Map();
      for (const e of entries(here(f))) left.set(JSON.stringify(e), (left.get(JSON.stringify(e)) ?? 0) + 1);
      for (const e of entries(was.get(f))) if (!take(left, e)) lost.push([f, e]);
      for (const [key, n] of left) gained.set(key, (gained.get(key) ?? 0) + n);
    }
    for (const f of changed.filter((f) => !existsSync(resolve(root, f))))
      for (const e of entries(was.get(f))) if (!take(gained, e)) lost.push([f, e]);
    for (const [f, e] of lost)
      proofProblems.push(
        `${was.get(f).id ?? f}: ${field} entry ${e?.date} "${String(e?.text ?? e?.result ?? '').slice(0, 40)}" is changed or removed; entries only grow, add a dated entry instead`,
      );
  }
};
const recordDir = resolve(root, 'docs/work/records'),
  taskDir = resolve(root, 'docs/work/tasks');
if (existsSync(recordDir))
  for (const f of readdirSync(recordDir).filter((f) => f.endsWith('.md')))
    checkProposals(`docs/work/records/${f}`, readFileSync(resolve(recordDir, f), 'utf8'));
const named = new Set();
// B-150: a project that plans by area (docs/areas.json) gives each open step one; new.mjs inherits its record's.
let areaIds = [];
try {
  areaIds = JSON.parse(readFileSync(resolve(root, 'docs/areas.json'), 'utf8')).areas.map((a) => a.id);
} catch {
  // no areas: nothing to warn about
}
if (existsSync(taskDir))
  for (const f of readdirSync(taskDir).filter((f) => f.endsWith('.json'))) {
    let task;
    try {
      task = JSON.parse(readFileSync(resolve(taskDir, f), 'utf8'));
    } catch {
      continue; // check:work reports a task file that is not JSON
    }
    if (areaIds.length && ['planned', 'ready'].includes(task?.status) && !task.areas?.length)
      warnings.push(
        `${task.id ?? f}: an open step with no area; give it one of docs/areas.json's areas (areas, or new.mjs step --area).`,
      );
    checkProof(task?.id ?? f, task);
    if (task?.proposals === undefined) continue;
    const m = typeof task.proposals === 'string' ? /^([\w./-]+\.md)#[\w-]+$/.exec(task.proposals) : null;
    const path = m && !m[1].startsWith('/') && !m[1].split('/').includes('..') ? m[1] : null; // never outside
    const text = path && existsSync(resolve(root, path)) ? readFileSync(resolve(root, path), 'utf8') : '';
    if (!path) proposalProblems.push(`${task.id ?? f}: proposals is <path>.md#<anchor>, a document of this repository`);
    else if (!proposalBlocks(text).length)
      proposalProblems.push(`${task.id ?? f}: proposals names ${path}, which has no proposals block`);
    else if (!path.startsWith('docs/work/records/') && !named.has(path)) {
      named.add(path);
      checkProposals(path, text);
    }
  }
assert(!proposalProblems.length, proposalProblems.join('\n'));
checkProofGrows();
assert(!proofProblems.length, proofProblems.join('\n'));
// F-145-T02: a UI step (capability ui) of a feature whose record names a mock, once implemented, verified or closed,
// names in one evidence entry (an acceptance or evidence entry, a prs note or its review) the words side-by-side, an existing image
// under the mock's docs/design/<feature>/ folder and the mock's picture (BACKLOG-RULES, "Approved mocks").
const mockProblems = [];
const mocks = new Map();
if (existsSync(recordDir))
  for (const f of readdirSync(recordDir).filter((f) => f.endsWith('.json'))) {
    try {
      const mock = JSON.parse(readFileSync(resolve(recordDir, f), 'utf8')).mock,
        picture = mock?.picture;
      const pictures = (Array.isArray(picture) ? picture : [picture]).filter(
        (p) => typeof p === 'string' && /^docs\/design\/[^/]+\//.test(p),
      );
      if (pictures.length) mocks.set(f.slice(0, -5), { pictures, approved: String(mock.approved ?? '') });
    } catch {
      // check:work reports a record that is not JSON
    }
  }
if (mocks.size && existsSync(taskDir))
  for (const f of readdirSync(taskDir).filter((f) => f.endsWith('.json'))) {
    let task;
    try {
      task = JSON.parse(readFileSync(resolve(taskDir, f), 'utf8'));
    } catch {
      continue;
    }
    const { pictures, approved } = mocks.get(task?.parent) ?? {};
    if (!pictures || !task.capabilities?.includes?.('ui')) continue;
    if (!['implemented', 'verified', 'closed'].includes(task.status)) continue;
    const entries = [
      ...(task.acceptance ?? []),
      ...(task.prs ?? []).map((p) => p?.note),
      task.review,
      // F-155-T05: an evidence entry's text and link count as one entry; its date counts when the text names no day
      ...(task.evidence ?? []).map((e) =>
        [/\b\d{4}-\d{2}-\d{2}\b/.test(e.text) ? '' : e.date, e.text, e.link].filter(Boolean).join(' '),
      ),
    ].filter((v) => typeof v === 'string');
    // review of #478: the day the step reached its status (the latest day in an entry naming Implemented, Verified or
    // Closed); a step that got there before the mock was approved, or names no such day, needs no side-by-side
    const reached = entries
      .filter((v) => /\b(?:implemented|verified|closed)\b/i.test(v))
      .flatMap((v) => v.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [])
      .sort()
      .at(-1);
    if (!reached || reached < approved) continue;
    const folder = pictures[0].slice(0, pictures[0].lastIndexOf('/') + 1);
    const shot = new RegExp(
      `${folder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\w./-]+\\.(?:png|jpe?g|webp|gif|avif|svg)`,
      'g',
    );
    const shown = entries.some(
      (v) =>
        /side-by-side/i.test(v.replace(shot, '')) &&
        pictures.some((p) => v.includes(p)) &&
        [...v.matchAll(shot)].some(
          ([p]) => !pictures.includes(p) && !p.split('/').includes('..') && existsSync(resolve(root, p)),
        ),
    );
    if (!shown)
      mockProblems.push(
        `${task.id}: a UI step of ${task.parent} with a mock, ${task.status}, names no side-by-side screenshot beside ${pictures.join(' or ')} in its evidence: add an evidence or acceptance entry with the words side-by-side, the screenshot's path under ${folder} and the mock's path (BACKLOG-RULES, "Approved mocks")`,
      );
  }
assert(!mockProblems.length, mockProblems.join('\n'));
// B-189-T04: style guide entries (docs/style-guide/entries/) are one list item each and the guide has the line they show
// at; new.mjs style-guide reads them the same way.
if (existsSync(resolve(root, 'docs/style-guide/entries'))) (await import('./new.mjs')).styleGuide(root);
// a workflow command's message escapes %, CR and LF
const annotate = (text) => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
for (const w of warnings)
  console.log(process.env.GITHUB_ACTIONS ? `::warning title=Backlog::${annotate(w)}` : `! ${w}`);
console.log(
  `${ids.size} backlog records passed: signal, remaining effort, visible recap, collapsed actions, metadata, dates, cues and table widths${published.length ? `; the archives keep every line their ${published.length} file(s) have on ${branch}` : ''}.`,
);
