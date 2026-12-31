// One generator for the documents the rules used to describe in prose (F-119): `node tools/new.mjs <kind> [options]`.
// Each kind is one template below; the checks (check:work, check:backlog) still enforce every format.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  settings,
  notesDir,
  TASK,
  TASK_CATEGORIES,
  MARK_KINDS,
  validMarks,
  taskCatalog,
  localDate,
} from './work-items.mjs';
import { jobFolder } from './job-folder.mjs';
import { AUDIT_AREAS } from './check-audits.mjs';
import { load, neighbours, NEIGHBOURS, showExisting } from './overlap.mjs';

const PRIORITY = { P1: '🔺 P1', P2: '🔶 P2', P3: '🔹 P3' };
const HUMAN = ['No', 'Procedure', 'Decision', 'Both'];
// A table cell: a backslash and a literal pipe are escaped and a line break becomes <br /> (a raw one would break the table).
const cell = (s) => s.trim().replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br />');
const today = () => new Date().toISOString().slice(0, 10);
const size = (h) => (h <= 1 ? 'small' : h <= 4 ? 'medium' : 'large');
function hoursOf(o) {
  const hours = Number(one(o, 'hours', '1'));
  if (!(hours > 0) || hours * 4 !== Math.round(hours * 4)) throw Error('--hours is a positive multiple of 0.25');
  return hours;
}
const effortCell = { small: '🟢 Small', medium: '🟡 Medium', large: '🔴 Large' };

function options(args, known) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    const m = /^--([a-z-]+)$/.exec(args[i]);
    if (!m || !known.includes(m[1]) || i + 1 >= args.length) throw Error(`Unknown or empty option ${args[i]}`);
    (out[m[1]] ??= []).push(args[++i]);
  }
  return out;
}
const one = (o, k, fallback) => {
  const v = o[k]?.at(-1) ?? fallback;
  if (v === undefined || !String(v).trim()) throw Error(`--${k} is required`);
  return String(v);
};

function paths(root) {
  const c = settings(root);
  if (!c?.enabled) throw Error('new.mjs record|step needs workItems.enabled in .harness.json');
  return { records: join(root, c.records), tasks: join(root, c.tasks) };
}
// B-189-T03: a note on a record kept as JSON is one file of its own, docs/work/notes/<ID>/<date>-<HHMM>-<slug>.md (UTC),
// so two PRs that each add a note never edit the same file; the record view merges the notes by date (work-items.mjs).
const slugOf = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .slice(0, 8)
    .join('-')
    .slice(0, 60)
    .replace(/-$/, '') || 'note';
const utcTime = () => new Date().toISOString().slice(11, 16).replace(':', '');
function noteFile(root, id, text, date, time, slug = slugOf(text)) {
  const { records } = paths(root);
  if (!existsSync(join(records, `${id}.json`)))
    throw Error(
      existsSync(join(records, `${id}.md`))
        ? `${id} is kept as Markdown: note fragments need records kept as JSON: run work-items migrate (node tools/work-items.mjs migrate); edit its Next action line`
        : `No active record ${id}`,
    );
  if (/^\s*\|/m.test(text)) throw Error('A note holds no table');
  const file = `${notesDir(settings(root))}/${id}/${date}-${time}-${slug}.md`;
  if (existsSync(join(root, file))) throw Error(`${file} already exists: give the note other words`);
  return file;
}
export function note(root, id, args, date = today(), time = utcTime()) {
  const text = one(options(args, ['text']), 'text').trim();
  const file = noteFile(root, id, text, date, time);
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text + '\n');
  return { file };
}
// B-189-T04: a style guide entry is one file of its own, docs/style-guide/entries/<slug>.md, one list item; the guide
// shows them in name order where it holds the <!-- style-entries --> marker.
const STYLE_ENTRIES = 'docs/style-guide/entries';
export function styleEntry(root, args) {
  const o = options(args, ['name', 'text']);
  const name = one(o, 'name').trim();
  if (/[\r\n]/.test(name)) throw Error('--name is one line');
  const [first, ...more] = one(o, 'text').trim().split(/\r?\n/);
  const file = `${STYLE_ENTRIES}/${slugOf(name)}.md`;
  if (existsSync(join(root, file))) throw Error(`${file} already exists: edit it`);
  mkdirSync(join(root, STYLE_ENTRIES), { recursive: true });
  writeFileSync(join(root, file), [`- **${name}**: ${first}`, ...more.map((l) => `  ${l.trim()}`)].join('\n') + '\n');
  return { file };
}
export function styleGuide(root) {
  const folder = join(root, STYLE_ENTRIES);
  if (!existsSync(join(root, 'docs/STYLE-GUIDE.md')))
    throw Error(
      `${STYLE_ENTRIES}/ holds entries but docs/STYLE-GUIDE.md is missing: add the guide with its <!-- style-entries --> line`,
    );
  const guide = readFileSync(join(root, 'docs/STYLE-GUIDE.md'), 'utf8');
  const entries = (existsSync(folder) ? readdirSync(folder) : [])
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => {
      const text = readFileSync(join(folder, f), 'utf8').trimEnd();
      if (!text.startsWith('- **')) throw Error(`${STYLE_ENTRIES}/${f}: an entry is one list item, "- **Name**: …"`);
      if (/\n- /.test(text)) throw Error(`${STYLE_ENTRIES}/${f}: one entry per file`);
      return text;
    });
  if (!entries.length) return guide;
  const marker = /^<!-- style-entries -->\n/m;
  if (!marker.test(guide))
    throw Error(`docs/STYLE-GUIDE.md needs a <!-- style-entries --> line where ${STYLE_ENTRIES} shows`);
  return guide.replace(marker, () => entries.join('\n') + '\n');
}

// B-162: the record and step files the repository's open PRs add or change (their names, such as B-050.md or
// F-185-T20.json), so parallel branches do not take the same next number; null when gh does not answer, said once.
let openPrFiles;
function openPrNames(root) {
  if (openPrFiles !== undefined) return openPrFiles;
  const { records, tasks } = paths(root);
  const dirs = [records, tasks].map((d) => relative(root, d).split('\\').join('/') + '/');
  const r = spawnSync('gh', ['pr', 'list', '--state', 'open', '--limit', '200', '--json', 'number,files'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 20_000,
    maxBuffer: 256 * 1024 * 1024, // B-188: 200 PRs' file lists pass Node's 1 MiB default
  });
  try {
    if (r.status !== 0) throw Error();
    openPrFiles = JSON.parse(r.stdout).flatMap((pr) =>
      (pr.files ?? []).filter((f) => dirs.some((d) => f.path?.startsWith(d))).map((f) => basename(f.path)),
    );
  } catch {
    openPrFiles = null;
    process.stderr.write(
      '! new.mjs could not check open PRs (gh did not answer): an open PR may already use this ID.\n',
    );
  }
  return openPrFiles;
}

