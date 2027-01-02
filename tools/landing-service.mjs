// The local services a lander may ask (merge-when-green.mjs), each a loopback URL a project sets in .harness.json
// `landing`. Copied from the project harness `core/tools/`. The lander POSTs JSON; `repo` is owner/name, or null when it
// cannot tell.
//
// waitService (F-160-T01) watches PR threads (NERV:F-173-T07). Between rounds it is sent { repo, prs, timeoutSeconds };
// it answers (any 2xx) once one of those PRs gets an event, or at the timeout, and the lander reads GitHub again, at
// most once every MIN_ROUND seconds (review of #648: a service answering at once cannot drain the API limit). When it
// does not answer, the lander says so and polls GitHub every --every seconds until it answers again. Unset, the lander
// polls. Rounds woken early do not count toward PENDING_ROUNDS: see countedRound.
//
// mergeCheck (F-173-T31, NERV:F-191-T26) says which PRs may merge now (their review, say). It is sent
// { repo, prs: [{ pr, head }] } and answers { prs: [{ pr, head, ok, why }] }: `ok` true with the head it judged, or false
// with the reason in `why`. Asked before a train is built and again just before each merge, of every PR in it. A PR
// merges only when all that is said of it is `ok` true for the head that was sent; when no whole answer comes in three
// tries, or none in three minutes, nothing does. The setting is the base branch's, as GitHub has it, so it holds wherever the lander starts; one
// in the checkout counts where the base branch has none. The lander reads it once and hands it to its watches. Unset,
// nothing is asked, and the run says so. Settings that cannot be read, and a key of `landing` that is not one of the two
// here, stop the lander (exit 1), and check:rules refuses them in the pull request that brings them. Once they are on the
// base branch the owner merges the repair by hand on GitHub.
//
// F-173-T45: this file also says which PRs a train takes before their own checks have passed (joiner, nextTrain below):
// those that change only what STEP and RECORD below allow in a step or a record that exists, and add notes, approved
// where the project asks for a review (GitHub's review decision, mergeCheck). Everything else waits for its own checks.
// The train's run is their check, and nothing merges before it is green. One such PR alone makes no train: it waits for
// its own checks, and so does one that a failed train leaves alone.
//
// F-173-T62: a member that joined unchecked needs no round of its own: ownRounds withdraws the runs of it that no runner
// has begun, and starts them again when it did not merge. Code never joins so, also when it is approved, nor does a step
// that is closed or a B- step that is finished (F-174-T09): check:pr-record asks those for their review and for the eight
// lines of a repair, and it does not ask a train. Nor does a step that becomes verified, one whose status is not known, or
// any change on a step of the owner (F-174-T03).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

const NAMES = ['waitService', 'mergeCheck'];
const BY_HAND =
  '. This stops every lander, for the pull request that repairs it too: the owner merges the repair by hand on GitHub';
