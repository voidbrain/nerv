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
import { readFileSync } from 'node:fs';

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
/** Reads a branch's .harness.json as GitHub has it, null when it has none; throws when GitHub does not answer. */
export const settingsOn = (contents) => (base) => {
  try {
    const file = contents(`.harness.json?ref=${encodeURIComponent(base)}`);
    return Buffer.from(JSON.parse(file).content, 'base64').toString('utf8');
  } catch (e) {
    if (/HTTP 404\b/.test(String(e.stderr))) return null;
    throw e;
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
