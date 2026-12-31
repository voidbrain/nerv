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
  const { landing = {} } = settings;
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
// a quotation, or words about the owner: what somebody said is never taken unchecked (an apostrophe in a word is none)
const SAID = /["“”„‟«»‹›「」『』＂]|(?<![\p{L}\p{N}])['‘’‚‛]|['‘’‛](?![\p{L}\p{N}])|owner|human|priority/iu;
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
/** All that may change in a step: its status, landing entries added, dated lines added, and hours that go to 0. */
const STEP = only({
  status: (was, is) => words(was) && words(is),
  prs: entry({ pr: number, note: words }),
  history: entry({ date: day, text: words, pr: number, train: number, commit: words }),
  acceptance: grows(dated),
  effort: only({
    agentHours: (was, is) => typeof was === 'number' && is === 0,
    estimate: (was, is) => words(was) && is === '0 h left',
  }),
});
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
    if (!STEP(was, is)) return false;
    const entries = [...gained(was.prs, is.prs), ...gained(was.history, is.history)];
    named ||= entries.some((e) => [e.pr, e.train].includes(Number(pr)));
    return true;
  };
  return files.length > 0 && files.every(isPlain) && named;
};
/** What is wrong with a member that joined unchecked, seen again before its train merges, or ''. */
export const uncheckedProblem = ({ reviewDecision, statusCheckRollup }, outcome) => {
  if (!['', 'APPROVED'].includes(reviewDecision)) return 'its review is missing or asks for changes';
  return (statusCheckRollup ?? []).some((c) => outcome(c) === 'fail') ? 'a check of its own failed' : '';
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

/** GitHub's merge queue, asked through the lander's `gh`. */
export const mergeQueue = ({ gh, owner, name }) => ({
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