const stopFor = (why) => {
  console.log(`${why}; nothing merged`);
  process.exit(1);
};
const section = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** What stops every lander in a .harness.json text (null: no such file), or null. check:rules refuses it too. */
export const landingProblem = (text) => {
  let settings;
  try {
    settings = text === null ? {} : JSON.parse(text);
  } catch (e) {
    return `cannot be read (${e.message}): it is no JSON`;
  }
  if (!section(settings)) return 'is not a JSON object';
  const { landing = {}, lander } = settings;
  const limit = lander?.queueLimit;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1))
    return `lander.queueLimit must be a whole number above 0, not ${JSON.stringify(limit)}`;
  if (!section(landing)) return `landing must be an object with ${NAMES.join(' or ')}`;
  for (const [name, url] of Object.entries(landing)) {
    if (!NAMES.includes(name)) return `landing.${name} is not known (${NAMES.join(', ')})`;
    if (typeof url !== 'string' || !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/.test(url))
      return `landing.${name} must be a local http URL (http://127.0.0.1:<port>/…), not ${JSON.stringify(url)}`;
  }
  return null;
};
/** The `landing` section of that text; one that says something else stops the lander. */
const landingOf = (text, where, wayOut = '') => {
  const problem = landingProblem(text);
  if (problem) stopFor(`${where}: ${problem}${wayOut}`);
  return (text === null ? {} : JSON.parse(text)).landing ?? {};
};
const own = () => {
  let text = null;
  try {
    text = readFileSync('.harness.json', 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') stopFor(`.harness.json cannot be read (${e.message})`);
  }
  return landingOf(text, '.harness.json');
};
const decoded = (file) => Buffer.from(JSON.parse(file).content, 'base64').toString('utf8');
/** Reads a branch's .harness.json as GitHub has it, null when it has none; throws when GitHub does not answer. */
export const settingsOn = (contents) => (base) => {
  try {
    return decoded(contents(`.harness.json?ref=${encodeURIComponent(base)}`));
  } catch (e) {
    if (/HTTP 404\b/.test(String(e.stderr))) return null;
    throw e;
  }
};
/** F-159-T01: the one definition of a records-only path (records, tasks, notes, views, guides and archives under docs/, a
 *  Markdown file at the repository root, LICENSE). A project whose CI skips its tests for docs-only PRs uses the same
 *  paths there; the template's own CI has no such rule, so this is the template's only copy. */
export const RECORDS_ONLY = /^(docs\/.+|[^/]+\.md|LICENSE)$/;
/** B-206: whether GitHub lists only records-only paths for the PR, both names of a rename; throws on doubt. `list(pr,
 *  page)` gives a page of its files. */
export const recordsReader = (list) => (pr) => {
  const files = [];
  for (let page = 1; files.length === (page - 1) * 100; page++) files.push(...list(pr, page));
  // GitHub lists 3000 files at most: a PR that long is code
  return (
    files.length > 0 &&
    files.length < 3000 &&
    files.every((f) => [f.filename, f.previous_filename ?? f.filename].every((path) => RECORDS_ONLY.test(path)))
  );
};
// What joins a train before its own checks have passed is narrower than RECORDS_ONLY: a list of what may change, and
// everything else waits. A step and a record are compared field by field, as they were and as they are.
const NOTE = /^docs\/work\/notes\/[\w-]+\/[\w-]+\.md$/;
const TASK = /^docs\/work\/tasks\/[\w-]+\.json$/;
const PLAN = /^docs\/work\/records\/[\w-]+\.json$/;
// a quotation, words about the owner, or a decision somebody took: never taken unchecked (an apostrophe in a word is no
// quotation). A list of words: one that is not in it is not seen, so a claim in other words passes
const SAID =
  /["“”„‟«»‹›「」『』＂]|(?<![\p{L}\p{N}])['‘’‚‛]|['‘’‛](?![\p{L}\p{N}])|owner|human|priority|decid|decision|approv|agree|permission|consent|confirm|authori[sz]|endors|sign(?:ed|s|ing)?[- ]?off|go(?:es|ne)?[- ]?ahead|green[- ]?light|thumbs[- ]?up|lgtm|waive|\b(?:cho(?:se|sen|ice)|accept(?:ed|s|ance)|cleared|clearance|said|says|told|ok|okay(?:ed)?|yes|blessing|permitted|granted)\b/iu;
const words = (v) => typeof v === 'string' && !SAID.test(v);
const day = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const number = (v) => Number.isSafeInteger(v) && v > 0;
const dated = (v) => words(v) && /^\d{4}-\d{2}-\d{2}(?!\d)/.test(v);
/** Two objects that differ only in fields of `allowed`, each by its own rule. */
const only = (allowed) => (was, is) =>
  section(was) &&
  section(is) &&
  [...new Set([...Object.keys(was), ...Object.keys(is)])].every(
    (k) => isDeepStrictEqual(was[k], is[k]) || (Object.hasOwn(allowed, k) && allowed[k](was[k], is[k])),
  );
/** What a list gained at its end, or null when anything else of it changed. */
const gained = (was = [], is = []) =>
  Array.isArray(was) && Array.isArray(is) && isDeepStrictEqual(is.slice(0, was.length), was)
    ? is.slice(was.length)
    : null;
const grows = (one) => (was, is) => gained(was, is)?.every(one) === true;
const entry = (kinds) =>
  grows((e) => section(e) && Object.entries(e).every(([k, v]) => Object.hasOwn(kinds, k) && kinds[k](v)));
/** F-174-T03: the statuses a step may be given unchecked, and those that say somebody saw the proof. */
const UNPROVEN = ['planned', 'ready', 'implemented'];
const PROVEN = ['verified', 'closed'];
/** A step that waits for the owner, or owes the owner's hours: nothing of it changes unchecked. */
const ofOwner = (t) => t.runner === 'owner' || Boolean(t.effort?.ownerKind) || Boolean(t.effort?.ownerHours);
/** All that may change in a step: its status, landing entries added, dated lines added, and hours that go to 0. */
const STEP = only({
  status: (was, is) => UNPROVEN.includes(is),
  prs: entry({ pr: number, note: words }),
  history: entry({ date: day, text: words, pr: number, train: number, commit: words }),
  acceptance: grows(dated),
  effort: only({
    agentHours: (was, is) => typeof was === 'number' && is === 0,
    estimate: (was, is) => words(was) && is === '0 h left',
  }),
});
/** A step that says so is finished: of a B- step, a repair. */
const FINISHED = ['implemented', ...PROVEN];
/** All that may change in a record. */
const RECORD = only({ reviewed: (was, is) => day(was) && day(is) });
/** A file's text before its patch, from the text after it; throws when they do not fit. */
const undone = (text, patch) => {
  const is = text.split('\n'),
    was = [];
  let at = 0;
  for (const line of patch.split('\n')) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      const start = Number(hunk[1]) - (hunk[2] === '0' ? 0 : 1);
      if (start < at) throw Error('its hunks are not in order');
      was.push(...is.slice(at, start));
      at = start;
    } else if (line[0] === '-') was.push(line.slice(1));
    else if (line[0] !== '\\') {
      if (is[at] !== line.slice(1) || !/^[ +]/.test(line)) throw Error('its patch does not fit its text');
      if (line[0] === ' ') was.push(is[at]);
      at++;
    }
  }
  return [...was, ...is.slice(at)].join('\n');
};
/** Whether a text is the file GitHub lists: its git id. */
const isBlob = (text, sha) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(text)}\0${text}`)
    .digest('hex') === sha;
/** The object a JSON text says; throws when it says a field twice or writes one in a way only a reader would see. */
const said = (text) => {
  const value = JSON.parse(text);
  const bare = (t) => t.replace(/\s/g, '');
  if (bare(JSON.stringify(value)) !== bare(text)) throw Error('its text is not what it says');
  return value;
};
/** Whether a PR changes only that and names itself in it, where check:pr-record looks, which is asked of the PR and not
 *  of a train; throws on doubt. `contents` gives a file at a commit as GitHub's contents API does. */
export const plainRecords = (list, contents) => (pr, head) => {
  const files = [];
  for (let page = 1; files.length === (page - 1) * 100; page++) files.push(...list(pr, page));
  let named = false;
  const isPlain = (f) => {
    const path = f.filename ?? '';
    if (f.previous_filename || typeof f.patch !== 'string') return false;
    // GitHub leaves out what is too long: only a whole patch can be judged
    const count = (c) => f.patch.split('\n').filter((l) => l[0] === c).length;
    if (count('+') !== f.additions || count('-') !== f.deletions) return false;
    if (NOTE.test(path)) {
      named ||= new RegExp(`^\\+.*(?<![\\w/#.-])#${pr}(?!\\d)`, 'm').test(f.patch);
      return f.status === 'added' && f.patch.split('\n').every((l) => l[0] !== '+' || words(l.slice(1)));
    }
    if (f.status !== 'modified' || !(TASK.test(path) || PLAN.test(path))) return false;
    const text = decoded(contents(`${path}?ref=${head}`));
    if (!isBlob(text, f.sha)) return false; // the branch moved between the two readings
    let was, is;
    try {
      [was, is] = [said(undone(text, f.patch)), said(text)];
    } catch {
      return false; // no JSON, or not the text of this patch: it waits for its own checks
    }
    if (PLAN.test(path)) return RECORD(was, is);
    if (!STEP(was, is) || ofOwner(is) || ![...UNPROVEN, ...PROVEN].includes(is.status)) return false;
    if (/^B-/.test(path.split('/').at(-1)) && was.status !== is.status && FINISHED.includes(is.status)) return false;
    const entries = [...gained(was.prs, is.prs), ...gained(was.history, is.history)];
    named ||= entries.some((e) => [e.pr, e.train].includes(Number(pr)));
    return true;
  };
  return files.length > 0 && files.every(isPlain) && named;
};
/** The workflow run behind a check, from its details URL. */
const runOf = (c) => Number(/\/actions\/runs\/(\d+)/.exec(c.detailsUrl ?? '')?.[1]);
/** What is wrong with a member that joined unchecked, seen again before its train merges, or ''. `withdrawn`: its runs
 *  that the lander withdrew, which say nothing about it. */
