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
    if (/^\s*(?:\/\/|\/?\*)/.test(text.slice(text.lastIndexOf('\n', m.index) + 1))) continue;
    const beside = text.slice(m.index + m[0].length).split('\n', 1)[0];
    if ((`${body}\n${beside}`.match(COMMENT) ?? []).join(' ').match(/\p{L}{2,}/gu)?.length >= REASON) continue;
    // a promise that is let go has its reason on the comment line above, too
    const above = text.slice(0, m.index).split('\n').at(-2) ?? '';
    if (m[0].startsWith('.') && /^\s*(?:\/\/|\/?\*)/.test(above) && above.match(/\p{L}{2,}/gu)?.length >= REASON)
      continue;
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
