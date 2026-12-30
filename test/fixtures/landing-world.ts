/**
 * NERV's lander role over a fake GitHub (its REST answers), with the real Lander and a stub tool that merges nothing.
 * Neutral invented data.
 */
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after } from 'node:test';
import { Lander, type LanderDeps } from '../../src/lander.ts';
import { LandingDuty } from '../../src/landing-duty.ts';
import { heldHours } from '../../src/hours-doubts.ts';
import { LandingPrs } from '../../src/landing-prs.ts';
import { LandingRounds } from '../../src/landing-rounds.ts';
import { PrReviews } from '../../src/pr-reviews.ts';
import { ReviewGate } from '../../src/review-gate.ts';
import { ghAnswer } from './gh-prs.ts';

const dir = mkdtempSync(join(tmpdir(), 'nerv-landing-duty-'));
const path = process.env.PATH;
after(() => {
  process.env.PATH = path;
  rmSync(dir, { recursive: true, force: true });
});
// The lander only looks for a gh on its PATH; the stub tool never runs it.
mkdirSync(join(dir, 'bin'));
for (const name of ['gh', 'gh.cmd']) {
  writeFileSync(join(dir, 'bin', name), '');
  chmodSync(join(dir, 'bin', name), 0o755);
}
process.env.PATH = join(dir, 'bin') + delimiter + path;

export const sha = (n: number) => String(n).padStart(40, '0');
export const APPROVE = (head: string) => ({
  user: { login: 'voidbrain' },
  author_association: 'OWNER',
  body: `Review verdict: APPROVE\nhead ${head}\n\nInvented.`,
});

export interface Pull {
  number: number;
  branch: string;
  head: string;
  by: string;
  from: string;
  base: string;
  draft: boolean;
  mergeable: boolean;
  state: 'open' | 'closed';
  checks: [name: string, status: string, conclusion: string | null][];
  files: { filename: string; previous_filename?: string }[];
  /** The steps as main has them, and as a commit does. */
  steps?: Record<string, object>;
  stepsAt?: Record<string, Record<string, object>>;
  comments: unknown[];
  body?: string;
}
export const pull = (number: number, more: Partial<Pull> = {}): Pull => ({
  number,
  branch: `coding/job-${number}`,
  head: sha(number),
  by: 'voidbrain',
  from: 'voidbrain/alpha',
  base: 'main',
  draft: false,
  mergeable: true,
  state: 'open',
  checks: [['check', 'completed', 'success']],
  files: [{ filename: 'src/a.ts' }],
  comments: [],
  ...more,
});
export const closing = (number: number, more: Partial<Pull> = {}) =>
  pull(number, {
    branch: 'bot/close-steps-2026-12-30',
    files: [{ filename: 'docs/work/tasks/F-001-T01.json' }],
    ...more,
  });

