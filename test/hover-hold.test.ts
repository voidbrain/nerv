// B-298: hovering from card to card flashed the normal state in the gap between them. Leaving a card keeps its
// highlight for 150 ms; entering another card within it switches straight to that card; keyboard moves switch at once.
// A fake clock (node:test mock timers). Neutral invented data.
import assert from 'node:assert/strict';
import { it, mock } from 'node:test';
import { HOVER_HOLD_MS, hoverHold } from '../src/hover-hold.ts';

it('keeps the highlight 150 ms after leaving, switches straight to the next card, and clears at once on demand', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const seen: string[] = [];
    const hold = hoverHold((id) => seen.push(id));
    assert.equal(HOVER_HOLD_MS, 150);
    hold.show('alpha:F-001-T01');
    hold.leave();
    mock.timers.tick(149);
    assert.deepEqual(seen, ['alpha:F-001-T01'], 'still lit just before 150 ms');
    hold.show('alpha:F-001-T02');
    mock.timers.tick(500);
    assert.deepEqual(seen, ['alpha:F-001-T01', 'alpha:F-001-T02'], 'no frame of the normal state between the cards');
    hold.leave();
    mock.timers.tick(150);
    assert.deepEqual(seen.at(-1), '', 'over empty space the normal state returns after 150 ms');
    hold.show('alpha:F-001-T03');
    hold.leave();
    hold.clear();
    assert.deepEqual(seen.slice(-2), ['alpha:F-001-T03', ''], 'a keyboard move or Escape clears at once');
    mock.timers.tick(500);
    assert.equal(seen.at(-1), '', 'and no late timer fires after it');
    assert.equal(seen.length, 6);
  } finally {
    mock.timers.reset();
  }
});
