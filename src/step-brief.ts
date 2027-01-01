/**
 * F-256-T85: the brief of an agent outside the queues, made from a step of the plan: the step, its record, the decisions
 * and the earlier findings that name the record, as they stand on the project's main in the live index's clone. Reads
 * only. The rules every agent follows are the harness's own (`npm run new -- brief`). Plain TypeScript.
 */
import { mainOf, textsOf } from './keeper-clones.ts';

const STEP = /^([a-z][a-z0-9-]*):(([A-Z]-\d+)-T\d+)$/;
/** Each record a text names, with its project when that stands before it. */
const RECORDS = /(?<![\w:-])(?:([a-z][a-z0-9-]*):)?([A-Z]-\d+)(?!\w)/g;
const DECISIONS = 'docs/decisions/';
/** Dated evidence: what was found before. A record's own notes come first. */
const FINDINGS = ['docs/audits/', 'docs/evaluations/'];

interface Task {
  status?: string;
  title?: string;
  history?: { date?: string; text?: string }[];
}

/**
 * The brief of a step (`repo:ID`); an error in words when the plan has no such step or cannot be read. `begin` gets the
 * step's title once the brief is whole: an agent is shown on its step only when it has a brief.
 */
export async function stepBrief(clones: string, step: string, begin?: (title: string) => void): Promise<string> {
  const [, repo, id, record] = STEP.exec(step) ?? [];
  if (!repo || !id || !record) throw new Error(`${step} is not a step of the plan: give it as REPO:ID.`);
  const main = await mainOf(clones, repo);
  if (!main) throw new Error(`The plan of ${repo} cannot be read: the live index has no clone of it here.`);
  const [task, page, notes] = [
    `docs/work/tasks/${id}.json`,
    `docs/work/records/${record}.md`,
    `docs/work/notes/${record}/`,
  ];
  const texts = await textsOf(clones, repo, main, task, page, notes, DECISIONS, ...FINDINGS);
  const own = texts.get(task);
  if (own === undefined) throw new Error(`${step} is not a step of the plan on the main of ${repo}.`);
  const { title, status, history: past = [] } = JSON.parse(own) as Task;
  if (status === 'closed') throw new Error(`${step} is closed: work on it again needs a step of its own.`);
  const said = texts.get(page);
  if (said === undefined)
    throw new Error(`The record of ${step} cannot be read: ${page} is not on the main of ${repo}.`);

  // Another project's record of the same number is not this one.
  const names = (text: string) =>
    [...text.matchAll(RECORDS)].some(([, of, id]) => id === record && (!of || of === repo));
  const naming = (folders: string[]) =>
    [...texts]
      .filter(([path]) => path.endsWith('.md') && folders.some((f) => path.startsWith(f)))
      .map(([path, text]) => [path, parts(text).filter(names)] as const)
      .filter(([, found]) => found.length)
      .map(([path, found]) => `${path}:\n${found.join('\n')}`);
  const history = past.map((h) => `${h.date}: ${h.text}`);
  const findings = [
    ...(history.length ? [`${task}, history:\n${history.join('\n')}`] : []),
    // A note's file starts with its day and time.
    ...[...texts.keys()]
      .filter((path) => path.startsWith(notes))
      .sort()
      .reverse()
      .map((path) => `${path}:\n${texts.get(path)!.trim()}`),
    ...naming(FINDINGS),
  ];
  const list = (found: string[]) => (found.length ? found.join('\n\n') : `None names ${record}.`);
  begin?.(title ?? id);
  return [
    `Brief of ${step}, from the main of ${repo} at ${main.slice(0, 9)}.`,
    'Follow the AGENTS.md of the repository and its standard rules for an agent (npm run new -- brief).',
    `## Step\n\n${own.trim()}`,
    `## Record\n\n${said.trim()}`,
    `## Decisions\n\n${list(naming([DECISIONS]))}`,
    `## Earlier findings\n\n${list(findings)}`,
  ].join('\n\n');
}

/** A page's paragraphs, list items and table rows, each whole. */
const parts = (text: string): string[] =>
  text.split(/\n[ \t]*\n|\n(?=[ \t]*(?:[-*] |\d+\. |\||#))/).filter((p) => p.trim());
