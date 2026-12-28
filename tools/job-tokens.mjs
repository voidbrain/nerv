// Queue-job token report (F-258-T01): reads the Claude Code transcripts of NERV queue jobs
// (~/.claude/projects/*job-*/*.jsonl) and prints aggregates only. Read-only; nothing is written or sent.
// Privacy: the report names step IDs, repository folder names, tool names, file basenames, check names and the
// script of a Bash command (`npm run check:fast`, `node x.mjs`, `git diff`), never transcript text, prompts,
// other command arguments or paths. NERV-local: the harness's tools/work-usage.mjs never reads transcripts.
// Usage: npm run job:tokens -- [--days N] [--repo FOLDER] [--sessions] [--json]   (--sessions: F-258-T04, the
// interactive sessions and the sub-agents they start; default: the last 14 days, by transcript
// modification time, every repository; F-258-T02 adds the per-repository section and --repo)
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROCEDURE = /\b(AGENTS|CLAUDE|BACKLOG-RULES|STYLE-GUIDE)\.md\b|docs\/(?:agents|backlog)\/(?:areas\/)?([\w-]+\.md)\b/g;
const CHECKS = [
  ['format (write)', /\brun format(?:\s|$|;|&)|prettier\b.*--write/],
  ['format:check', /\bformat:check\b|prettier\b.*--check/],
  ['check:fast', /\bcheck:fast\b/],
  ['lint', /\brun lint\b/],
];
const COVERS = [
  'Covers: NERV queue jobs with a Claude Code transcript (~/.claude/projects/*job-*), in every repository NERV runs them for',
  'Job tokens are the main thread alone; sub-agents of jobs are a separate column',
  'Not covered: agy, codex and opencode jobs; interactive sessions and their sub-agents (see --sessions)',
];
const FAILED = /exit code [1-9]|npm error|Code style issues|\[warn\]/i;

const median = (values) => {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b),
    m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};
const mean = (values) => (values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : 0);
const p90 = (values) => (values.length ? [...values].sort((a, b) => a - b)[Math.floor(values.length * 0.9)] : 0);
const count = (map, key, by = 1) => map.set(key, (map.get(key) ?? 0) + by);
const top = (map, n) => [...map].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, n);

// The script a Bash command ran, without its arguments: the first command after any `cd …` and VAR=value.
export function commandName(command) {
  for (const part of String(command).split(/&&|\|\||[;|\n]/)) {
    const words = part.trim().split(/\s+/).filter(Boolean);
    while (words.length && /^\w+=/.test(words[0])) words.shift();
    if (!words.length || words[0] === 'cd') continue;
    const program = basename(words[0]),
      [a = '', b = ''] = words.slice(1).filter((w) => !/^\w+=/.test(w)),
      word = (w) => /^[\w:.@-]+$/.test(w);
    if (['npm', 'pnpm', 'yarn'].includes(program))
      return a === 'run' && word(b) ? `${program} run ${b}` : word(a) ? `${program} ${a}` : program;
    if (['node', 'npx', 'tsx'].includes(program)) return a && !a.startsWith('-') ? `${program} ${basename(a)}` : program;
    if (program === 'gh') return word(a) && word(b) && !b.startsWith('-') ? `gh ${a} ${b}` : `gh ${word(a) ? a : ''}`.trim();
    if (program === 'git') return word(a) && !a.startsWith('-') ? `git ${a}` : 'git';
    return word(program) ? program : '?';
  }
  return '?';
}

const text = (content) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((c) => (c && c.type === 'text' ? c.text : JSON.stringify(c))).join('\n')
      : JSON.stringify(content ?? '');