// The default branch's name: .harness.json's defaultBranch, else origin's HEAD, else main.
function defaultBranch(root) {
  try {
    const branch = JSON.parse(readFileSync(join(root, '.harness.json'), 'utf8')).defaultBranch;
    if (branch) return branch;
  } catch {
    /* no stamp: the remote's HEAD, else main */
  }
  return (
    spawnSync('git', ['-C', root, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { encoding: 'utf8' })
      .stdout?.trim()
      .replace(/^origin\//, '') || 'main'
  );
}
// B-167: the record and step files on origin's default branch (as last fetched), so a branch behind it does not take
// a number main already has; none without git or the remote branch.
function originNames(root) {
  const { records, tasks } = paths(root);
  const dirs = [records, tasks].map((d) => relative(root, d).split('\\').join('/') + '/');
  const r = spawnSync('git', ['-C', root, 'ls-tree', '--name-only', `origin/${defaultBranch(root)}`, '--', ...dirs], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024, // B-188: past Node's 1 MiB default; an overflow fails, never reads as no names
  });
  if (r.error?.code === 'ENOBUFS')
    throw Error('git ls-tree: the record and step names are over 256 MiB, too many to read');
  return r.status === 0
    ? r.stdout
        .split('\n')
        .filter(Boolean)
        .map((f) => basename(f))
    : [];
}
// B-181: the record and step files the remote branches pushed in the last 30 days and not merged add or change against
// the default branch (as last fetched), so a branch pushed without a PR keeps its IDs. A branch with no history in
// common with it (an orphan) is skipped; one git cannot read, or not reached within 5 s in all, is named, once.
let pushedFiles;
function pushedNames(root) {
  if (pushedFiles !== undefined) return pushedFiles;
  const { records, tasks } = paths(root);
  const dirs = [records, tasks].map((d) => relative(root, d).split('\\').join('/') + '/');
  const deadline = Date.now() + 5_000;
  const git = (...a) => {
    const r = spawnSync('git', ['-C', root, ...a], {
      encoding: 'utf8',
      timeout: Math.max(1, deadline - Date.now()),
      maxBuffer: 256 * 1024 * 1024, // B-188
    });
    if (r.error?.code === 'ENOBUFS') throw Error(`git ${a.join(' ')}: the output is over 256 MiB, too large to read`);
    return r;
  };
  const since = Date.now() / 1000 - 30 * 86_400;
  const base = `refs/remotes/origin/${defaultBranch(root)}`;
  const refs = git(
    'for-each-ref',
    '--no-merged',
    base,
    '--format=%(committerdate:unix) %(symref) %(refname)',
    'refs/remotes',
  );
  const unread = refs.status === 0 ? [] : ['refs/remotes'];
  const late = [];
  pushedFiles = [];
  for (const line of refs.status === 0 ? refs.stdout.split('\n').filter(Boolean) : []) {
    const [date, symref, ref] = line.split(' ');
    if (symref || ref === base || Number(date) < since) continue;
    const name = ref.replace('refs/remotes/', '');
    if (Date.now() >= deadline) {
      late.push(name);
      continue;
    }
    const diff = git('diff', '--name-only', `${base}...${ref}`, '--', ...dirs);
    if (diff.error || diff.signal) late.push(name);
    else if (/no merge base/.test(diff.stderr)) continue;
    else if (diff.status !== 0) unread.push(name);
    else
      pushedFiles.push(
        ...diff.stdout
          .split('\n')
          .filter(Boolean)
          .map((f) => basename(f)),
      );
  }
  if (unread.length)
    process.stderr.write(
      `! new.mjs could not read the pushed branches ${unread.join(', ')}: a branch without a PR may already use this ID.\n`,
    );
  if (late.length)
    process.stderr.write(
      `! new.mjs read no further pushed branches after 5 s: ${late.join(', ')}: a branch without a PR may already use this ID.\n`,
    );
  return pushedFiles;
}
// The next unused number for B or F: record sources, step files, the ledger and archive headings all count, so an ID
// is never reused; B-162: so do the record and step files open PRs add; B-181: and recently pushed branches.
export function nextId(root, kind) {
  const { records, tasks } = paths(root);
  let max = 0;
  // B-193: a name whose three characters after the prefix are not a number (F-12a.md) is skipped, as reserve_id does.
  const see = (id) =>
    id?.startsWith(kind + '-') && /^\d{3}$/.test(id.slice(2, 5)) && (max = Math.max(max, Number(id.slice(2, 5))));
  for (const dir of [records, tasks]) if (existsSync(dir)) for (const f of readdirSync(dir)) see(f);
  for (const f of openPrNames(root) ?? []) see(f);
  for (const f of pushedNames(root)) see(f);
  for (const f of originNames(root)) see(f);
  const texts = [join(root, 'docs/BACKLOG.md')];
  const archive = join(root, 'docs/archive');
  if (existsSync(archive)) for (const f of readdirSync(archive)) if (f.endsWith('.md')) texts.push(join(archive, f));
  for (const p of texts)
    if (existsSync(p)) for (const m of readFileSync(p, 'utf8').matchAll(/^#{2,4} ([BF]-\d{3})\b/gm)) see(m[1]);
  return `${kind}-${String(max + 1).padStart(3, '0')}`;
}

// F-150-T01: the number the coordinator's live index reserves (reserve_id, 🚦 Coordinator:F-034-T01), so parallel
// branches stop taking the same one. Asked only when .harness.json names the project's repository id in the
// solution (liveIndex.repo); the address and the token file come from the environment (HARNESS_INDEX_URL,
// HARNESS_INDEX_TOKEN_FILE, defaulting to the coordinator's documented ones), never from git. Without an answer, or
// with one below what this checkout already holds, the next number read here, said once.
function reservedId(root, kind, local) {
  const fallback = (why) => {
    process.stderr.write(`! new.mjs took ${local}, read here: the live index reserved no number (${why}).\n`);
    return local;
  };
  let repo;
  try {
    repo = JSON.parse(readFileSync(join(root, '.harness.json'), 'utf8')).liveIndex?.repo;
  } catch {
    /* no settings: no solution */
  }
  if (typeof repo !== 'string' || !repo) return fallback('no liveIndex.repo in .harness.json');
  const url = process.env.HARNESS_INDEX_URL || 'http://127.0.0.1:7380/mcp';
  // Review of #588: the token travels in clear over http:, so only to this machine.
  let address;
  try {
    address = new URL(url);
  } catch {
    return fallback('HARNESS_INDEX_URL is no URL');
  }
  if (address.protocol !== 'https:' && !['127.0.0.1', '[::1]', 'localhost'].includes(address.hostname))
    return fallback('HARNESS_INDEX_URL is http: and not loopback');
  const tokenFile = process.env.HARNESS_INDEX_TOKEN_FILE || join(homedir(), '.coordinator-index', 'index-token');
  let token;
  try {
    token = readFileSync(tokenFile, 'utf8').trim();
  } catch {
    return fallback(`no token file ${tokenFile}`);
  }
  // Review of #588: a file that holds no token (an .env, a key) is never sent and never printed.
  if (!/^[\x21-\x7e]+$/.test(token)) return fallback(`${tokenFile} holds no token`);
  const branch =
    spawnSync('git', ['-C', root, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024, // B-188
    }).stdout?.trim() || 'HEAD';
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'reserve_id', arguments: { repo, kind, branch, request: `new-${randomUUID()}` } },
  });
  // new.mjs is synchronous: a child process makes the one request, bounded at 10 s.
  const ask =
    'let b="";process.stdin.on("data",(d)=>(b+=d)).on("end",async()=>{try{const r=await fetch(process.argv[1],' +
    '{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+process.env.INDEX_TOKEN},' +
    'body:b,signal:AbortSignal.timeout(8000)});if(!r.ok){console.log(JSON.stringify({why:"answered "+r.status}));return}' +
    'console.log(JSON.stringify(await r.json()))}catch{console.log(JSON.stringify({why:"unreachable"}))}})';
  const r = spawnSync(process.execPath, ['-e', ask, url], {
    input: body,
    encoding: 'utf8',
    timeout: 10_000,
    env: { ...process.env, INDEX_TOKEN: token },
  });
  let answer;
  try {
    answer = JSON.parse(r.stdout);
  } catch {
    return fallback(`no answer from ${url}`);
  }
  if (answer.why) return fallback(String(answer.why));
  const id = answer.result?.structuredContent?.id;
  if (answer.result?.isError || !new RegExp(`^${kind}-\\d{3}$`).test(id ?? ''))
    return fallback(
      // Review of #588: the server's words, without control characters, so they cannot drive the terminal.
      `refused: ${String(answer.result?.content?.[0]?.text ?? answer.error?.message ?? 'no ID')
        .replace(/[\t\n\r]+/g, ' ')
        .replace(/[\x00-\x1f\x7f]/g, '')
        .slice(0, 300)}`,
    );
  if (Number(id.slice(2, 5)) < Number(local.slice(2, 5))) return fallback(`it gave ${id}, already taken here`);
  return id;
}

