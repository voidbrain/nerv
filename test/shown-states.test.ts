// F-256-T69: the same question has the same answer on every page. Each invented state (test/fixtures/shown-states.mjs)
// is put through the code of every page that answers "your turn" and its hours, and the answers are compared with
// what the data say: the Workshop's tab (yourTurn) and the agenda's to-dos (buildAgenda).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { buildAgenda } from '../src/agenda.ts';
import { yourTurn } from '../src/workshop-turn.ts';
import { STATES, TODAY } from './fixtures/shown-states.mjs';

describe('F-256-T69 the same question, the same answer on every page', () => {
  for (const [name, state] of Object.entries(STATES)) {
    describe(name, () => {
      const { nodes } = readWorkGraphAnswer({ version: 1, nodes: state.nodes, edges: [] });

      it('the Workshop tab says whose turn it is', () => {
        assert.deepEqual(
          yourTurn(nodes, [], TODAY).now.map((n) => n.id),
          state.yourTurn,
        );
      });

      it('the agenda lists the same to-dos, with the same hours', () => {
        const agenda = buildAgenda({ day: TODAY, nodes, merged: null, jobs: [] });
        assert.deepEqual(agenda.todo.map((t) => t.id).sort(), [...state.yourTurn].sort());
        assert.equal(
          agenda.todo.reduce((sum, t) => sum + (t.hours ?? 0), 0),
          state.hours,
        );
      });
    });
  }
});