export const uncheckedProblem = ({ reviewDecision, statusCheckRollup }, outcome, withdrawn = []) => {
  if (!['', 'APPROVED'].includes(reviewDecision)) return 'its review is missing or asks for changes';
  const own = (statusCheckRollup ?? []).filter((c) => !withdrawn.includes(runOf(c)));
  return own.some((c) => outcome(c) === 'fail') ? 'a check of its own failed' : '';
};
/** F-173-T62: the rounds of their own that members of a train do not need. `gh`, `runJobs`, `outcome`, `patient` and
 *  `sleep` are the lander's. */
export const ownRounds = ({ gh, repo, runJobs, outcome, patient, sleep }) => {
  const at = `repos/${repo}/actions/runs`;
  const away = new Map(); // the members with a withdrawn run that is not started again
  const notBegun = (s) => ['queued', 'pending', 'requested'].includes(s);
  const reason = (e) => String(e.stderr || e.message).trim();
  /** Cancels the runs of an unchecked member that no runner has begun; one that began goes on. */
  const withdraw = (m) => {
    if (!m.unchecked) return;
    try {
      const { workflow_runs: runs = [] } = JSON.parse(gh('api', `${at}?head_sha=${m.headRefOid}&per_page=100`));
      for (const { id, event, status, pull_requests: prs } of runs) {
        // a run of another PR on the same commit, or one that GitHub gives to no PR, is not this member's to withdraw
        if (!prs?.length || prs.some((p) => p.number !== Number(m.n))) continue;
        // a run between two of its jobs reads queued too: only its jobs say that none began
        if (event !== 'pull_request' || !notBegun(status) || !runJobs(id).every((j) => notBegun(j.status))) continue;
        gh('api', `${at}/${id}/cancel`, '-X', 'POST');
        m.withdrawn = [...(m.withdrawn ?? []), id];
        away.set(m.n, m);
        console.log(`#${m.n}: its own run ${id} had not begun: withdrawn, the train's run is its check`);
      }
    } catch (e) {
      console.log(`#${m.n}: its own runs could not be withdrawn, they go on: ${reason(e)}`);
    }
  };
  const view = (m) => JSON.parse(gh('pr', 'view', String(m.n), '--json', 'state,headRefOid,statusCheckRollup'));
  /** Starts the runs again, only for a PR still open on that head: an old head's run could cancel the new one's. */
  const start = (m) => {
    const p = view(m);
    while (p.state === 'OPEN' && p.headRefOid === m.headRefOid && m.withdrawn.length) {
      gh('api', `${at}/${m.withdrawn[0]}/rerun`, '-X', 'POST');
      console.log(`#${m.n}: its own run ${m.withdrawn.shift()} starts again`);
    }
    away.delete(m.n);
  };
  const byHand = (m, e) => {
    away.delete(m.n);
    console.log(`#${m.n}: start its run again by hand (gh run rerun ${m.withdrawn.join(' ')}): ${reason(e)}`);
  };
  /** Before a member lands alone, on its own checks: its runs again, and GitHub no longer shows the withdrawn ones. */
  const giveBack = async (m) => {
    if (!away.has(m.n)) return;
    const runs = [...m.withdrawn];
    try {
      await patient(`#${m.n}: starting its run again`, () => start(m)); // refused while GitHub still cancels it
      const old = () => view(m).statusCheckRollup.some((c) => runs.includes(runOf(c)) && outcome(c) === 'fail');
      for (let k = 0; k < 10 && (await patient(`#${m.n}: gh pr view`, old)); k++) await sleep();
    } catch (e) {
      byHand(m, e);
    }
  };
  /** At the lander's end, whatever ended it: nothing here may wait. */
  const giveAllBack = () => {
    for (const m of [...away.values()])
      try {
        start(m);
      } catch (e) {
        byHand(m, e);
      }
  };
  return { withdraw, giveBack, giveAllBack, landed: (m) => away.delete(m.n) };
};
/** F-173-T62: one line for each PR when the place where it stands changes: it waits, is in a train, merged, or went back
 *  to its owner with the reason. `end` says so of those that the lander leaves unlanded. */
