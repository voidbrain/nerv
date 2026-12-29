/**
 * F-256-T12: the review findings nobody answered, by the harness's own check (`findingOutcomes`, project-harness
 * F-173-T24). NERV runs its own copy of that check, never a project's code, on a small copy of what it reads: the
 * audits of the project's main and the steps their outcomes name. Plain TypeScript.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { filesOf, inClone, mainOf } from './keeper-clones.ts';
import type { Reading } from './keeper.ts';

const TOOL = 'tools/check-audits.mjs';
const OWN_TOOL = fileURLToPath(new URL(`../${TOOL}`, import.meta.url));
const AUDIT = /^docs\/audits\/[A-Za-z0-9._-]+\.json$/;
const STEP = /\b[BF]-\d{3}(?:-T\d{2})?\b/g;

export async function outcomeReading(clones: string, project: string, tool = OWN_TOOL): Promise<Reading> {
  let root: string | undefined;
  try {
    const main = await mainOf(clones, project);
    if (!main) return { unread: "The live index's clone of this project cannot be read." };
    const files = await filesOf(clones, project, main);
    const show = (path: string) => inClone(clones, project, 'show', `${main}:${path}`);
    if (!files.has(TOOL) || !(await show(TOOL)).includes('findingOutcomes'))
      return { unread: "Outcomes are not readable yet: the project's harness does not ask for them." };
    const { findingOutcomes } = (await import(pathToFileURL(tool).href)) as {
      findingOutcomes?: (root: string) => { problems: string[] };
    };
    if (!findingOutcomes) return { unread: "Outcomes are not readable yet: NERV's harness has no check for them." };
    const folder = (root = await mkdtemp(join(tmpdir(), 'nerv-outcomes-')));
    const put = async (path: string, text: string) => {
      await mkdir(dirname(join(folder, path)), { recursive: true });
      await writeFile(join(folder, path), text);
    };
    for (const path of [...files.keys()].filter((p) => AUDIT.test(p))) {
      const text = await show(path);
      await put(path, text);
      // Only whether a step exists is asked, so an empty file is enough.
      for (const id of new Set(text.match(STEP)))
        for (const step of [`docs/work/tasks/${id}.json`, `docs/work/records/${id}.json`])
          if (files.has(step)) await put(step, '');
    }
    return {
      found: findingOutcomes(folder).problems.map((problem) => {
        const day = /^docs\/audits\/(\d{4}-\d{2}-\d{2})/.exec(problem)?.[1];
        return {
          subject: problem,
          what: `A review finding is not answered: ${problem}`,
          clears: 'It has its outcome with a date: fixed, a step, declined or nothing.',
          ...(day ? { since: `${day}T00:00:00.000Z` } : {}),
        };
      }),
    };
  } catch (e) {
    return { unread: `Not read: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 200)}` };
  } finally {
    if (root) await rm(root, { recursive: true, force: true });
  }
}
