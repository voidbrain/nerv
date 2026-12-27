import type { RiverBatch, RiverTrain, TrainPanelLabels } from '@voidbrain/bricks/components';
import type { RiverPastBatch } from '../../src/batch-river.ts';
import { dayLabel, formatDate, nearWhen } from '../../src/dates.ts';
import { isoDay } from '../../src/forecast.ts';
import type { LandingTrainView } from '../../src/landing-zone.ts';
import { queueName } from '../../src/queue-runs.ts';
import { repoMark, type RepoName } from '../../src/workshop-cards.ts';
import type { messages } from './i18n';

type Messages = { [K in keyof (typeof messages)['en']]: string };

/** The River's id of a Landing zone train, `<repo>#<number>` (`lander` before its train PR). */
export function trainId(x: LandingTrainView): string {
  return `${x.repo}#${x.number ?? 'lander'}`;
}

/** F-191-T13: when a train in flight should merge, in ms: its start plus the measured landing hours; null unknown. */
export function expectedMerge(x: LandingTrainView, hours: number | null | undefined): number | null {
  return !x.landed && x.startedAt && typeof hours === 'number' ? Date.parse(x.startedAt) + hours * 3600_000 : null;
}

/**
 * F-191-T03: a Landing zone train as 🧱 Bricks draws it (bx-river's train, bx-train-panel), shared by the River and, for
 * F-191-T04, the Timeline calendar's landings. `several`: trains of more than one project are drawn, so the head names
 * its project; `hours`: the repository's measured landing time (F-170-T24), null when none.
 */
export function riverTrain(
  x: LandingTrainView,
  c: {
    t: Messages;
    lang: 'it' | 'en';
    repos: readonly RepoName[];
    hours: number | null | undefined;
    now: number;
    several: boolean;
    /** Drawn in bx-train-panel, not as the River's head. */
    panel?: boolean;
  },
): RiverTrain {
  const { t, lang } = c;
  const time = (at: string | null) => (at ? formatDate(at, lang).time : '');
  const { mark, name } = repoMark(c.repos, x.repo);
  // A failed check is the train's: its name follows the train's, and each PR opens that run (the meter counts PRs).
  const run = x.failed.find((f) => f.url)?.url;
  // B-368-T02: a lander still waiting for its PRs' checks has no train PR yet; F-191-T13: NERV's own landing too.
  const train = (x.nerv ? t.rvNervLanding : x.number === null ? t.rvLander : t.rvTrain.replace('{n}', String(x.number)))
    .replace('{project}', c.several ? name : '')
    .trim();
  // F-191-T13: in flight, the expected merge is its start plus the measured landing time (F-170-T24).
  const at = expectedMerge(x, c.hours);
  const when = at === null ? null : nearWhen(at, c.now, lang);
  // B-510: the panel's Merge fact (rvTpMerge) already says merge, so there it is the time alone.
  const expected = when && !c.panel ? t.rvTrainExpected.replace('{time}', when) : when;
  // F-181-T42: a landing train's head is its name; Bricks says "started 22:10" after it (F-033-T27).
  const head =
    x.landed && x.mergedAt ? t.rvTrainLanded.replace('{train}', train).replace('{time}', time(x.mergedAt)) : train;
  return {
    id: trainId(x),
    label: x.failed.length ? `${head} · ${x.failed.map((f) => f.name).join(', ')}` : head,
    state: x.checks,
    // The mock's cells: project icon, "NERV#1473", the PR's title and its own checks in words (🧱 Bricks 0.31.0).
    prs: x.prs.map((p) => ({
      label: `${name}#${p.number}`,
      state: p.checks ?? x.checks,
      href: run ?? `https://github.com/voidbrain/${x.repo}/pull/${p.number}`,
      merged: p.merged,
      ...(mark === name ? {} : { projectMark: mark }),
      ...(p.title ? { title: p.title } : {}),
      // F-181-T46: a running PR says its checks done of total (the train's jobs, when the store has them).
      ...(x.jobs?.length && (p.checks ?? x.checks) === 'running'
        ? { checksDone: x.jobs.filter((j) => j.state === 'passed').length, checksTotal: x.jobs.length }
        : {}),
    })),
    // F-181-T47: when it landed: a past batch in no train stands before the first train landed after it ended.
    ...(x.landed && x.mergedAt
      ? { landed: true, at: Date.parse(x.mergedAt), day: dayLabel(isoDay(Date.parse(x.mergedAt)), lang) }
      : {}),
    // F-191-T13: each CI job with its state in words (a failed one opens its run), the reruns, the expected merge.
    ...(x.jobs?.length
      ? { jobs: x.jobs.map((j) => ({ name: j.name, state: j.state, ...(j.url ? { href: j.url } : {}) })) }
      : {}),
    ...(x.reruns ? { reruns: x.reruns } : {}),
    ...(expected ? { expectedMerge: expected } : {}),
    ...(!x.landed && x.startedAt ? { started: time(x.startedAt) } : {}),
  };
}

/** A queue's name on one line. */
export function laneName(queue: number, t: Messages): string {
  return t.rvQueue.replace('{n}', queueName(queue)).replace(/ /g, '\u00a0');
}

/** F-181-T31: a past batch as bx-river and bx-train-panel (F-191-T20) name it, under the train that carried it. */
export function pastBand(b: RiverPastBatch, t: Messages): RiverBatch {
  return {
    id: b.id,
    label: `${queueName(b.queue)}·${b.batch}`,
    queue: laneName(b.queue, t),
    zone: 'past',
    status: 'done',
    done: b.done,
    total: b.total,
    hoursLeft: 0,
    steps: [],
    ...(b.train ? { train: b.train } : {}),
  };
}

/** B-356-T01: bx-train-panel's words. */
export function trainPanelLabels(t: Messages): Partial<TrainPanelLabels> {
  return {
    close: t.rvTpClose,
    checks: t.rvTpChecks,
    started: t.rvTpStarted,
    merge: t.rvTpMerge,
    prs: t.rvTpPrs,
    batches: t.rvTpBatches,
    newTab: t.rvNewTab,
    checksOf: t.rvChecksOf,
    jobs: t.rvTpJobs,
    jobStates: {
      queued: t.rvJobQueued,
      running: t.rvJobRunning,
      passed: t.rvJobPassed,
      failed: t.rvJobFailed,
      rerun: t.rvJobRerun,
      cancelled: t.rvJobCancelled,
    },
    reruns: t.rvReruns,
    rerun: t.rvRerun,
    states: {
      passed: t.rvCheckPassed,
      running: t.rvCheckRunning,
      failed: t.rvCheckFailed,
      waiting: t.rvCheckWaiting,
    },
  };
}
