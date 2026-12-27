/**
 * F-130-T02: the Health section of the workspace, ported from the old dashboard's live.js (renderHealth, the doctor run,
 * the degraded banner, the diagnostics cards and the updater status) so both read the same API data the same way.
 * Plain TypeScript, no framework: the component only draws what these functions return. Italian and English.
 */
import { formatDate, type DateLanguage } from './dates.ts';

export type Tone = 'ok' | 'warn' | 'danger' | 'muted';
export interface HealthRow {
  /** A stable name for the row whatever the language: scheduler, brain, local, cloud, misato, … update. */
  key: string;
  label: string;
  tone: Tone;
  text: string;
  /** How to put it right, when something is wrong. */
  hint?: string;
}
export interface DiagnosticsCard {
  id: string;
  title: string;
  pairs: { label: string; text: string; tone?: Tone }[];
  empty?: string;
}
export interface UpdaterView {
  tone: Tone;
  title: string;
  time: string;
  reasons: string[];
  recovery: string[];
  dismissible: boolean;
}
export interface DoctorRun {
  at: string;
  result?: unknown;
  error?: { status?: number; message: string };
}
export interface DoctorRunView {
  tone: Tone;
  title: string;
  time: string;
  problems: string[];
  lines: string[];
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (v == null ? '' : String(v));
const short = (rev: unknown) => (typeof rev === 'string' && rev.length >= 7 ? rev.slice(0, 7) : '?');
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const clock = (at: unknown, language: DateLanguage) =>
  typeof at === 'string' && Number.isFinite(Date.parse(at)) ? formatDate(at, language).time : '';

const WORDS = {
  en: {
    scheduler: 'Scheduler (nervous)',
    brain: 'Brain process',
    local: 'S² local route',
    cloud: 'Umbilical cloud',
    database: 'Central Dogma (SQLite)',
    pending: 'Pending reminders',
    push: 'Phone push',
    credentials: 'Credentials',
    days: ['day', 'days'],
    refusedOn: 'refused on',
    notSet: 'not set',
    fix: {
      scheduler: 'Start the service with "nerv launch" or launchctl.',
      brain: 'Check the model server and restart with "nerv reload".',
      route: 'Check that the model server can be reached, or the network connection.',
      database: 'Run "nerv doctor", or restore from a backup.',
      credentials:
        'Replace the refused credential: "nerv credentials list" shows where it lives; the Incidents guide ("A credential was refused or is old") says how to rotate it.',
    },
    update: 'Update availability',
    coordinator: 'Coordinator',
    coordLive: 'live',
    codeCommit: ['code commit', 'code commits'],
    projectList: 'the project list',
    and: 'and',
    notLive: ['not live', 'not live'],
    runningRev: 'running',
    lastFetched: 'main as last fetched',
    pid: 'pid',
    notRunning: 'not running',
    alive: 'alive',
    notAlive: 'not alive',
    unknown: 'unknown',
    reachable: 'reachable',
    down: 'down',
    since: 'since',
    unreachable: 'unreachable',
    notCheckedYet: 'not checked yet',
    notChecked: 'not checked',
    schema: 'schema',
    device: ['device', 'devices'],
    unpaired: ['unpaired subscription', 'unpaired subscriptions'],
    noDelivery: 'no delivery yet',
    lastOk: 'last ok',
    lastFailed: 'last failed',
    updateAvailable: 'update available',
    restartRequired: 'restart required · installed',
    upToDate: 'up to date',
    ahead: 'ahead',
    offline: 'offline',
    pSchedulerDown: 'Scheduler (nervous) is not running.',
    pBrainDead: 'Brain process is not alive.',
    pBrainSilent: 'Brain did not answer the model check.',
    pIntegrity: 'Database integrity:',
    pSkew: 'Running service differs from the checkout.',
    pFleet: 'Fleet:',
    degraded: 'DEGRADED',
    dummyPlug:
      'Dummy Plug: reminders and rule-based actions keep running; requests that need a model fail until it is back.',
    sample: 'Service sample',
    status: 'Status',
    latency: 'Latency',
    memory: 'Memory',
    polls: 'polls',
    loop: 'loop',
    warning: 'warning',
    fine: 'ok',
    noSamples: 'No health samples yet.',
    link: 'Link',
    links: 'Links',
    sent: 'Sent',
    received: 'Received',
    notMeasured: 'not measured yet',
    inFlight: 'In flight',
    reconnects: 'Reconnects',
    noLinks: 'No peer link traffic recorded.',
    upRunning: 'Update in progress',
    upStarted: 'started',
    upCompleted: 'Update completed',
    nowOn: 'now on',
    upRefused: 'Update refused',
    upFailed: 'Update failed',
    upUncertain: 'Update outcome uncertain',
    lastAttempt: 'Last automatic attempt:',
    doctorRefused: 'Doctor refused (401)',
    doctorRefusedText: 'The dashboard session ended. Run `nerv open dashboard` on the Mac to sign in again.',
    doctorFailed: 'Doctor failed',
    doctorUnreached: 'Doctor could not reach the service',
    doctorUnreachedText: 'Is NERV running? Nothing was checked.',
    doctorOk: 'Doctor · all checks pass',
    doctorProblems: ['problem', 'problems'],
    revision: 'Revision',
    checkoutAt: 'checkout is at',
    matches: 'matches the checkout',
    checkoutUnknown: 'checkout unknown',
    databaseLine: 'Database: integrity',
    pendingReminder: ['pending reminder', 'pending reminders'],
    updateLine: 'Update:',
    chatAllPass: 'all checks pass',
    chatRefused: 'refused (401)',
    chatFailed: 'failed',
    chatUnreached: 'service unreachable',
    chatDetails: 'details in Health.',
    degradedHint: 'Review the system notices in config.json, or run "nerv doctor".',
    notReported: 'not reported',
    secDetails: {
      instrumentality: 'Last Instrumentality run',
      promptSizes: 'Prompt sizes (last day)',
      usageSources: 'Silent usage sources',
      desktopControl: 'Desktop control',
      mcp: 'MCP servers',
      coordinator: 'Coordinator epoch and fence',
    },
  },
  it: {
    scheduler: 'Scheduler (nervous)',
    brain: 'Processo Brain',
    local: 'Rotta locale S²',
    cloud: 'Cloud Umbilical',
    database: 'Central Dogma (SQLite)',
    pending: 'Promemoria in attesa',
    push: 'Push sul telefono',
    credentials: 'Credenziali',
    days: ['giorno', 'giorni'],
    refusedOn: 'rifiutata il',
    notSet: 'non impostata',
    fix: {
      scheduler: 'Avvia il servizio con "nerv launch" o tramite launchctl.',
      brain: 'Controlla il server dei modelli e riavvia con "nerv reload".',
      route: 'Controlla che il server dei modelli sia raggiungibile, o la connessione di rete.',
      database: 'Esegui "nerv doctor", o ripristina da un backup.',
      credentials:
        'Sostituisci la credenziale rifiutata: "nerv credentials list" mostra dove si trova; la guida Incidenti («A credential was refused or is old») spiega come ruotarla.',
    },
    update: 'Aggiornamenti',
    coordinator: 'Coordinator',
    coordLive: 'aggiornato',
    codeCommit: ['commit di codice', 'commit di codice'],
    projectList: "l'elenco dei progetti",
    and: 'e',
    notLive: ['non ancora attivo', 'non ancora attivi'],
    runningRev: 'in esecuzione',
    lastFetched: "main all'ultimo fetch",
    pid: 'pid',
    notRunning: 'non in esecuzione',
    alive: 'attivo',
    notAlive: 'non attivo',
    unknown: 'sconosciuto',
    reachable: 'raggiungibile',
    down: 'giù',
    since: 'dalle',
    unreachable: 'irraggiungibile',
    notCheckedYet: 'non ancora verificata',
    notChecked: 'non verificata',
    schema: 'schema',
    device: ['dispositivo', 'dispositivi'],
    unpaired: ['iscrizione non associata', 'iscrizioni non associate'],
    noDelivery: 'nessun invio finora',
    lastOk: 'ultimo riuscito',
    lastFailed: 'ultimo fallito',
    updateAvailable: 'aggiornamento disponibile',
    restartRequired: 'riavvio necessario · installata',
    upToDate: 'aggiornato',
    ahead: 'più avanti',
    offline: 'offline',
    pSchedulerDown: 'Lo scheduler (nervous) non è in esecuzione.',
    pBrainDead: 'Il processo Brain non è attivo.',
    pBrainSilent: 'Brain non ha risposto al controllo dei modelli.',
    pIntegrity: 'Integrità del database:',
    pSkew: 'Il servizio in esecuzione è diverso dal checkout.',
    pFleet: 'Flotta:',
    degraded: 'DEGRADATO',
    dummyPlug:
      'Dummy Plug: promemoria e azioni a regole continuano; le richieste che servono un modello falliscono finché non torna.',
    sample: 'Campione del servizio',
    status: 'Stato',
    latency: 'Latenza',
    memory: 'Memoria',
    polls: 'letture',
    loop: 'loop',
    warning: 'avviso',
    fine: 'ok',
    noSamples: 'Ancora nessun campione.',
    link: 'Collegamento',
    links: 'Collegamenti',
    sent: 'Inviati',
    received: 'Ricevuti',
    notMeasured: 'non ancora misurata',
    inFlight: 'In corso',
    reconnects: 'Riconnessioni',
    noLinks: 'Nessun traffico tra basi registrato.',
    upRunning: 'Aggiornamento in corso',
    upStarted: 'avviato',
    upCompleted: 'Aggiornamento completato',
    nowOn: 'ora su',
    upRefused: 'Aggiornamento rifiutato',
    upFailed: 'Aggiornamento fallito',
    upUncertain: 'Esito dell’aggiornamento incerto',
    lastAttempt: 'Ultimo tentativo automatico:',
    doctorRefused: 'Doctor rifiutato (401)',
    doctorRefusedText: 'La sessione della dashboard è finita. Esegui `nerv open dashboard` sul Mac per rientrare.',
    doctorFailed: 'Doctor fallito',
    doctorUnreached: 'Doctor non ha raggiunto il servizio',
    doctorUnreachedText: 'NERV è in esecuzione? Non è stato controllato nulla.',
    doctorOk: 'Doctor · tutti i controlli passano',
    doctorProblems: ['problema', 'problemi'],
    revision: 'Revisione',
    checkoutAt: 'il checkout è a',
    matches: 'uguale al checkout',
    checkoutUnknown: 'checkout sconosciuto',
    databaseLine: 'Database: integrità',
    pendingReminder: ['promemoria in attesa', 'promemoria in attesa'],
    updateLine: 'Aggiornamento:',
    chatAllPass: 'tutti i controlli passano',
    chatRefused: 'rifiutato (401)',
    chatFailed: 'fallito',
    chatUnreached: 'servizio irraggiungibile',
    chatDetails: 'dettagli in Salute.',
    degradedHint: 'Controlla gli avvisi di sistema in config.json, oppure esegui "nerv doctor".',
    notReported: 'non riportato',
    secDetails: {
      instrumentality: "Ultima esecuzione dell'Instrumentality",
      promptSizes: 'Dimensioni dei prompt (ultimo giorno)',
      usageSources: "Fonti d'uso silenziose",
      desktopControl: 'Controllo del desktop',
      mcp: 'Server MCP',
      coordinator: 'Epoca e fence del Coordinator',
    },
  },
} satisfies Record<DateLanguage, Record<string, string | string[] | Record<string, string>>>;

/** What GET /api/doctor reports as wrong, in words: processes, database integrity, revision skew, degraded, fleet. */
export function doctorProblems(doctor: unknown, language: DateLanguage): string[] {
  const w = WORDS[language];
  const d = obj(doctor),
    p = d['processes'] === undefined ? null : obj(d['processes']);
  const out: string[] = [];
  if (p && !p['nervous']) out.push(w.pSchedulerDown);
  if (p && p['brainAlive'] === false) out.push(w.pBrainDead);
  if (d['models'] === 'brain unavailable') out.push(w.pBrainSilent);
  const qc = obj(d['database'])['quick_check'];
  if (qc !== 'ok') out.push(`${w.pIntegrity} ${qc == null ? w.notChecked : str(qc)}`);
  const skew = obj(d['revisionSkew']);
  if (skew['skewed']) out.push(str(skew['message']) || w.pSkew);
  for (const r of list(d['degraded'])) out.push(str(r));
  const fleet = obj(d['fleet']);
  if (fleet['error']) out.push(`${w.pFleet} ${str(fleet['error'])}`);
  return out;
}

/** The update availability as a tone and words, or null when the service has not checked. */
export function updateState(update: unknown, language: DateLanguage): { tone: Tone; text: string } | null {
  const w = WORDS[language],
    u = obj(update);
  if (typeof u['status'] !== 'string') return null;
  const ch = ` (${str(u['channel']) || 'main'})`;
  if (u['status'] === 'update-available')
    return { tone: 'warn', text: `${w.updateAvailable} · ${short(u['availableRevision'])}${ch}` };
  if (u['restartRequired']) return { tone: 'warn', text: `${w.restartRequired} ${short(u['installedRevision'])}` };
  if (u['status'] === 'up-to-date') return { tone: 'ok', text: `${w.upToDate} · ${short(u['runningRevision'])}${ch}` };
  if (u['status'] === 'ahead') return { tone: 'ok', text: `${w.ahead} · ${short(u['runningRevision'])}${ch}` };
  if (u['status'] === 'offline') return { tone: 'warn', text: `${w.offline} · ${short(u['runningRevision'])}` };
  return { tone: 'warn', text: w.unknown };
}

/** F-163-T03: what the owner confirms before this base is updated, and the request that confirmation sends. */
export interface BaseUpdateQuestion {
  heading: string;
  text: string;
  yes: string;
  request: { channel: string; revision: string };
}

/** The question for the base that serves the page (its id when known), or null when no newer revision is available. */
export function baseUpdateQuestion(
  update: unknown,
  base: string | undefined,
  language: DateLanguage,
): BaseUpdateQuestion | null {
  const u = obj(update),
    revision = str(u['availableRevision']);
  if (u['status'] !== 'update-available' || !revision) return null;
  const request = { channel: str(u['channel']) || 'main', revision };
  return language === 'it'
    ? {
        heading: `Aggiornare ${base ?? 'questa base'}?`,
        text: `NERV fa un backup dei dati, prova la revisione ${short(revision)} su una copia, la installa, si riavvia e controlla che funzioni. Mentre si riavvia questa pagina non risponde.`,
        yes: 'Aggiorna questa base',
        request,
      }
    : {
        heading: `Update ${base ?? 'this base'}?`,
        text: `NERV backs up its data, rehearses revision ${short(revision)} on a copy, installs it, restarts and checks that it works. While it restarts this page does not answer.`,
        yes: 'Update this base',
        request,
      };
}

/** F-204-T01: the Coordinator's checkout against its origin/main: code and project-list commits not live yet. */
export function coordinatorState(coordinator: unknown, language: DateLanguage): { tone: Tone; text: string } {
  const w = WORDS[language],
    c = obj(coordinator);
  const last = c['fetched'] === false ? ` · ${w.lastFetched}` : '';
  if (!c['runningRevision'] || !c['mainRevision']) return { tone: 'warn', text: `${w.unknown} · ${str(c['reason'])}` };
  const n = Number(c['codeCommits']) || 0,
    pl = c['projectList'] === true;
  if (!n && !pl) return { tone: 'ok', text: `${w.coordLive} · ${short(c['runningRevision'])}${last}` };
  const parts = [...(n ? [`${n} ${w.codeCommit[n === 1 ? 0 : 1]}`] : []), ...(pl ? [w.projectList] : [])];
  const notLive = w.notLive[n + (pl ? 1 : 0) === 1 ? 0 : 1];
  return {
    tone: 'warn',
    text: `${parts.join(` ${w.and} `)} ${notLive} · ${w.runningRev} ${short(c['runningRevision'])}, main ${short(c['mainRevision'])}${last}`,
  };
}

/** B-134: the Phone push line: paired devices, unpaired subscriptions and the last delivery. */
function pushRow(push: unknown, language: DateLanguage): HealthRow {
  const w = WORDS[language];
  if (!push) return { key: 'push', label: w.push, tone: 'warn', text: w.unknown };
  const p = obj(push),
    n = Number(p['devices'] ?? 0),
    u = Number(p['unpaired'] ?? 0);
  const devices = plural(n, w.device[0], w.device[1]) + (u ? ` · ${plural(u, w.unpaired[0], w.unpaired[1])}` : '');
  const last = p['last'] ? obj(p['last']) : null;
  if (!last) return { key: 'push', label: w.push, tone: n || u ? 'ok' : 'warn', text: `${devices} · ${w.noDelivery}` };
  const when = typeof last['at'] === 'string' ? formatDate(last['at'], language).short : '';
  const result = last['ok']
    ? `${w.lastOk} (${str(last['status'])})`
    : `${w.lastFailed} (${str(last['status'])}${last['reason'] ? ' ' + str(last['reason']) : ''})`;
  return { key: 'push', label: w.push, tone: last['ok'] ? 'ok' : 'danger', text: `${devices} · ${result} · ${when}` };
}

/** F-138-T03: how old each credential is, and which its last use refused, never a value. None when the service does not say. */
function credentialsRow(d: Obj, language: DateLanguage): HealthRow[] {
  if (!d['credentials'] && !d['credentialFailures']) return [];
  const w = WORDS[language];
  const refused = Object.entries(obj(d['credentialFailures']))
    .filter(([, f]) => obj(f)['failing'])
    .map(([name, f]) => `${name} ${w.refusedOn} ${formatDate(str(obj(f)['last']), language).short}`);
  const ages = Object.entries(obj(d['credentials'])).map(([name, age]) =>
    age
      ? `${name} ${plural(Math.floor(Number(obj(age)['ageSeconds']) / 86_400), w.days[0]!, w.days[1]!)}`
      : `${name} ${w.notSet}`,
  );
  return [
    {
      key: 'credentials',
      label: w.credentials,
      tone: refused.length ? 'warn' : 'ok',
      text: [...refused, ...ages].join(' · '),
      ...(refused.length ? { hint: w.fix.credentials } : {}),
    },
  ];
}

/** The Health rows, in live.js order; Update availability ends the table. `update` is GET /api/update when read. */
export function healthRows(doctor: unknown, update: unknown, language: DateLanguage): HealthRow[] {
  const w = WORDS[language],
    d = obj(doctor),
    p = obj(d['processes']),
    roles = obj(obj(d['models'])['roles']);
  const rows: HealthRow[] = [
    {
      key: 'scheduler',
      label: w.scheduler,
      tone: p['nervous'] ? 'ok' : 'danger',
      text: p['nervous'] ? `${w.pid} ${str(p['nervous'])}` : w.notRunning,
      ...(p['nervous'] ? {} : { hint: w.fix.scheduler }),
    },
    {
      key: 'brain',
      label: w.brain,
      tone: p['brainAlive'] === false ? 'danger' : 'ok',
      text: p['brain']
        ? `${w.pid} ${str(p['brain'])} · ${p['brainAlive'] === false ? w.notAlive : w.alive}`
        : w.unknown,
      ...(p['brainAlive'] === false ? { hint: w.fix.brain } : {}),
    },
  ];
  const routes = obj(d['routes']);
  for (const k of ['local', 'cloud'] as const) {
    const h = routes[k] ? obj(routes[k]) : null;
    if (!h || h['state'] === 'off') continue;
    const at = h['since'] ? ` ${w.since} ${clock(h['since'], language)}` : '';
    rows.push({
      key: k,
      label: w[k],
      tone: h['state'] === 'ok' ? 'ok' : h['state'] === 'down' ? 'danger' : 'warn',
      text:
        h['state'] === 'ok'
          ? w.reachable + at
          : h['state'] === 'down'
            ? `${w.down}${at} · ${str(h['error']) || w.unreachable}`
            : w.notCheckedYet,
      ...(h['state'] === 'down' ? { hint: w.fix.route } : {}),
    });
  }
  const misato = str(roles['misato']),
    casper = str(roles['casper']);
  rows.push(
    { key: 'misato', label: 'Misato', tone: misato && !/not set/.test(misato) ? 'ok' : 'warn', text: misato || '—' },
    { key: 'casper', label: 'Casper', tone: /^local \(/.test(casper) ? 'ok' : 'warn', text: casper || '—' },
  );
  const db = obj(d['database']);
  rows.push(
    {
      key: 'database',
      label: w.database,
      tone: db['quick_check'] === 'ok' ? 'ok' : 'danger',
      text: `${w.schema} ${str(obj(d['schema'])['user_version'] ?? '?')} · ${str(db['quick_check'] ?? '?')}`,
      ...(db['quick_check'] === 'ok' ? {} : { hint: w.fix.database }),
    },
    { key: 'pending', label: w.pending, tone: 'ok', text: str(obj(d['pending'])['count'] ?? 0) },
    pushRow(d['push'], language),
    ...credentialsRow(d, language),
  );
  const u = updateState(update ?? d['update'], language);
  if (u) rows.push({ key: 'update', label: w.update, ...u });
  if (d['coordinator'])
    rows.push({ key: 'coordinator', label: w.coordinator, ...coordinatorState(d['coordinator'], language) });
  return rows;
}

/** B-101: the DEGRADED banner: every reason, and whether requests that need a model fail now. */
export function degradedBanner(
  doctor: unknown,
  language: DateLanguage,
): { title: string; reasons: string[]; hint: string } | null {
  const reasons = list(obj(doctor)['degraded']).map(str);
  if (!reasons.length) return null;
  const w = WORDS[language];
  const modelDown = reasons.some((r) => / route down since |brain process not answering/.test(r));
  return { title: w.degraded + (modelDown ? ` · ${w.dummyPlug}` : ''), reasons, hint: w.degradedHint };
}

const SECRET_NAME = /token|secret|password|bearer|auth|privatekey/i;

/** F-130-T47: a copy with every string, list or object whose name holds a secret word blanked, at any depth. Numbers and flags stay: they are counts, not secrets. */
export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k,
      SECRET_NAME.test(k) && v != null && typeof v !== 'number' && typeof v !== 'boolean'
        ? '[redacted]'
        : redactSecrets(v),
    ]),
  );
}

