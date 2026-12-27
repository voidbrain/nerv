// @ts-check
// B-599: a double press decides one card, on Home. The whole test is in test/fixtures/double-press.mjs.
import { doublePress } from './fixtures/double-press.mjs';

doublePress({
  name: 'Home',
  path: '/',
  cards: 'nerv-home-needs [data-card]',
  approve: '.approve button',
  reject: '.reject button',
});
