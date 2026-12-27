import { hideMatches, redactExcept } from './coding-job-output.ts';

// B-598-T02: what NERV hides of a conversation before it keeps it. Apart from `redactOutput`, which reads code and a job's
// output (and which the browser loads too): there the words people use for a secret are ordinary.

/** Small and capital letters alike, for these words only: elsewhere in the pattern `\p{Lu}` must mean a capital. */
const anyCase = (words: string): string => `(?i:${words})`;
const PASSWORD = anyCase("(?:password|passwd|pwd|passphrase|passcode|parola d['’]ordine)");
const KEY = anyCase('(?:api[ -]?key|token|secret|segreto|chiave|key)');
const CODE = anyCase(
  '(?:codice di (?:accesso|sicurezza|sblocco|verifica)|(?:access|security|verification|unlock|door) code|otp)',
);
const IS = anyCase("è|é|e['’]|is");
const START_OF_WORD = String.raw`(?<![\p{L}\p{N}_])`;
const VALUE = String.raw`(?!["'«]?\[redacted\])(?:"[^"\n]+"|«[^»\n]+»|\S+)`;
/** "of the router": what may stand between a secret's name and "is". */
const OF = String.raw`(?:\s{1,5}[\p{L}'’-]{1,20}){1,5}`;
/** What people say of a password that is not the password. */
const SAID_OF_ONE = anyCase(
  '(?:sbagliat[ao]|errat[ao]|giust[ao]|corrett[ao]|scadut[ao]|cambiat[ao]|salvat[ao]|vecchi[ao]|nuov[ao]|debole|sicur[ao]|obbligatori[ao]|' +
    'richiest[ao]|necessari[ao]|vuot[ao]|stat[ao]|sempre|ancora|già|solo|troppo|molto|poco|non|un|una|la|il|lo|quella|quello|nel|nella|in|su|da|per|' +
    'wrong|right|correct|incorrect|expired|changed|saved|old|new|weak|strong|required|needed|missing|empty|invalid|valid|safe|always|still|already|' +
    'only|too|very|not|no|a|an|the|in|on|for|from|being|used|stored|kept|hidden|set|ok)',
);
/** B-598-T02: how people write a secret in a chat. Not for code or a job's output, where such words are ordinary. */
const TYPED_PATTERNS: RegExp[] = [
  `(${PASSWORD}\\s{1,5}${IS}\\s{1,5})(?!${SAID_OF_ONE}(?![\\p{L}\\p{N}]))${VALUE}`,
  `(${PASSWORD}${OF}\\s{1,5}${IS}\\s{1,5})(?=\\S*[\\d\\p{Lu}@#$%^&*_+=~])${VALUE}`,
  `(${PASSWORD}\\s{1,5})(?=\\S*\\d)(?=\\S{4})${VALUE}`,
  `(${anyCase("(?:pwd|passphrase|passcode|parola d['’]ordine|api[ -]key)")}\\s{0,5}[=:]\\s{0,5})${VALUE}`,
  `(${KEY}(?:${OF})?(?:\\s{0,5}[=:]|\\s{1,5}${IS}\\s)\\s{0,5})(?![A-Z]-\\d{3})(?=\\S*\\d)(?=\\S*[A-Za-z])(?=\\S{8})${VALUE}`,
  `(${anyCase('api[ -]?key')}\\s{1,5})(?=\\S*\\d)(?=\\S*[A-Za-z])(?=\\S{8})${VALUE}`,
  `(${anyCase('pin')}(?:(?:${OF})?\\s{1,5}${IS}|\\s{0,5}[=:])?\\s{0,5})\\d{4,12}(?!\\d)`,
  `(${CODE}(?:(?:${OF})?\\s{1,5}${IS}|\\s{0,5}[=:])?\\s{1,5})(?=\\S*\\d)(?=\\S{4})${VALUE}`,
].map((source) => new RegExp(START_OF_WORD + source, 'gu'));

/** "Token: how many …?": a question after a secret's name, all of it words. */
const QUESTION =
  /^(?:quant[oaie]|come|cosa|che|chi|dove|quando|perch[eé]|qual[ei]?|how|what|where|when|why|who|which)(?![\p{L}\p{N}])[\p{L}'’, ]*\?/iu;

/**
 * B-598-T02: `redactOutput` for what people and models say in a conversation: it knows more ways to say a secret, and
 * leaves a question about one, a word such as `sk-learn`, and a JSON field `key` with a short value.
 */
export function hideSecrets(text: string): string {
  const shared = redactExcept(text, ({ value, rest, match, before }) => {
    if (value !== match && QUESTION.test(rest)) return true;
    if (/^[*`]*s[*`]*k[*`]*-/.test(match)) return !/\d|^sk-(?:ant|proj)-/.test(match.replace(/[*`]/g, ''));
    return /^key/i.test(match) && before === '"' && !/^(?=.*\d)(?=.*[A-Za-z])\S{16,}$/.test(value);
  });
  return hideMatches(shared, TYPED_PATTERNS);
}

/** B-598-T02: a text cut to a length. One that is too long is hidden first: a part of a secret no longer looks like one. */
export function cutText(text: string, max: number): string {
  return text.length <= max ? text : hideSecrets(text).slice(0, max);
}

