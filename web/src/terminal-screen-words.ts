/** What a terminal's screen says: its keys, another view that types, and the way between the owner's questions (B-647-T05); part of `messages` (i18n.ts). */
export const screenWords = {
  it: {
    tmLeave: 'Maiusc+Esc esce dal terminale',
    tmWatch: 'Un’altra vista scrive qui e decide la dimensione.',
    tmTake: 'Scrivi qui',
    tmAsked: 'Le mie domande',
    tmAskedPrevious: 'La mia domanda precedente (Alt+Maiusc+↑)',
    tmAskedNext: 'La mia domanda successiva (Alt+Maiusc+↓)',
    tmAskedNone: 'Nessuna tua domanda è segnata: lo sono quelle inviate da quando questa pagina è aperta.',
    tmAskedFirst: 'Nessuna tua domanda prima di questa.',
    tmAskedLast: 'Nessuna tua domanda dopo questa.',
    tmAskedOff:
      'Questo programma tiene da sé la sua storia. In Claude Code: la rotella scorre; Ctrl+O, poi { o }, va alle tue domande.',
  },
  en: {
    tmLeave: 'Shift+Esc leaves the terminal',
    tmWatch: 'Another view types here and sets the size.',
    tmTake: 'Type here',
    tmAsked: 'My questions',
    tmAskedPrevious: 'My previous question (Alt+Shift+↑)',
    tmAskedNext: 'My next question (Alt+Shift+↓)',
    tmAskedNone: 'None of your questions is marked: only those sent since this page was opened are.',
    tmAskedFirst: 'No question of yours before this one.',
    tmAskedLast: 'No question of yours after this one.',
    tmAskedOff:
      'This program keeps its history itself. In Claude Code: the wheel scrolls; Ctrl+O, then { or }, goes to your questions.',
  },
} as const;
