import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Lang } from '../src/lang.ts';
import { ROUTE_REASONS } from '../src/route-decision.ts';
import { routeReason, type RouteVoice } from '../src/route-reasons.ts';

const VOICES: readonly RouteVoice[] = ['plain', 'eva'];
const LANGS: readonly Lang[] = ['en', 'it'];
const BACKLOG_ID = /\b[FB]-\d+(?:-T\d+)?\b/i;

test('every route reason has a non-empty, unique sentence in plain and Eva voice, Italian and English', () => {
  for (const voice of VOICES) {
    for (const lang of LANGS) {
      const seen = new Set<string>();
      for (const reason of ROUTE_REASONS) {
        const text = routeReason(reason, { model: 'Haiku 5.5', pilot: 'Generic pilot', lang, voice });
        assert.equal(typeof text, 'string');
        assert.ok(text.trim().length > 0, `${reason} (${voice}/${lang}) must not be empty`);
        assert.equal(text.includes('\n'), false, `${reason} (${voice}/${lang}) must be one line`);
        assert.equal(BACKLOG_ID.test(text), false, `${reason} (${voice}/${lang}) must not include a backlog ID`);
        for (const code of ROUTE_REASONS) {
          assert.equal(
            text.toLowerCase().includes(code),
            false,
            `${reason} (${voice}/${lang}) must not include code ${code}`,
          );
        }
        assert.equal(seen.has(text), false, `duplicate wording in ${voice}/${lang}: ${text}`);
        seen.add(text);
      }
      assert.equal(seen.size, ROUTE_REASONS.length);
    }
  }
});

test('plain and Eva voices, and Italian and English, differ for every route reason', () => {
  for (const reason of ROUTE_REASONS) {
    const ctx = { model: 'Haiku 5.5', pilot: 'Generic pilot' };
    assert.notEqual(
      routeReason(reason, { ...ctx, lang: 'en', voice: 'plain' }),
      routeReason(reason, { ...ctx, lang: 'en', voice: 'eva' }),
    );
    assert.notEqual(
      routeReason(reason, { ...ctx, lang: 'it', voice: 'plain' }),
      routeReason(reason, { ...ctx, lang: 'it', voice: 'eva' }),
    );
    assert.notEqual(
      routeReason(reason, { ...ctx, lang: 'en', voice: 'plain' }),
      routeReason(reason, { ...ctx, lang: 'it', voice: 'plain' }),
    );
    assert.notEqual(
      routeReason(reason, { ...ctx, lang: 'en', voice: 'eva' }),
      routeReason(reason, { ...ctx, lang: 'it', voice: 'eva' }),
    );
  }
});

test('step examples match in plain and Eva voice, Italian and English', () => {
  const en = { lang: 'en' as const, voice: 'plain' as const };
  const it = { lang: 'it' as const, voice: 'plain' as const };
  const evaEn = { lang: 'en' as const, voice: 'eva' as const };
  const evaIt = { lang: 'it' as const, voice: 'eva' as const };

  assert.equal(routeReason('cloud-enabled-for-role', en), 'cloud: enabled for this role');
  assert.equal(routeReason('cloud-enabled-for-role', it), 'cloud: attivo per questo ruolo');
  assert.equal(routeReason('cloud-enabled-for-role', evaEn), 'Umbilical: power line open for this role');
  assert.equal(routeReason('cloud-enabled-for-role', evaIt), 'Umbilical: cavo aperto per questo ruolo');

  assert.equal(
    routeReason('cheapest-passing-model', { ...en, model: 'Haiku 5.5' }),
    "Haiku 5.5: cheapest model that passed this pilot's tests",
  );
  assert.equal(
    routeReason('cheapest-passing-model', { ...en, model: 'Haiku 5.5', pilot: 'Cooking' }),
    "Haiku 5.5: cheapest model that passed Cooking's tests",
  );
  assert.equal(
    routeReason('cheapest-passing-model', { ...it, model: 'Haiku 5.5' }),
    'Haiku 5.5: il modello meno caro che ha superato i test di questo pilota',
  );
  assert.equal(
    routeReason('cheapest-passing-model', { ...it, model: 'Haiku 5.5', pilot: 'Cooking' }),
    'Haiku 5.5: il modello meno caro che ha superato i test di Cooking',
  );
  assert.equal(
    routeReason('cheapest-passing-model', { ...evaEn, model: 'Haiku 5.5' }),
    "Haiku 5.5: lightest unit that cleared this pilot's trials",
  );
  assert.equal(
    routeReason('cheapest-passing-model', { ...evaIt, model: 'Haiku 5.5' }),
    "Haiku 5.5: l'unità più leggera che ha superato le prove di questo pilota",
  );
  assert.equal(routeReason('cheapest-passing-model', en), "model: cheapest model that passed this pilot's tests");

  assert.equal(routeReason('local-budget-used-up', en), 'local: cloud budget used up');
  assert.equal(routeReason('local-budget-used-up', it), 'locale: budget cloud esaurito');
  assert.equal(routeReason('local-budget-used-up', evaEn), 'S²: Umbilical battery spent for this month');
  assert.equal(routeReason('local-budget-used-up', evaIt), 'S²: batteria Umbilical esaurita per questo mese');

  assert.equal(routeReason('casper-always-local', en), 'Casper: always local');
  assert.equal(routeReason('casper-always-local', it), 'Casper: sempre locale');
  assert.equal(routeReason('casper-always-local', evaEn), 'Casper: MAGI seat locked to S²');
  assert.equal(routeReason('casper-always-local', evaIt), 'Casper: seggio MAGI bloccato su S²');
});