// The sub-agents a transcript started (F-258-T04): <session>/subagents/agent-<id>.jsonl beside <session>.jsonl, with
// agent-<id>.meta.json. Only agentType and model are read from the meta file, and only as short names: its
// description is prompt text.
export function readSubagents(file) {
  const dir = join(file.replace(/\.jsonl$/, ''), 'subagents'),
    name = (value) => (typeof value === 'string' && /^[\w.:-]{1,60}$/.test(value) ? value : '?'),
    found = [];
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return found;
  }
  for (const entry of names.sort()) {
    if (!/^agent-.+\.jsonl$/.test(entry)) continue;
    let meta = {};
    try {
      meta = JSON.parse(readFileSync(join(dir, entry.replace(/\.jsonl$/, '.meta.json')), 'utf8'));
    } catch {
      // no meta file, or not JSON: the names stay unknown
    }
    const run = readJob(join(dir, entry));
    found.push({
      agentType: name(meta.agentType),
      model: name(meta.model ?? (run.model === '?' ? undefined : run.model)),
      tokens: run.total,
    });
  }
  return found;
}

// One transcript, reduced to numbers and names.
export function readJob(file) {
  const job = {
    step: '?',
    repo: '?',
    folder: '?',
    subagents: readSubagents(file),
    subagentTokens: 0,
    model: '?',
    turns: 0,
    first: 0,
    peak: 0,
    input: 0,
    output: 0,
    cacheWrite: 0,
    cacheRead: 0,
    total: 0,
    toolCalls: 0,
    toolOutput: 0,
    errors: 0,
    repeated: 0,
    procedures: new Set(),
    sources: new Map(),
    checks: new Map(),
    fastFailures: [],
  };
  const seen = new Set(),
    pending = new Map(),
    commands = new Map();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (job.repo === '?' && typeof entry.cwd === 'string') {
      const folder = basename(entry.cwd),
        step = folder.match(/^job-([bf]-\d+-t\d+)/i);
      job.folder = folder;
      if (step) job.step = step[1].toUpperCase();
      job.repo = basename(dirname(entry.cwd)).replace(/\.worktrees$/, '');
    }
    const message = entry.message ?? {},
      content = Array.isArray(message.content) ? message.content : [];
    if (entry.type === 'assistant') {
      for (const c of content) {
        if (c?.type !== 'tool_use') continue;
        job.toolCalls++;
        const input = c.input ?? {};
        for (const m of JSON.stringify(input).matchAll(PROCEDURE)) job.procedures.add(m[1] ? `${m[1]}.md` : m[2]);
        let source = c.name;
        if (c.name === 'Bash') {
          const command = String(input.command ?? '');
          count(commands, command);
          source = `Bash: ${commandName(command)}`;
          const check = CHECKS.find(([, re]) => re.test(command));
          if (check) pending.set(c.id, { source, check: check[0] });
        } else if (typeof input.file_path === 'string') source = `${c.name}: ${basename(input.file_path)}`;
        if (!pending.has(c.id)) pending.set(c.id, { source });
      }
      const usage = message.usage;
      if (!usage || seen.has(message.id)) continue;
      seen.add(message.id);
      job.turns++;
      if (message.model) job.model = message.model;
      const context =
        (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
      if (job.turns === 1) job.first = context;
      job.peak = Math.max(job.peak, context);
      job.input += usage.input_tokens ?? 0;
      job.output += usage.output_tokens ?? 0;
      job.cacheWrite += usage.cache_creation_input_tokens ?? 0;
      job.cacheRead += usage.cache_read_input_tokens ?? 0;
    } else if (entry.type === 'user') {
      for (const c of content) {
        if (c?.type !== 'tool_result') continue;
        const body = text(c.content),
          tokens = Math.round(body.length / 4),
          call = pending.get(c.tool_use_id) ?? { source: '?' };
        job.toolOutput += tokens;
        if (c.is_error) job.errors++;
        count(job.sources, call.source, tokens);
        if (!call.check) continue;
        const failed = Boolean(c.is_error) || FAILED.test(body),
          runs = job.checks.get(call.check) ?? { runs: 0, failed: 0, tokens: 0 };
        runs.runs++;
        runs.tokens += tokens;
        if (failed) runs.failed++;
        job.checks.set(call.check, runs);
        if (call.check === 'check:fast' && failed) {
          // npm prints "> package@version script" before each step it runs; the last one is the step that failed.
          const steps = [...body.matchAll(/^> \S+ ([\w:-]+)$/gm)].map((m) => m[1]).filter((s) => s !== 'check:fast');
          job.fastFailures.push(steps.at(-1) ?? '?');
        }
      }
    }
  }
  job.total = job.input + job.output + job.cacheWrite + job.cacheRead;
  job.subagentTokens = job.subagents.reduce((a, s) => a + s.tokens, 0);
  for (const n of commands.values()) if (n > 1) job.repeated += n - 1;
  return job;
}

