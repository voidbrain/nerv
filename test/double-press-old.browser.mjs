// @ts-check
// B-599: a double press decides one card, on the old dashboard. The whole test is in test/fixtures/double-press.mjs.
import { doublePress } from './fixtures/double-press.mjs';

doublePress({
  name: 'the old dashboard',
  path: '/dashboard/',
  cards: '#needs-list [data-card]',
  approve: '[data-d=approve]',
  reject: '[data-d=reject]',
});
