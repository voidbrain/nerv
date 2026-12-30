// The impact map (.harness.json "impact"): what must follow a change, and what must run again after that. A row:
//   { id, when: [file globs], inputs?: [file globs], then: "what must follow", run?: "command", checked?: "what verifies
//     it", after?: [ids] }
// `inputs` is the content the output is made of (an example it records, a demo file it loads): it sets the row off like
// `when`, and the page lists it as a content dependency. Next to the rows, .harness.json may list
//   "architecture": [{ file, heading, boundary: [globs], generated?: { command, checked } }]   the architecture section
//                 a boundary file feeds; `generated` says a tool writes it from code (the review leaves it to that tool)
//   "couplings": [{ value, places: [{ file, what }], kept }]   a value that lives in two places and what keeps them equal
//   "outside":   [{ what, affects, noticed }]                   what can change an output with no commit here
//   "pages":     [{ title, path, about? }]                      the project's own detailed maps, linked at the top of the page
// A row fires when a changed file matches one of its globs (`*` within a path segment, `**` across segments, `**/` any
// number of folders, none included), or when a row it names in `after` fires: re-running that one makes this one stale too (a catalogue rebuilt → the examples that
// use it). `plan()` returns the fired rows in the order to run them. Run directly, it writes the map as a page
// (`.harness.json` "impactPage", default docs/agents/impact-map.md) so people read the same rows the checks use.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const glob = (g) =>
  new RegExp(
    `^${g
      .split('**')
      .map((p) =>
        p
          .split('*')
          .map((q) => q.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
          .join('[^/]*'),
      )
      .join('.*')
      .replace(/(?<=^|\/)\.\*\//g, '(?:.*/)?')}$`, // B-213: **/ is any number of folders, none included
  );

/** The rows `changed` files set off, directly or through `after`, in run order: [{ row, files, after }]. */
export function plan(rows, changed) {
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && r.then);
  const key = (r, i) => r.id ?? `#${i + 1}`;
  const fired = new Map();
  list.forEach((r, i) => {
    const res = [...(Array.isArray(r.when) ? r.when : []), ...(Array.isArray(r.inputs) ? r.inputs : [])].map(glob);
    const files = changed.filter((f) => res.some((re) => re.test(f)));
    if (files.length) fired.set(key(r, i), { row: r, files, after: [] });
  });
  // downstream: a row that runs after a fired one fires too (until nothing new; a cycle stops there)
  for (let grew = true; grew;) {
    grew = false;
    list.forEach((r, i) => {
      const k = key(r, i),
        by = (r.after ?? []).filter((a) => fired.has(a));
      if (!by.length) return;
      if (!fired.has(k)) {
        fired.set(k, { row: r, files: [], after: by });
        grew = true;
      } else for (const a of by) if (!fired.get(k).after.includes(a)) fired.get(k).after.push(a);
    });
  }
  // run order: a row after the rows it follows; otherwise the map's own order
  const order = [],
    seen = new Set();
  const visit = (k, path = new Set()) => {
    if (seen.has(k) || path.has(k)) return;
    path.add(k);
    for (const a of fired.get(k).row.after ?? []) if (fired.has(a)) visit(a, path);
    seen.add(k);
    order.push({ id: k, ...fired.get(k) });
  };
  list.forEach((r, i) => fired.has(key(r, i)) && visit(key(r, i)));
  return order;
}

/** The couplings a set of changed files touches: [{ coupling, files }]. */
export function couplingsTouched(couplings, changed) {
  return (Array.isArray(couplings) ? couplings : [])
    .map((c) => {
      const res = (c.places ?? []).map((p) => glob(p.file));
      return { coupling: c, files: changed.filter((f) => res.some((re) => re.test(f))) };
    })
    .filter((x) => x.files.length);
}

/** The architecture sections a set of changed files feeds, by their declared boundary: [{ section, files }]. */
export function architectureTouched(sections, changed) {
  return (Array.isArray(sections) ? sections : [])
    .filter((s) => s && s.file && s.heading)
    .map((s) => {
      const res = (Array.isArray(s.boundary) ? s.boundary : []).map(glob);
      return { section: s, files: changed.filter((f) => res.some((re) => re.test(f))) };
    })
    .filter((x) => x.files.length);
}

/** F-156-T02: an architecture entry without file, heading or boundary, one line each, so a typo is never dropped silently. */
export function architectureProblems(sections) {
  return (Array.isArray(sections) ? sections : []).flatMap((s, i) => {
    const named = `architecture entry ${i + 1} (${s?.heading ? `"${s.heading}"` : (s?.file ?? 'unnamed')})`;
    const missing = [
      !s?.file && 'file',
      !s?.heading && 'heading',
      !(Array.isArray(s?.boundary) && s.boundary.length) && 'boundary',
    ].filter(Boolean);
    return missing.map(
      (m) => `${named} has no ${m} in .harness.json; it names no section until it has file, heading and boundary`,
    );
  });
}

/** One line for a planned step. */
export const describe = (s) =>
  `${s.row.then}${s.row.run ? ` (${s.row.run})` : ''}${s.files.length ? ` — ${s.files.slice(0, 3).join(', ')}${s.files.length > 3 ? ` (+${s.files.length - 3})` : ''} changed` : ''}${s.after.length ? ` — after ${s.after.join(', ')}` : ''}; ${s.row.checked ? `checked by ${s.row.checked}` : 'nothing checks it'}`;