// B-150: the areas docs/areas.json lists, or null when the project plans without them.
function areaIds(root) {
  try {
    const ids = JSON.parse(readFileSync(join(root, 'docs/areas.json'), 'utf8')).areas.map((a) => a.id);
    return ids.length ? ids : null;
  } catch {
    return null;
  }
}
// The step's area: --area, else (inherit) its record's other steps' newest, checked against docs/areas.json.
function areaOf(root, o, inherited) {
  const ids = areaIds(root);
  const area = o.area?.at(-1);
  if (area !== undefined && ids && !ids.includes(area))
    throw Error(`--area is one of docs/areas.json's areas: ${ids.join(', ')}`);
  const areas = area !== undefined ? [area] : inherited;
  if (!areas?.length && ids) throw Error(`--area is required (one of docs/areas.json's areas: ${ids.join(', ')})`);
  return areas;
}

// F-138-T01: --marks "<kind>: <label>" (a rule, format, process, release or tool change a trend chart marks).
function marksOf(value) {
  const m = /^([a-z]+):\s*(.*)$/.exec(value ?? '');
  const marks = m && { kind: m[1], label: m[2].trim() };
  if (!marks || !validMarks(marks))
    throw Error(
      `--marks is "<kind>: <label>", the kind one of ${MARK_KINDS.join(', ')}, the label one line of 120 characters at most, without |`,
    );
  return marks;
}

export function step(root, parent, args, date = today()) {
  const o = options(args, ['title', 'goal', 'acceptance', 'depends', 'hours', 'category', 'area', 'marks']);
  const marks = o.marks && marksOf(o.marks.at(-1));
  const { records, tasks } = paths(root);
  // F-127-T01: the step's kind of work; required once the project records workItems.categoryRequired.
  const category = o.category?.at(-1);
  if (category === undefined && settings(root)?.categoryRequired)
    throw Error(`--category is required (one of ${TASK_CATEGORIES.join(', ')})`);
  if (category !== undefined && !TASK_CATEGORIES.includes(category))
    throw Error(`--category is one of ${TASK_CATEGORIES.join(', ')}`);
  if (!/^[BF]-\d{3}$/.test(parent) || !existsSync(join(records, parent + '.md')))
    throw Error(`No record ${parent} to add a step to`);
  const taken = existsSync(tasks) ? readdirSync(tasks).filter((f) => f.startsWith(parent + '-T')) : [];
  // B-162: a step number an open PR adds is taken too (its area is not inherited: that step is not on this branch);
  // B-181: so is one a recently pushed branch adds.
  const pending = [...(openPrNames(root) ?? []), ...pushedNames(root)].filter(
    (f) => /^[BF]-\d{3}-T\d{2}\.json$/.test(f) && f.startsWith(parent + '-T'),
  );
  const inherited = taken
    .sort()
    .map((f) => {
      try {
        return JSON.parse(readFileSync(join(tasks, f), 'utf8')).areas;
      } catch {
        return undefined;
      }
    })
    .filter((a) => Array.isArray(a) && a.length)
    .at(-1);
  const areas = areaOf(root, o, inherited);
  const numbers = [...taken, ...pending].map((f) => Number(f.slice(7, 9)));
  const next = numbers.length ? Math.max(...numbers) + 1 : 1;
  // B-147: a step ID has two digits (T01..T99), so a record holds at most 99 steps.
  if (next > 99)
    throw Error(
      `${parent} has used its 99 step numbers: continue in a new record (node tools/new.mjs record …) that names ${parent}`,
    );
  const id = `${parent}-T${String(next).padStart(2, '0')}`;
  const hours = hoursOf(o);
  const task = {
    version: 1,
    id,
    parent,
    title: one(o, 'title'),
    goal: one(o, 'goal', o.title?.at(-1)),
    status: 'planned',
    acceptance: o.acceptance ?? [one(o, 'acceptance')],
    dependsOn: o.depends ?? [],
    resources: ['AGENTS.md'],
    capabilities: ['bounded-edit'],
    privacy: 'Neutral content only; no secrets, tokens or personal data in Git. Fixtures are invented.',
    validation: ['The checks in AGENTS.md, "Checks before you finish"; CI'],
    escalation: ['Material scope growth or effort increase goes to the owner before adoption'],
    effort: {
      size: size(hours),
      estimate: `${hours} h agent`,
      basis: `Estimated ${date} at agent speed. Not a measurement.`,
      reviewed: date,
      agentHours: hours,
    },
    ...(category === undefined ? {} : { category }),
    ...(marks ? { marks } : {}),
    prs: [],
    ...(areas?.length ? { areas } : {}),
  };
  const file = join(tasks, id + '.json');
  if (existsSync(file)) throw Error(`${file} exists`);
  writeFileSync(file, JSON.stringify(task, null, 2) + '\n');
  return { id, file };
}

// F-163-T01: add to an existing step's acceptance (a dated line), prs ({pr, note}) and status, and nothing else in its file.
const STEP_STATUSES = ['planned', 'ready', 'implemented', 'verified', 'closed'];
export function accept(root, id, args, date = localDate(Date.now())) {
  const o = options(args, ['text', 'pr', 'pr-note', 'status']);
  const file = join(paths(root).tasks, id + '.json');
  if (!TASK.test(id) || !existsSync(file)) throw Error(`No step ${id} to accept on`);
  const text = o.text && one(o, 'text').trim();
  if (/[\r\n]/.test(text)) throw Error('--text is one line');
  const line = `${date}, ${text}`;
  if (line.length > 2000) throw Error('--text is too long: 2,000 characters at most, the date included');
  const status = o.status && one(o, 'status');
  if (status && !STEP_STATUSES.includes(status)) throw Error(`--status is one of ${STEP_STATUSES.join(', ')}`);
  if (o.pr && !/^[1-9]\d*$/.test(one(o, 'pr'))) throw Error('--pr is a number');
  const pr = o.pr && Number(one(o, 'pr'));
  if (o['pr-note'] && !o.pr) throw Error('--pr-note needs --pr');
  if (!text && !o.pr && !status) throw Error('accept needs --text, --pr or --status');
  // the catalog's own rules decide, once on the repository as it is and once with this step's change, before anything is
  // written: a step that is already invalid is named, never taken for this one
  const check = (what, edits) => {
    try {
      taskCatalog(root, settings(root), edits);
    } catch (e) {
      throw Error(`${what}: ${e.message}`);
    }
  };
  check('Nothing is changed, the task catalog is already invalid');
  const before = readFileSync(file, 'utf8');
  const task = JSON.parse(before);
  if (JSON.stringify(task, null, 2) + '\n' !== before)
    throw Error(`${file} is not in the two-space format new.mjs writes: other lines would change, edit it by hand`);
  if (pr && (task.prs ?? []).some((p) => p.pr === pr)) throw Error(`PR ${pr} is already listed on ${id}`);
  if (text && task.acceptance.includes(line)) throw Error(`"${line}" is already in the acceptance of ${id}`);
  if (text) task.acceptance = [...task.acceptance, line];
  if (pr) task.prs = [...(task.prs ?? []), { pr, ...(o['pr-note'] ? { note: one(o, 'pr-note') } : {}) }];
  if (status) task.status = status;
  check(`${id} is left unchanged`, { [id + '.json']: task });
  if (readFileSync(file, 'utf8') !== before) throw Error(`${id} changed meanwhile: run accept again`);
  writeFileSync(file, JSON.stringify(task, null, 2) + '\n');
  return { id, file };
}

