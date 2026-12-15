/**
 * F-165-T02: the outside services card on /full, framework-free: GET /api/services as one row per service (its state
 * in words and a tone, the page's summary, the open incident with its link, the status page) and the services that
 * publish no status page. Italian and English.
 */
export type ServicesLanguage = 'en' | 'it';
export type ServiceTone = 'ok' | 'warn' | 'danger' | 'neutral';

export interface ServiceRow {
  id: string;
  name: string;
  state: string;
  tone: ServiceTone;
  summary: string;
  incident: { title: string; url: string } | null;
  page: string;
}

const WORDS = {
  en: {
    title: 'Outside services',
    states: { ok: 'ok', minor: 'minor outage', major: 'major outage', unknown: 'unknown' } as Record<string, string>,
    noAnswer: 'no answer from its status page',
    incident: 'Incident',
    page: 'Status page',
    noPage: (names: string) => `No public status page: ${names}.`,
    down: (n: number) => (n ? `${n} with problems` : 'all ok'),
    unavailable: 'Not read: the service could not reach the status pages.',
  },
  it: {
    title: 'Servizi esterni',
    states: {
      ok: 'ok',
      minor: 'disservizio parziale',
      major: 'disservizio grave',
      unknown: 'sconosciuto',
    } as Record<string, string>,
    noAnswer: 'nessuna risposta dalla pagina di stato',
    incident: 'Incidente',
    page: 'Pagina di stato',
    noPage: (names: string) => `Nessuna pagina di stato pubblica: ${names}.`,
    down: (n: number) => (n ? `${n} con problemi` : 'tutto ok'),
    unavailable: 'Non letti: il servizio non ha raggiunto le pagine di stato.',
  },
} as const;

export function servicesWords(language: ServicesLanguage) {
  return WORDS[language];
}

type Entry = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const https = (v: unknown) => (typeof v === 'string' && /^https:\/\/\S+$/.test(v) ? v : '');

/** GET /api/services as the card's rows, the header count and the services with no status page. */
export function servicesView(body: unknown, language: ServicesLanguage) {
  const w = WORDS[language];
  const b = (body && typeof body === 'object' ? body : {}) as Entry;
  const rows = (Array.isArray(b.services) ? b.services : [])
    .filter((s): s is Entry => !!s && typeof s === 'object' && typeof (s as Entry).name === 'string')
    .map((s): ServiceRow => {
      const state = str(s.state) in w.states ? str(s.state) : 'unknown';
      const inc = s.incident as Entry | null | undefined;
      const incUrl = inc ? https(inc.url) : '';
      return {
        id: str(s.id) || str(s.name),
        name: str(s.name),
        state: w.states[state]!,
        tone: state === 'ok' ? 'ok' : state === 'minor' ? 'warn' : state === 'major' ? 'danger' : 'neutral',
        summary: str(s.description) || w.noAnswer,
        incident: inc && str(inc.title) && incUrl ? { title: str(inc.title), url: incUrl } : null,
        page: https(s.page),
      };
    });
  const noPage = (Array.isArray(b.noStatusPage) ? b.noStatusPage : []).filter(
    (n): n is string => typeof n === 'string',
  );
  return {
    rows,
    sub: w.down(rows.filter((r) => r.tone === 'warn' || r.tone === 'danger').length),
    noPage: noPage.length ? w.noPage(noPage.join(', ')) : '',
  };
}
