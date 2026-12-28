import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { createAgentRunner, type CodingAgentKind } from '../src/coding-agents.ts';
import { digestLine, codingNoticeHtml, codingNoticeText, readCodingJobNotice } from '../src/coding-job-notice.ts';
import { databasePath } from '../src/config.ts';
import { Store } from '../src/store.ts';
import { fakeAgy, fakeHome } from './fixtures/fake-agy.ts';
import { folderOutsideTemp } from './fixtures/outside-temp.ts';

// B-550-T03: a CLI job's last message reaches the inbox, Telegram, the queue and the job's stored detail; a secret in it
// reaches none of them. Fake agents and invented secrets only.
const dirs: string[] = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const X = 'inventedINVENTED0123456789';
const TOKEN = `ghp_${X}`;

/** What each agent prints when its last message is `text`. */
const says: Record<CodingAgentKind, (text: string) => string> = {
  claude: (text) => JSON.stringify({ type: 'result', is_error: false, result: text, session_id: 's' }),
  codex: (text) => JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }),
  opencode: (text) => text,
  antigravity: (text) => JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: text } }),
};
const KINDS = Object.keys(says) as CodingAgentKind[];

/** A fake agent that commits, prints, and exits. */
function agent(kind: CodingAgentKind, out: { stdout?: string; stderr?: string; exit?: number }) {
  const job = `try {
  require('node:child_process').execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'work'], { stdio: 'ignore' });
} catch {}
process.stdout.write(${JSON.stringify(out.stdout ?? '')});
process.stderr.write(${JSON.stringify(out.stderr ?? '')});
process.exitCode = ${out.exit ?? 0};
`;
  if (kind === 'antigravity') {
    // It answers NERV's sandbox self-check first (B-493-T06), and leaves nothing running (B-493-T10).
    // One process outside any sandbox: it names the Git folder that a command of a real job is given (B-493-T20).
    const inJob = `{ const a = process.argv; Object.assign(process.env, { GIT_DIR: a[a.indexOf('--add-dir') + 1] + '/repo', GIT_WORK_TREE: process.cwd() }); }\n${job}`;
    const [agy, home] = [fakeAgy({ job: inJob }), fakeHome()];
    dirs.push(agy.dir, home);
    return createAgentRunner(kind, {
      bin: agy.bin,
      agySandbox: agy.sandbox,
      timeoutMs: 30_000,
      env: { PATH: process.env.PATH ?? '', HOME: home },
      findLeft: async () => [],
    });
  }
  const dir = mkdtempSync(join(tmpdir(), 'nerv-secret-agent-'));
  dirs.push(dir);
  const bin = join(dir, 'agent');
  writeFileSync(bin, `#!/usr/bin/env node\n${job}`);
  chmodSync(bin, 0o755);
  return createAgentRunner(kind, {
    bin,
    timeoutMs: 30_000,
    maxBudgetUsd: 2,
    ...(kind === 'opencode' ? { model: 'm' } : {}),
  });
}

/** The summary of one run outside any store. */
async function summary(kind: CodingAgentKind, out: Parameters<typeof agent>[1]): Promise<string> {
  const work = mkdtempSync(join(tmpdir(), 'nerv-secret-work-'));
  dirs.push(work);
  try {
    return (await agent(kind, out)(work, 'p', new AbortController().signal)).testSummary;
  } catch (e) {
    return (e as Error).message;
  }
}

/** A queue job run by a real store with this agent, to its end. */
async function run(kind: CodingAgentKind, runner: ReturnType<typeof createAgentRunner>): Promise<Store> {
  const root = folderOutsideTemp('secret-store');
  dirs.push(root);
  const [repo, home] = [join(root, 'sample'), join(root, 'home')];
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args]);
  mkdirSync(repo);
  mkdirSync(home);
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'a.txt'), '1\n');
  git('add', '.');
  git('commit', '-qm', 'a');
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      port: 4317,
      language: 'en',
      timeZone: 'Europe/Rome',
      models: { local: { baseUrl: 'http://127.0.0.1:9/v1', model: 'm' } },
      base: { id: 'NERV-01', name: 'NERV-01' },
      codingRepos: [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
    }),
  );
  const store = new Store(databasePath(home), undefined, { home });
  store.codingAgentRunner = () => runner;
  // The fake above runs whatever the job names; a claude job needs no local model.
  const step = 'sample:F-001-T01';
  const q = store.queues();
  q.freeze(1, [step], new Date());
  const claim = q.grants.claimJob({ queue: 1, batch: 1, step, runner: kind, model: 'm', round: 1 });
  const { jobId } = store.codingJobs!.start(
    { repoId: 'sample', agent: 'claude', prompt: 'work', stepId: 'F-001-T01', onBehalfOf: 'queue 1' },
    store.ledger.openSortie('owner', 'job', 'trusted'),
  );
  q.grants.setJobId(claim, jobId);
  await store.codingJobs!.settled(jobId);
  return store;
}