// F-129-T02: the open steps a new step may repeat, to read now; check:overlap shows them again on the PR.
function showNeighbours(id, args) {
  showExisting(process.cwd(), args);
  // A step file another tool left malformed is skipped by load(); check:work names it.
  const { steps } = load(pathToFileURL(process.cwd() + '/'));
  const made = steps.find((s) => s.id === id);
  const near = made ? neighbours(steps, [made]).get(id).slice(0, NEIGHBOURS) : [];
  if (near.length) console.log('Nearest open steps to read (a relates note settles one this repeats):');
  for (const { step: s, score } of near) console.log(`  ${s.id}  ${score.toFixed(2)}  ${s.title}`);
}

// A record and its first step (every record has a T01 step); its next action reads "from tasks".
export function record(root, kind, args, date = today()) {
  if (!['B', 'F'].includes(kind)) throw Error('record takes B (bug) or F (feature)');
  const o = options(args, [
    'title',
    'priority',
    'human',
    'issue',
    'reproduce',
    'check',
    'next',
    'step',
    'hours',
    'category',
    'area',
    'marks',
  ]);
  const priority = one(o, 'priority', 'P3');
  if (!PRIORITY[priority]) throw Error('--priority is P1, P2 or P3');
  const human = one(o, 'human', 'No');
  if (!HUMAN.includes(human)) throw Error(`--human is one of ${HUMAN.join(', ')}`);
  const title = one(o, 'title').trim().replace(/\s+/g, ' ');
  if (title.includes('|'))
    throw Error('A record title cannot contain | (the ledger reads the title up to the first table)');
  const id = reservedId(root, kind, nextId(root, kind));
  const hours = hoursOf(o);
  const stepTitle = one(o, 'step', title);
  const category = o.category ? ['--category', one(o, 'category')] : [];
  // F-127-T01: refuse a missing or unknown category before writing the record.
  if (!category.length && settings(root)?.categoryRequired)
    throw Error(`--category is required (one of ${TASK_CATEGORIES.join(', ')})`);
  if (category.length && !TASK_CATEGORIES.includes(category[1]))
    throw Error(`--category is one of ${TASK_CATEGORIES.join(', ')}`);
  const marks = o.marks ? ['--marks', one(o, 'marks')] : [];
  if (marks.length) marksOf(marks[1]); // F-138-T01: refused before the record is written
  // B-150: refuse a missing or unknown area before writing the record; its first step takes it.
  const area = (areaOf(root, o) ?? []).flatMap((a) => ['--area', a]);
  // F-125-T05: once the repository keeps a record as JSON, a new one is JSON and prose too, so the forms do not mix.
  const dir = paths(root).records;
  if (existsSync(dir) && readdirSync(dir).some((f) => /^[BF]-\d{3}\.json$/.test(f))) {
    if (human !== 'No')
      throw Error(
        "--human: a JSON record's owner part comes from its steps; record it as a step with effort.ownerKind",
      );
    // Each value is one line, as migrate writes it, and holds nothing check:work refuses in prose.
    const prose = {};
    for (const key of ['issue', 'reproduce', 'check', 'next']) {
      const value = (key === 'next' ? one(o, key, `opened; first step ${id}-T01.`) : one(o, key))
        .trim()
        .replace(/\s*\n\s*/g, ' ');
      const outsideCode = value.replace(/\\`/g, '').replace(/`[^`\n]*`/g, '');
      if (/^\|/.test(value) || /Human action required/.test(value) || /<details>/.test(outsideCode))
        throw Error(`--${key} holds what a JSON record's prose refuses (a leading |, a status line or <details>)`);
      prose[key] = value;
    }
    const file = join(dir, id + '.md');
    if (existsSync(file)) throw Error(`${file} exists`);
    const data = {
      version: 1,
      id,
      kind: kind === 'B' ? 'bug' : 'feature',
      title,
      priority,
      opened: date,
      reviewed: date,
    };
    const text =
      `# ${id}\n\n## Issue\n\n${prose.issue}\n\n## Reproduce\n\n${prose.reproduce}\n\n` +
      `## Check\n\n${prose.check}\n\n## Notes\n\n${date}: ${prose.next}\n`;
    writeFileSync(join(dir, id + '.json'), JSON.stringify(data, null, 2) + '\n');
    writeFileSync(file, text);
    const first = step(
      root,
      id,
      ['--title', stepTitle, '--acceptance', one(o, 'check'), '--hours', String(hours), ...category, ...marks, ...area],
      date,
    );
    return { id, file, step: first.id };
  }
  const text = `### ${id}

**${title}**

| Signal | Priority | Status | Effort |
|:---:|---|---|---|
| 🔴 | ${PRIORITY[priority]} | Open | ${effortCell[size(hours)]} |

${human === 'No' ? '💻' : '🧑'} **→ Human action required: ${human}**<br />Next: from tasks.

| | |
|---|---|
| **Issue** | ${cell(one(o, 'issue'))} |
| **Reproduce** | ${cell(one(o, 'reproduce'))} |
| **Check** | ${cell(one(o, 'check'))} |

<details>
<summary>Next action, estimates and evidence</summary>

**Next action / closure evidence:** ${date}: ${one(o, 'next', `opened; first step ${id}-T01.`).trim()}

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
  const file = join(paths(root).records, id + '.md');
  if (existsSync(file)) throw Error(`${file} exists`);
  writeFileSync(file, text);
  const first = step(
    root,
    id,
    ['--title', stepTitle, '--acceptance', one(o, 'check'), '--hours', String(hours), ...category, ...marks, ...area],
    date,
  );
  return { id, file, step: first.id };
}

// A PR description (F-119-T03): the records it changes, what changed, the evidence, the owner's words and what a
// reviewer checks, signed by the agent. Printed for `gh pr create --body-file -` or `work:pr -- … --body-file -`.
const PLACEHOLDER = /(?<!["“`'])\bthis PR\b(?!["”`'])/i;
const ITEM = /^(?:[a-z][a-z0-9-]*:)?[BF]-\d{3}(?:-T\d{2})?$/;
export function checkPrBody(text) {
  const problems = [];
  if (!/^Records: \S/m.test(text)) problems.push('no Records line naming the backlog items');
  if (!/^- Test: |^- No test: /m.test(text)) problems.push('no evidence line (Test: or No test:)');
  if (PLACEHOLDER.test(text)) problems.push('"this PR" placeholder: name the PR by its number');
  if (!/^🤖 Generated with \S/m.test(text)) problems.push('not signed with the agent that produced it');
  return problems;
}
export function pr(args) {
  const o = options(args, ['ids', 'summary', 'change', 'test', 'no-test', 'owner', 'verify', 'review', 'agent']);
  const ids = one(o, 'ids')
    .split(',')
    .map((s) => s.trim());
  const bad = ids.find((id) => !ITEM.test(id));
  if (bad) throw Error(`--ids takes record or step IDs (B-001, F-002-T03, repo:F-004): ${bad}`);
  if (!o.test && !o['no-test']) throw Error('--test <file or name> or --no-test <reason and manual check> is required');
  const list = (k, label = '') => (o[k] ?? []).map((v) => `- ${label}${v.trim()}`);
  const text = [
    one(o, 'summary').trim(),
    '',
    `Records: ${ids.join(', ')}`,
    '',
    ...(o.change ? ['Changes:', ...list('change'), ''] : []),
    'Evidence:',
    ...list('test', 'Test: '),
    ...list('no-test', 'No test: '),
    ...list('review', 'Review: '),
    '',
    ...(o.owner ? [`Owner: ${o.owner.map((v) => v.trim()).join('; ')}`, ''] : []),
    ...(o.verify ? ['To check:', ...list('verify'), ''] : []),
    `🤖 Generated with ${one(o, 'agent')}`,
    '',
  ].join('\n');
  const problems = checkPrBody(text);
  if (problems.length) throw Error(problems.join('; '));
  return text;
}

