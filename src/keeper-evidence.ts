/**
 * F-256-T13: what a repair is told of its finding, read by NERV itself: why a pull request does not land, with the points of its
 * review and the end of its failed log; the end of main's failed log; the package to update and its version. The job gets
 * no permission for it. All of it is data from outside: secrets are hidden, each part has its length, and what cannot be
 * handed over in full starts no job, nor does a pull request with no defect. A security finding is never written where a job
 * could repeat it: it is the owner's.
 */
import { execFile } from 'node:child_process';
import type { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { prNumber } from './at-work.ts';
import { gitCommandEnv } from './coding-job-git-env.ts';
import { redactOutput } from './coding-job-output.ts';
import { IDLE_PR_MS } from './keeper.ts';
import type { FindingKind } from './keeper-duties.ts';
import { didNotRun, mainRuns } from './main-runs.ts';
import { neutralText } from './neutral-words.ts';
import { waitsForOwner } from './owner-answer.ts';
import { dependabotPrs, newer, npmVersions, versionToAsk, type NpmVersions } from './package-version.ts';
import { PrReviews } from './pr-reviews.ts';
import { JOB_BRANCH, MISFIT } from './pr-roles.ts';
import { dependabotHas, type RepairRead } from './repair-evidence.ts';
import { prReviewClass } from './review-class.ts';
import type { GhRun } from './released-prerequisites.ts';
import { strayQuestion } from './stray-documents.ts';
import { whyFailed } from './why-failed.ts';

export interface EvidenceAsk {
  /** The project that is repaired. */
  repo: string;
  kind: FindingKind;
  subjects: readonly string[];
}

const OWNER = 'voidbrain';
/** The end of the logs, all together. */
const LOG_MAX = 4_000;
/** Failed runs that are read; one more is named. */
const LOGS = 3;
const REVIEW_MAX = 3_500;
const MISFIT_MAX = 1_000;

/** `gh` for a log: it is long, and GitHub takes its time. */
export const ghLogs: GhRun = async (args) =>
  (
    await promisify(execFile)('gh', args, {
      encoding: 'utf8',
      env: gitCommandEnv(),
      timeout: 60_000,
      maxBuffer: 64 * 1024 * 1024,
    })
  ).stdout;

const at = (repo: string) => ['--repo', `${OWNER}/${repo}`];
class Unread extends Error {}

/** The end of each failed run's log. A run that shows none cannot be handed over. */
async function logs(gh: GhRun, repo: string, runs: readonly { id: string; name: string }[]): Promise<string[]> {
  const read = runs.slice(0, LOGS);
  const parts: string[] = [];
  for (const { id, name } of read) {
    const log = redactOutput((await gh(['run', 'view', id, ...at(repo), '--log-failed'])).trimEnd());
    if (!log.trim()) throw new Unread(`GitHub shows no log of the failed run of ${name}`);
    const end = log.slice(-Math.floor(LOG_MAX / read.length));
    parts.push(`The end of the log of ${name} (run ${id}):\n${end}`);
  }
  const more = runs.slice(LOGS).map((r) => `${r.name} (run ${r.id})`);
  return more.length ? [...parts, `Also failed: ${more.join(', ')}`] : parts;
}

async function redMain(gh: GhRun, repo: string): Promise<RepairRead> {
  const { ended, failed: red, notRun } = await mainRuns(gh, repo);
  if (!red.length && notRun.length) return { unread: notRun.map(didNotRun).join(' ') };
  if (!ended) return { text: 'GitHub shows no run on main that has ended.' };
  if (!red.length) return { unread: 'the last runs on main are green again' };
  const parts = await logs(
    gh,
    repo,
    red.map((r) => ({ id: String(r.databaseId), name: r.workflowName })),
  );
  return {
    text: [`Red on main at ${red[0]!.headSha}: ${red.map((r) => r.workflowName).join(', ')}.`, ...parts].join('\n\n'),
  };
}

interface Pr {
  state: string;
  headRefName: string;
  headRefOid: string;
  baseRefName?: string;
  title?: string;
  body?: string;
  isDraft?: boolean;
  updatedAt?: string;
  isCrossRepository?: boolean;
  mergeable: string;
  files?: { path: string }[];
  statusCheckRollup: { name?: string; context?: string; conclusion?: string; state?: string; detailsUrl?: string }[];
}

/** What NERV wrote on the pull request about the record of its step. */
function misfits(body: string): string {
  const [, after = ''] = body.split(`${MISFIT}\n\n`);
  return redactOutput(after.split('\n\n')[0]!.slice(0, MISFIT_MAX));
}

async function openPr(db: DatabaseSync, gh: GhRun, repo: string, subject: string, now: Date): Promise<RepairRead> {
  const n = prNumber(subject);
  if (n === null) return { unread: `${subject} is no pull request` };
  const fields =
    'state,headRefName,headRefOid,baseRefName,title,body,isDraft,updatedAt,isCrossRepository,mergeable,files,statusCheckRollup';
  const pr = JSON.parse(await gh(['pr', 'view', String(n), ...at(repo), '--json', fields])) as Pr;
  if (pr.state !== 'OPEN') return { unread: `${subject} is no longer open` };
  // The draft of a session is its maker's while it moves; that of a finished job is nobody's.
  if (pr.isDraft && !JOB_BRANCH.test(pr.headRefName) && !(now.getTime() - Date.parse(pr.updatedAt ?? '') > IDLE_PR_MS))
    return { held: 'it is a draft' };
  if (pr.isCrossRepository) return { held: 'it is not ours' };
  const { title = '', body = '', baseRefName: base = 'main' } = pr;
  const asked = { repo, title, body, branch: pr.headRefName, head: pr.headRefOid, base };
  const files = (pr.files ?? []).map((f) => f.path);
  const waits = await waitsForOwner(gh, asked, files);
  if (waits) return { held: waits };
  const parts = [`Pull request ${subject}, branch ${pr.headRefName}, commit ${pr.headRefOid}.`];
  if (pr.mergeable === 'CONFLICTING') parts.push(`It conflicts with ${base}.`);
  const record = misfits(body);
  if (record) parts.push(`The record of its step does not fit what it changes; correct the record:\n${record}`);
  const review = new PrReviews(db)
    .of(repo, n)
    .filter((r) => r.state === 'approved' || r.state === 'changes')
    .at(-1);
  if (review?.state === 'changes') {
    const points = review.findings;
    if (points.some((f) => f.security))
      return { owner: `The review of ${subject} in ${repo} has a point that is not for a job. Who repairs it?` };
    const said = points
      .map((f) => `- ${f.where}${f.blocking ? '' : ' (not needed to land)'}: ${redactOutput(f.what)}`)
      .join('\n');
    if (said.length > REVIEW_MAX || !points.length)
      return { owner: `The review of ${subject} in ${repo} cannot be handed to a job in full. Who repairs it?` };
    const newer = review.head === pr.headRefOid ? '' : `, of its commit ${review.head}`;
    parts.push(`What its review asks for${newer}:\n${said}`);
  }
  const failed = pr.statusCheckRollup.filter((c) =>
    ['FAILURE', 'ERROR', 'TIMED_OUT', 'STARTUP_FAILURE'].includes(c.conclusion || c.state || ''),
  );
  const runs = new Map<string, string>();
  for (const c of failed) {
    const id = /\/actions\/runs\/(\d+)/.exec(c.detailsUrl ?? '')?.[1];
    if (id) runs.set(id, [runs.get(id), c.name ?? 'a check'].filter(Boolean).join(', '));
  }
  if (failed.length) parts.push(`Red: ${failed.map((c) => c.name ?? c.context ?? 'a check').join(', ')}.`);
  parts.push(
    ...(await logs(
      gh,
      repo,
      [...runs].map(([id, name]) => ({ id, name })),
    )),
  );
  if (parts.length === 1) return { held: 'nothing is wrong with it that a job could mend' };
  // A change of what is guarded, or one that says so itself, can touch a weakness.
  const guarded = review?.class === 'security' || (files.length > 0 && prReviewClass(files) === 'security');
  return { text: parts.join('\n\n'), delicate: guarded || !neutralText(`${title}\n${body}`) };
}

const PACKAGE = /^(?:@[\w.-]+\/)?[\w.-]+(?:[/:][\w.-]+)*$/;
const VERSION = /^\d+(?:\.\d+)*(?:[-+.][\w.-]+)?$/;

async function packages(gh: GhRun, repo: string, now: Date, npm: NpmVersions): Promise<RepairRead> {
  const list = JSON.parse(
    await gh([
      'api',
      `repos/${OWNER}/${repo}/dependabot/alerts?state=open&per_page=100`,
      '--jq',
      '[.[] | {name: .dependency.package.name, ecosystem: .dependency.package.ecosystem, fixed: .security_vulnerability.first_patched_version.identifier}]',
    ]),
  ) as { name: unknown; ecosystem?: unknown; fixed: unknown }[];
  if (!Array.isArray(list)) throw new Unread('GitHub answered something that is not a list');
  const to = new Map<string, string>();
  const without = new Set<string>();
  const onNpm = new Set<string>();
  for (const { name, ecosystem, fixed } of list) {
    if (typeof name !== 'string' || !PACKAGE.test(name)) continue;
    if (ecosystem === 'npm') onNpm.add(name);
    if (typeof fixed !== 'string' || !VERSION.test(fixed)) without.add(name);
    else if (!to.has(name) || newer(fixed, to.get(name)!)) to.set(name, fixed);
  }
  // B-651-T03: what Dependabot brings in a pull request is no work for a job.
  const prs = (to.size ? await dependabotPrs(gh, `${OWNER}/${repo}`) : []).filter(
    (p) => to.has(p.name) && !newer(to.get(p.name)!, p.to),
  );
  for (const p of prs) to.delete(p.name);
  const lines: string[] = [];
  for (const [name, fixed] of to)
    if (onNpm.has(name)) {
      const published = await npm(name).catch((e: unknown) => {
        throw new Unread(`npm did not answer: ${whyFailed(e)}`);
      });
      lines.push(`Update ${name} to ${versionToAsk(fixed, published, now)}.`);
    } else lines.push(`Update ${name} to ${fixed} or newer.`);
  const text = lines.join('\n');
  // What no version repairs, or what is no package, is not for a job.
  const names = [...without].sort();
  if (to.size && neutralText(text)) return { text, delicate: true, without: names, prs };
  if (!to.size && prs.length) return { held: dependabotHas(prs), without: names, prs };
  return names.length
    ? { owner: `${repo}: no newer version repairs ${names.join(', ')}. What should happen with them?`, without: names }
    : { owner: `${repo} has open alerts that name no package a job can update. Who looks at them?` };
}

/** What NERV reads for a repair; `unread` when it could not, so that it is read again and no job starts. */
export async function evidenceOf(
  db: DatabaseSync,
  gh: GhRun,
  ask: EvidenceAsk,
  now = new Date(),
  npm: NpmVersions = npmVersions,
): Promise<RepairRead> {
  try {
    if (ask.kind === 'main-ci') return await redMain(gh, ask.repo);
    if (ask.kind === 'idle-prs') return await openPr(db, gh, ask.repo, ask.subjects[0] ?? '', now);
    if (ask.kind === 'security-alerts') return await packages(gh, ask.repo, now, npm);
    if (ask.kind === 'stray-documents') return { owner: strayQuestion(ask.subjects) };
    return { unread: `nothing is read for ${ask.kind}` };
  } catch (e) {
    return { unread: e instanceof Unread ? e.message : `GitHub did not answer: ${whyFailed(e)}` };
  }
}