let tools = 0;
export function world(pulls: Pull[], options: { lander?: Partial<LanderDeps> } = {}) {
  const db = new DatabaseSync(':memory:');
  const said: string[] = [];
  const repairs: string[] = [];
  const asked: string[] = [];
  const gateAsked: string[] = [];
  const now = {
    down: false,
    /** Which of its reads GitHub does not answer; one of the review gate begins with `gate`. */
    refuse: (_call: string): boolean => false,
    main: new Set<string>(),
    merges: new Set<number>(),
    repairs: true,
    /** The switch of the weekly new hours (config autoEstimate). */
    hours: true,
    tool: 'process.exit(0);',
  };
  const raw = (p: Pull) => ({
    number: p.number,
    title: 'Invented',
    body: p.body ?? '',
    state: p.state,
    draft: p.draft,
    user: { login: p.by },
    updated_at: '2026-12-30T00:00:00Z',
    mergeable: p.mergeable,
    mergeable_state: p.mergeable ? 'clean' : 'dirty',
    changed_files: p.files.length,
    head: { sha: p.head, ref: p.branch, repo: { full_name: p.from, owner: { login: p.from.split('/')[0] } } },
    base: { ref: p.base },
  });
  const gh = async (args: string[]): Promise<string> => {
    asked.push(args.join(' '));
    assert.equal(args[0], 'api');
    assert.ok(!args.includes('-X'), 'the role itself writes nothing on GitHub');
    if (now.down || now.refuse(args.join(' ')))
      throw Object.assign(new Error('no'), { stderr: 'error connecting to api.github.com' });
    if (args[1] === 'graphql') return ghAnswer(pulls as unknown as Parameters<typeof ghAnswer>[0], args);
    const at = args[1]!.replace(/^repos\/voidbrain\/[a-z-]+\//, '').split('?')[0]!;
    if (at === 'pulls') return JSON.stringify(pulls.filter((p) => p.state === 'open').map(raw));
    const compare = /^compare\/([0-9a-f]{40})\.\.\.main$/.exec(at);
    if (compare) return now.main.has(compare[1]!) ? 'ahead\n' : 'diverged\n';
    const [, kind, key, what] = /^(\w+)\/(\w+)(?:\/([\w-]+))?$/.exec(at)!;
    const p = pulls.find((x) => (kind === 'commits' ? x.head === key : x.number === Number(key)))!;
    if (kind === 'pulls' && !what) return JSON.stringify(raw(p));
    if (what === 'files') return JSON.stringify(p.files);
    if (what === 'comments') return JSON.stringify(p.comments);
    if (what === 'reviews') return '[]';
    if (what === 'status') return JSON.stringify({ statuses: [] });
    if (what === 'check-runs')
      return JSON.stringify({
        check_runs: p.checks.map(([name, status, conclusion]) => ({ name, status, conclusion })),
      });
    throw new Error(`fake gh: ${at}`);
  };
  const prs = new LandingPrs(gh);
  const tool = join(dir, `tool-${++tools}.mjs`);
  const row = (p: Pull) => ({
    state: p.state === 'open' ? 'OPEN' : 'MERGED',
    isDraft: p.draft,
    isCrossRepository: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    headRefOid: p.head,
    baseRefName: p.base,
    headRefName: p.branch,
    statusCheckRollup: [{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    ...(p.state === 'open' ? {} : { mergeCommit: { oid: sha(900 + p.number) } }),
  });
  const deps: LanderDeps = {
    db,
    checkout: () => dir,
    notify: (m) => said.push(m),
    // read once the lander has ended: what it merged is merged then
    readPr: (_repo, n) => {
      const p = pulls.find((x) => x.number === n)!;
      if (now.merges.has(n)) p.state = 'closed';
      return row(p);
    },
    readVerdict: (repo, n) => gate.mayLand(repo, n),
    autoRefusal: (repo, n, head, by) => duty.refusal({ repo, base: 'main' }, n, head, by === 'closing'),
    tool,
    ...options.lander,
  };
  const reviews = new PrReviews(db);
  // The real gate over NERV's own reviews: what NERV recorded decides.
  const gate = new ReviewGate({
    reviews: () => reviews,
    gh: async (args) => {
      const call = `gate ${args[1] === 'graphql' ? 'graphql' : args.join(' ')}`;
      gateAsked.push(call);
      if (now.refuse(call)) throw new Error('Command failed: gh');
      return ghAnswer(
        pulls.map((p) => ({
          ...row(p),
          number: p.number,
          body: p.body ?? '',
          comments: p.comments,
          files: p.files.flatMap((f) => [f.filename, ...(f.previous_filename ? [f.previous_filename] : [])]),
          ...(p.steps ? { steps: p.steps } : {}),
          ...(p.stepsAt ? { stepsAt: p.stepsAt } : {}),
        })),
        args,
      );
    },
    repos: () => ['alpha', 'project-harness'],
    viewer: async () => 'voidbrain',
    ownerApproved: () => [],
  });
  /** NERV's own review of a commit, as `end` leaves it. */
  const read = (
    n: number,
    end: 'APPROVE' | 'CHANGES' | 'broke' | 'running',
    head = sha(n),
    at = new Date(),
    [repo, kind] = ['alpha', 'design'] as [string, 'design' | 'security'],
  ) => {
    const asked = reviews.ask({ repo, pr: n, head, base: 'main', class: kind, builders: ['one'] }, at);
    reviews.begins(asked.id, { reader: 'r', model: 'two', why: 'w' }, at);
    if (end === 'broke') reviews.broke(asked.id, 'r', 'it gave no verdict', 0, at);
    else if (end !== 'running') reviews.says(asked.id, 'r', { verdict: end, findings: [], tokens: 1 }, at);
  };
  const lander = new Lander(deps);
  const rounds = new LandingRounds(db);
  const duty: LandingDuty = new LandingDuty({
    lander,
    rounds,
    prs,
    mayLand: (repo, n) => gate.mayLand(repo, n),
    listed: async () => [],
    outside: () => null,
    viewer: async () => 'voidbrain',
    held: (branch) => heldHours(branch, now.hours),
    flakes: [{ record: 'B-001', check: 'windows' }],
    aggregates: [],
    rerun: async (t) => {
      repairs.push(`rerun #${t.pr}`);
      return repairs.filter((r) => r === `rerun #${t.pr}`).length === 1 ? 'B-001' : null;
    },
    repairs: () => now.repairs,
    tell: (m) => said.push(m),
  });
  /** One round and the lander run it starts; the stub tool merges nothing, `merges` is what GitHub then says. */
  const round = async (merges: number[] = [], repo = 'alpha') => {
    writeFileSync(tool, now.tool);
    now.merges = new Set(merges);
    await duty.round({ repo, base: 'main' }, []);
    duty.tellRed();
    await lander.settled(repo);
  };
  const words = () => Object.fromEntries(rounds.view()[0]!.prs.map((w) => [w.pr, w.why]));
  const landed = () => lander.rows().map((r) => [r.pr, r.state, r.asked_by]);
  return { db, read, row, lander, rounds, round, words, landed, said, repairs, asked, gateAsked, now, pulls, deps };
}
