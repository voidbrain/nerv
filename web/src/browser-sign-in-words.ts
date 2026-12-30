/** F-130-T59: words for the list of signed-in browsers in Settings (browser-sign-ins.ts). */
export const BROWSER_WORDS = {
  it: {
    title: 'Browser con accesso',
    about:
      'Ogni browser resta con l’accesso per 30 giorni dall’ultimo uso. Esci lo chiude in tutte le sue schede; per rientrare: nerv open.',
    none: 'Nessun browser resta con l’accesso.',
    here: 'questo browser',
    signOut: 'Esci',
    revoke: 'Revoca',
    revoked: (name: string) => `${name}: accesso revocato.`,
    old: 'Questo browser è stato fatto uscire: è tornata una sua chiave ormai superata. Se il browser o il computer non si erano appena bloccati, forse qualcuno ne aveva una copia. Per rientrare: nerv open.',
    codeUsed:
      'Il link di accesso era già stato usato o era scaduto. Questo browser ha comunque l’accesso. Se non l’hai usato tu, controlla la lista in Impostazioni, Browser con accesso.',
    notRemembered:
      'Questo browser non resta con l’accesso: NERV non ha risposto come doveva. Questa scheda va avanti con il token finché la chiudi o la ricarichi; Revoca non la chiude.',
    other: (name: string, address: string, since: string, here: string) =>
      `Questo browser ha ora l’accesso su ${here}. Ce n’è un altro con lo stesso nome: ${name}, su ${address}, dal ${since}. Se non lo usi più, revocalo.`,
    failed: 'La lista non si è potuta leggere.',
    notRevoked: 'Non revocato: NERV non ha risposto come doveva. Riprova.',
  },
  en: {
    title: 'Signed-in browsers',
    about:
      'Each browser stays signed in for 30 days from its last use. Sign out ends it in all its tabs; to come back: nerv open.',
    none: 'No browser stays signed in.',
    here: 'this browser',
    signOut: 'Sign out',
    revoke: 'Revoke',
    revoked: (name: string) => `${name}: signed out.`,
    old: 'This browser was signed out: an outdated sign-in of it came back. If the browser or the computer had not just crashed, somebody else may have had a copy. To come back: nerv open.',
    codeUsed:
      'The sign-in link was already used or had expired. This browser is signed in all the same. If you did not use it yourself, look at the list in Settings, Signed-in browsers.',
    notRemembered:
      'This browser does not stay signed in: NERV did not answer as it should. This tab goes on with the token until you close or reload it; Revoke does not end it.',
    other: (name: string, address: string, since: string, here: string) =>
      `This browser is now signed in at ${here}. There is another one of the same name: ${name}, at ${address}, since ${since}. If you no longer use it, revoke it.`,
    failed: 'The list could not be read.',
    notRevoked: 'Not revoked: NERV did not answer as it should. Try again.',
  },
};
