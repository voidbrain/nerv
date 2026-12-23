/** B-436-T06: what a page says while its reads wait for a place in the service's full queue; it tries again by itself. */
export function waitingText(language: 'en' | 'it'): string {
  return language === 'it'
    ? 'NERV è occupato: questa pagina aspetta il suo turno per essere letta. Riprova da sola; non serve ricaricarla.'
    : 'NERV is busy: this page waits for its turn to be read. It tries again by itself; you do not need to reload.';
}
