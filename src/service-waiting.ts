/** B-436-T06: what a page says while its reads wait for a place in the service's full queue; it tries again by itself. */
export function waitingText(language: 'en' | 'it'): string {
  return language === 'it'
    ? 'NERV è occupato: questa pagina aspetta il suo turno per essere letta. Riprova da sola; non serve ricaricarla.'
    : 'NERV is busy: this page waits for its turn to be read. It tries again by itself; you do not need to reload.';
}

/** B-607-T02: what a page says when a press is sent again because the first got no answer. */
export function resentText(language: 'en' | 'it'): string {
  return language === 'it'
    ? 'NERV non ha risposto la prima volta, quindi la modifica è stata inviata di nuovo. Controlla il risultato: può aver contato due volte.'
    : 'NERV did not answer the first time, so your change was sent again. Check the result: it may have counted twice.';
}