const SECRET_NAME = /(?:token|secret|password|passwd|api_?key)$/i;

/** B-598: `hideSecrets` for each text in a JSON value; under a name that says it is a secret, the whole text. */
export function redactValue<T>(value: T, name = ''): T {
  const hide = (v: unknown, k: string): unknown =>
    typeof v === 'string'
      ? v && SECRET_NAME.test(k)
        ? '[redacted]'
        : hideSecrets(v)
      : Array.isArray(v)
        ? v.map((item) => hide(item, k))
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([key, item]) => [key, hide(item, key)]))
          : v;
  return hide(value, name) as T;
}

/** B-598-T02: a question whose answer is a secret, whatever the answer looks like. */
export const asksForSecret = (question: string): boolean =>
  /(?<![\p{L}\p{N}])(?:passwords?|passwd|pwd|passphrase|passcode|parol[ae] d['’]ordine|tokens?|secrets?|segret[oaie]|credentials?|credenzial[ei]|api[ _-]?keys?|keys?|chiav[ei]|pin|otp|codes?|codic[ei])(?![\p{L}\p{N}])/iu.test(
    question,
  );

/** Words of an answer that are never the secret itself, so that hiding them would only make a card unreadable. */
const COMMON =
  /^(?:okay|password|token|codice|code|chiave|segreto|secret|have|that|this|with|without|your|mine|here|there|thanks|please|don['’]t|know|want|need|send|sent|later|tomorrow|today|then|when|what|which|usa|usala|questa|questo|quella|quello|ecco|eccola|grazie|adesso|allora|dopo|domani|oggi|ancora|sono|della|dello|delle|degli|quando|cosa|come|senza|solo|anche|però)$/iu;

/**
 * B-598-T02: what of a secret answer to look for in what follows: all of it, what stands after "is", and its words that
 * read like a value; with none of those, each word. Shorter than four characters is too short to be looked for.
 */
export function secretParts(answer: string): string[] {
  const bare = (s: string) => s.trim().replace(/^["'“«(]+|["'”»).,;:!?]+$/gu, '');
  const after = /(?:^|\s)(?:è|é|e['’]|is|\S*[:=])\s+(\S[^]*)$/iu.exec(answer)?.[1] ?? '';
  const words = answer.split(/\s+/).map(bare);
  const values = words.filter((w) => /\d|[^\p{L}\p{N}'’]|\p{Ll}\p{Lu}/u.test(w));
  return [...new Set([bare(answer), bare(after), ...(values.length ? values : words)])].filter(
    (s) => s.length >= 4 && !COMMON.test(s),
  );
}

/** Fields that NERV writes itself and reads back: a word of an answer there is not the answer. */
const OWN_FIELD =
  /^(?:id|\w+Ids?|tool|outcome|decision|seat|vote|effect|pattern|stage|sync|blocked|executor|trust|source|kind|status|conversation|base|domain|expires|model|provider)$/;
const ID_OR_TIME = /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\d{4}-\d\d-\d\dT[\d:.]+Z)$/;

/** B-598-T02: hides the given texts wherever they stand in a JSON value, NERV's own fields aside. */
export function hideParts<T>(value: T, parts: readonly string[]): T {
  if (!parts.length) return value;
  const forms = new Set(parts.flatMap((p) => [p, JSON.stringify(p).slice(1, -1), encodeURIComponent(p)]));
  const pattern = [...forms]
    .sort((a, b) => b.length - a.length)
    .map((p) => {
      const literal = p.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
      // A long one of letters and digits is found inside a word too; a plain word or a number is no part of another.
      return p.length >= 8 && /\d/.test(p) && /\p{L}/u.test(p)
        ? literal
        : `(?<![\\p{L}\\p{N}])${literal}(?![\\p{L}\\p{N}])`;
    })
    .join('|');
  const found = new RegExp(pattern, 'giu');
  const hide = (v: unknown, given: boolean): unknown =>
    typeof v === 'string'
      ? ID_OR_TIME.test(v) && !parts.includes(v)
        ? v
        : v.replace(found, '[redacted]')
      : typeof v === 'number'
        ? given && parts.includes(String(v))
          ? '[redacted]'
          : v
        : Array.isArray(v)
          ? v.map((item) => hide(item, given))
          : v && typeof v === 'object'
            ? Object.fromEntries(
                Object.entries(v).map(([k, item]) => [
                  k,
                  !given && OWN_FIELD.test(k) ? item : hide(item, given || k === 'args' || k === 'result'),
                ]),
              )
            : v;
  return hide(value, false) as T;
}

/** A mark that stands for a hidden secret, as NERV writes it or as a model copies it. */
export const hasSecretMark = (value: unknown): boolean =>
  /[[<({]{1,2}\s{0,3}(?:redacted|hidden|removed|secret|nascost[oa]|oscurat[oa]|omess[oa]|segret[oa])\s{0,3}[\]>)}]{1,2}|(?<![\w*])\*{3,}(?![\w*])|[•●]{3,}|\bREDACTED\b/i.test(
    JSON.stringify(value) ?? '',
  );
