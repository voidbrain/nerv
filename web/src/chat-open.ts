import { Service, signal } from '@angular/core';

/** F-181-T33: whether the Workshop's chat with Misato is open, so the River's Run block can open it (Ask Misato). */
@Service()
export class ChatOpen {
  readonly open = signal(false);
  /** F-181-T30: what the chat is asked about when it opens (a run row's agents), its About line. */
  readonly about = signal('');
}
