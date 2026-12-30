/**
 * F-158-T04: one short sentence per routing reason code, in plain and Eva voice, Italian and English.
 * Plain TypeScript, no framework or Node imports.
 */
import type { Lang } from './lang.ts';
import type { RouteReason } from './route-decision.ts';

export type RouteVoice = 'plain' | 'eva';

type Line = string | ((model: string, pilot: string) => string);

const WORDS: Record<RouteVoice, Record<Lang, Record<RouteReason, Line>>> = {
  plain: {
    en: {
      'cloud-enabled-for-role': 'cloud: enabled for this role',
      'cheapest-passing-model': (m, p) =>
        `${m || 'model'}: cheapest model that passed ${p ? `${p}'s` : "this pilot's"} tests`,
      'local-budget-used-up': 'local: cloud budget used up',
      'local-category-denied': 'local: this kind of data is not allowed on the cloud',
      'local-by-owner-choice': 'local: you chose to stay local',
      'cloud-by-owner-choice': 'cloud: you asked for cloud on this request',
      'subscription-by-owner-choice': 'subscription: you chose your Claude plan',
      'casper-always-local': 'Casper: always local',
      'fallback-after-failure': 'cloud: switched here after the local model failed',
    },
    it: {
      'cloud-enabled-for-role': 'cloud: attivo per questo ruolo',
      'cheapest-passing-model': (m, p) =>
        `${m || 'modello'}: il modello meno caro che ha superato i test di ${p || 'questo pilota'}`,
      'local-budget-used-up': 'locale: budget cloud esaurito',
      'local-category-denied': 'locale: questo tipo di dati non è ammesso sul cloud',
      'local-by-owner-choice': 'locale: hai scelto di restare in locale',
      'cloud-by-owner-choice': 'cloud: hai chiesto il cloud per questa richiesta',
      'subscription-by-owner-choice': 'abbonamento: hai scelto il tuo piano Claude',
      'casper-always-local': 'Casper: sempre locale',
      'fallback-after-failure': 'cloud: passato qui dopo un errore del modello locale',
    },
  },
  eva: {
    en: {
      'cloud-enabled-for-role': 'Umbilical: power line open for this role',
      'cheapest-passing-model': (m, p) =>
        `${m || 'model'}: lightest unit that cleared ${p ? `${p}'s` : "this pilot's"} trials`,
      'local-budget-used-up': 'S²: Umbilical battery spent for this month',
      'local-category-denied': 'S²: NERV keeps this kind of data inside the base',
      'local-by-owner-choice': 'S²: on internal power by your order',
      'cloud-by-owner-choice': 'Umbilical: connected by your order for this sortie',
      'subscription-by-owner-choice': 'Umbilical: on your Claude line by your order',
      'casper-always-local': 'Casper: MAGI seat locked to S²',
      'fallback-after-failure': 'Umbilical: emergency switch after S² failed',
    },
    it: {
      'cloud-enabled-for-role': 'Umbilical: cavo aperto per questo ruolo',
      'cheapest-passing-model': (m, p) =>
        `${m || 'modello'}: l'unità più leggera che ha superato le prove di ${p || 'questo pilota'}`,
      'local-budget-used-up': 'S²: batteria Umbilical esaurita per questo mese',
      'local-category-denied': 'S²: NERV tiene questo tipo di dati dentro la base',
      'local-by-owner-choice': 'S²: su energia interna per tuo ordine',
      'cloud-by-owner-choice': 'Umbilical: collegato per tuo ordine in questa sortita',
      'subscription-by-owner-choice': 'Umbilical: sulla tua linea Claude per tuo ordine',
      'casper-always-local': 'Casper: seggio MAGI bloccato su S²',
      'fallback-after-failure': 'Umbilical: passaggio di emergenza dopo un errore di S²',
    },
  },
};

/** One short sentence explaining a routing hop in plain or Eva voice, Italian or English. */
export function routeReason(
  reason: RouteReason,
  { model, pilot, lang, voice }: { model?: string; pilot?: string; lang: Lang; voice: RouteVoice },
): string {
  const line = WORDS[voice][lang][reason];
  return typeof line === 'function' ? line(model?.trim() ?? '', pilot?.trim() ?? '') : line;
}
