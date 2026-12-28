// @ts-check
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  analyse,
  analyseSessions,
  commandName,
  findTranscripts,
  readJob,
  render,
  renderSessions,
} from '../tools/job-tokens.mjs';

const TOOL = fileURLToPath(new URL('../tools/job-tokens.mjs', import.meta.url));
const SECRET = 'invented-private-prompt-text';

// An invented transcript: one line per entry, as Claude Code writes them.
/** @param {{ step: string, repo: string, turns: number, model?: string, extra?: object[] }} job */
function transcript({ step, repo, turns, model = 'model-a', extra = [] }) {
  const cwd = `/invented/${repo}.worktrees/job-${step}-abc123`;
  /** @type {object[]} */
  const lines = [{ type: 'user', cwd, message: { role: 'user', content: `${SECRET} please work` } }];
  for (let i = 0; i < turns; i++) {
    const usage = {
      input_tokens: 10,
      output_tokens: 100,
      cache_creation_input_tokens: 1000,
      cache_read_input_tokens: 2000 * i,
    };
    // A streamed message repeats its id and usage on every content block: counted once.
    lines.push({ type: 'assistant', cwd, message: { id: `${step}-m${i}`, model, usage, content: [] } });
    lines.push({ type: 'assistant', cwd, message: { id: `${step}-m${i}`, model, usage, content: [] } });
  }
  return [...lines, ...extra].map((l) => JSON.stringify(l)).join('\n') + '\nnot json\n';
}

const use = (id, name, input) => ({
  type: 'assistant',
  message: { id: `u-${id}`, content: [{ type: 'tool_use', id, name, input }] },
});
const result = (id, content, isError = false) => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] },
});

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'job-tokens-')),
    projects = join(home, '.claude', 'projects');
  const write = (dir, body, ageDays = 0) => {
    mkdirSync(join(projects, dir), { recursive: true });
    const file = join(projects, dir, 'session.jsonl');
    writeFileSync(file, body);
    const t = new Date(Date.now() - ageDays * 86_400_000);
    utimesSync(file, t, t);
  };
  const failingFast =
    '> demo@1.0.0 check:fast\n> npm run format:check && npm run lint\n\n> demo@1.0.0 format:check\n> prettier --check .\n\n[warn] Code style issues found. Exit code 1';
  write(
    '-invented-demo-worktrees-job-f-001-t01-abc123',
    transcript({
      step: 'f-001-t01',
      repo: 'demo',
      turns: 3,
      extra: [
        use('a', 'Read', { file_path: '/invented/demo/AGENTS.md' }),
        result('a', 'x'.repeat(400)),
        use('b', 'Bash', { command: `cd /invented/demo && npm run check:fast -- ${SECRET} 2>&1 | tail -5` }),
        result('b', failingFast, true),
        use('c', 'Bash', { command: 'npm run format' }),
        result('c', 'done'),
        use('d', 'Bash', { command: 'npm run format' }),
        result('d', 'done'),
        use('e', 'Read', { file_path: '/invented/demo/docs/agents/pull-requests.md' }),
        result('e', [{ type: 'text', text: 'y'.repeat(80) }]),
      ],
    }),
  );
  write('-invented-demo-worktrees-job-b-002-t03-def456', transcript({ step: 'b-002-t03', repo: 'demo', turns: 1 }));
  write('-invented-other-worktrees-job-f-003-t02-aaa111', transcript({ step: 'f-003-t02', repo: 'other', turns: 2 }));
  write('-invented-old-worktrees-job-f-009-t01-bbb222', transcript({ step: 'f-009-t01', repo: 'old', turns: 9 }), 30);
  write('-invented-chat-session', transcript({ step: 'f-010-t01', repo: 'chat', turns: 4 }));
  return { home, projects };
}

test('F-258-T01: commandName keeps the script and drops arguments, paths and variables', () => {
  assert.equal(commandName('cd /a/b && npm run check:fast 2>&1 | tail -5'), 'npm run check:fast');
  assert.equal(commandName('FOO=1 node /private/tools/merge-when-green.mjs 12 34'), 'node merge-when-green.mjs');
  assert.equal(commandName('git -C /a diff --stat'), 'git');
  assert.equal(commandName('git diff origin/main'), 'git diff');
  assert.equal(commandName('gh pr view 12 --json state'), 'gh pr view');
  assert.equal(commandName('npm ci --prefer-offline'), 'npm ci');
  assert.equal(commandName('$(secret) run'), '?');
});