// Queue-job folders by default; with `sessions`, the interactive project folders (no job- in the name).
export function findTranscripts(projects, days, now = Date.now(), sessions = false) {
  const since = now - days * 86_400_000,
    files = [];
  let dirs;
  try {
    dirs = readdirSync(projects, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const dir of dirs) {
    if (!dir.isDirectory() || /job-/.test(dir.name) === sessions) continue;
    for (const name of readdirSync(join(projects, dir.name))) {
      const file = join(projects, dir.name, name);
      if (name.endsWith('.jsonl') && statSync(file).mtimeMs >= since) files.push(file);
    }
  }
  return files.sort();
}

const stats = (jobs, key) => {
  const values = jobs.map((j) => j[key]);
  return { median: median(values), mean: mean(values), p90: p90(values) };
};

// One row per repository folder, heaviest first.
function byRepo(jobs, all) {
  const groups = new Map();
  for (const j of jobs) groups.set(j.repo, [...(groups.get(j.repo) ?? []), j]);
  return [...groups]
    .map(([repo, group]) => {
      const totals = group.map((j) => j.total),
        sum = totals.reduce((a, b) => a + b, 0),
        fast = group.map((j) => j.checks.get('check:fast')).filter(Boolean),
        runs = fast.reduce((a, c) => a + c.runs, 0),
        failed = fast.reduce((a, c) => a + c.failed, 0);
      return {
        repo,
        jobs: group.length,
        median: median(totals),
        p90: p90(totals),
        share: all ? Math.round((100 * sum) / all) : 0,
        agentsOpened: Math.round((100 * group.filter((j) => j.procedures.has('AGENTS.md')).length) / group.length),
        checkFastFailed: runs ? Math.round((100 * failed) / runs) : null,
        subagentTokens: group.reduce((a, j) => a + j.subagentTokens, 0),
        sum,
      };
    })
    .sort((a, b) => b.sum - a.sum || a.repo.localeCompare(b.repo))
    .map(({ sum: _sum, ...row }) => row);
}

export function analyse(jobs) {
  const used = jobs.filter((j) => j.turns > 0),
    n = used.length,
    sorted = [...used].sort((a, b) => a.total - b.total),
    cut = sorted.length ? sorted[Math.floor(n * 0.9)].total : 0,
    topJobs = sorted.filter((j) => j.total >= cut),
    rest = sorted.filter((j) => j.total < cut),
    all = sorted.reduce((s, j) => s + j.total, 0),
    models = new Map(),
    procedures = new Map(),
    sources = new Map(),
    checks = new Map(),
    fastFailures = new Map();
  for (const j of used) {
    count(models, j.model);
    for (const p of j.procedures) count(procedures, p);
    for (const [name, r] of j.checks) {
      const c = checks.get(name) ?? { runs: 0, jobs: 0, failed: 0, tokens: 0 };
      c.runs += r.runs;
      c.jobs++;
      c.failed += r.failed;
      c.tokens += r.tokens;
      checks.set(name, c);
    }
    for (const f of j.fastFailures) count(fastFailures, f);
  }
  for (const j of topJobs) for (const [s, t] of j.sources) count(sources, s, t);
  const side = (group) => {
    const repos = new Map(),
      groupModels = new Map();
    for (const j of group) {
      count(repos, j.repo);
      count(groupModels, j.model);
    }
    return {
      jobs: group.length,
      ...Object.fromEntries(
        ['turns', 'peak', 'toolCalls', 'toolOutput', 'errors', 'repeated'].map((k) => [k, median(group.map((j) => j[k]))]),
      ),
      repos: top(repos, 10),
      models: top(groupModels, 3),
    };
  };
  return {
    jobs: n,
    perJob: Object.fromEntries(
      ['first', 'turns', 'output', 'cacheWrite', 'cacheRead', 'total'].map((k) => [k, stats(used, k)]),
    ),
    models: top(models, 4),
    procedures: top(procedures, 12).map(([file, jobs]) => ({ file, jobs, share: n ? Math.round((100 * jobs) / n) : 0 })),
    tail: {
      threshold: cut,
      share: all ? Math.round((100 * topJobs.reduce((s, j) => s + j.total, 0)) / all) : 0,
      top: side(topJobs),
      rest: side(rest),
      sources: top(sources, 12),
      largest: sorted
        .slice(-8)
        .reverse()
        .map(({ total, step, repo, turns, peak, errors, repeated }) => ({ total, step, repo, turns, peak, errors, repeated })),
    },
    checks: Object.fromEntries(checks),
    checkFastFailures: top(fastFailures, 10),
    repos: byRepo(used, all),
  };
}

const k = (v) => Math.round(v).toLocaleString('en-US');

export function render(r, days, repo) {
  const out = [
    `Queue jobs, last ${days} days${repo ? `, repository ${repo}` : ''}: ${r.jobs} transcripts`,
    ...COVERS,
    '',
    'Per job (tokens)',
  ];
  const label = { first: 'first context', turns: 'turns', output: 'output', cacheWrite: 'cache write', cacheRead: 'cache read', total: 'total' };
  for (const [key, s] of Object.entries(r.perJob))
    out.push(`  ${label[key].padEnd(14)} median ${k(s.median).padStart(11)}  mean ${k(s.mean).padStart(11)}  p90 ${k(s.p90).padStart(11)}`);
  out.push(`  models: ${r.models.map(([m, c]) => `${m} ${c}`).join(', ')}`, '', 'Jobs that opened a rule or procedure file by hand');
  for (const p of r.procedures) out.push(`  ${p.file.padEnd(28)} ${String(p.jobs).padStart(5)} jobs (${p.share}%)`);
  const t = r.tail;
  out.push(
    '',
    `Top 10%: ${t.top.jobs} jobs at or above ${k(t.threshold)} tokens use ${t.share}% of all tokens`,
    `  ${'median'.padEnd(12)} ${'top'.padStart(9)} ${'rest'.padStart(9)}`,
  );
  for (const key of ['turns', 'peak', 'toolCalls', 'toolOutput', 'errors', 'repeated'])
    out.push(`  ${key.padEnd(12)} ${k(t.top[key]).padStart(9)} ${k(t.rest[key]).padStart(9)}`);
  const list = (pairs) => pairs.map(([a, b]) => `${a} ${b}`).join(', ');
  out.push(
    `  repos top: ${list(t.top.repos)}; rest: ${list(t.rest.repos)}`,
    `  models top: ${list(t.top.models)}; rest: ${list(t.rest.models)}`,
    '  largest tool-output sources in the top jobs (estimated tokens, chars/4):',
  );
  for (const [s, v] of t.sources) out.push(`    ${k(v).padStart(10)}  ${s}`);
  out.push('  largest jobs:');
  for (const j of t.largest)
    out.push(
      `    ${k(j.total).padStart(11)}  ${j.step.padEnd(10)} ${j.repo.padEnd(18)} turns ${j.turns}, peak ${k(j.peak)}, errors ${j.errors}, repeated ${j.repeated}`,
    );
  out.push('', 'Format and check runs');
  for (const [name, c] of Object.entries(r.checks))
    out.push(`  ${name.padEnd(15)} runs ${String(c.runs).padStart(5)} in ${String(c.jobs).padStart(4)} jobs, failed ${c.failed}, output ${k(c.tokens)} tok`);
  out.push(`  check:fast failing step: ${r.checkFastFailures.length ? list(r.checkFastFailures) : 'none'}`);
  out.push(
    '',
    'Per repository (tokens; AGENTS.md: share of jobs that opened it; check:fast: share of runs that failed)',
    `  ${'repository'.padEnd(18)} ${'jobs'.padStart(5)} ${'median'.padStart(11)} ${'p90'.padStart(11)} ${'share'.padStart(6)} ${'AGENTS.md'.padStart(10)} ${'check:fast'.padStart(11)} ${'sub-agents'.padStart(11)}`,
  );
  for (const x of r.repos)
    out.push(
      `  ${x.repo.padEnd(18)} ${String(x.jobs).padStart(5)} ${k(x.median).padStart(11)} ${k(x.p90).padStart(11)} ${`${x.share}%`.padStart(6)} ${`${x.agentsOpened}%`.padStart(10)} ${(x.checkFastFailed === null ? '-' : `${x.checkFastFailed}%`).padStart(11)} ${k(x.subagentTokens).padStart(11)}`,
    );
  return out.join('\n');
}

// Interactive sessions (F-258-T04): the main thread against the sub-agents, one row per session, and the
// sub-agents by agent type and model. Rows name the working folder, never a path or a session ID.
export function analyseSessions(sessions) {
  const used = sessions.filter((s) => s.turns > 0 || s.subagents.length),
    byAgent = new Map();
  for (const s of used)
    for (const a of s.subagents) {
      const key = `${a.agentType}\u0000${a.model}`,
        row = byAgent.get(key) ?? { agentType: a.agentType, model: a.model, agents: 0, tokens: 0 };
      row.agents++;
      row.tokens += a.tokens;
      byAgent.set(key, row);
    }
  return {
    sessions: used.length,
    mainTokens: used.reduce((a, s) => a + s.total, 0),
    subagentTokens: used.reduce((a, s) => a + s.subagentTokens, 0),
    rows: used
      .map((s) => ({ folder: s.folder, main: s.total, subagents: s.subagentTokens, agents: s.subagents.length }))
      .sort((a, b) => b.main + b.subagents - (a.main + a.subagents) || a.folder.localeCompare(b.folder))
      .slice(0, 15),
    byAgent: [...byAgent.values()].sort((a, b) => b.tokens - a.tokens || a.agentType.localeCompare(b.agentType)),
  };
}

export function renderSessions(r, days) {
  const out = [
    `Interactive sessions, last ${days} days: ${r.sessions} transcripts`,
    'Covers: Claude Code project folders without job- and the sub-agents their sessions started',
    `Main thread ${k(r.mainTokens)} tokens; sub-agents ${k(r.subagentTokens)} tokens`,
    '',
    `Largest sessions (tokens)  ${'folder'.padEnd(24)} ${'main'.padStart(12)} ${'sub-agents'.padStart(12)} ${'agents'.padStart(7)}`,
  ];
  for (const x of r.rows)
    out.push(`  ${''.padEnd(24)} ${x.folder.padEnd(24)} ${k(x.main).padStart(12)} ${k(x.subagents).padStart(12)} ${String(x.agents).padStart(7)}`);
  out.push('', 'Sub-agents by agent type and model');
  for (const a of r.byAgent) out.push(`  ${a.agentType.padEnd(24)} ${a.model.padEnd(24)} ${String(a.agents).padStart(6)} agents ${k(a.tokens).padStart(12)} tokens`);
  return out.join('\n');
}

function main(args) {
  let days = 14,
    json = false,
    sessions = false,
    repo = '';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json') json = true;
    else if (args[i] === '--sessions') sessions = true;
    else if (args[i] === '--repo' && /^\w[\w.-]*$/.test(args[i + 1] ?? '')) repo = args[++i];
    else if (args[i] === '--days' && /^[1-9]\d*$/.test(args[i + 1] ?? '')) days = Number(args[++i]);
    else throw Error(`Usage: npm run job:tokens -- [--days N] [--repo FOLDER] [--sessions] [--json] (unknown or invalid: ${args[i]})`);
  }
  const projects = join(homedir(), '.claude', 'projects');
  if (sessions) {
    const report = analyseSessions(findTranscripts(projects, days, Date.now(), true).map(readJob));
    console.log(json ? JSON.stringify({ days, ...report }, null, 2) : renderSessions(report, days));
    return;
  }
  const jobs = findTranscripts(projects, days)
      .map(readJob)
      .filter((j) => !repo || j.repo === repo),
    report = analyse(jobs);
  console.log(
    json
      ? JSON.stringify({ days, repo: repo || 'all', covers: COVERS, ...report }, null, 2)
      : render(report, days, repo),
  );
}

// B-411: realpath on both sides, false on error, so a symlinked start runs and an unresolved argv[1] does nothing.
const isMain = () => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
};
if (isMain()) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
}
