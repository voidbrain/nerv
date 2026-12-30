/**
 * B-648 (owner 2026-12-30): a late procedure in words that need no knowledge of the code: what is late, how much, since
 * when and why. The projects that are late with the same thing are one line. Plain TypeScript.
 */
import { formatDate, type DateLanguage } from './dates.ts';
import { projectName } from './running-agents.ts';
import type { Activity } from './workshop-health.ts';

export interface Overdue {
  key: string;
  repo?: string;
  since: string;
  /** The procedure's kind, then what the index says of it (overdueDetail). */
  what: string[];
}

/** What a line says beyond the kind: texts, because the ledger keeps a stall's words as a list of them. */
export function overdueDetail(a: Activity): string[] {
  if (a.kind === 'backlog-freshness') return a.steps ? [String(a.steps)] : [];
  if (a.kind === 'closing-pull-request') return a.number ? [String(a.number)] : [];
  return (a.runs ?? []).map((r) => JSON.stringify(r));
}

type Run = NonNullable<Activity['runs']>[number];

/** Every procedure's name in a sentence. One missing here is said as "a regular check", never by its name in the code. */
const NAMES: Record<string, [en: string, it: string]> = {
  audit: ['health check', 'controllo generale'],
  maintenance: ['check that the rules still work', 'controllo che le regole funzionino ancora'],
  token: ['look at where tokens go', 'controllo di dove vanno i token'],
  architecture: ['review of the design', 'revisione dell’architettura'],
  skills: ['search for useful skills', 'ricerca di skill utili'],
  'rule-review': ['review of the rules', 'revisione delle regole'],
  behaviour: ['check of how the agents behave', 'controllo di come si comportano gli agenti'],
  coverage: ['measure of what the tests cover', 'misura di ciò che i test coprono'],
  'estimate-calibration': ['comparison of estimates with real hours', 'confronto tra stime e ore reali'],
  'work-usage': ['measure of what the jobs use', 'misura di quanto usano i lavori'],
  ci: ['check of the main branch', 'controllo del ramo main'],
  'flaky-tests': ['repair of unstable tests', 'riparazione dei test instabili'],
  'security-alerts': ['answer to security alerts', 'risposta agli avvisi di sicurezza'],
  'dependency-currency': ['update of dependencies', 'aggiornamento delle dipendenze'],
  housekeeping: ['removal of merged branches', 'rimozione dei rami già uniti'],
  'scheduled-workflows': ['scheduled run', 'esecuzione programmata'],
};

const list = (words: readonly string[], language: DateLanguage) =>
  new Intl.ListFormat(language === 'it' ? 'it' : 'en-GB', { type: 'conjunction' }).format(words);

function runLine(run: Run, language: DateLanguage, day: (d: string) => string): string {
  const it = language === 'it';
  const every =
    run.days >= 28 ? ['monthly', 'mensile'] : run.days >= 7 ? ['weekly', 'settimanale'] : ['daily', 'giornaliera'];
  const what = it ? `l’esecuzione ${every[1]} di ${run.file}` : `the ${every[0]} run of ${run.file}`;
  const on = run.last ? day(run.last) : '';
  if (!run.failed)
    return it ? `${what} è in ritardo: l’ultima è del ${on}` : `${what} is late: the last one was on ${on}`;
  const jobs = run.jobs.map(({ name, cancelled, step }) =>
    cancelled
      ? it
        ? `“${name}” è stato annullato`
        : `“${name}” was cancelled`
      : step
        ? it
          ? `“${name}” si è fermato a “${step}”`
          : `“${name}” stopped at “${step}”`
        : it
          ? `“${name}” è fallito`
          : `“${name}” failed`,
  );
  const why = jobs.length ? `: ${list(jobs, language)}` : '';
  return it ? `${what} è fallita il ${on}${why}` : `${what} failed on ${on}${why}`;
}

/** The late procedures' lines: one for each kind over all its projects; a scheduled run has its own reason and line. */
export function overdueLines(
  rows: readonly Overdue[],
  language: DateLanguage,
  options: { now: Date; timeZone: string },
): { key: string; line: string }[] {
  const it = language === 'it';
  const day = (value: string) => formatDate(value, language, options).short;
  const groups = new Map<string, Overdue[]>();
  for (const r of rows) {
    const own = r.what[0] === 'scheduled-workflows' && r.what.length > 1;
    const group = own ? r.key : r.what[0]!;
    groups.set(group, [...(groups.get(group) ?? []), r]);
  }
  return [...groups.values()].map((group) => {
    const first = group[0]!;
    const kind = first.what[0]!;
    const key = group.length > 1 ? `overdue:${kind}` : first.key;
    const name = (r: Overdue) => projectName(r.repo ?? '');
    const one = group.length === 1 ? `${name(first)}: ` : '';
    const since = day(group.map((r) => r.since).sort()[0]!);
    // Each project with its own number, when the index gave one.
    const each = (mark: string) =>
      group.length > 1
        ? `: ${group.map((r) => [name(r), r.what[1] && mark + r.what[1]].filter(Boolean).join(' ')).join(', ')}`
        : '';
    if (kind === 'scheduled-workflows' && first.what.length > 1) {
      const runs = first.what.slice(1).map((r) => runLine(JSON.parse(r) as Run, language, day));
      return { key, line: `${one}${runs.join('; ')}.` };
    }
    if (kind === 'backlog-freshness') {
      const n = group.reduce((sum, r) => sum + Number(r.what[1] ?? 0), 0);
      if (!n)
        return {
          key,
          line: it
            ? `${one}passi finiti non ancora chiusi dal ${since}${each('')}.`
            : `${one}finished steps are not closed yet since ${since}${each('')}.`,
        };
      const steps = it
        ? n === 1
          ? '1 passo finito non è ancora chiuso, dal'
          : `${n} passi finiti non sono ancora chiusi, il più vecchio dal`
        : n === 1
          ? '1 finished step is not closed yet, since'
          : `${n} finished steps are not closed yet, the oldest since`;
      return { key, line: `${one}${steps} ${since}${each('')}.` };
    }
    if (kind === 'closing-pull-request') {
      if (group.length > 1)
        return {
          key,
          line: it
            ? `Le pull request che chiudono i passi finiti aspettano di essere unite dal ${since}${each('#')}.`
            : `The pull requests that close finished steps have waited to be merged since ${since}${each('#')}.`,
        };
      const number = first.what[1] ? ` (#${first.what[1]})` : '';
      return {
        key,
        line: it
          ? `${one}la pull request che chiude i passi finiti aspetta di essere unita dal ${since}${number}.`
          : `${one}the pull request that closes finished steps has waited to be merged since ${since}${number}.`,
      };
    }
    const label = (NAMES[kind] ?? ['regular check', 'controllo periodico'])[it ? 1 : 0];
    if (one)
      return { key, line: it ? `${one}${label} in ritardo dal ${since}.` : `${one}${label} late since ${since}.` };
    const projects = list(group.map(name), language);
    return {
      key,
      line: it
        ? `${label.charAt(0).toUpperCase()}${label.slice(1)} in ritardo in ${projects}, il più vecchio dal ${since}.`
        : `The ${label} of ${projects} is late, the oldest since ${since}.`,
    };
  });
}
