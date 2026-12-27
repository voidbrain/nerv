/** What the lander's exit codes mean, in English and Italian (tools/merge-when-green.mjs). Plain TypeScript. */
/** F-191-T23: the same exits in Italian, for the notices in the owner's language. */
const EXIT_IT: Record<number, string> = {
  0: 'ogni PR è integrata',
  1: 'GitHub non ha risposto',
  2: 'una PR è in conflitto con il ramo principale',
  3: 'un controllo è fallito',
  4: 'una PR è uscita dalla coda senza essere integrata',
  5: 'GitHub ha rifiutato di aggiornare una PR rimasta indietro',
  6: 'una PR è stata chiusa, messa in bozza o ha un nuovo commit',
  7: 'GitHub non segna come integrata una PR del treno',
  8: 'una PR è in conflitto con il treno',
  9: 'un ramo di treno di un altro giro è ancora su GitHub',
  10: 'un altro lander tiene questo repository',
  11: 'i suoi controlli hanno provato solo una parte dei test, e serve un giro completo in un treno',
  64: 'il lander è stato avviato male',
  124: 'il lander ha superato il suo tempo massimo',
  127: 'il lander non è partito',
  130: 'il lander è stato fermato',
  137: 'il lander è stato fermato',
  143: 'il lander è stato fermato',
};

/** The tool's exit code in words (merge-when-green.mjs header); a train's code describes the run, never each PR. */
export function exitWords(code: number | null, language: 'en' | 'it' = 'en'): string {
  if (language === 'it') return EXIT_IT[code ?? 137] ?? `il lander è finito con il codice ${code}`;
  const words: Record<number, string> = {
    0: 'every PR landed',
    1: 'GitHub did not answer',
    2: 'a PR conflicts with the default branch',
    3: 'a check failed',
    4: 'a PR left the merge queue without merging',
    5: 'GitHub refused to update a PR that is behind',
    6: 'a PR was closed, made a draft or got a new head',
    7: 'GitHub does not mark a member merged',
    8: 'a PR conflicts with the train',
    9: 'a train branch of another run is on the remote',
    10: 'another lander holds this repository',
    11: 'its checks ran only a selection of the tests, and it needs one full run in a train before it lands',
    64: 'the lander was started wrongly',
    124: 'the lander ran over its time limit',
    127: 'the lander could not start',
    130: 'the lander was stopped',
    137: 'the lander was stopped',
    143: 'the lander was stopped',
  };
  return code === null ? 'the lander was stopped' : (words[code] ?? `the lander ended with exit ${code}`);
}