describe('B-550-T03 a CLI job’s last message holds no secret', { skip: process.platform === 'win32' }, () => {
  for (const kind of KINDS) {
    it(`${kind}: its last message, whole or cut by the tail`, async () => {
      assert.doesNotMatch(await summary(kind, { stdout: says[kind](TOKEN) }), /INVENTED/);
      const said = await summary(kind, { stdout: says[kind](`Done. Used ${TOKEN} here.`) });
      assert.match(said, /^Done\. Used \[redacted\] here\.$/);
      // The 600 characters kept start in the middle of the token.
      const cut = await summary(kind, { stdout: says[kind](`${'x '.repeat(300)}${TOKEN}${' y'.repeat(292)}`) });
      assert.doesNotMatch(cut, /789/);
    });

    it(`${kind}: its error output, a key longer than what is kept of it included`, async () => {
      assert.doesNotMatch(await summary(kind, { stderr: `failed with ${TOKEN}\n`, exit: 1 }), /INVENTED/);
      assert.doesNotMatch(await summary(kind, { stdout: `failed with ${TOKEN}`, exit: 1 }), /INVENTED/);
      const key = `-----BEGIN PRIVATE KEY-----\n${`${X}\n`.repeat(200)}-----END PRIVATE KEY-----\n`;
      const said = await summary(kind, { stderr: `${key}no such host\n`, exit: 1 });
      assert.doesNotMatch(said, /INVENTED/);
      assert.match(said, /no such host/);
    });

    it(`${kind}: nowhere in NERV after the job: no table, no Telegram text`, async () => {
      for (const failed of [false, true]) {
        const store = await run(
          kind,
          agent(
            kind,
            failed ? { stderr: `failed with ${TOKEN}`, exit: 1 } : { stdout: says[kind](`Used ${TOKEN} here.`) },
          ),
        );
        const tables = store.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as {
          name: string;
        }[];
        const all = tables.map(({ name }) => [name, store.db.prepare(`SELECT * FROM "${name}"`).all()] as const);
        const holding = all.filter(([, rows]) => JSON.stringify(rows).includes(X)).map(([name]) => name);
        assert.deepEqual(holding, []);
        const text = JSON.stringify(Object.fromEntries(all));
        assert.match(text, /\[redacted\]/, 'the message itself is there');
        const told = store.db
          .prepare('SELECT d.message, n.notice FROM deliveries d JOIN delivery_coding_jobs n ON n.delivery_id = d.id')
          .all() as { message: string; notice: string }[];
        assert.ok(told.length);
        for (const { message, notice: raw } of told) {
          const notice = readCodingJobNotice(raw)!;
          const texts = [codingNoticeText(notice), codingNoticeHtml(notice), digestLine(message, raw, 'en')];
          assert.ok(![message, ...texts].join().includes(X));
        }
        if (failed) assert.match(store.queues().grants.jobs(1, 1)[0]!.reason ?? '', /\[redacted\]/);
        else assert.ok(store.db.prepare("SELECT 1 FROM actions WHERE tool='coding.push_pr'").get(), 'its Open PR card');
        store.close();
      }
    });
  }

  it('codex over its usage limit, and an answer NERV cannot read', async () => {
    const limit = JSON.stringify({ type: 'error', message: `usage limit for ${TOKEN}` });
    const said = await summary('codex', { stdout: limit, exit: 1 });
    assert.match(said, /usage limit/);
    assert.doesNotMatch(said, /INVENTED/);
    assert.doesNotMatch(await summary('claude', { stdout: TOKEN }), /INVENTED|ghp_inv/);
  });

  it('a package request is still read as it was written', async () => {
    const ask = 'NERV-PACKAGE-REQUEST {"name":"left-pad","version":"1.3.0","why":"to pad"}';
    assert.equal(await summary('codex', { stdout: says.codex(ask) }), ask);
  });
});