export const standings = () => {
  const now = new Map();
  const stands = (n, where) => {
    if (now.get(String(n)) === where) return;
    now.set(String(n), where);
    console.log(`#${n} stands: ${where}`);
  };
  const end = (code) => {
    for (const [n, where] of now)
      if (/^(waits|in train)/.test(where))
        stands(n, `back to its owner: the lander ended before it landed (exit ${code}); it was: ${where}`);
  };
  return { stands, end };
};
/** GitHub merges the base branch into a PR that is still on that head. */
export const joinBase = (gh, repo, pr, head) =>
  gh('api', '-X', 'PUT', `repos/${repo}/pulls/${pr}/update-branch`, '-f', `expected_head_sha=${head}`);
/** F-174-T08: brings a red PR up to date once, when what failed is repaired on main: each check that failed is green on
 *  its base now, and was red or absent where the branch left it. Only then is the fault not the PR's own. The answer is
 *  'waits' (its new round comes), 'again' (it failed with main joined in as well) or '' (it is left alone). The lander's
 *  `ownUpdates` and `pendingRounds` are kept. Another lander does not repeat it: after it the branch left main where all was green. */
export const repairedOnMain = ({ gh, repo, outcome, ownUpdates, pendingRounds }) => {
  const asked = new Map(); // PR → the head that main was joined into
  const read = (path) => JSON.parse(gh('api', `repos/${repo}/${path}`));
  const reason = (e) => String(e.stderr || e.message).trim();
  /** How a check stands at a commit: 'pass', 'fail', 'wait' or 'absent'. */
  const checksAt = (sha) => {
    const { check_runs: runs, total_count: total } = read(`commits/${sha}/check-runs?per_page=100`);
    if (total > runs.length) throw Error(`${total} checks are more than one page`);
    return (name) => {
      const own = runs.filter((r) => r.name === name).map((r) => outcome({ ...r, status: r.status.toUpperCase() }));
      return ['fail', 'wait', 'pass'].find((o) => own.includes(o)) ?? 'absent';
    };
  };
  return (p, failing) => {
    const from = asked.get(p.n);
    if (from) return from === p.headRefOid ? 'waits' : 'again'; // GitHub can still show the old head for a while
    if (p.isCrossRepository !== false) return '';
    const names = failing.map((c) => c.name || c.context);
    try {
      const { behind_by: behind, ...at } = read(`compare/${p.baseRefName}...${p.headRefOid}`);
      if (!behind) return '';
      const now = checksAt(at.base_commit.sha),
        then = checksAt(at.merge_base_commit.sha);
      if (!names.every((name) => now(name) === 'pass' && ['fail', 'absent'].includes(then(name)))) return '';
      joinBase(gh, repo, p.n, p.headRefOid);
      ownUpdates.set(String(p.n), { from: p.headRefOid, base: at.base_commit.sha });
      pendingRounds.delete(p.n);
    } catch (e) {
      console.log(`#${p.n}: main could not be joined in: ${reason(e)}`);
      return '';
    }
    asked.set(p.n, p.headRefOid);
    console.log(`#${p.n}: ${names.join(', ')} failed here and is repaired on main: main is joined in once`);
    return 'waits';
  };
};
/** Whether an open PR may go on a train (never a fork's) as records alone, read once per head; doubt is a no. */
export const joiner = (list, contents) => {
  const once = (reads) => {
    const read = new Map();
    return (p) => {
      if (p.isCrossRepository !== false) return false;
      const key = `${p.n} ${p.headRefOid}`;
      try {
        if (!read.has(key)) read.set(key, reads(p.n, p.headRefOid));
        return read.get(key);
      } catch {
        return false; // GitHub did not answer: it waits for its own checks
      }
    };
  };
  const records = once(recordsReader(list)),
    plain = once(plainRecords(list, contents));
  /** Before its own checks have passed: no review is missing on GitHub either. The caller has seen no failed check. */
  const unchecked = (p) => p.mergeable === 'MERGEABLE' && ['', 'APPROVED'].includes(p.reviewDecision) && plain(p);
  return { records, unchecked };
};
/** Of the PRs that can land, in queue order: `ready`, the next train; `later`, those past its size; and `wait`, the
 *  unchecked ones that wait for their own checks, not approved yet or with no other records PR in the train. */
