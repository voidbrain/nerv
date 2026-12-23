/**
 * B-193: why an approved action failed and what the owner can do, in plain words (English and Italian) for the place
 * the owner approved it (the card, the Order tab). The raw executor error stays in the sortie events; this text never
 * repeats it, so no command line, path or backlog ID reaches the owner.
 */
export interface ActionFailureText {
  reason: string;
  next: string;
}
export interface ActionFailure {
  en: ActionFailureText;
  it: ActionFailureText;
}

const KINDS: readonly { test: RegExp; failure: ActionFailure }[] = [
  // F-216-T11: why a coding job did not start.
  {
    test: /^coding:\S+ is held by EVA job \S+ \(uncertain\)/,
    failure: {
      en: {
        reason: 'NERV does not know how the last job in this project ended.',
        next: 'Say how it ended in Coding jobs, then start this one again.',
      },
      it: {
        reason: 'NERV non sa come è finito l’ultimo lavoro in questo progetto.',
        next: 'Indica come è finito in Lavori di codice, poi avvia di nuovo questo.',
      },
    },
  },
  {
    test: /^coding:\S+ is held by EVA job/,
    failure: {
      en: {
        reason: 'Another coding job already works in this project.',
        next: 'Wait until it ends or stop it, then start this one again.',
      },
      it: {
        reason: 'Un altro lavoro di codice è già in corso in questo progetto.',
        next: 'Aspetta che finisca o fermalo, poi avvia di nuovo questo.',
      },
    },
  },
  {
    test: /^NERV is draining for /,
    failure: {
      en: {
        reason: 'NERV starts no new jobs now: it is about to stop, for an update for example.',
        next: 'Start the job again when NERV is back.',
      },
      it: {
        reason: 'NERV ora non avvia nuovi lavori: sta per fermarsi, per esempio per un aggiornamento.',
        next: 'Avvia di nuovo il lavoro quando NERV è tornato.',
      },
    },
  },
  {
    test: /^Not started: the daily API-credit cap/,
    failure: {
      en: {
        reason: 'The limit for API credit today is reached.',
        next: 'Start the job tomorrow, or choose an agent on your subscription.',
      },
      it: {
        reason: 'Il limite di credito API di oggi è raggiunto.',
        next: 'Avvia il lavoro domani, o scegli un agente del tuo abbonamento.',
      },
    },
  },
  {
    test: /has no folder any more; start a new job|is merged; start a new job|is not known; start a new job/,
    failure: {
      en: {
        reason: 'This job cannot go on: its folder is gone or its pull request is merged.',
        next: 'Start a new job.',
      },
      it: {
        reason: 'Questo lavoro non può continuare: la sua cartella non c’è più o la sua pull request è unita.',
        next: 'Avvia un nuovo lavoro.',
      },
    },
  },
  {
    test: /GitHub CLI \(gh\) is not installed|spawnSync gh ENOENT|spawn gh ENOENT/i,
    failure: {
      en: {
        reason: 'The GitHub tool NERV uses to open pull requests is missing on this Mac.',
        next: 'Install it with “brew install gh”, sign in with “gh auth login”, then approve the change again.',
      },
      it: {
        reason: 'Su questo Mac manca lo strumento GitHub che NERV usa per aprire le pull request.',
        next: 'Installalo con “brew install gh”, accedi con “gh auth login”, poi approva di nuovo la modifica.',
      },
    },
  },
  {
    test: /node: (command )?not found|env: node: No such file/i,
    failure: {
      en: {
        reason:
          'A check the project runs before sending changes needs Node.js, and NERV could not find it on this Mac.',
        next: 'Update NERV, then approve the change again.',
      },
      it: {
        reason:
          'Un controllo che il progetto esegue prima di inviare le modifiche richiede Node.js, e NERV non lo trova su questo Mac.',
        next: 'Aggiorna NERV, poi approva di nuovo la modifica.',
      },
    },
  },
  {
    test: /order changed since the card loaded/i,
    failure: {
      en: {
        reason: 'The order changed after you loaded it.',
        next: 'Reload the Order tab and make your change again.',
      },
      it: {
        reason: 'L’ordine è cambiato dopo che lo hai caricato.',
        next: 'Ricarica la scheda Ordine e rifai la modifica.',
      },
    },
  },
  {
    test: /could not read Username|Authentication failed|Permission denied|gh auth login|HTTP 401|HTTP 403/i,
    failure: {
      en: {
        reason: 'GitHub did not accept NERV’s sign-in on this Mac.',
        next: 'Run “gh auth login” in Terminal, then approve the change again.',
      },
      it: {
        reason: 'GitHub non ha accettato l’accesso di NERV su questo Mac.',
        next: 'Esegui “gh auth login” nel Terminale, poi approva di nuovo la modifica.',
      },
    },
  },
  {
    test: /Could not resolve host|timed out|ETIMEDOUT|ENOTFOUND|unable to access/i,
    failure: {
      en: {
        reason: 'GitHub could not be reached.',
        next: 'Check the internet connection, then approve the change again.',
      },
      it: {
        reason: 'GitHub non è raggiungibile.',
        next: 'Controlla la connessione a internet, poi approva di nuovo la modifica.',
      },
    },
  },
  {
    test: /hook declined|pre-push|failed to push some refs/i,
    failure: {
      en: {
        reason: 'The project refused to receive the change.',
        next: 'Ask NERV in chat “why did the last action fail?” to read the project’s answer.',
      },
      it: {
        reason: 'Il progetto ha rifiutato la modifica.',
        next: 'Chiedi a NERV in chat “perché è fallita l’ultima azione?” per leggere la risposta del progetto.',
      },
    },
  },
  {
    // B-536-T02: unrunText's words (src/unrun-approval.ts).
    test: /^(You approved “.*”, but NERV stopped|Hai approvato “.*”, ma NERV si è fermato)/s,
    failure: {
      en: {
        reason: 'NERV stopped and has no record that it ran.',
        next: 'Look at the latest requests for the same work and check whether it is already done, then ask again if you still want it.',
      },
      it: {
        reason: 'NERV si è fermato e non gli risulta che sia partito.',
        next: 'Guarda le ultime richieste per lo stesso lavoro e controlla se è già stato fatto, poi chiedilo di nuovo se serve ancora.',
      },
    },
  },
];