// The standard rules a coordinating agent pastes into a sub-agent's prompt (F-119-T04). Every line is a requirement
// of AGENTS.md or parallel work; checkBrief names a missing one.
export const BRIEF_RULES = [
  'Work in your own git worktree created from origin/main after `git fetch`; never edit the primary checkout.',
  'Install with `npm ci --prefer-offline`; never symlink node_modules. Run a test suite, a build or a browser run as `node tools/heavy.mjs -- <command>`, one at a time on this machine; locally only the tests your change touches, the whole suite is for CI.',
  // F-147-T01: idle installs in parallel worktrees filled a disk; each lane frees its own.
  "Once your work is committed and pushed, delete your worktree's installs and build output (node_modules, dist, .angular/cache and the like); remove the worktree itself once its branch is merged.",
  'Never touch live services or their install folders.',
  'Never print or commit secrets, tokens or personal data.',
  'A bug fix starts with a committed test that fails without the fix; never edit that test to pass.',
  'Open the PR against main and name it by its number in the records it touches; push that before the checks finish.',
  'Never merge with a failing or pending check, never force-push, never change repository settings.',
  'Poll slowly (GitHub API rate limit): at most every 5 minutes.',
  'Re-run a job cancelled for runner capacity once; any other failure is yours to read and fix.',
  'Stop every process you started (tests, watchers, servers, landers) before you end and before removing a worktree.',
];
const LAND =
  'Land only when every check has passed: `node tools/merge-when-green.mjs <PR> --every 300`; then delete the branch and remove the worktree.';
const READY =
  'Stop at ready: push, open the PR with its evidence and do not merge it; the lander merges it and removes your worktree when it is clean, so leave nothing uncommitted there and stop your processes in it. While it waits, do not update it from `main` or rerun its checks (beyond the one rerun of a job cancelled for runner capacity): the lander does both.';
export function checkBrief(text) {
  return [...BRIEF_RULES, [LAND, READY]]
    .filter((r) => (Array.isArray(r) ? !r.some((x) => text.includes(x)) : !text.includes(r)))
    .map((r) => 'missing rule: ' + (Array.isArray(r) ? 'land or stop at ready' : r));
}
export function brief(args) {
  const o = options(args, ['repo', 'task', 'land', 'report']);
  const land = one(o, 'land', 'no');
  if (!['yes', 'no'].includes(land)) throw Error('--land is yes or no');
  const text = [
    `Repository: ${one(o, 'repo')}`,
    `Task: ${one(o, 'task').trim()}`,
    '',
    'Rules:',
    ...BRIEF_RULES.map((r) => '- ' + r),
    '- ' + (land === 'yes' ? LAND : READY),
    '',
    `Report: ${one(o, 'report', 'PRs and their states, what is left, in under 10 lines.').trim()}`,
    '',
  ].join('\n');
  const problems = checkBrief(text);
  if (problems.length) throw Error(problems.join('; '));
  return text;
}

