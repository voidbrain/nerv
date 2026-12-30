import type { Lang } from '../../src/lang.ts';

/** F-142-T05: what the chat says about a picture given to Misato. */
export const CHAT_PICTURE_WORDS: Record<
  Lang,
  {
    add: string;
    /** Beside the button where there is a mouse. */
    how: string;
    /** The question a picture has until the owner writes his own. */
    ask: string;
    label: string;
    alt: string;
    smaller: string;
    oneOnly: string;
    unreadable: string;
    /** An answer that knows a picture, in a browser with no voice of this computer. */
    notAloud: string;
    /** What the drop field under a picture says. */
    strip: {
      remove: string;
      busy: string;
      prompt: string;
      choose: string;
      hint: string;
      wrongType: string;
      tooLarge: string;
      onlyOne: string;
    };
  }
> = {
  it: {
    add: 'Aggiungi un’immagine',
    how: 'Puoi anche incollarla o trascinarla qui.',
    ask: 'Che cosa vedi qui?',
    label: 'Immagine da mandare',
    alt: 'Immagine da mandare a Misato: {name}',
    smaller: 'Era molto grande e l’ho rimpicciolita. Se contiene scritte piccole, ritaglia la parte che ti serve.',
    oneOnly: 'Misato legge un’immagine alla volta: ho tenuto la prima.',
    unreadable: 'Non riesco ad aprire questo file come immagine.',
    notAloud:
      'Questa risposta viene da un’immagine: non la leggo ad alta voce, perché questo browser non ha una voce di questo computer.',
    strip: {
      remove: 'Togli',
      busy: 'Preparo l’immagine',
      prompt: 'Misato legge un’immagine alla volta.',
      choose: 'Cambia immagine',
      hint: 'Parte solo quando premi Invia, e la legge un modello su questo computer.',
      wrongType: 'non è un’immagine',
      tooLarge: 'è troppo grande',
      onlyOne: 'una alla volta',
    },
  },
  en: {
    add: 'Add a picture',
    how: 'You can also paste it or drop it here.',
    ask: 'What do you see here?',
    label: 'Picture to send',
    alt: 'Picture to send to Misato: {name}',
    smaller: 'It was very large, so I made it smaller. If it holds small text, crop the part you need.',
    oneOnly: 'Misato reads one picture at a time: I kept the first.',
    unreadable: 'I cannot open this file as a picture.',
    notAloud:
      'This answer comes from a picture: I do not read it aloud, because this browser has no voice of this computer.',
    strip: {
      remove: 'Remove',
      busy: 'Preparing the picture',
      prompt: 'Misato reads one picture at a time.',
      choose: 'Change picture',
      hint: 'It goes only when you press Send, and a model on this computer reads it.',
      wrongType: 'not a picture',
      tooLarge: 'too large',
      onlyOne: 'one at a time',
    },
  },
};
