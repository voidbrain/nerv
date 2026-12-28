/** F-154-T08: the words of the subscription's choices, in the same register as the rest of the models panel. */
export const SUBSCRIPTION_WORDS = {
  it: {
    name: 'Claude con il tuo abbonamento',
    short: 'abbonamento',
    on: 'accesa',
    isOff: 'spenta',
    turnOn: 'Accendi',
    turnOff: 'Spegni',
    how: 'Solo per Misato e solo per te. Usa il programma Claude con cui hai fatto l’accesso su questo computer e consuma i limiti del tuo abbonamento, non il credito API. L’uso extra a pagamento può cominciare con una domanda che parte appena sotto il limite. Solo spegnere i crediti d’uso (usage credits) su claude.ai lo esclude.',
    onWindows:
      'Non disponibile su Windows. Su questo computer Misato può rispondere con un modello locale o con la Claude API.',
    inUse: 'Per spegnerla, scegli prima un altro modello per Misato.',
  },
  en: {
    name: 'Claude with your subscription',
    short: 'subscription',
    on: 'on',
    isOff: 'off',
    turnOn: 'Turn on',
    turnOff: 'Turn off',
    how: 'Only for Misato, and only for you. It uses the Claude program you signed in to on this computer, and your subscription’s limits, not API credit. Paid extra use can begin with a question that starts just under the limit. Only turning usage credits off on claude.ai excludes it.',
    onWindows: 'Not available on Windows. On this computer Misato can answer by a local model or by the Claude API.',
    inUse: 'To turn it off, first choose another model for Misato.',
  },
} as const;
