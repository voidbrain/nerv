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
    failed: 'The list could not be read.',
    notRevoked: 'Not revoked: NERV did not answer as it should. Try again.',
  },
};
