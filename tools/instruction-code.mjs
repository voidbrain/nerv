// F-173-T51: what the style guide asks of code and a script can see: a program says what it could not do. Copied from the
// project harness `core/tools/`; check-instructions.mjs runs these rules and says what `counted` is.
// An error that is caught and dropped, with no code and no reason beside it, is the fault; the list holds those that stand.
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
// tests, generated and declared code are no program that a user runs
const SKIP = /(?:^|\/)(?:node_modules|dist|e2e|docs|tests?|__tests__)\/|\.(?:spec|test)\.|(?:^|\/)test-[^/]*$|\.d\.ts$/;
// a try's catch block and a promise's catch handler, each with a body that holds no braces of its own, or `undefined`
const HANDLER =
  /\.catch\(\s*(?:\([^)]*\)|\w+)?\s*=>\s*(?:undefined|void 0)\s*\)|\bcatch\s*(?:\([^)]*\))?\s*\{([^{}]*)\}|\.catch\(\s*(?:\([^)]*\)|\w+)?\s*=>\s*\{([^{}]*)\}\s*\)/g;
const COMMENT = /\/\*[\s\S]*?\*\/|\/\/.*/g;
// a reason is a sentence: one word ("ignore") says nothing
const REASON = 3;
const COMMENT_LINE = /^\s*(?:\/\/|\/?\*)/;
// F-174-T01: a note for another tool, up to the reason it may give after ` -- ` or `: `; the compiler's is about types
const NOTE =
  /@ts-.*|(?:(?:es|ox)lint-(?:disable|enable|env)|tslint:|biome-ignore|deno-lint-ignore|prettier-ignore|istanbul ignore|[cv]8 ignore|cspell:|NOSONAR|noinspection)(?:.*?(?:\s--\s|:\s)|.*)/g;
// a plan, to the end of the comment: its mark, or what somebody is to do later
const PLAN = /\b(?:(?:TODO|FIXME|XXX|HACK)\b|(?:[Tt]odo|[Ff]ixme|[Hh]ack)\s*[:(])[\s\S]*/;
const LATER =
  /^\W*(?:we (?:should|will|must|need to) )?(?:handle|fix|log|report|show|add|implement|improve)\b.*\blater\b[\s\S]*/im;
// the same of a version that is not there yet: "will be handled in the next version", and of any work "later". Only what
// "will be retried later" says what happens to what was dropped (F-174-T22)
const NEXT_HEAD = /\b(?:will|(?:is|are) going to|(?:is|are)? ?to) be \w+\b/i;
const NEXT_TAIL =
  /\b(?:later|soon|some day|in the future|(?:next|later|future|coming) (?:version|release|milestone|step))\b/i;
const RETRIED =
  /\b(?:will|(?:is|are) going to|(?:is|are)? ?to) be retried later\b(?! (?:version|release|milestone|step)\b)/gi;

/** The text without the plan of a next version: from the start of its line to the end. Each line is read once. */
function withoutNext(text) {
  let start = 0;
  for (const line of text.split('\n')) {
    const rest = line.replace(RETRIED, '');
    const head = NEXT_HEAD.exec(rest);
    if (head && NEXT_TAIL.test(rest.slice(head.index + head[0].length))) return text.slice(0, start);
    start += line.length + 1;
  }
  return text;
}

// what goes wrong, what is not there, or what stays as it was: a comment outside the handler may be about the call alone
const SPEAKS =
  /\b(?:not?|nobody|nothing|never|none|cannot|only|without|unless|else|instead|otherwise|still|again|already|gone|lost|late|missing|empty|offline|down|optional|harmless|best effort|kept|retry|retries|retried later|tries|time[sd]? ?out|fall(?:s|ing)? ?back|(?:un(?:reachable|available|readable)|fail|error|abort|cancel|stop|stay|keep|drop|ignor|reject|refus|throw|break|crash|default|clos)\w*)\b|n['’]t\b/i;

/** Whether comments say what is done with the failure, or why it may be dropped. */
const givesReason = (comments, outside) => {
  const said = withoutNext(comments.replace(NOTE, '').replace(PLAN, '').replace(LATER, ''));
  return said.match(/\p{L}{2,}/gu)?.length >= REASON && (!outside || SPEAKS.test(said));
};

/** The `//` lines directly above a place in the text, or the one line of another comment there. */
function commentAbove(text, index) {
  const lines = text.slice(0, index).split('\n').slice(0, -1);
  const run = lines.slice(lines.findLastIndex((l) => !/^\s*\/\//.test(l)) + 1);
  return run.join('\n') || (COMMENT_LINE.test(lines.at(-1)) ? lines.at(-1) : '');
}

/** Whether a file is the project's own: a copied one is judged, and repaired, in the harness. */
export const isOwn = (here) => (file) =>
  here.stamp.template?.path === '.' || !Object.hasOwn(here.stamp.copied ?? {}, file);

/** How many handlers in the text drop the error with no word: no code in the body, and no comment that says why. */
export function lostErrors(text) {
  let n = 0;
  for (const m of text.matchAll(HANDLER)) {
    const body = m[1] ?? m[2] ?? '';
    if (body.replace(COMMENT, '').trim()) continue;
    // one that a comment shows is no code
    if (COMMENT_LINE.test(text.slice(text.lastIndexOf('\n', m.index) + 1))) continue;
    const beside = text.slice(m.index + m[0].length).split('\n', 1)[0];
    const comments = (t) => (t.match(COMMENT) ?? []).join('\n');
    const promise = m[0].startsWith('.');
    if (givesReason(comments(body)) || givesReason(comments(beside), promise)) continue;
    // a promise that is let go has its reason in the comment above, too
    if (promise && givesReason(commentAbove(text, m.index), true)) continue;
    n++;
  }
  return n;
}

export const CODE = [
  {
    name: 'lost-error',
    asks: [],
    counted: true,
    find: (here) =>
      here.files
        .filter((f) => SOURCE.test(f) && !SKIP.test(f))
        .filter(isOwn(here))
        .map((f) => [f, lostErrors(here.read(f))])
        .filter(([, n]) => n > 0)
        .map(([f, n]) => [f, 'an error is dropped without a word: answer it, or say why in a comment beside it', n]),
  },
];
