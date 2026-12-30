import type { TableCell } from '@voidbrain/bricks/patterns';
import type { LookState } from '../../src/keeper-proofs.ts';
import { LOOKS_WORDS } from './looks-words.ts';

/** F-256-T19: the state of a look in words beside an icon; only `ok` is green. */
export function lookCell(state: LookState, language: 'en' | 'it'): TableCell {
  return {
    kind: 'text',
    label: LOOKS_WORDS[language].states[state],
    icon: state === 'ok' ? 'check' : 'warning',
    tone: state === 'ok' ? 'ok' : state === 'found' || state === 'stuck' ? 'danger' : 'warn',
  };
}
