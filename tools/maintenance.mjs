// Enforces fresh, input-bound review evidence. Semantic judgments remain reviewed agent work.
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync, realpathSync, lstatSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, relative, isAbsolute, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { friction } from './friction.mjs';
// B-227: each review is a file of its own, so parallel PRs that review different inputs do not conflict. The one file
// every review rewrote before is read as the first review and never written again.
const FIRST = 'docs/agents/maintenance-review.json';
const REVIEWS = 'docs/agents/maintenance-reviews';
/** Every committed review, oldest first: { path, review }. */
export function reviews(root) {
  const own = existsSync(resolve(root, REVIEWS))
    ? readdirSync(resolve(root, REVIEWS)).filter((f) => f.endsWith('.json'))
    : [];
  return [...(existsSync(resolve(root, FIRST)) ? [FIRST] : []), ...own.sort().map((f) => `${REVIEWS}/${f}`)]
    .map((path) => ({ path, review: JSON.parse(readFileSync(resolve(root, path), 'utf8')) }))
    .sort((a, b) => Date.parse(a.review.reviewed) - Date.parse(b.review.reviewed));
}
export function maintenance(root, args) {
  root = realpathSync(root);
  const [command, ...flags] = args;
  if (!['check', 'review'].includes(command)) throw Error('Use check or review');
  let outcomes;
  for (const flag of flags) {
    if (command !== 'review' || outcomes !== undefined || !flag.startsWith('--outcomes='))
      throw Error('Invalid or duplicate option');
    outcomes = flag.slice(11);
  }
  const stamp = JSON.parse(readFileSync(resolve(root, '.harness.json'), 'utf8')),
    cfg = stamp.maintenance;
  if (!cfg?.enabled) {
    if (Number(String(stamp.version ?? '0').split('.')[0]) >= 3)
      throw Error('Harness 3.0 requires enabled maintenance policy');
    return { enabled: false, note: 'Maintenance enforcement not adopted' };
  }
  const safe = (path) => {
    if (
      typeof path !== 'string' ||
      !path ||
      isAbsolute(path) ||
      path.split(/[\\/]/).some((p) => p === '..' || p === '.git')
    )
      throw Error('Invalid maintenance path');
    const full = resolve(root, path);
    let ancestor = full;
    while (!existsSync(ancestor) && ancestor !== root) ancestor = dirname(ancestor);
    const parentRel = relative(root, realpathSync(ancestor));
    if (parentRel.startsWith('..') || isAbsolute(parentRel)) throw Error('Maintenance path escapes checkout');
    if (existsSync(full)) {
      const rel = relative(root, realpathSync(full));
      if (rel.startsWith('..') || isAbsolute(rel)) throw Error('Maintenance path escapes checkout');
    }
    return full;
  };
  if (!Array.isArray(cfg.inputs) || !cfg.inputs.length || !Number.isInteger(cfg.reviewDays) || cfg.reviewDays < 1)
    throw Error('Configure inputs and positive reviewDays');
  const inputs = Object.fromEntries(
    [...new Set(cfg.inputs)].sort().map((path) => [
      path,
      createHash('sha256')
        .update(readFileSync(safe(path)))
        .digest('hex'),
    ]),
  );
  const policy = createHash('sha256').update(JSON.stringify(cfg)).digest('hex');
  for (const path of [dirname(REVIEWS), FIRST, REVIEWS]) {
    try {
      if (lstatSync(resolve(root, path)).isSymbolicLink()) throw Error('Refusing symlink review destination');
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    safe(path);
  }
  const past = reviews(root);
  for (const { path, review } of past) {
    safe(path);
    if (review.schemaVersion !== 1 || !Number.isFinite(Date.parse(review.reviewed)))
      throw Error(`${path} is not a maintenance review`);
  }
  // The newest review of an input decides, so a text that goes back to an older reviewed one needs a review again.
  const reviewed = Object.assign({}, ...past.map(({ review }) => review.inputs));
  const reviewedPolicy = past.findLast(({ review }) => review.policy)?.review.policy;
  const changed = Object.keys(inputs).filter((path) => reviewed[path] !== inputs[path]);
  // Refuses a row without its evidence or target; returns the rows whose target is no longer there.
  const validate = (rows) => {
    const gone = [];
    if (!Array.isArray(rows) || !rows.length) throw Error('Review outcomes required');
    for (const row of rows) {
      if (
        !['rule', 'tool', 'skill', 'none'].includes(row.kind) ||
        !['implemented', 'backlog', 'no-change'].includes(row.disposition) ||
        typeof row.evidence !== 'string' ||
        !row.evidence.trim()
      )
        throw Error('Invalid review outcome');
      if (row.disposition === 'backlog') {
        if (!/^[BF]-\d{3}$/.test(row.target ?? '')) throw Error('Outcome must link an owning active backlog record');
        if (
          !new RegExp(`^### (?:<a id="[fb]-\\d+"><\\/a>)?(?:\\[(?:✨|🐞) )?${row.target}(?:\\]\\(#top\\))?$`, 'm').test(
            readFileSync(resolve(root, 'docs/BACKLOG.md'), 'utf8'),
          )
        )
          gone.push(`Outcome must link an owning active backlog record (${row.target})`);
      } else if (row.disposition === 'implemented') {
        if (!existsSync(safe(row.target))) gone.push(`Implemented target missing (${row.target})`);
      } else if (row.kind !== 'none') throw Error('No-change outcome must use kind none');
    }
    return gone;
  };
  const newest = past.at(-1);
  // A review recorded on top would have to be dated later still, so the wrong date is corrected first.
  if (newest && Date.parse(newest.review.reviewed) - Date.now() > 864000)
    throw Error(
      `${newest.path} is dated in the future: correct the date in "reviewed" (and in its file name), then run this again`,
    );
  if (command === 'review') {
    if (!outcomes) throw Error('Provide reviewed --outcomes=PATH; the tool never invents policy');
    const given = JSON.parse(readFileSync(safe(outcomes), 'utf8'));
    const [gone] = validate(given);
    if (gone) throw Error(gone);
    const recorded = new Set(past.flatMap(({ review }) => review.outcomes.map((row) => JSON.stringify(row))));
    const fresh = given.filter((row) => !recorded.has(JSON.stringify(row)));
    const result = {
      schemaVersion: 1,
      // Always after the reviews it follows, so it decides for its inputs.
      reviewed: new Date(Math.max(Date.now(), Date.parse(newest?.review.reviewed ?? 0) + 1)).toISOString(),
      ...(reviewedPolicy === policy ? {} : { policy }),
      inputs: Object.fromEntries(changed.map((path) => [path, inputs[path]])),
      measurements: friction(root, ['report']),
      outcomes: fresh.length ? fresh : given,
    };
    if (
      cfg.requireMeasurement &&
      (!result.measurements.samples ||
        !result.measurements.latestAt ||
        (Date.now() - Date.parse(result.measurements.latestAt)) / 86400000 > cfg.reviewDays)
    )
      throw Error('Finish a timed workflow before recording review');
    const text = JSON.stringify(result, null, 2) + '\n';
    const name = `${result.reviewed.replaceAll(':', '')}-${createHash('sha256').update(text).digest('hex').slice(0, 8)}`;
    mkdirSync(resolve(root, REVIEWS), { recursive: true });
    writeFileSync(resolve(root, REVIEWS, `${name}.json`), text, { flag: 'wx' });
    return result;
  }
  const last = newest?.review;
  if (!last) throw Error('Maintenance review missing: review evidence, then record review');
  // As with the single file, a target must exist in the newest review and a new review clears it; in an older one it
  // is only named, or a record closed in a parallel PR would fail this check for good.
  const warnings = past.flatMap(({ path, review }) => validate(review.outcomes).map((gone) => `${path}: ${gone}`));
  const current = warnings.find((warning) => warning.startsWith(`${newest.path}: `));
  if (current) throw Error(`${current}: review it, then record review`);
  const age = (Date.now() - Date.parse(last.reviewed)) / 86400000;
  // the clock alone turns no pull request and no push red (due.mjs, byChange): the session start and the daily run fail
  const late = age > cfg.reviewDays ? [`stale: no review in the last ${cfg.reviewDays} days`] : [];
  if (/^(?:pull_request|push|merge_group)/.test(process.env.GITHUB_EVENT_NAME ?? '')) warnings.push(...late.splice(0));
  const why = [
    ...late,
    ...(reviewedPolicy === policy ? [] : ['policy changed']),
    ...(changed.length ? [`inputs changed: ${changed.join(', ')}`] : []),
  ];
  if (why.length)
    throw Error(
      `Maintenance review needed (${why.join('; ')}): review evidence, implement/propose owned improvements, then record review`,
    );
  if (cfg.requireMeasurement && !(last.measurements?.samples > 0)) throw Error('Timed measurement evidence missing');
  return {
    enabled: true,
    reviewed: last.reviewed,
    outcomes: past.flatMap(({ review }) => review.outcomes),
    ...(warnings.length ? { warnings } : {}),
    measurementSamples: last.measurements.samples,
    note: 'Evidence structure/freshness verified; semantic correctness requires review',
  };
}
const isMain = () => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
};
if (isMain()) {
  try {
    // F-096-T04: with workItems.views "built", outcomes are checked against a fresh build of the ledger.
    const home = fileURLToPath(new URL('..', import.meta.url));
    const items = existsSync(resolve(home, '.harness.json'))
      ? JSON.parse(readFileSync(resolve(home, '.harness.json'), 'utf8')).workItems
      : undefined;
    // F-123-T02: live views are checked against a fresh local build too; F-140-T01: unset means built
    if (items?.enabled && ['built', 'live'].includes(items.views ?? 'built'))
      (await import('./work-items.mjs')).buildView(home);
    const result = maintenance(fileURLToPath(new URL('..', import.meta.url)), process.argv.slice(2));
    console.log(JSON.stringify(result, null, 2));
    for (const warning of result.warnings ?? []) console.warn(`! ${warning}`);
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
