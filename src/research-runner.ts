/**
 * F-256-T16: the researcher's round with what NERV has: the plans of the projects from the live index's clones, the
 * GitHub CLI, and one question to the owner's own Claude subscription, whose program has no tool, server or file
 * (src/claude-subscription.ts) and stops at the queues' limit of the window. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { localClock } from './brief.ts';
import { ClaudeSubscription } from './claude-subscription.ts';
import { ownerLanguage, readConfig } from './config.ts';
import { inClone, mainOf } from './keeper-clones.ts';
import { planOf } from './plan-reader.ts';
import { ghLaterAs, type GhRun } from './released-prerequisites.ts';
import { researchRound, type RoundReaders } from './research-round.ts';
import { RESEARCH_TOPICS } from './research-topics.ts';
import { noteText, Researcher, RESEARCH_OFF, type ResearchRunner } from './researcher.ts';
import { askSubscription } from './subscription-route.ts';
import type { LiveIndexHealthView } from './workshop-health.ts';

const CLONES = join(homedir(), '.coordinator-index', 'clones');
const ASK_MS = 4 * 60_000;

/** One question of the round, by a program of its own that ends with it. */
export const bySubscription =
  (home: string, timeZone: () => string): RoundReaders['ask'] =>
  async (ask, signal) => {
    const program = new ClaudeSubscription();
    const stop = () => void program.close();
    signal?.addEventListener('abort', stop, { once: true });
    try {
      const { models } = readConfig(home);
      if (!models) throw new Error('no model is set up');
      const at = { home, timeZone: timeZone(), language: ownerLanguage(home), timeoutMs: ASK_MS, peer: false };
      const r = await askSubscription(program, { ask, models, ...at });
      // An unknown count is not zero.
      if (r.inputTokens === null || r.outputTokens === null) throw new Error('the model did not say what it used');
      const tokens = r.inputTokens + r.outputTokens + (r.cacheReadTokens ?? 0) + (r.cacheWriteTokens ?? 0);
      return { text: r.text, tokens };
    } finally {
      signal?.removeEventListener('abort', stop);
      await program.close();
    }
  };

export interface RunnerSources {
  language: () => 'en' | 'it';
  timeZone: () => string;
  ask: RoundReaders['ask'];
  /** The projects of the solution. */
  projects: () => Promise<string[]>;
  clones?: string;
  gh?: GhRun;
  now?: () => Date;
}

/** The packages a project's main names. */
async function packagesOf(clones: string, project: string): Promise<string[]> {
  const main = await mainOf(clones, project);
  if (!main) throw new Error("the live index's clone of this project cannot be read");
  // A project without packages is no failure; a list that cannot be read is.
  if (!(await inClone(clones, project, 'ls-tree', '--name-only', main, '--', 'package.json'))) return [];
  const file = await inClone(clones, project, 'show', `${main}:package.json`);
  try {
    const { dependencies = {}, devDependencies = {} } = JSON.parse(file) as Record<string, Record<string, string>>;
    return Object.keys({ ...dependencies, ...devDependencies });
  } catch {
    throw new Error('the package.json of this project cannot be read');
  }
}

export function researchRunner(sources: RunnerSources): ResearchRunner {
  const { clones = CLONES, gh = ghLaterAs('research'), now = () => new Date() } = sources;
  return {
    projects: async () => (await sources.projects()).filter((p) => Object.hasOwn(RESEARCH_TOPICS, p)),
    async round(project, { since, seen, tokens, signal, used }) {
      const names = await sources.projects();
      const plans = await Promise.all(names.map((p) => planOf(clones, p)));
      const silent = names.filter((_, i) => !plans[i]);
      if (silent.length) throw new Error(`the backlog of ${silent.join(', ')} cannot be read, so what is known is not`);
      const steps = plans.flatMap((p) => p!.steps);
      const backlog = [
        ...steps.flatMap((s) => [s.title, s.goal, ...s.lines]),
        ...plans.flatMap((p) => p!.pages.map((x) => x.text)),
      ].join('\n');
      return researchRound(
        {
          project,
          since,
          day: localClock(now(), sources.timeZone()).date,
          packages: await packagesOf(clones, project),
          backlog,
          titles: steps.map((s) => ({ id: `${s.project}:${s.id}`, title: s.title })),
          seen,
          names,
          tokens,
          language: sources.language(),
        },
        { gh, ask: sources.ask },
        signal,
        used,
      );
    },
  };
}

/** The researcher of the running NERV; what is worth a step or a second look goes to the owner's inbox, silently. */
export function researcherOf(
  db: DatabaseSync,
  nerv: {
    home?: string | undefined;
    liveIndexHealth(): Promise<LiveIndexHealthView>;
    scheduleSettings(): { timeZone: string };
    notice(message: string, way: { inboxOnly: true }): Promise<void>;
  },
): Researcher {
  const { home } = nerv;
  const timeZone = () => nerv.scheduleSettings().timeZone;
  const language = () => ownerLanguage(home);
  const runner = researchRunner({
    language,
    timeZone,
    ask: bySubscription(home ?? '', timeZone),
    async projects() {
      const health = await nerv.liveIndexHealth();
      if (health.state !== 'ready') throw new Error('the live index does not name the projects');
      return health.projects.map((p) => p.repo);
    },
  });
  const settings = () => ({
    ...((home ? readConfig(home).watch?.research : undefined) ?? RESEARCH_OFF),
    timeZone: timeZone(),
  });
  return new Researcher(db, runner, settings, (note) => nerv.notice(noteText(note, language()), { inboxOnly: true }));
}