/** F-130-T47: what GET /api/doctor says that the other Health parts do not show, for the folded "All the details". */
export function detailSections(doctor: unknown, language: DateLanguage): { id: string; title: string; text: string }[] {
  const w = WORDS[language],
    d = obj(doctor);
  return (Object.keys(w.secDetails) as (keyof typeof w.secDetails)[]).map((id) => {
    const v = d[id];
    return {
      id,
      title: w.secDetails[id],
      text: v == null ? w.notReported : JSON.stringify(redactSecrets(v), null, 2),
    };
  });
}

/** F-152: the diagnostics: the service sample and one card per peer link, from GET /api/health/metrics. */
export function diagnostics(
  metrics: unknown,
  language: DateLanguage,
): { cards: DiagnosticsCard[]; warnings: { key: string; message: string }[] } {
  const w = WORDS[language],
    hm = obj(metrics);
  const warnings = list(hm['warnings']).map((x) => ({ key: str(obj(x)['key']), message: str(obj(x)['message']) }));
  const warned = (prefix: string) => warnings.some((x) => x.key.startsWith(prefix));
  const mb = (n: unknown) => (Number(n) / 1048576).toFixed(1);
  const bytes = (v: unknown) => {
    const n = Number(v) || 0;
    return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${mb(n)} MB`;
  };
  const status = (warn: boolean, extra = '') => ({
    label: w.status,
    tone: (warn ? 'warn' : 'ok') as Tone,
    text: (warn ? `✗ ${w.warning}` : `✓ ${w.fine}`) + extra,
  });
  const s = hm['latestSample'] ? obj(hm['latestSample']) : null;
  const cards: DiagnosticsCard[] = [
    s
      ? {
          id: 'sample',
          title: w.sample,
          pairs: [
            status(warned('sample:'), ` · ${str(s['pollCount'])} ${w.polls}`),
            { label: w.latency, text: `${w.loop} ${str(s['eventLoopDelayMs'])} ms` },
            { label: w.memory, text: `RSS ${mb(s['rssBytes'])} MB · heap ${mb(s['heapUsedBytes'])} MB` },
          ],
        }
      : { id: 'sample', title: w.sample, pairs: [], empty: w.noSamples },
  ];
  const links = list(hm['links']).map(obj);
  if (!links.length) cards.push({ id: 'links', title: w.links, pairs: [], empty: w.noLinks });
  for (const l of links)
    cards.push({
      id: 'link:' + str(l['peerId']),
      title: `${w.link} · ${str(l['peerId'])}`,
      pairs: [
        status(warned(`link:${str(l['peerId'])}:`)),
        { label: w.sent, text: bytes(l['bytesSent']) },
        { label: w.received, text: bytes(l['bytesReceived']) },
        { label: w.latency, text: l['lastLatencyMs'] == null ? w.notMeasured : `${str(l['lastLatencyMs'])} ms` },
        { label: w.inFlight, text: str(l['inFlight']) },
        { label: w.reconnects, text: str(l['reconnects']) },
      ],
    });
  return { cards, warnings };
}

/** B-123: the outside updater's last run (GET /api/update/status `updater`): in progress, then its outcome. */
export function updaterView(status: unknown, language: DateLanguage): UpdaterView | null {
  const s = obj(status);
  if (typeof s['state'] !== 'string') return null;
  const w = WORDS[language],
    // F-267-T03: the version people know, else the commit.
    rev = s['release'] ? `v${str(s['release'])}` : typeof s['revision'] === 'string' ? s['revision'].slice(0, 7) : '',
    on = rev ? ` · ${rev}` : '';
  const title =
    s['state'] === 'running'
      ? `${w.upRunning}${on} · ${str(s['step']) || w.upStarted}`
      : s['state'] === 'completed'
        ? w.upCompleted + (rev ? ` · ${w.nowOn} ${rev}` : '')
        : s['state'] === 'refused'
          ? w.upRefused + on
          : s['state'] === 'failed'
            ? w.upFailed + on
            : w.upUncertain + on;
  return {
    tone: s['state'] === 'completed' ? 'ok' : s['state'] === 'refused' || s['state'] === 'running' ? 'warn' : 'danger',
    title,
    time: clock(s['at'], language),
    reasons: list(s['reasons']).map(str),
    recovery: list(s['recovery']).map(str),
    dismissible: s['state'] !== 'running',
  };
}

/** F-102-T02: the last automatic update attempt, from GET /api/update/policy. */
export function lastAttempt(policy: unknown, language: DateLanguage): { tone: Tone; text: string } | null {
  const la = obj(policy)['lastAttempt'];
  if (!la) return null;
  const a = obj(la),
    outcome = str(a['outcome']);
  const reasons = list(a['reasons']).map(str);
  return {
    tone: outcome === 'completed' || outcome === 'started' ? 'ok' : outcome === 'refused' ? 'warn' : 'muted',
    text:
      `${WORDS[language].lastAttempt} ${outcome}` +
      (typeof a['revision'] === 'string' ? ` · ${a['revision'].slice(0, 7)}` : '') +
      (reasons.length ? ` · ${reasons.join('; ')}` : ''),
  };
}

/** B-129: the block beside Run doctor: the service's answer, or why there is none. */
export function doctorRunView(run: DoctorRun, language: DateLanguage): DoctorRunView {
  const w = WORDS[language],
    time = clock(run.at, language);
  const e = run.error;
  if (e) {
    if (e.status === 401)
      return { tone: 'danger', title: w.doctorRefused, time, problems: [], lines: [w.doctorRefusedText] };
    if (e.status)
      return { tone: 'danger', title: `${w.doctorFailed} (${e.status})`, time, problems: [], lines: [e.message] };
    return { tone: 'danger', title: w.doctorUnreached, time, problems: [], lines: [e.message, w.doctorUnreachedText] };
  }
  const d = obj(run.result),
    problems = doctorProblems(d, language);
  const b = obj(d['build']),
    skew = obj(d['revisionSkew']),
    db = obj(d['database']);
  const skewText = skew['skewed']
    ? `${w.checkoutAt} ${str(skew['checkoutShortCommit']) || '?'}`
    : skew['checkoutCommit']
      ? w.matches
      : w.checkoutUnknown;
  const pending = obj(d['pending'])['count'];
  return {
    tone: problems.length ? 'danger' : 'ok',
    title: problems.length
      ? `Doctor · ${plural(problems.length, w.doctorProblems[0], w.doctorProblems[1])}`
      : w.doctorOk,
    time,
    problems,
    lines: [
      `${w.revision} ${str(b['version']) || '?'} · ${str(b['shortCommit']) || '?'} · ${skewText}`,
      `${w.databaseLine} ${db['quick_check'] == null ? w.notChecked : str(db['quick_check'])} · ${w.schema} ${str(obj(d['schema'])['user_version'] ?? '?')}` +
        (pending != null ? ` · ${plural(Number(pending), w.pendingReminder[0], w.pendingReminder[1])}` : ''),
      `${w.updateLine} ${updateState(d['update'], language)?.text ?? w.notChecked}`,
    ],
  };
}

/** Maya's line about a doctor run: only a pointer to the Health section. */
export function doctorChatLine(run: DoctorRun, language: DateLanguage): string {
  const w = WORDS[language];
  if (run.error)
    return `Doctor: ${run.error.status === 401 ? w.chatRefused : run.error.status ? `${w.chatFailed} (${run.error.status})` : w.chatUnreached} · ${w.chatDetails}`;
  const n = doctorProblems(run.result, language).length;
  return `Doctor: ${n ? plural(n, w.doctorProblems[0], w.doctorProblems[1]) : w.chatAllPass} · ${w.chatDetails}`;
}
