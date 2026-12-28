/** What a terminal's window says of a file dropped on it, and of a Close that did not end it (B-641); part of `messages` (i18n.ts). */
export const TERMINAL_DROP_WORDS = {
  it: {
    tmCloseWaits: 'NERV non ha ancora risposto. Il terminale si chiude quando risponde.',
    tmCloseFailed: 'Non è stato chiuso.',
    tmDropWatch: 'Un’altra vista scrive qui, quindi non è stato incollato nulla.',
    tmDropNone:
      'Non trovo {name}. NERV cerca nella cartella di questo terminale, nei repository, nella Scrivania, in Download e in Documenti.',
    tmDropPartial: 'Non ho trovato {name}: ci sono troppi file e la ricerca si è fermata prima della fine.',
    tmDropPick: 'Quale di questi è {name}?',
    tmDropPickPartial:
      'Quale di questi è {name}? Potrebbero essercene altri: la ricerca si è fermata prima della fine.',
    tmDropNo: 'Nessuno di questi',
    tmDropUnsafe:
      'Un percorso contiene un carattere invisibile o che nel terminale potrebbe agire come un tasto (alcune emoji ne nascondono uno), quindi non è stato incollato.',
    tmDropNoPaste:
      'Il programma in questo terminale non accetta testo incollato in modo sicuro, quindi il percorso non è stato incollato.',
    tmDropFolder: 'Qui si incollano i percorsi dei file, non delle cartelle.',
    tmDropUnread:
      'NERV non ha potuto leggere {folders}. Su un Mac si permette in Impostazioni di Sistema, Privacy e sicurezza, File e cartelle.',
    tmDropSilent: 'Nessuna risposta da {folders}: lì NERV non ha cercato.',
    tmDropAsks:
      'Forse macOS sta chiedendo il tuo permesso: rispondi alla sua domanda, oppure permettilo in Impostazioni di Sistema, Privacy e sicurezza, File e cartelle. Poi lascia di nuovo il file.',
    tmDropFiles: 'Qui si può lasciare solo un file.',
    tmDropClosed: 'Questo terminale non è collegato, quindi non è stato incollato nulla.',
    tmDropBusy: 'NERV sta ancora cercando i file di prima: questi non sono stati presi. Lasciali di nuovo dopo.',
    tmDropMany: 'Sono stati presi solo i primi {n} file.',
  },
  en: {
    tmCloseWaits: 'NERV has not answered yet. The terminal closes when it does.',
    tmCloseFailed: 'It was not closed.',
    tmDropWatch: 'Another view types here, so nothing was pasted.',
    tmDropNone:
      "{name} was not found. NERV looks in this terminal's folder, the repositories, the Desktop, Downloads and Documents.",
    tmDropPartial: '{name} was not found: there are too many files, and the search stopped before the end.',
    tmDropPick: 'Which of these is {name}?',
    tmDropPickPartial: 'Which of these is {name}? There may be more: the search stopped before the end.',
    tmDropNo: 'None of these',
    tmDropUnsafe:
      'A path has a character that is invisible or could act as a key in a terminal (some emoji hide one), so it was not pasted.',
    tmDropNoPaste: 'The program in this terminal does not take pasted text safely, so the path was not pasted.',
    tmDropFolder: 'Only the path of a file is pasted here, not of a folder.',
    tmDropUnread:
      'NERV could not read {folders}. On a Mac you allow it in System Settings, Privacy & Security, Files and Folders.',
    tmDropSilent: 'No answer from {folders}, so NERV did not look there.',
    tmDropAsks:
      'macOS may be asking for your permission: answer its question, or allow it in System Settings, Privacy & Security, Files and Folders. Then drop the file again.',
    tmDropFiles: 'Only a file can be dropped here.',
    tmDropClosed: 'This terminal is not connected, so nothing was pasted.',
    tmDropBusy: 'NERV is still looking for the files from before, so these were not taken. Drop them again afterwards.',
    tmDropMany: 'Only the first {n} files were taken.',
  },
};
