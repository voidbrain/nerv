import type { ListedBase } from './base-switch.ts';

/** What the Bases menu says beside a base; why one has no https address is B-644. */
const WORDS = {
  it: {
    here: 'questa base',
    on: '',
    off: 'spenta',
    'no-address': 'nessun indirizzo https',
    gap: {
      off: 'lì https non è attivo',
      unknown: 'non è riuscita a chiedere a Tailscale il suo indirizzo https',
      'cannot-ask': 'questa base non è riuscita a chiedere a Tailscale di chi è l’indirizzo',
      refused: 'questa base non ha accettato il suo indirizzo https',
    },
  },
  en: {
    here: 'this base',
    on: '',
    off: 'off',
    'no-address': 'no https address',
    gap: {
      off: 'https is not switched on there',
      unknown: 'it could not ask Tailscale for its https address',
      'cannot-ask': 'this base could not ask Tailscale whose address it is',
      refused: 'this base did not accept its https address',
    },
  },
};

export function baseNote(b: Pick<ListedBase, 'state' | 'gap'>, lang: 'it' | 'en'): string {
  const words = WORDS[lang];
  return b.state === 'no-address' && b.gap ? words.gap[b.gap] : words[b.state];
}
