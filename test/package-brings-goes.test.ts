import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { broughtBy, broughtOnCard, broughtText, type Brought } from '../src/package-brings.ts';

/** B-651-T13: a card names what goes away, instead of a refusal. */
describe('B-651-T13 what goes away', () => {
  const lock = (packages: Record<string, object>) =>
    JSON.stringify({ lockfileVersion: 3, packages: { '': {}, ...packages } });
  const said = (was: Record<string, object>, now: Record<string, object>) => {
    const out = broughtBy('top', { start: lock(was), branch: lock(was), now: lock(now) }, () => false);
    return 'why' in out ? out : broughtOnCard(out as Brought[]);
  };
  const colour = { version: '1.0.0', integrity: 'sha512-a', resolved: 'x' };
  const was = {
    'node_modules/top': { version: '1.0.0', dependencies: { colour: '^1.0.0' } },
    'node_modules/colour': colour,
  };
  const lighter = { 'node_modules/top': { version: '2.0.0' } };

  it('names a package that the new version no longer needs', () => {
    assert.deepEqual(said(was, lighter), { goesAway: ['colour@1.0.0'] });
  });

  it('names a shared package that then serves only the tests', () => {
    assert.deepEqual(said(was, { ...lighter, 'node_modules/colour': { ...colour, dev: true } }), {
      goesAway: ['colour@1.0.0 (then only for the tests)'],
    });
  });

  it('says it on the card text', () => {
    assert.match(broughtText({ goesAway: ['colour@1.0.0'] }), /goes away: colour@1\.0\.0/);
  });
});
