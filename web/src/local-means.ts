/** F-011-T20: what "Local" means where the owner chooses it for one question. */
export const LOCAL_MEANS = {
  en: 'When you choose "Local" for a question, a model on your own computers answers, and nothing of the question goes to Claude; your other NERV computers may still check an action. One exception for now: an action that you approve to run on another of them is checked by that computer’s own settings, and Claude can be among its judges.',
  it: 'Quando scegli "Locale" per una domanda, risponde un modello sui tuoi computer e niente della domanda va a Claude; gli altri tuoi computer con NERV possono comunque controllare un’azione. Per ora c’è un’eccezione: un’azione che approvi su un altro di questi computer è controllata secondo le impostazioni di quel computer, e tra i suoi giudici può esserci Claude.',
} as const;