export const nextTrain = async (able, size, { records, refusals }) => {
  const asked = able.filter((p) => p.unchecked);
  const no = await refusals(asked.map((p) => ({ pr: p.n, head: p.headRefOid, base: p.baseRefName })));
  const wait = asked.filter((p) => no.has(p.n));
  for (;;) {
    const left = able.filter((p) => !wait.includes(p)),
      ready = left.slice(0, size);
    const first = ready.find((p) => p.unchecked);
    if (!first || ready.some((p) => p !== first && records(p))) return { ready, later: left.slice(size), wait };
    wait.push(first);
  }
};
const pause = (seconds) => new Promise((r) => setTimeout(r, seconds * 1000));

/**
 * `settings(base)`: the text of that branch's .harness.json on GitHub, or null when it has none. `handed`: what a lander
 * gave the watch it started (`toHand()` there), base branch → URL or null.
 */
export const landingServices = ({ repo, every, settings, handed }) => {
  const { waitService, mergeCheck: here } = own();
  const checks = new Map(Object.entries(handed ?? {}));
  /** The merge check of the PRs that go to `base`, or null. */
  const checkOf = async (base) => {
    if (checks.has(base)) return checks.get(base);
    let text;
    try {
      text = await settings(base);
    } catch (e) {
      stopFor(`.harness.json of ${base} cannot be read: ${e.message}`);
    }
    const url = landingOf(text, `.harness.json of ${base}`, BY_HAND).mergeCheck ?? here ?? null;
    if (!url) console.log(`landing.mergeCheck is not set on ${base}: nothing is asked before a merge`);
    checks.set(base, url);
    return url;
  };
  const MIN_ROUND = Math.min(every, 5);
  const post = async (url, body, seconds) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ repo, ...body }),
      redirect: 'error', // only the service itself answers
      signal: AbortSignal.timeout(seconds * 1000),
    });
    if (!res.ok) throw Error(`HTTP ${res.status}`);
    return res;
  };
  let serviceDown = false;
  /** Waits until the next round: on the service's events when it answers, else a poll interval. */
  const nextRound = async (waiting) => {
    if (waitService)
      try {
        const asked = Date.now();
        await post(waitService, { prs: waiting.map(Number), timeoutSeconds: every }, every + 30);
        const left = MIN_ROUND - (Date.now() - asked) / 1000;
        if (left > 0) await pause(left);
        if (serviceDown) console.log(`landing.waitService ${waitService} answers again: waiting on its PR events`);
        serviceDown = false;
        return;
      } catch (e) {
        if (!serviceDown)
          console.log(
            `landing.waitService ${waitService} did not answer (${e.message}): polling GitHub every ${every} s`,
          );
        serviceDown = true;
      }
    await pause(every);
  };
  /** Of { pr, head, base }, the PRs that may not merge now, each with why. */
  const refusals = async (asked) => {
    const no = new Map();
    for (const base of new Set(asked.map((a) => a.base))) {
      const url = await checkOf(base),
        prs = asked.filter((a) => a.base === base).map(({ pr, head }) => ({ pr: Number(pr), head }));
      if (!url) continue;
      let said;
      for (let n = 1; n <= 3 && !said; n++) {
        if (n > 1) await pause(every);
        try {
          const answer = await (await post(url, { prs }, 180)).json();
          if (Array.isArray(answer.prs)) said = answer.prs;
        } catch (e) {
          if (e.name === 'TimeoutError') break; // three minutes were enough to answer
        }
      }
      for (const { pr, head } of prs) {
        const all = (said ?? []).filter((a) => String(a?.pr) === String(pr));
        if (all.length && all.every((a) => a.pr === pr && a.ok === true && a.head === head)) continue;
        const why = all.find((a) => a.ok === false && typeof a.why === 'string')?.why.replace(/\s+/g, ' ');
        no.set(String(pr), why?.slice(0, 300) || `landing.mergeCheck ${url} did not say that it may, at this head`);
      }
    }
    return no;
  };
  return { nextRound, refusals, checkOf, toHand: () => Object.fromEntries(checks) };
};

