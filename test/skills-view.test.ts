// F-130-T10: Kaji's watermelons read GET /api/skills as the old dashboard did. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skillsView, skillsWords } from '../src/skills-view.ts';

const BODY = {
  skills: [
    {
      id: 'notes-tidy',
      title: 'Tidy notes',
      domain: 'notes',
      stage: 'ripe',
      activeVersion: '1.1.0',
      versions: [
        { version: '1.0.0', status: 'retired', stage: 'dropped', stagedAt: '2026-12-01T10:00:00Z' },
        {
          version: '1.1.0',
          status: 'active',
          stage: 'ripe',
          stagedAt: '2026-12-02T10:00:00Z',
          evaluation: {
            totalCases: 10,
            baselinePassed: 6,
            withSkillPassed: 9,
            holdoutCases: 4,
            holdoutPassed: 3,
            regressions: 1,
          },
        },
      ],
    },
    {
      id: 'mail-sort',
      title: 'Sort mail',
      domain: 'mail',
      stage: 'seed',
      versions: [{ version: '0.1.0', status: 'staged', stage: 'seed', stagedAt: '2026-12-03T10:00:00Z' }],
    },
  ],
};

test('each skill version sits under its stage tab, with counts and the evaluation numbers', () => {
  const v = skillsView(BODY, 'en');
  assert.equal(v.state, 'ready');
  if (v.state !== 'ready') return;
  assert.deepEqual(v.counts, { seed: 1, sprout: 0, ripe: 1, dropped: 1 });
  assert.equal(v.empty, false);
  assert.deepEqual(v.rows.ripe, [
    {
      key: 'notes-tidy@1.1.0',
      name: 'notes-tidy · 1.1.0',
      status: 'active',
      title: 'Tidy notes',
      evaluation: 'with the skill 9/10 · without 6/10 · held out 3/4 · 1 regressed',
    },
  ]);
  assert.equal(v.rows.seed[0].evaluation, 'not evaluated yet');
  assert.equal(v.rows.dropped[0].key, 'notes-tidy@1.0.0');
  const it = skillsView(BODY, 'it');
  assert.equal(
    it.state === 'ready' && it.rows.ripe[0].evaluation,
    'con la skill 9/10 · senza 6/10 · esclusi 3/4 · 1 peggiorati',
  );
});

test('no skills, a failure, and nothing read yet', () => {
  const none = skillsView({ skills: [] }, 'en');
  assert.equal(none.state === 'ready' && none.empty, true);
  assert.deepEqual(skillsView(null, 'en'), { state: 'reading' });
  assert.deepEqual(skillsView(null, 'en', 'Service not reached.'), {
    state: 'failed',
    message: 'Service not reached.',
  });
  const odd = skillsView({ skills: [null, { id: 'x', versions: [{ version: '1', stage: 'unknown' }] }] }, 'en');
  assert.equal(odd.state === 'ready' && odd.empty, true, 'malformed entries are left out');
});

test('Eva words or plain words, with the empty state the owner kept', () => {
  assert.deepEqual(
    (['seed', 'sprout', 'ripe', 'dropped'] as const).map((s) => skillsWords('en', true)[s]),
    ['Seed', 'Sprout', 'Ripe', 'Dropped'],
  );
  assert.deepEqual(
    (['seed', 'sprout', 'ripe', 'dropped'] as const).map((s) => skillsWords('en', false)[s]),
    ['Create', 'Try', 'Use', 'Dropped'],
  );
  assert.equal(skillsWords('en', true).title, "Kaji's watermelons · skills");
  assert.equal(skillsWords('en', false).none, 'No skills yet. Create one with nerv skills stage <package.json>');
  assert.equal(skillsWords('it', true).seed, 'Seme');
});
