/** What the terminals say about their guard, and about one without it (F-174-T73); part of `messages` (i18n.ts). */
export const guardWords = {
  it: {
    tmGuard:
      'Da questi terminali non si scrive nelle cartelle di NERV né nei checkout principali, salvo in uno senza protezione.',
    tmUnguard: 'Senza protezione…',
    tmUnguardAsk:
      'Questo terminale arriva dappertutto: anche al programma di NERV (~/.nerv-app), ai suoi dati con le chiavi e il registro, e ai checkout principali. Quello che ci gira può leggerli, cambiarli o cancellarli. Serve per lavorare su NERV: comandi nerv, git pull, sudo, vista agenti e --bg di Claude. Si apre in {folder}, dopo che hai confermato sul Mac con Touch ID o la password.',
    tmUnguardOpen: 'Apri senza protezione',
    tmUnguardNo: 'Annulla',
    tmUnguarded: 'senza protezione',
    tmConfirmNow:
      'Conferma nella finestra di macOS, con Touch ID o la password del Mac. Deve mostrare il codice {code}: se è un altro, annulla.',
    tmConfirmFirst: 'Questo terminale è senza protezione: per vederlo qui conferma sul Mac.',
    tmConfirm: 'Conferma sul Mac',
    tmUnguardedSay: 'Qui niente è protetto: un errore può cambiare o cancellare NERV e i checkout principali.',
    tmElsewhere: 'Questi terminali sono senza protezione: si usano solo sul Mac di questa base. Qui puoi chiuderli.',
    tmGuardMore:
      'Neanche con git pull. I comandi nerv, sudo, ps e top non funzionano e i programmi avviati altrove non si possono fermare: per questo usa l’app Terminale del Mac. OpenCode si avvia con opencode --standalone; se il suo servizio usa una porta sotto la 1024, qui è chiusa solo su localhost. Di Claude non funzionano la vista agenti e --bg. Protegge dagli errori, non da un programma che fa scrivere o leggere un’altra app.',
  },
  en: {
    tmGuard:
      "Terminals here cannot write to NERV's own folders or the primary checkouts, except one without the guard.",
    tmUnguard: 'Without the guard…',
    tmUnguardAsk:
      "This terminal reaches everything: also NERV's program (~/.nerv-app), its data with the keys and the ledger, and the primary checkouts. What runs in it can read, change or delete them. It is for work on NERV itself: nerv commands, git pull, sudo, Claude's agent view and --bg. It opens in {folder}, after you confirm at the Mac with Touch ID or its password.",
    tmUnguardOpen: 'Open without the guard',
    tmUnguardNo: 'Cancel',
    tmUnguarded: 'without the guard',
    tmConfirmNow:
      "Confirm in the window of macOS, with Touch ID or the Mac's password. It must show the code {code}: if it shows another, cancel.",
    tmConfirmFirst: 'This terminal has no guard: to see it here, confirm at the Mac.',
    tmConfirm: 'Confirm at the Mac',
    tmUnguardedSay: 'Nothing is protected here: a mistake can change or delete NERV and the primary checkouts.',
    tmElsewhere:
      "These terminals have no guard, so they are used only on this base's own Mac. You can close them here.",
    tmGuardMore:
      "Not even with git pull. The commands nerv, sudo, ps and top do not work, and programs started elsewhere cannot be stopped: use the Mac's Terminal app for that. Start OpenCode with opencode --standalone; if its service uses a port below 1024, only localhost is closed for it here. Claude's agent view and --bg do not work. It stops mistakes, not a program that asks another app to write or read.",
  },
} as const;