// A decision page (F-119-T05; docs/decisions/README.md, "Shape"): context, the decision with who and when, rejected
// options, what it supersedes and the date; written to docs/decisions/<subject>.md and listed in the README's index.
const SUBJECT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const sections = (text) => {
  const out = {};
  for (const m of text.matchAll(/^## (.+)\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)) out[m[1].trim()] = m[2].trim();
  return out;
};
export function checkDecision(text) {
  const s = sections(text);
  const problems = [];
  if (!/^# \S/.test(text)) problems.push('no title');
  for (const k of ['Context', 'Decision', 'Rejected options', 'Supersedes', 'Date'])
    if (!s[k]) problems.push(`no ${k} section`);
  if (s.Decision && !/Decided by .+, \d{4}-\d{2}-\d{2}\./.test(s.Decision))
    problems.push('the Decision section does not say who decided and when (Decided by …, YYYY-MM-DD.)');
  return problems;
}
export function decision(root, args, date = today()) {
  const o = options(args, ['subject', 'title', 'context', 'decision', 'by', 'rejected', 'supersedes']);
  const subject = one(o, 'subject');
  if (!SUBJECT.test(subject)) throw Error('--subject is lowercase kebab, as in --subject ledger-format');
  if (!o.rejected) throw Error('--rejected is required: each option that lost and why');
  const title = one(o, 'title').trim();
  const text = [
    `# ${title}`,
    '',
    '## Context',
    '',
    one(o, 'context').trim(),
    '',
    '## Decision',
    '',
    `${one(o, 'decision').trim()} Decided by ${one(o, 'by').trim()}, ${date}.`,
    '',
    '## Rejected options',
    '',
    ...o.rejected.map((r) => `- ${r.trim()}`),
    '',
    '## Supersedes',
    '',
    one(o, 'supersedes', 'Nothing.').trim(),
    '',
    '## Date',
    '',
    date,
    '',
  ].join('\n');
  const problems = checkDecision(text);
  if (problems.length) throw Error(problems.join('; '));
  const dir = join(root, 'docs/decisions');
  const file = join(dir, `${subject}.md`);
  if (existsSync(file)) throw Error(`${file} exists`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, text);
  const index = join(dir, 'README.md');
  if (existsSync(index)) {
    const head = '| --- | --- | --- |\n';
    const readme = readFileSync(index, 'utf8');
    const at = readme.indexOf(head);
    if (at >= 0) {
      const end = readme.indexOf('\n\n', at);
      const cut = end < 0 ? readme.length : end + 1;
      writeFileSync(
        index,
        `${readme.slice(0, cut)}| [${cell(title)}](${subject}.md) | ${date} | Current |\n${readme.slice(cut)}`,
      );
    }
  }
  return { file };
}

// An evaluation report (F-119-T06): the question, the setup, a results table, the reading and the sources; written to
// docs/evaluations/<date>-<subject>.md.
const cellsOf = (line) =>
  line
    .trim()
    .slice(1, -1)
    .split(/(?<!\\)\|/).length;
export function checkEvaluation(text) {
  const s = sections(text);
  const problems = [];
  if (!/^# \S/.test(text)) problems.push('no title');
  for (const k of ['Question', 'Setup', 'Results', 'Reading', 'Sources']) if (!s[k]) problems.push(`no ${k} section`);
  const rows = (s.Results ?? '').split('\n').filter((l) => l.startsWith('|'));
  if (s.Results && rows.length < 3) problems.push('the Results section has no table with a row');
  for (const r of rows.slice(2))
    if (cellsOf(r) !== cellsOf(rows[0]))
      problems.push(`a Results row has ${cellsOf(r)} cells, the header ${cellsOf(rows[0])}`);
  if (s.Sources && !/^- \S/m.test(s.Sources)) problems.push('the Sources section lists no source');
  return problems;
}
export function evaluation(root, args, date = today()) {
  const o = options(args, ['subject', 'title', 'question', 'setup', 'columns', 'row', 'reading', 'source']);
  const subject = one(o, 'subject');
  if (!SUBJECT.test(subject)) throw Error('--subject is lowercase kebab, as in --subject pnpm-trial');
  const columns = one(o, 'columns').split(';');
  if (!o.row) throw Error('--row is required: one per table row, cells separated by ;');
  if (!o.source) throw Error('--source is required: each source the reading rests on');
  const rows = o.row.map((r) => r.split(';'));
  const bad = rows.find((r) => r.length !== columns.length);
  if (bad) throw Error(`--row "${bad.join(';')}" has ${bad.length} cells, --columns ${columns.length}`);
  const line = (cells) => `| ${cells.map(cell).join(' | ')} |`;
  const text = [
    `# ${one(o, 'title').trim()}, ${date}`,
    '',
    '## Question',
    '',
    one(o, 'question').trim(),
    '',
    '## Setup',
    '',
    one(o, 'setup').trim(),
    '',
    '## Results',
    '',
    line(columns),
    `|${columns.map(() => '---|').join('')}`,
    ...rows.map(line),
    '',
    '## Reading',
    '',
    one(o, 'reading').trim(),
    '',
    '## Sources',
    '',
    ...o.source.map((x) => `- ${x.trim()}`),
    '',
  ].join('\n');
  const problems = checkEvaluation(text);
  if (problems.length) throw Error(problems.join('; '));
  const dir = join(root, 'docs/evaluations');
  const file = join(dir, `${date}-${subject}.md`);
  if (existsSync(file)) throw Error(`${file} exists`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, text);
  return { file };
}

// An owner check page (F-119-T07; human-action.md): copy-paste steps, each naming the machine it runs on, with the
// expected result after it; with nothing to run, what to look at and what it should show. Printed: save it where the
// record's human-action line links it.
export function checkOwnerCheck(text) {
  const steps = [...text.matchAll(/^## (\d+)\. .*\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)];
  if (!steps.length) return ['no steps (## 1. On <machine>, or ## 1. Look)'];
  return steps
    .filter(([, , body]) => !/^(?:```[\w+-]*\n[\s\S]*?\n```|Look at: .+)\n\nExpected: \S/m.test(body))
    .map(([, n]) => `step ${n} has no Expected: line after its block`);
}
export function ownerCheck(args) {
  const o = options(args, ['title', 'on', 'run', 'expect', 'look']);
  const runs = o.run ?? [];
  const expect = o.expect ?? [];
  if (!runs.length && !o.look) throw Error('--run (with --on) or --look is required');
  if ((o.on ?? []).length !== runs.length) throw Error('each --run needs its --on <machine>');
  if (expect.length !== runs.length + (o.look ?? []).length) throw Error('each --run and --look needs its --expect');
  if (runs.some((r) => r.includes('```'))) throw Error('a --run cannot contain ``` (it would end the block)');
  const steps = [
    ...runs.map(
      (r, i) => `## ${i + 1}. On ${o.on[i].trim()}\n\n\`\`\`\n${r.trim()}\n\`\`\`\n\nExpected: ${expect[i].trim()}`,
    ),
    ...(o.look ?? []).map(
      (l, i) =>
        `## ${runs.length + i + 1}. Look\n\nLook at: ${l.trim()}\n\nExpected: ${expect[runs.length + i].trim()}`,
    ),
  ];
  const text = [`# ${one(o, 'title').trim()}`, '', ...steps.flatMap((x) => [x, '']), '']
    .join('\n')
    .replace(/\n+$/, '\n');
  const problems = checkOwnerCheck(text);
  if (problems.length) throw Error(problems.join('; '));
  return text;
}

// An audit report and its scope manifest (F-119-T08; audit.md, "Dated outputs"): docs/audits/<date>-<topic>.md with
// every section the report includes, and the .audit.json with each area's result, evidence and limits left empty, so
// check:audits refuses the pair until the review is written: the generator never claims a review, and the review
// time is the reviewer's (--reviewed), never the time the skeleton was made.
const AUDIT_SECTIONS = [
  'Baseline',
  'Scope and method',
  'Results',
  'Findings',
  'Recommendations',
  'Backlog references',
  'Checks performed',
  'Deferred work',
  'Limits',
];
const TO_WRITE = '_To write._';
export function checkAuditReport(text) {
  const s = sections(text);
  return AUDIT_SECTIONS.flatMap((k) =>
    !s[k] ? [`no ${k} section`] : s[k].includes(TO_WRITE) ? [`${k} is not written yet`] : [],
  );
}
export function audit(root, args, now = Date.now()) {
  const o = options(args, ['topic', 'baseline', 'areas', 'reviewed']);
  const topic = one(o, 'topic');
  if (!SUBJECT.test(topic)) throw Error('--topic is lowercase kebab, as in --topic harness-review');
  const baseline = one(o, 'baseline');
  if (!/^[0-9a-f]{40}$/.test(baseline)) throw Error('--baseline is the full commit SHA reviewed');
  const areas = o.areas ? one(o, 'areas').split(',') : AUDIT_AREAS;
  const unknown = areas.filter((a) => !AUDIT_AREAS.includes(a));
  if (unknown.length || new Set(areas).size !== areas.length)
    throw Error(`--areas takes distinct areas of ${AUDIT_AREAS.join(', ')}`);
  const kind = areas.length === AUDIT_AREAS.length ? 'full' : 'scoped';
  // the actual review time (audit.md), as check:audits reads it: an ISO time in UTC with milliseconds, not in the future
  const reviewed = one(o, 'reviewed');
  const time = Date.parse(reviewed);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== reviewed || time > now + 60000)
    throw Error('--reviewed is the actual review time, as 2026-01-02T10:30:00.000Z, not in the future');
  const name = `docs/audits/${reviewed.slice(0, 10)}-${topic}`;
  const body = {
    Baseline: `Commit \`${baseline}\`; ${kind} audit (${areas.join(', ')}).`,
    Results: [
      '| Area | Result | Evidence | Limits |',
      '|---|---|---|---|',
      ...areas.map((a) => `| ${a} | ${TO_WRITE} | ${TO_WRITE} | ${TO_WRITE} |`),
    ].join('\n'),
  };
  const text = [
    `# Audit: ${topic}, ${reviewed.slice(0, 10)}`,
    '',
    ...AUDIT_SECTIONS.flatMap((k) => [`## ${k}`, '', body[k] ?? TO_WRITE, '']),
  ].join('\n');
  const report = join(root, `${name}.md`),
    manifest = join(root, `${name}.audit.json`);
  for (const f of [report, manifest]) if (existsSync(f)) throw Error(`${f} exists`);
  mkdirSync(join(root, 'docs/audits'), { recursive: true });
  writeFileSync(report, text);
  const empty = { result: '', evidence: '', limits: '' };
  writeFileSync(
    manifest,
    JSON.stringify(
      {
        schemaVersion: 1,
        kind,
        reviewed,
        baseline,
        report: `${name}.md`,
        areas: Object.fromEntries(
          areas.map((a) => [a, { ...empty, ...(a === 'documentation' ? { readme: '' } : {}) }]),
        ),
        findings: [],
      },
      null,
      2,
    ) + '\n',
  );
  return { report, manifest };
}

// A release change (F-119-T09): VERSION, the dated CHANGELOG entry on top, package.json and package-lock.json, the
// .harness.json version when it is this repository's own release stamp (it equals the old VERSION, as in the
// template), and with --record a dated line in that record. Tag and publish stay after the merge.
const semver = (v) => (/^\d+\.\d+\.\d+$/.test(v) ? v.split('.').map(Number) : null);
const newer = (a, b) => {
  const i = a.findIndex((x, k) => x !== b[k]);
  return i >= 0 && a[i] > b[i];
};
const ENTRY = /^## (\d+\.\d+\.\d+), \d{4}-\d{2}-\d{2}$/m;
export function checkRelease(root) {
  const version = readFileSync(join(root, 'VERSION'), 'utf8').trim();
  const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
  const top = ENTRY.exec(changelog);
  const problems = [];
  if (top?.[1] !== version)
    problems.push(`VERSION ${version} but the newest CHANGELOG entry is ${top?.[1] ?? 'missing'}`);
  else if (!/^- \*\*\S/m.test(changelog.slice(top.index).split(/\n## /)[0]))
    problems.push(`the ${version} entry has no bold headline (- **…**)`);
  const pkg = join(root, 'package.json');
  if (existsSync(pkg) && JSON.parse(readFileSync(pkg, 'utf8')).version !== version)
    problems.push(`VERSION ${version} but package.json names another`);
  return problems;
}
export function release(root, args, date = today(), time = utcTime()) {
  // Every input and file is read and checked first; nothing is written until all of it is valid.
  const o = options(args, ['version', 'headline', 'summary', 'record']);
  const version = one(o, 'version');
  const headline = one(o, 'headline').trim();
  const summary = one(o, 'summary').trim();
  const old = readFileSync(join(root, 'VERSION'), 'utf8').trim();
  const [a, b] = [semver(version), semver(old)];
  if (!a || !b || !newer(a, b)) throw Error(`--version must be X.Y.Z, newer than ${old}`);
  const record = o.record ? one(o, 'record') : null;
  const out = new Map();
  const lead = '**Next action / closure evidence:** ';
  if (record) {
    const file = join(paths(root).records, `${record}.md`);
    if (!existsSync(file)) throw Error(`No record ${record}`);
    const text = readFileSync(file, 'utf8');
    const said = `${date}: release ${version} prepared (VERSION, CHANGELOG).`;
    // B-189-T03: a record kept as JSON takes the line as a note fragment (it was the first line of its ## Notes).
    if (existsSync(join(paths(root).records, `${record}.json`))) {
      const line = said.slice(date.length + 2);
      out.set(
        join(root, noteFile(root, record, line, date, time, `release-${version.replaceAll('.', '-')}-prepared`)),
        line + '\n',
      );
    } else if (!text.includes(lead)) throw Error(`${record} has no Next action / closure evidence line`);
    else
      out.set(
        file,
        text.replace(lead, () => `${lead}${said} `),
      );
  }
  const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
  const at = ENTRY.exec(changelog)?.index ?? changelog.length;
  const entry = `## ${version}, ${date}\n\n- **${headline}**${record ? ` (${record})` : ''}. ${summary}\n\n`;
  out.set(join(root, 'CHANGELOG.md'), changelog.slice(0, at) + entry + changelog.slice(at));
  out.set(join(root, 'VERSION'), version + '\n');
  const json = (f, set) => {
    if (!existsSync(join(root, f))) return;
    const d = JSON.parse(readFileSync(join(root, f), 'utf8'));
    if (set(d)) out.set(join(root, f), JSON.stringify(d, null, 2) + '\n');
  };
  json('package.json', (d) => (d.version = version));
  json('package-lock.json', (d) => {
    d.version = version;
    if (d.packages?.['']) d.packages[''].version = version;
    return true;
  });
  json('.harness.json', (d) => d.version === old && (d.version = version));
  for (const [file, text] of out) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  // the lists projects compare themselves with carry the version too (F-173)
  const lists = join(root, 'tools/harness-files.mjs');
  if (existsSync(lists)) {
    const r = spawnSync(process.execPath, [lists], { cwd: root, encoding: 'utf8' });
    if (r.status !== 0) throw Error(`tools/harness-files.mjs failed: ${r.stderr}`);
  }
}

// A night run script (F-119-T10): wait for the start, stay awake until the deadline, stop what an earlier run left, a
// fresh worktree from origin/main, each stage only when it can end in time, one log. Save it outside the scratch space.
const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export function checkNight(text) {
  const problems = [];
  if (!/caffeinate/.test(text)) problems.push('no caffeinate (keeps the machine awake until the deadline)');
  if (!/^DEADLINE=/m.test(text)) problems.push('no deadline');
  if (!/^while \[ "\$\(date \+%s\)" -lt "\$START" \]/m.test(text)) problems.push('no wait for the start time');
  if (!/^# Cleanup\n\S/m.test(text)) problems.push('no cleanup of what an earlier run left');
  if (!/worktree add -q --detach "\$WORK" origin\/main/.test(text)) problems.push('no fresh worktree from origin/main');
  const stages = /^# Stages\n([\s\S]*?)^# End$/m.exec(text)?.[1].split('\n').filter(Boolean) ?? [];
  if (!stages.length) problems.push('no stages');
  if (stages.some((l) => !l.startsWith('stage ')))
    problems.push('a stage runs outside the stage function (no deadline check or log)');
  return problems;
}
export function night(args) {
  const o = options(args, ['name', 'repo', 'start', 'deadline', 'cleanup', 'log', 'stage', 'minutes', 'run']);
  const name = one(o, 'name');
  if (!SUBJECT.test(name)) throw Error('--name is lowercase kebab, as in --name night-12-05');
  const deadline = one(o, 'deadline');
  const start = o.start ? one(o, 'start') : null;
  for (const [k, v] of [
    ['--deadline', deadline],
    ['--start', start],
  ])
    if (v !== null && !CLOCK.test(v)) throw Error(`${k} is HH:MM`);
  const stages = o.stage ?? [];
  if (!stages.length) throw Error('--stage NAME --minutes M --run CMD is required, once per stage');
  if ((o.minutes ?? []).length !== stages.length || (o.minutes ?? []).some((m) => !(Number(m) > 0)))
    throw Error('each --stage needs --minutes, a positive number: how long it may run');
  if ((o.run ?? []).length !== stages.length) throw Error('each --stage needs its --run command');
  const text = [
    '#!/usr/bin/env bash',
    `# Night run ${name}, generated by tools/new.mjs night (F-119-T10).`,
    'set -u',
    `LOG=${sh(one(o, 'log', 'night.log'))}`,
    `log() { printf '%s %s\\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >> "$LOG"; }`,
    '# next HH:MM AFTER: the first time at HH:MM not before AFTER (epoch seconds)',
    `next() { node -e 'const [h, m] = process.argv[1].split(":"); const after = Number(process.argv[2]); const d = new Date(after * 1000); d.setHours(+h, +m, 0, 0); if (d / 1000 < after) d.setDate(d.getDate() + 1); console.log(Math.floor(d / 1000));' "$1" "$2"; }`,
    start ? `START=$(next ${start} "$(date +%s)")` : 'START=$(date +%s)',
    `DEADLINE=$(next ${deadline} "$START")`,
    `log "night ${name}: queued"`,
    'if command -v caffeinate > /dev/null; then',
    '  caffeinate -dimsu -t $((DEADLINE - $(date +%s) + 1800)) &',
    '  AWAKE=$!',
    'fi',
    'while [ "$(date +%s)" -lt "$START" ]; do sleep 60; done',
    '# Cleanup',
    `{ ${one(o, 'cleanup').trim()}; } >> "$LOG" 2>&1`,
    `REPO=${sh(one(o, 'repo'))}`,
    `WORK="${jobFolder(one(o, 'repo')).replace(/(["$`\\])/g, '\\$1')}/night-${name}-$(date +%Y%m%d-%H%M)"`,
    'mkdir -p "$(dirname "$WORK")" && test ! -e "$WORK" && git -C "$REPO" fetch -q origin && git -C "$REPO" worktree add -q --detach "$WORK" origin/main && cd "$WORK" || {',
    '  log "stop: no fresh worktree at $WORK"',
    '  exit 1',
    '}',
    'stage() {',
    '  local name=$1 minutes=$2',
    '  if [ $(($(date +%s) + minutes * 60)) -gt "$DEADLINE" ]; then',
    '    log "skip $name: it cannot end before the deadline"',
    '    return 0',
    '  fi',
    '  log "start $name"',
    '  bash -c "$3" >> "$LOG" 2>&1',
    '  log "end $name: exit $?"',
    '}',
    '# Stages',
    ...stages.map((s, i) => `stage ${sh(s.trim())} ${Number(o.minutes[i])} ${sh(o.run[i].trim())}`),
    '# End',
    `log "night ${name}: done; the worktree $WORK stays for review"`,
    'if [ -n "${AWAKE:-}" ]; then kill "$AWAKE" 2> /dev/null; fi',
    '',
  ].join('\n');
  const problems = checkNight(text);
  if (problems.length) throw Error(problems.join('; '));
  return text;
}

// A handoff note (F-119-T11; task-context.md, "Preserve the handoff before a transition"): what an agent leaves when it
// stops. Every list is stated, "none" included, so a missing line never reads as nothing left. Printed.
const HANDOFF = [
  ['branch', 'Branch and uncommitted changes'],
  ['goal', 'Goal, acceptance and accepted decisions (with source links)'],
  ['worktree', 'Worktrees'],
  ['pr', 'Open PRs'],
  ['running', 'Running (landers, servers, watchers)'],
  ['checks', 'Checks run and their results'],
  ['remaining', 'Remaining checks'],
  ['claims', 'Claims, leases, pending approvals and uncertain external effects'],
  ['limits', 'Privacy and cost limits'],
  ['next', 'Next'],
  ['blocker', 'Blockers'],
];
export function checkHandoff(text) {
  const problems = ['Repository', 'Task', 'Base']
    .filter((k) => !new RegExp(`^${k}: \\S`, 'm').test(text))
    .map((k) => `no ${k} line`);
  for (const [, label] of HANDOFF)
    if (!new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\n- \\S`, 'm').test(text))
      problems.push(`no ${label} list`);
  return problems;
}
export function handoff(args, date = today()) {
  const o = options(args, ['repo', 'task', 'base', ...HANDOFF.map(([k]) => k)]);
  const missing = HANDOFF.find(([k]) => !o[k]);
  if (missing) throw Error(`--${missing[0]} is required, once per item or "none"`);
  const text = [
    `Handoff, ${date}`,
    '',
    `Repository: ${one(o, 'repo')}`,
    `Task: ${one(o, 'task')}`,
    `Base: ${one(o, 'base')}`,
    '',
    ...HANDOFF.flatMap(([k, label]) => [`${label}:`, ...o[k].map((v) => `- ${v.trim()}`), '']),
  ].join('\n');
  const problems = checkHandoff(text);
  if (problems.length) throw Error(problems.join('; '));
  return text;
}

const USAGE = `node tools/new.mjs <kind> [options]
  record B|F --title T --issue I --reproduce R --check C [--priority P1|P2|P3] [--human No|Procedure|Decision|Both]
             [--next N] [--step "first step title"] [--hours H] [--category C] [--area A]
             [--marks "K: label"] writes the record and its T01 step
  step <ID> --title T [--goal G] --acceptance A… [--depends STEP…] [--hours H] [--category C] [--area A]
             [--marks "K: label"]
             writes the next step of <ID> (resources: the AGENTS.md placeholder; a step that edits AGENTS.md adds
             contract:agents-md to them, B-201-T03); C is code, docs, research, evaluation, owner-check, night-run, purchase or
             hardware, required once workItems.categoryRequired is true; A is one of docs/areas.json's areas, required
             there unless the record's other steps have one (the step takes the newest); K is rule, format, process,
             release or tool, the label one line (a trend chart marks the day the step closes)
  accept <STEP> [--text T] [--pr N [--pr-note N]] [--status S]
             adds to an existing step: "<today>, T" to its acceptance, {pr, note} to its prs (a PR already listed is
             refused) and its status (planned, ready, implemented, verified or closed); the rest of its file stays. A
             dated note on a record is note <ID> --text T (one file per note), not accept
  pr --ids ID,… --summary S (--test T… | --no-test N…) --agent A [--change C…] [--owner O…] [--verify V…]
             [--review R…]                                         prints the PR description
  brief --repo OWNER/NAME --task T [--land yes|no] [--report R]  prints the standard sub-agent rules
  decision --subject S --title T --context C --decision D --by WHO --rejected R… [--supersedes P]
             writes docs/decisions/S.md and lists it in docs/decisions/README.md
  evaluation --subject S --title T --question Q --setup U --columns "A;B" --row "a;b"… --reading R --source X…
             writes docs/evaluations/<date>-S.md
  owner-check --title T (--on MACHINE --run CMD --expect E)… [--look L --expect E]…
             prints the owner's copy-paste steps, each with its expected result
  audit --topic T --baseline SHA --reviewed ISO-TIME [--areas code,tests…]  writes the report and manifest to fill in
  release --version X.Y.Z --headline H --summary S [--record ID]  bumps VERSION and adds the CHANGELOG entry
  note <ID> --text T                                         writes docs/work/notes/<ID>/<date>-<HHMM>-<slug>.md (a record
             kept as JSON; one file per note, so parallel PRs do not conflict)
  style-entry --name N --text T                              writes docs/style-guide/entries/<slug>.md
  style-guide                                                prints docs/STYLE-GUIDE.md with its entries in place
  night --name N --repo PATH --deadline HH:MM --cleanup CMD (--stage S --minutes M --run CMD)… [--start HH:MM]
             [--log FILE]                                          prints the night run script
  handoff --repo R --task ID --base SHA --branch B… --goal G… --worktree W… --pr P… --running X… --checks C…
             --remaining C… --claims C… --limits L… --next N… --blocker B…
             prints the handoff note (each list once per item, or "none")
Then run npm run work:build and the checks (record, step).`;

const isMain = () => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
};
if (isMain()) {
  const [kind, target, ...rest] = process.argv.slice(2);
  try {
    if (kind === 'record') {
      const r = record(process.cwd(), target, rest);
      console.log(`Wrote ${r.id} and ${r.step}.`);
      showNeighbours(r.step, rest);
    } else if (kind === 'brief') {
      process.stdout.write(brief([target, ...rest]));
    } else if (kind === 'pr') {
      process.stdout.write(pr([target, ...rest]));
    } else if (kind === 'decision') {
      console.log(`Wrote ${decision(process.cwd(), [target, ...rest]).file}.`);
    } else if (kind === 'evaluation') {
      console.log(`Wrote ${evaluation(process.cwd(), [target, ...rest]).file}.`);
    } else if (kind === 'owner-check') {
      process.stdout.write(ownerCheck([target, ...rest]));
    } else if (kind === 'audit') {
      const a = audit(process.cwd(), [target, ...rest]);
      console.log(`Wrote ${a.report} and ${a.manifest}; check:audits refuses them until every area is filled.`);
    } else if (kind === 'release') {
      release(process.cwd(), [target, ...rest]);
      console.log('Release prepared: review the CHANGELOG entry, run the checks, open the PR; tag after the merge.');
    } else if (kind === 'note') {
      console.log(`Wrote ${note(process.cwd(), target, rest).file}.`);
    } else if (kind === 'style-entry') {
      console.log(`Wrote ${styleEntry(process.cwd(), [target, ...rest]).file}.`);
    } else if (kind === 'style-guide') {
      process.stdout.write(styleGuide(process.cwd()));
    } else if (kind === 'night') {
      process.stdout.write(night([target, ...rest]));
    } else if (kind === 'handoff') {
      process.stdout.write(handoff([target, ...rest]));
    } else if (kind === 'accept') {
      console.log(`Updated ${accept(process.cwd(), target, rest).file}.`);
    } else if (kind === 'step') {
      const made = step(process.cwd(), target, rest);
      console.log(`Wrote ${made.id}.`);
      showNeighbours(made.id, rest);
    } else {
      console.log(USAGE);
      process.exitCode = kind ? 1 : 0;
    }
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
