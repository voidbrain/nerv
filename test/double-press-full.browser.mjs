// @ts-check
// B-599: a double press decides one card, on /full. The whole test is in test/fixtures/double-press.mjs.
import { doublePress } from './fixtures/double-press.mjs';

doublePress({
  name: '/full',
  path: '/full',
  cards: 'nerv-needs-panel [data-card]',
  approve: '[aria-keyshortcuts=a]',
  reject: '[aria-keyshortcuts=r]',
});