// run directly (not imported by check-freshness): real paths, since a temp folder can be reached through a symlink
if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])) {
  const stampUrl = new URL('../.harness.json', import.meta.url);
  const stamp = existsSync(stampUrl) ? JSON.parse(readFileSync(stampUrl, 'utf8')) : {};
  const rows = Array.isArray(stamp.impact) ? stamp.impact : [];
  const page = new URL(`../${stamp.impactPage ?? 'docs/agents/impact-map.md'}`, import.meta.url);
  const cell = (s) =>
    String(s ?? '')
      .replace(/\\/g, '\\\\')
      .replace(/\|/g, '\\|')
      .replace(/\n/g, ' '); // backslashes first, then pipes
  let md =
    '<!-- Written by tools/impact-map.mjs from the "impact" rows of .harness.json: change the rows, then run it. -->\n\n';
  md +=
    '# Impact map\n\nWhat must follow a change, and what must run again after it (docs/agents/change-impact.md). `npm run check:freshness` lists, on every PR, the rows a branch sets off and the order to run them.\n\n';
  const pages = Array.isArray(stamp.pages) ? stamp.pages : [];
  if (pages.length) {
    // links are relative to this page's folder
    const from = dirname(stamp.impactPage ?? 'docs/agents/impact-map.md');
    md +=
      '**More detail:** ' +
      pages
        // B-059: the label escapes the backslash before the brackets and keeps to one line; every path segment is
        // percent-encoded, parentheses included, so nothing in a name ends or changes the link
        .map(
          (p) =>
            `[${String(p.title ?? '')
              .replace(/[\\[\]]/g, '\\$&')
              .replace(/[\r\n]+/g, ' ')}](${relative(from, p.path)
              .split(/[\\/]/)
              .map((s) =>
                encodeURIComponent(s).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`),
              )
              .join('/')})${p.about ? ` (${p.about})` : ''}`,
        )
        .join(' · ') +
      '\n\n';
  }
  md +=
    '| Id | When these change | Made of (content) | This must follow | Command | Runs again after | Checked by |\n|---|---|---|---|---|---|---|\n';
  rows.forEach((r, i) => {
    md += `| ${cell(r.id ?? `#${i + 1}`)} | ${cell((r.when ?? []).map((w) => `\`${w}\``).join(', '))} | ${cell((r.inputs ?? []).map((w) => `\`${w}\``).join(', '))} | ${cell(r.then)} | ${r.run ? `\`${cell(r.run)}\`` : ''} | ${cell((r.after ?? []).join(', '))} | ${cell(r.checked ?? 'nothing')} |\n`;
  });
  if (!rows.length) md += '| | (no rows yet) | | | | | |\n';
  const made = rows.filter((r) => (r.inputs ?? []).length);
  md +=
    '\n## Content dependencies\n\nWhat each output is made of, besides code: change one of these and the output is out of date.\n\n| Output | Made of | Redo with |\n|---|---|---|\n';
  for (const r of made)
    md += `| ${cell(r.then)} | ${cell(r.inputs.map((w) => `\`${w}\``).join(', '))} | ${r.run ? `\`${cell(r.run)}\`` : ''} |\n`;
  if (!made.length) md += '| (none listed) | | |\n';
  const sections = (Array.isArray(stamp.architecture) ? stamp.architecture : []).filter((s) => s?.file && s.heading);
  md +=
    '\n## Architecture sections\n\nThe section of an architecture page a boundary file feeds. A generated section is left to its generator; the review reads the prose only.\n\n| File | Section | Boundary files | Generated by | Checked by |\n|---|---|---|---|---|\n';
  for (const s of sections)
    md += `| \`${cell(s.file)}\` | ${cell(s.heading)} | ${cell((s.boundary ?? []).map((w) => `\`${w}\``).join(', '))} | ${s.generated?.command ? `\`${cell(s.generated.command)}\`` : ''} | ${cell(s.generated?.checked ?? '')} |\n`;
  if (!sections.length) md += '| (none listed) | | | | |\n';
  const couplings = Array.isArray(stamp.couplings) ? stamp.couplings : [];
  md +=
    '\n## Value couplings\n\nA value that lives in more than one place: change it in one, change it in all. Best kept by one shared source, else by a test.\n\n| Value | Where | Kept equal by |\n|---|---|---|\n';
  for (const c of couplings)
    md += `| ${cell(c.value)} | ${cell((c.places ?? []).map((p) => `\`${p.file}\`${p.what ? ` (${p.what})` : ''}`).join('<br>'))} | ${cell(c.kept ?? 'nothing')} |\n`;
  if (!couplings.length) md += '| (none listed) | | |\n';
  const outside = Array.isArray(stamp.outside) ? stamp.outside : [];
  md +=
    '\n## Outside the repository\n\nWhat can change an output with no commit here, and how we would notice.\n\n| What | Affects | Noticed by |\n|---|---|---|\n';
  for (const o of outside) md += `| ${cell(o.what)} | ${cell(o.affects)} | ${cell(o.noticed ?? 'nothing')} |\n`;
  if (!outside.length) md += '| (none listed) | | |\n';
  mkdirSync(dirname(fileURLToPath(page)), { recursive: true });
  if (process.argv.includes('--check')) process.exit(existsSync(page) && readFileSync(page, 'utf8') === md ? 0 : 1);
  writeFileSync(page, md);
  console.log(
    `${fileURLToPath(page)}: ${rows.length} row(s), ${couplings.length} coupling(s), ${outside.length} outside`,
  );
  for (const p of architectureProblems(stamp.architecture)) console.log(`! ${p}`);
}