// B-192: the names of the jobs that need a gate job, directly or through other jobs, read from the `needs:` of the
// run's workflow file at the run's head; an empty set when the file cannot be read or parsed, or when two of its jobs
// share a display name (no job is a dependant).
export const workflowNeeds = (text) => {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  if (at < 0) return null;
  const jobs = new Map(); // job id → { name, needs }
  let job, indent, list;
  for (const line of lines.slice(at + 1)) {
    if (/^\S/.test(line)) break;
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const pad = /^ */.exec(line)[0].length;
    indent ??= pad;
    if (pad === indent) {
      const m = /^ *([\w-]+):\s*$/.exec(line);
      if (!m) return null;
      jobs.set(m[1], (job = { name: m[1], needs: [] }));
      list = false;
      continue;
    }
    if (!job) return null;
    const item = /^ *- *['"]?([\w-]+)['"]? *$/.exec(line);
    if (list && item) {
      job.needs.push(item[1]);
      continue;
    }
    list = false;
    const key = /^ *(name|needs):\s*(.*?)\s*$/.exec(line);
    if (!key || pad !== indent * 2) continue;
    const value = key[2].replace(/^(['"])(.*)\1$/, '$2');
    if (key[1] === 'name') job.name = value;
    else if (!value) list = true;
    else
      job.needs = value
        .replace(/^\[|\]$/g, '')
        .split(',')
        .map((n) => n.trim().replace(/^(['"])(.*)\1$/, '$2'));
  }
  return jobs;
};

/** GitHub's merge queue, asked through the lander's `gh`. */
export const mergeQueue = ({ gh, owner, name }) => ({
  /** F-173-T63: whether GitHub holds more queued workflow runs than `lander.queueLimit` in .harness.json (unset: never). */
  busy: () => {
    let text;
    try {
      text = readFileSync('.harness.json', 'utf8');
    } catch {
      return false; // no settings here
    }
    const problem = landingProblem(text);
    if (problem) stopFor(`.harness.json: ${problem}`);
    const limit = JSON.parse(text).lander?.queueLimit;
    if (limit === undefined) return false;
    try {
      return JSON.parse(gh('api', `repos/${owner}/${name}/actions/runs?status=queued&per_page=1`)).total_count > limit;
    } catch {
      return false; // GitHub does not answer: the train keeps its size
    }
  },
  /** Whether the PR's base branch has a merge queue and whether the PR is in it; throws when GitHub does not answer. */
  queueOf: (pr) => {
    const query =
      'query($owner:String!,$repo:String!,$n:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$n){id isMergeQueueEnabled isInMergeQueue}}}';
    const about = ['-F', `owner=${owner}`, '-F', `repo=${name}`, '-F', `n=${pr}`];
    const q = JSON.parse(gh('api', 'graphql', '-f', `query=${query}`, ...about))?.data?.repository?.pullRequest;
    if (typeof q?.isMergeQueueEnabled !== 'boolean') throw Error('no merge queue answer');
    return q;
  },
  /** F-173-T42: takes the PR of a queueOf answer out of the queue; says whether that worked. */
  takeOut: (q) => {
    const mutation = 'mutation($id:ID!){dequeuePullRequest(input:{id:$id}){mergeQueueEntry{id}}}';
    try {
      gh('api', 'graphql', '-f', `query=${mutation}`, '-f', `id=${q.id}`);
      return 'taken out of the merge queue';
    } catch (e) {
      return `still in the merge queue (taking it out failed: ${String(e.stderr || e.message).trim()})`;
    }
  },
});
