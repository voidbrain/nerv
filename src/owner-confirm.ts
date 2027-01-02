import { fileURLToPath } from 'node:url';
import { macHelperCaller, type MacHelperRunner } from './desktop-macos-driver.ts';

/** The JXA helper next to the sources' parent, in the install folder that no guarded terminal writes to. */
export const OWNER_CONFIRM_HELPER = fileURLToPath(new URL('../native/owner-confirm.js', import.meta.url));
/** After this the dialog goes away, and that is a no. */
const ANSWER_MS = 60_000;

export interface OwnerQuestion {
  /** The folder of a terminal, or the app and its version. */
  folder: string;
  /** Four digits that the service made and the page shows too, so the owner knows that the question is of their page. */
  code: string;
  what: 'open' | 'show' | 'register';
}

const WORDS = {
  en: {
    open: 'open a terminal without the guard in {folder}, which can change NERV and its data. Your NERV page must show the code {code}',
    show: 'show the terminal without the guard in {folder}, which can change NERV and its data. Your NERV page must show the code {code}',
    register: 'let NERV start the app {folder}, as your NERV page shows it. That page must show the code {code}',
  },
  it: {
    open: 'aprire un terminale senza protezione in {folder}, che può cambiare NERV e i suoi dati. La tua pagina di NERV deve mostrare il codice {code}',
    show: 'mostrare il terminale senza protezione in {folder}, che può cambiare NERV e i suoi dati. La tua pagina di NERV deve mostrare il codice {code}',
    register:
      'permettere a NERV di avviare l’app {folder}, come la mostra la tua pagina di NERV. Quella pagina deve mostrare il codice {code}',
  },
};

/**
 * F-174-T73: whether the person at this Mac says yes, with Touch ID or the Mac's password, in a dialog of macOS that no
 * program can answer. The service asks, never the page. False, or a throw, without a yes: nobody there, a locked screen,
 * no answer in a minute.
 */
export function confirmAtMac(
  language: 'en' | 'it',
  runner?: MacHelperRunner,
): (question: OwnerQuestion) => Promise<boolean> {
  const call = macHelperCaller('owner confirmation', OWNER_CONFIRM_HELPER, {
    // By its full path: the service's PATH has folders that programs write to.
    osascript: '/usr/bin/osascript',
    timeoutMs: ANSWER_MS,
    viaInput: true,
    ...(runner && { runner }),
  });
  let asking = false;
  return async ({ folder, code, what }) => {
    // The terminals and the apps ask through this one function: never two dialogs at a time.
    if (asking) throw new Error('The Mac is asking already.');
    asking = true;
    try {
      const reason = WORDS[language][what].replace(/\{(folder|code)\}/g, (_, key) => (key === 'code' ? code : folder));
      return ((await call('confirm', { reason })) as { ok?: unknown }).ok === true;
    } finally {
      asking = false;
    }
  };
}
