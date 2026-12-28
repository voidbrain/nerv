/**
 * F-090-T08: starting a coding job from chat and the CLI (docs/decisions/coding-jobs.md). Both make the same
 * `coding.start_job` approval card. The service runs the job: a job approved inside a CLI process would run there and
 * die when the command exits, so the CLI asks the service to create the card and to decide it; it never runs an agent.
 */
import type { CodingJobAgent } from './coding-agents.ts';

export type CodingJobArgs = {
  repoId: string;
  agent: CodingJobAgent;
  prompt: string;
  stepId: string;
  model?: string;
};

/** The card's arguments for one backlog step: the same from a chat phrase and from `nerv job start`. */
export function codingJobArgs(input: {
  repoId: string;
  stepId: string;
  agent: CodingJobAgent;
  model?: string;
}): CodingJobArgs {
  return {
    repoId: input.repoId,
    agent: input.agent,
    prompt:
      `Work on backlog step ${input.stepId} in this repository: read docs/work/tasks/${input.stepId}.json and its ` +
      'record, follow AGENTS.md, commit on this branch and stop; do not push or open a pull request.',
    stepId: input.stepId,
    ...(input.model ? { model: input.model } : {}),
  };
}

export type CodingJobRequest =
  | { kind: 'start'; language: 'it' | 'en'; args: CodingJobArgs }
  | { kind: 'ask'; language: 'it' | 'en'; question: string };

const STEP = /\b(?:([a-z][a-z0-9-]*):)?([A-Z]-\d{3}-T\d{2})\b/g;
const VERB_IT = /\b(fai|esegui|avvia|lavora\s+su|fammi|parti\s+con)\b/i;
const VERB_EN = /\b(start|do|run|work\s+on)\b/i;
const AGENT = /\b(?:con|with|using|usa(?:ndo)?)\s+(claude-sdk|claude|codex|opencode)\b/i;
const MODEL = /\b(?:modello|model)\s+([A-Za-z0-9._:/-]+)/i;

/**
 * A chat request to start a coding job on one backlog step, read without a model: a verb, one step ID, the agent
 * ("con codex", "with claude") and the repository ("su nerv", "in nerv", "nerv:F-…", or the only allowlisted one).
 * Anything missing is asked, never guessed; a request with no start verb or no step is left to the planner (null).
 */
export function parseCodingJobRequest(
  text: string,
  repos: readonly string[],
  localModel?: string,
): CodingJobRequest | null {
  const it = VERB_IT.test(text);
  if (!it && !VERB_EN.test(text)) return null;
  const language: 'it' | 'en' = it ? 'it' : 'en';
  const steps = [...text.matchAll(STEP)];
  if (!steps.length) return null;
  const agentMatch = AGENT.exec(text);
  // "start F-… in nerv" with no agent is still a start request; a bare "do F-…?" question is not.
  const startLike = agentMatch || /^\s*(fai|esegui|avvia|start|run|do|work on)\b/i.test(text);
  if (!startLike) return null;
  const ask = (itText: string, enText: string): CodingJobRequest => ({
    kind: 'ask',
    language,
    question: language === 'it' ? itText : enText,
  });
  if (new Set(steps.map((m) => m[2])).size > 1)
    return ask('Un passo alla volta: quale avvio per primo?', 'One step at a time: which one first?');
  const stepId = steps[0]![2]!;
  const named =
    steps[0]![1] ??
    repos.find((r) =>
      new RegExp(`\\b(?:su|in|on|nel|del)\\s+${r.replace(/[\\^$.*+?()[\]{}|-]/g, '\\$&')}\\b`, 'i').test(text),
    );
  const repoId = named ?? (repos.length === 1 ? repos[0] : undefined);
  if (!repoId || !repos.includes(repoId))
    return ask(
      `In quale repository? Posso usare: ${repos.join(', ')}.`,
      `Which repository? I can use: ${repos.join(', ')}.`,
    );
  if (!agentMatch)
    return ask(
      `Con quale agente: claude, claude-sdk, codex o opencode?`,
      `With which agent: claude, claude-sdk, codex or opencode?`,
    );
  const agent = agentMatch[1]!.toLowerCase() as CodingJobAgent;
  const model = MODEL.exec(text)?.[1] ?? (agent === 'opencode' ? localModel : undefined);
  if (agent === 'opencode' && !model)
    return ask(
      'OpenCode lavora su un modello locale: quale modello locale uso?',
      'OpenCode runs on a local model: which local model should it use?',
    );
  return { kind: 'start', language, args: codingJobArgs({ repoId, stepId, agent, ...(model ? { model } : {}) }) };
}

/** The tools whose approval only the service may decide, because approving starts work that outlives a CLI call or that
 * one process only may do. */
const SERVICE_RUN = new Set([
  'coding.start_job',
  'coding.stop_job',
  'coding.followup_job',
  'coding.install_package',
  // B-585-T08: the service reads the part, slices it and lets the request go on.
  'fleet.print',
  // B-436-T12: one process only sends them, one at a time for each PR.
  'coding.approve_pr',
  'github.update_branch',
  'github.rerun_failed',
  'github.land_pr',
  'github.train_add',
]);

/**
 * `nerv approve` / `nerv reject`: a card of `SERVICE_RUN` is decided through the running service, so it runs there; every other card is decided in this process as before.
 */
export async function decideApproval(
  store: {
    db: import('node:sqlite').DatabaseSync;
    decide(id: string, decision: 'approve' | 'reject', source: string): unknown;
  },
  approvalId: string,
  decision: 'approve' | 'reject',
  viaService: (id: string, decision: 'approve' | 'reject') => Promise<unknown>,
): Promise<unknown> {
  const row = store.db
    .prepare('SELECT a.tool AS tool FROM approvals p JOIN actions a ON a.id = p.action_id WHERE p.id = ?')
    .get(approvalId) as { tool: string } | undefined;
  if (row && SERVICE_RUN.has(row.tool)) return viaService(approvalId, decision);
  return store.decide(approvalId, decision, 'cli');
}
