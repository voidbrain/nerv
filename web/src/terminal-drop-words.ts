/** What a terminal's window says of a file or folder dropped on it, and of a Close that did not end it (B-641); part of `messages` (i18n.ts). */
export const TERMINAL_DROP_WORDS = {
  it: {
    tmCloseWaits: 'NERV non ha ancora risposto. Il terminale si chiude quando risponde.',
    tmCloseFailed: 'Non è stato chiuso.',
    tmDropWatch: 'Un’altra vista scrive qui, quindi non è stato incollato nulla.',
    tmDropNone:
      'Non trovo {name}. NERV cerca nella cartella di questo terminale, nei repository, nella Scrivania, in Download e in Documenti, anche se li tiene un’app cloud, ma non nelle cartelle nascoste.',
    tmDropPartial: 'Non ho trovato {name}: ci sono troppi file e la ricerca si è fermata prima della fine.',
    tmDropPick: 'Quale di questi è {name}?',
    tmDropPickFolder: 'Quale di questi è {name}? Altre cartelle possono avere lo stesso nome.',
    tmDropPickPartial:
      'Quale di questi è {name}? Potrebbero essercene altri: la ricerca si è fermata prima della fine.',
    tmDropNo: 'Nessuno di questi',
    tmDropUnsafe:
      'Un percorso contiene un carattere invisibile o che nel terminale potrebbe agire come un tasto (alcune emoji ne nascondono uno), quindi non è stato incollato.',
    tmDropNoPaste:
      'Il programma in questo terminale non accetta testo incollato in modo sicuro, quindi il percorso non è stato incollato.',
    tmDropUnread:
      'NERV non ha potuto leggere {folders}. Su un Mac si permette in Impostazioni di Sistema, Privacy e sicurezza, File e cartelle.',
    tmDropSilent: 'Nessuna risposta da {folders}: lì NERV non ha cercato.',
    tmDropAsks:
      'Forse macOS sta chiedendo il tuo permesso: rispondi alla sua domanda, oppure permettilo in Impostazioni di Sistema, Privacy e sicurezza, File e cartelle. Poi lascialo qui di nuovo.',
    tmDropFiles: 'Qui si possono lasciare solo file e cartelle.',
    tmDropClosed: 'Questo terminale non è collegato, quindi non è stato incollato nulla.',
    tmDropBusy:
      'NERV sta ancora cercando quello che hai lasciato prima, quindi questo non è stato preso. Lascialo di nuovo dopo.',
    tmDropMany: 'Sono stati presi solo i primi {n} elementi.',
  },
  en: {
    tmCloseWaits: 'NERV has not answered yet. The terminal closes when it does.',
    tmCloseFailed: 'It was not closed.',
    tmDropWatch: 'Another view types here, so nothing was pasted.',
    tmDropNone:
      "{name} was not found. NERV looks in this terminal's folder, the repositories, the Desktop, Downloads and Documents, also when a cloud app keeps them, but not in hidden folders.",
    tmDropPartial:
      '{name} was not found: there are too many files to look through, and the search stopped before the end.',
    tmDropPick: 'Which of these is {name}?',
    tmDropPickFolder: 'Which of these is {name}? Other folders may have the same name.',
    tmDropPickPartial: 'Which of these is {name}? There may be more: the search stopped before the end.',
    tmDropNo: 'None of these',
    tmDropUnsafe:
      'A path has a character that is invisible or could act as a key in a terminal (some emoji hide one), so it was not pasted.',
    tmDropNoPaste: 'The program in this terminal does not take pasted text safely, so the path was not pasted.',
    tmDropUnread:
      'NERV could not read {folders}. On a Mac you allow it in System Settings, Privacy & Security, Files and Folders.',
    tmDropSilent: 'No answer from {folders}, so NERV did not look there.',
    tmDropAsks:
      'macOS may be asking for your permission: answer its question, or allow it in System Settings, Privacy & Security, Files and Folders. Then drop it again.',
    tmDropFiles: 'Only files and folders can be dropped here.',
    tmDropClosed: 'This terminal is not connected, so nothing was pasted.',
    tmDropBusy: 'NERV is still looking for what you dropped before, so this was not taken. Drop it again afterwards.',
    tmDropMany: 'Only the first {n} items were taken.',
  },
};