const OTHER: ActionFailure = {
  en: {
    reason: 'Something went wrong while NERV was doing it.',
    next: 'Approve it again; if it fails again, ask NERV in chat “why did the last action fail?”.',
  },
  it: {
    reason: 'Qualcosa è andato storto mentre NERV la eseguiva.',
    next: 'Approvala di nuovo; se fallisce ancora, chiedi a NERV in chat “perché è fallita l’ultima azione?”.',
  },
};

/** B-424: the explanation of a known kind of executor error, or null when only the raw text says what happened. */
export function knownActionFailure(error: string): ActionFailure | null {
  return KINDS.find((k) => k.test.test(error))?.failure ?? null;
}

/** F-216-T11: why a press started no coding job. A press has no card, so an unknown reason never says to approve again. */
export function pressFailure(error: string): ActionFailure {
  return (
    knownActionFailure(error) ?? {
      en: {
        reason: 'NERV could not start this job.',
        next: 'Look in the jobs list that it is not running, then start it again.',
      },
      it: {
        reason: 'NERV non è riuscito ad avviare questo lavoro.',
        next: 'Guarda nell’elenco dei lavori che non sia in corso, poi avvialo di nuovo.',
      },
    }
  );
}

/** The owner-facing explanation of an executor error. */
export function explainActionFailure(error: string): ActionFailure {
  return knownActionFailure(error) ?? OTHER;
}