test('F-258-T01: one report from invented transcripts: totals, procedures, top 10%, checks', () => {
  const { home, projects } = fixture();
  try {
    const files = findTranscripts(projects, 14);
    assert.equal(files.length, 3, 'only job folders, and only inside the window');
    const report = analyse(files.map(readJob));
    assert.equal(report.jobs, 3);
    // f-001-t01: 3 turns, first context 1010, cache read 0+2000+4000
    const one = readJob(files.find((f) => f.includes('f-001-t01')) ?? '');
    assert.deepEqual(
      [one.step, one.repo, one.turns, one.first, one.cacheRead, one.output, one.total],
      ['F-001-T01', 'demo', 3, 1010, 6000, 300, 30 + 300 + 3000 + 6000],
    );
    assert.equal(one.repeated, 1, 'npm run format ran twice');
    assert.equal(one.errors, 1);
    assert.equal(report.perJob.turns.median, 2);
    assert.deepEqual(
      report.procedures.map((p) => [p.file, p.jobs, p.share]),
      [
        ['AGENTS.md', 1, 33],
        ['pull-requests.md', 1, 33],
      ],
    );
    assert.equal(report.tail.top.jobs, 1);
    assert.equal(report.tail.largest[0].step, 'F-001-T01');
    assert.deepEqual(report.tail.sources[0], ['Read: AGENTS.md', 100]);
    assert.deepEqual(report.checks['check:fast'], {
      runs: 1,
      jobs: 1,
      failed: 1,
      tokens: report.checks['check:fast'].tokens,
    });
    assert.deepEqual(report.checks['format (write)'], { runs: 2, jobs: 1, failed: 0, tokens: 2 });
    assert.deepEqual(report.checkFastFailures, [['format:check', 1]]);
    const text = render(report, 14);
    for (const section of ['Per job', 'by hand', 'Top 10%', 'Format and check runs'])
      assert.match(text, new RegExp(section));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-258-T01: the command prints aggregates only, never transcript text, arguments or paths', () => {
  const { home } = fixture();
  try {
    // os.homedir() reads HOME on macOS and Linux, USERPROFILE on Windows.
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    const text = execFileSync(process.execPath, [TOOL, '--days', '60'], { env, encoding: 'utf8' });
    const json = execFileSync(process.execPath, [TOOL, '--json'], { env, encoding: 'utf8' });
    assert.match(text, /last 60 days: 4 transcripts/);
    assert.equal(JSON.parse(json).jobs, 3);
    for (const out of [text, json]) {
      assert.doesNotMatch(out, new RegExp(SECRET));
      assert.doesNotMatch(out, /\/invented\//);
    }
    const bad = spawnSync(process.execPath, [TOOL, '--days', 'x'], { env, encoding: 'utf8' });
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /Usage/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-258-T02: a per-repository section: jobs, median and p90 tokens, share, AGENTS.md opens, check:fast failures', () => {
  const { home, projects } = fixture();
  try {
    const report = analyse(findTranscripts(projects, 14).map(readJob));
    // demo: F-001-T01 9,330 and B-002-T03 1,110 tokens; other: F-003-T02 4,220; 14,660 in all
    assert.deepEqual(report.repos, [
      {
        repo: 'demo',
        jobs: 2,
        median: 5220,
        p90: 9330,
        share: 71,
        agentsOpened: 50,
        checkFastFailed: 100,
        subagentTokens: 0,
      },
      {
        repo: 'other',
        jobs: 1,
        median: 4220,
        p90: 4220,
        share: 29,
        agentsOpened: 0,
        checkFastFailed: null,
        subagentTokens: 0,
      },
    ]);
    const text = render(report, 14);
    assert.match(text, /Per repository/);
    assert.match(text, /Covers: NERV queue jobs with a Claude Code transcript/);
    assert.match(text, /Not covered: agy, codex and opencode jobs; interactive sessions and their sub-agents/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-258-T02: --repo keeps one repository folder; a missing value is refused', () => {
  const { home } = fixture();
  try {
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    const json = JSON.parse(
      execFileSync(process.execPath, [TOOL, '--repo', 'other', '--json'], { env, encoding: 'utf8' }),
    );
    assert.equal(json.repo, 'other');
    assert.equal(json.jobs, 1);
    assert.deepEqual(
      json.repos.map((/** @type {{ repo: string }} */ r) => r.repo),
      ['other'],
    );
    const text = execFileSync(process.execPath, [TOOL, '--repo', 'demo'], { env, encoding: 'utf8' });
    assert.match(text, /repository demo: 2 transcripts/);
    for (const args of [['--repo'], ['--repo', '--json']]) {
      const bad = spawnSync(process.execPath, [TOOL, ...args], { env, encoding: 'utf8' });
      assert.equal(bad.status, 2);
      assert.match(bad.stderr, /Usage/);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// A sub-agent transcript and its meta file, where Claude Code keeps them: <project>/<session>/subagents/.
// The meta description is prompt text: it carries the invented secret and must never reach a report.
function subagent(projects, dir, id, turns, agentType, model) {
  const folder = join(projects, dir, 'session', 'subagents');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `agent-${id}.jsonl`), transcript({ step: `s-${id}`, repo: 'demo', turns, model }));
  writeFileSync(
    join(folder, `agent-${id}.meta.json`),
    JSON.stringify({ agentType, model, description: `${SECRET} describe` }),
  );
}

function sessionFixture() {
  const { home, projects } = fixture();
  const job = '-invented-demo-worktrees-job-f-001-t01-abc123',
    chat = '-invented-chat-session';
  subagent(projects, job, 'a1', 1, 'Explore', 'model-b');
  subagent(projects, job, 'a2', 2, 'Plan', 'model-a');
  // The interactive session runs in a plain folder, not a job worktree.
  writeFileSync(
    join(projects, chat, 'session.jsonl'),
    transcript({ step: 'f-010-t01', repo: 'chat', turns: 4 }).replaceAll(
      '/invented/chat.worktrees/job-f-010-t01-abc123',
      '/invented/chat',
    ),
  );
  subagent(projects, chat, 'c1', 1, 'Explore', 'model-b');
  subagent(projects, chat, 'c2', 1, 'Explore', 'model-b');
  subagent(projects, chat, 'c3', 1, 'Plan', 'model-a');
  return { home, projects };
}

test('F-258-T04: a job counts its sub-agents apart from its own tokens; the repository row gets the column', () => {
  const { home, projects } = sessionFixture();
  try {
    const files = findTranscripts(projects, 14);
    const one = readJob(files.find((f) => f.includes('f-001-t01')) ?? '');
    assert.equal(one.total, 9330, 'the main thread alone');
    assert.equal(one.subagentTokens, 1110 + 4220);
    const report = analyse(files.map(readJob));
    assert.deepEqual(
      report.repos.map((r) => [r.repo, r.subagentTokens]),
      [
        ['demo', 5330],
        ['other', 0],
      ],
    );
    assert.match(render(report, 14), /sub-agents/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-258-T04: --sessions reports interactive sessions: main thread vs sub-agents, by agent type and model', () => {
  const { home, projects } = sessionFixture();
  try {
    const files = findTranscripts(projects, 14, Date.now(), true);
    assert.equal(files.length, 1, 'only the folder without job-');
    const report = analyseSessions(files.map(readJob));
    assert.equal(report.sessions, 1);
    assert.equal(report.mainTokens, 4 * 1110 + 2000 * (0 + 1 + 2 + 3));
    assert.equal(report.subagentTokens, 3 * 1110);
    assert.deepEqual(report.rows, [{ folder: 'chat', main: 16440, subagents: 3330, agents: 3 }]);
    assert.deepEqual(report.byAgent, [
      { agentType: 'Explore', model: 'model-b', agents: 2, tokens: 2220 },
      { agentType: 'Plan', model: 'model-a', agents: 1, tokens: 1110 },
    ]);
    const text = renderSessions(report, 14);
    assert.match(text, /Explore/);
    assert.match(text, /model-b/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-258-T04: the --sessions command prints aggregates and names only', () => {
  const { home } = sessionFixture();
  try {
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    const text = execFileSync(process.execPath, [TOOL, '--sessions'], { env, encoding: 'utf8' });
    const json = execFileSync(process.execPath, [TOOL, '--sessions', '--json'], { env, encoding: 'utf8' });
    assert.match(text, /Interactive sessions, last 14 days: 1 /);
    assert.equal(JSON.parse(json).sessions, 1);
    for (const out of [text, json]) {
      assert.doesNotMatch(out, new RegExp(SECRET));
      assert.doesNotMatch(out, /\/invented\//);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
