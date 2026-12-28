/** F-174-T79: words for the Database window's saved connections; i18n.ts reads these. */
export const CONNECTION_WORDS = {
  it: {
    dcTitle: 'Connessioni salvate',
    dcNone: 'Nessuna connessione salvata.',
    dcAbout:
      'Le password restano nel Portachiavi di macOS e qui non si mostrano mai. PostgreSQL e MySQL si salvano, ma NERV non li apre ancora.',
    dcName: 'Nome',
    dcAddress: 'Indirizzo',
    dcAddressHint: 'postgres://utente@host:5432/database, mysql://…, o il percorso di un file SQLite',
    dcPassword: 'Password',
    dcPasswordHint: 'Vuota se è già nell’indirizzo, o se non c’è',
    dcSave: 'Salva',
    dcOpen: 'Apri',
    dcRemove: 'Rimuovi',
    dcDone: 'Salvata.',
    dcRemoved: 'Rimossa, con la sua password.',
    dcBadName:
      'Un nome ha da 1 a 60 caratteri, senza virgolette, apostrofi o barre rovesciate, e non inizia con un trattino.',
    dcNameUsed: 'Un’altra connessione salvata ha questo nome.',
    dcBadAddress:
      'NERV non riesce a dividere questo indirizzo in modo sicuro. Togli la password e scrivila nel campo Password.',
    dcBadPassword: 'Una password ha al massimo 1024 byte, e un file SQLite non ne ha.',
    dcKeychain: 'Il Portachiavi di macOS ha rifiutato: non è cambiato niente.',
    dcElsewhere:
      'Il Portachiavi ha già una password con questo nome per un altro server, forse di un altro NERV: scegli un altro nome. Se nessun NERV la usa, rimuovi nerv-db con questo nome in Accesso Portachiavi.',
    dcNoKeychain:
      'Questa base non ha il Portachiavi di macOS, e NERV non tiene una password altrove: qui un server si salva senza.',
    dcGone: 'Questa connessione era già stata rimossa.',
  },
  en: {
    dcTitle: 'Saved connections',
    dcNone: 'No connection is saved.',
    dcAbout:
      'Passwords stay in the macOS Keychain and are never shown here. PostgreSQL and MySQL are saved, but NERV does not open them yet.',
    dcName: 'Name',
    dcAddress: 'Address',
    dcAddressHint: 'postgres://user@host:5432/database, mysql://…, or the path of a SQLite file',
    dcPassword: 'Password',
    dcPasswordHint: 'Empty when it is in the address, or when there is none',
    dcSave: 'Save',
    dcOpen: 'Open',
    dcRemove: 'Remove',
    dcDone: 'Saved.',
    dcRemoved: 'Removed, with its password.',
    dcBadName: 'A name has 1 to 60 characters, without quotes or backslashes, and does not start with a hyphen.',
    dcNameUsed: 'Another saved connection has this name.',
    dcBadAddress:
      'NERV cannot split this address safely. Leave the password out of it, and write it in the Password field.',
    dcBadPassword: 'A password has at most 1024 bytes, and a SQLite file has none.',
    dcKeychain: 'The macOS Keychain refused, so nothing was changed.',
    dcElsewhere:
      'The Keychain has a password of this name for another server, perhaps from another NERV: choose another name. When no NERV uses it, remove nerv-db with this name in Keychain Access.',
    dcNoKeychain:
      'This base has no macOS Keychain, and NERV keeps a password nowhere else: here a server is saved without one.',
    dcGone: 'This connection was already removed.',
  },
} as const;
