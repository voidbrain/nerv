import type { UpdateGitRunner } from './update-availability.ts';

/**
 * F-179-T01: what entered with an update: the first-parent merges between the installed commit and the new one, read
 * from the install folder's git (no network beyond the update's own fetch), newest first. Each names its PR number,
 * title and the backlog IDs it mentions. Shown when the update ends, in the inbox report and in the chronicle.
 */
export interface EnteredPr {
  pr: number;
  title: string;
  ids: string[];
}
export interface UpdateEntered {
  from: string;
  to: string;
  prs: EnteredPr[];
  /** Set when the range could not be read; `prs` is then empty. */
  error?: string;
}

/** Lists longer than this are folded: the newest ten, then how many more. */
export const ENTERED_FOLD = 10;
const ID_RE = /\b[BF]-\d{3}(?:-T\d{2,3})?\b/g;
const short = (sha: string) => sha.slice(0, 7);

/** One commit per record: subject, unit separator, body, record separator. */
export function enteredFromLog(log: string): EnteredPr[] {
  const out: EnteredPr[] = [];
  for (const record of log.split('\x1e')) {
    const [subject = '', body = ''] = record.replace(/^\s+/, '').split('\x1f');
    const firstLine =
      body
        .split('\n')
        .find((l) => l.trim())
        ?.trim() ?? '';
    const merged = subject.match(/^Merge (?:pull request|PR) #(\d+)\b(.*)$/);
    const squashed = subject.match(/^(.*\S)\s+\(#(\d+)\)$/);
    if (!merged && !squashed) continue;
    const pr = Number(merged ? merged[1] : squashed![2]);
    const title = merged ? firstLine || merged[2]!.trim() : squashed![1]!;
    out.push({ pr, title, ids: [...new Set(`${title}\n${body}`.match(ID_RE) ?? [])] });
  }
  return out;
}

export async function readEntered(
  git: UpdateGitRunner,
  source: string,
  from: string,
  to: string,
): Promise<UpdateEntered> {
  try {
    const r = await git(['log', '--first-parent', '--format=%s%x1f%b%x1e', `${from}..${to}`], source);
    if (r.status !== 0) return { from, to, prs: [], error: (r.err || r.out).trim() || 'git log failed' };
    return { from, to, prs: enteredFromLog(r.out) };
  } catch (error) {
    return { from, to, prs: [], error: error instanceof Error ? error.message : String(error) };
  }
}

const WORDS = {
  en: {
    head: (n: number, range: string) => `What entered (${n} PR${n === 1 ? '' : 's'}, ${range}):`,
    more: (n: number) => `  … and ${n} more`,
    none: (from: string, to: string) => `No merged PR entered between ${from} and ${to}.`,
    error: (why: string) => `What entered could not be read: ${why}`,
    chronicle: (to: string, n: number, list: string) =>
      `NERV updated to ${to}: ${n} PR${n === 1 ? '' : 's'} entered (${list}).`,
    andMore: (n: number) => `and ${n} more`,
  },
  it: {
    head: (n: number, range: string) => `Cosa è entrato (${n} PR, ${range}):`,
    more: (n: number) => `  … e altre ${n}`,
    none: (from: string, to: string) => `Nessuna PR unita tra ${from} e ${to}.`,
    error: (why: string) => `Non si è potuto leggere cosa è entrato: ${why}`,
    chronicle: (to: string, n: number, list: string) => `NERV aggiornato a ${to}: ${n} PR entrate (${list}).`,
    andMore: (n: number) => `e altre ${n}`,
  },
};

/** The lines an update prints and reports: the newest ten PRs, then how many more; words for nothing or an error. */
export function enteredLines(e: UpdateEntered, language: 'en' | 'it'): string[] {
  const w = WORDS[language];
  if (e.error) return [w.error(e.error)];
  if (!e.prs.length) return [w.none(short(e.from), short(e.to))];
  return [
    w.head(e.prs.length, `${short(e.from)}..${short(e.to)}`),
    ...e.prs.slice(0, ENTERED_FOLD).map((p) => `  #${p.pr} ${p.title}${p.ids.length ? ` · ${p.ids.join(', ')}` : ''}`),
    ...(e.prs.length > ENTERED_FOLD ? [w.more(e.prs.length - ENTERED_FOLD)] : []),
  ];
}

/** The chronicle line from a recorded update: `detail` is the PR count, then the newest ten PR numbers. */
export function enteredChronicleLine(to: string, detail: string, language: 'en' | 'it'): string {
  const w = WORDS[language];
  const [count = '0', ...prs] = detail.split(',');
  const n = Number(count);
  const list = [...prs.map((p) => `#${p}`), ...(n > prs.length ? [w.andMore(n - prs.length)] : [])].join(', ');
  return w.chronicle(to, n, list);
}
