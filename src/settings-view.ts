/**
 * F-130-T03: the Settings section of the workspace, ported from the old dashboard's live.js (settingsModel, the
 * update policy and brief save, the paired devices and the pairing code with its QR) so both read and write the same
 * API data the same way. Plain TypeScript, no framework; Italian and English.
 */
import { formatDate, type DateLanguage } from './dates.ts';

/** The update schedule a policy has before anyone sets one (live.js DEFAULT_SCHEDULE). */
export const DEFAULT_SCHEDULE = { mode: 'apply', checkHour: 20, applyHour: 3, quietFrom: 8, quietUntil: 23 } as const;

export interface SettingsDraft {
  enabled: boolean;
  mode: 'apply' | 'notify';
  checkHour: number;
  applyHour: number;
  quietFrom: number;
  quietUntil: number;
  briefEnabled: boolean;
  briefAt: string;
  timeZone: string;
  /** How long a Telegram route check counts as fresh, in seconds. */
  channelFreshSeconds: number;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});

/** The form's values from GET /api/update/policy and GET /api/settings/schedule. */
export function settingsModel(policyAnswer: unknown, schedule: unknown): SettingsDraft {
  const up = obj(obj(policyAnswer)['policy']);
  const s = { ...DEFAULT_SCHEDULE, ...obj(up['schedule']) } as Obj;
  const ss = schedule ? obj(schedule) : { brief: '08:00', timeZone: 'Europe/Rome' };
  const briefEnabled = ss['brief'] !== 'off';
  return {
    enabled: !!up['enabled'],
    mode: s['mode'] === 'notify' ? 'notify' : 'apply',
    checkHour: Number(s['checkHour']),
    applyHour: Number(s['applyHour']),
    quietFrom: Number(s['quietFrom']),
    quietUntil: Number(s['quietUntil']),
    briefEnabled,
    briefAt: briefEnabled && typeof ss['brief'] === 'string' ? ss['brief'] : '08:00',
    timeZone: typeof ss['timeZone'] === 'string' ? ss['timeZone'] : 'Europe/Rome',
    channelFreshSeconds: Number(ss['channelFreshSeconds'] ?? 90),
  };
}

/** The two writes for the whole form, keeping the policy's channels and targets as they are. */
export function settingsWrites(draft: SettingsDraft, policyAnswer: unknown): { policy: Obj; schedule: Obj } {
  const current = obj(obj(policyAnswer)['policy']);
  return {
    policy: {
      enabled: draft.enabled,
      channels: Array.isArray(current['channels']) ? current['channels'] : [],
      targets: Array.isArray(current['targets']) ? current['targets'] : [],
      schedule: {
        mode: draft.mode,
        checkHour: draft.checkHour,
        applyHour: draft.applyHour,
        quietFrom: draft.quietFrom,
        quietUntil: draft.quietUntil,
      },
    },
    schedule: {
      brief: draft.briefEnabled ? draft.briefAt : 'off',
      timeZone: draft.timeZone,
      channelFreshSeconds: draft.channelFreshSeconds,
    },
  };
}

/** What is saved, one value a setting: the brief's switch and time are one. */
type Setting = keyof typeof DEFAULT_SCHEDULE | 'enabled' | 'brief' | 'timeZone' | 'channelFreshSeconds';
const values = (draft: SettingsDraft): Record<Setting, unknown> => {
  const { policy, schedule } = settingsWrites(draft, null);
  return { enabled: draft.enabled, ...(policy['schedule'] as Obj), ...schedule } as Record<Setting, unknown>;
};

/**
 * F-130-T38: the owner's changes to what the form had `read`, put on what is saved `now`. `clash`: what the owner
 * changed and somebody else changed meanwhile to another value.
 */
export function settingsRebase(
  draft: SettingsDraft,
  read: SettingsDraft,
  now: SettingsDraft,
): { draft: SettingsDraft; clash: Setting[] } {
  const [mine, was, saved] = [values(draft), values(read), values(now)];
  const changed = (Object.keys(saved) as Setting[]).filter((k) => mine[k] !== was[k]);
  const next: Obj = { ...now };
  for (const key of changed)
    for (const field of key === 'brief' ? (['briefEnabled', 'briefAt'] as const) : [key]) next[field] = draft[field];
  return {
    draft: next as unknown as SettingsDraft,
    clash: changed.filter((k) => saved[k] !== was[k] && saved[k] !== mine[k]),
  };
}

/** F-130-T38: the writes for what differs from what is saved `now`; null where nothing does. */
export function settingsToSend(
  draft: SettingsDraft,
  now: SettingsDraft,
  policyAnswer: unknown,
): { policy: Obj | null; schedule: Obj | null } {
  const { policy, schedule } = settingsWrites(draft, policyAnswer);
  const [mine, saved] = [values(draft), values(now)];
  const changed = (Object.keys(saved) as Setting[]).filter((k) => mine[k] !== saved[k]);
  const other = Object.fromEntries(changed.filter((k) => k in schedule).map((k) => [k, schedule[k]]));
  return {
    policy: changed.some((k) => !(k in schedule)) ? policy : null,
    schedule: Object.keys(other).length ? other : null,
  };
}

/** F-130-T38: the words of the two settings and the threshold a card must reach. */
export const SETTINGS_WORDS = {
  en: {
    zone: 'Time zone name, such as Europe/Rome',
    fresh: 'Telegram fresh for',
    freshWhat: 'Telegram fresh for, 30 to 3600 seconds',
    sync: (percent: number) => `Sync Ratio ${percent}%: below it an action waits for your yes`,
    syncTitle: 'Sync Ratio threshold',
    syncField: 'Sync Ratio threshold, 0 to 100',
    syncSet: 'Set',
    syncBad: 'Not saved: the threshold is a whole number from 0 to 100.',
    syncSaved: (percent: number) => `Saved: Sync Ratio ${percent}%.`,
    syncWaits: (from: number, to: number) =>
      `Still ${from}%. Lowering it to ${to}% waits for your card, on the page or your phone.`,
    syncUnread: 'NERV did not say the threshold in force.',
    badZone: (zone: string) => `Not saved: ${zone} is not a time zone name, such as Europe/Rome.`,
    badFresh: 'Not saved: Telegram freshness goes from 30 to 3600 seconds.',
    unread: 'NERV did not say what is saved, so nothing can be changed here yet.',
    notSent: 'Nothing was saved: NERV did not say what is saved now.',
    clash: (names: string) =>
      `Nothing was saved. Changed elsewhere meanwhile: ${names}. Press Apply again to save yours.`,
    partly: (names: string) => `Saved: ${names}. The rest:`,
    everyBase: 'schedule and brief for every base',
    cleared: (name: string) => `${name}: this base has no value of its own any more.`,
    late: 'NERV did not answer, so it may be saved or not. Press Apply again: it looks first and sends only what is missing.',
  },
  it: {
    zone: 'Nome del fuso orario, come Europe/Rome',
    fresh: 'Telegram valido per',
    freshWhat: 'Telegram valido per, da 30 a 3600 secondi',
    sync: (percent: number) => `Sync Ratio ${percent}%: sotto, un’azione aspetta il tuo sì`,
    syncTitle: 'Soglia Sync Ratio',
    syncField: 'Soglia Sync Ratio, da 0 a 100',
    syncSet: 'Imposta',
    syncBad: 'Non salvato: la soglia è un numero intero da 0 a 100.',
    syncSaved: (percent: number) => `Salvato: Sync Ratio ${percent}%.`,
    syncWaits: (from: number, to: number) =>
      `Resta ${from}%. Abbassarla a ${to}% aspetta la tua scheda, nella pagina o sul telefono.`,
    syncUnread: 'NERV non ha detto la soglia in vigore.',
    badZone: (zone: string) => `Non salvato: ${zone} non è il nome di un fuso orario, come Europe/Rome.`,
    badFresh: 'Non salvato: la freschezza di Telegram va da 30 a 3600 secondi.',
    unread: 'NERV non ha detto che cosa è salvato, quindi qui non si può ancora cambiare nulla.',
    notSent: 'Non è stato salvato nulla: NERV non ha detto che cosa è salvato ora.',
    clash: (names: string) =>
      `Non è stato salvato nulla. Cambiato altrove nel frattempo: ${names}. Premi di nuovo Applica per salvare il tuo valore.`,
    partly: (names: string) => `Salvato: ${names}. Il resto:`,
    everyBase: 'orario e riepilogo per tutte le basi',
    cleared: (name: string) => `${name}: questa base non ha più un valore proprio.`,
    late: 'NERV non ha risposto, quindi può essere salvato o no. Premi di nuovo Applica: prima guarda, poi invia solo quello che manca.',
  },
} satisfies Record<DateLanguage, unknown>;

/** Why the service would refuse the draft, said before anything is saved; empty when it would not. */
export function settingsProblem(draft: SettingsDraft, language: DateLanguage): string {
  const w = SETTINGS_WORDS[language];
  try {
    new Intl.DateTimeFormat('en', { timeZone: draft.timeZone });
  } catch {
    return w.badZone(draft.timeZone);
  }
  const s = draft.channelFreshSeconds;
  return Number.isInteger(s) && s >= 30 && s <= 3600 ? '' : w.badFresh;
}

const WORDS = {
  en: {
    paired: 'paired',
    signedIn: 'signed in',
    lastUsed: 'last used',
    lapses: 'lapses',
    min: 'min ago',
    hours: 'h ago',
    days: 'days ago',
    expired: 'The pairing code expired: press Pair a device for a new one.',
    deviceCannot:
      'A paired device cannot pair others: use nerv open --phone --qr, or Settings from nerv open dashboard.',
    noQr: 'No QR:',
    none: 'none returned',
    phoneCannot: 'which a phone cannot open.',
    opens: 'The QR opens',
    thisMac: "this Mac's address for the phone.",
    tailscale: 'Open the dashboard at its Tailscale address (https://…ts.net) to pair from here.',
  },
  it: {
    paired: 'associato il',
    signedIn: 'accesso del',
    lastUsed: 'ultimo uso',
    lapses: 'scade il',
    min: 'min fa',
    hours: 'h fa',
    days: 'giorni fa',
    expired: 'Il codice di associazione è scaduto: premi Associa un dispositivo per averne uno nuovo.',
    deviceCannot:
      'Un dispositivo associato non può associarne altri: usa nerv open --phone --qr, o Impostazioni da nerv open dashboard.',
    noQr: 'Nessun QR:',
    none: 'non restituito',
    phoneCannot: 'che un telefono non può aprire.',
    opens: 'Il QR apre',
    thisMac: 'l’indirizzo di questo Mac per il telefono.',
    tailscale: 'Apri la dashboard al suo indirizzo Tailscale (https://…ts.net) per associare da qui.',
  },
} satisfies Record<DateLanguage, Record<string, string>>;

/** One paired device's, or signed-in browser's, line under its name: its day, last use, lapse day (live.js renderDevices). */
export function deviceLine(
  device: unknown,
  language: DateLanguage,
  now = Date.now(),
  since: 'paired' | 'signedIn' = 'paired',
): string {
  const w = WORDS[language],
    d = obj(device);
  const day = (t: unknown) => formatDate(new Date(Number(t)).toISOString(), language).short;
  const m = Math.max(0, Math.round((now - Number(d['lastUse'])) / 60000));
  const ago =
    m < 60 ? `${m} ${w.min}` : m < 2880 ? `${Math.round(m / 60)} ${w.hours}` : `${Math.round(m / 1440)} ${w.days}`;
  return `${w[since]} ${day(d['created'])} · ${w.lastUsed} ${ago} · ${w.lapses} ${day(d['expires'])}`;
}

const loopbackHost = (h: string) => /^(127\.|localhost$|\[::1\]$)/.test(h);
const linkHost = (link: unknown) => {
  try {
    return new URL(String(link)).host;
  } catch {
    return '';
  }
};

/** The QR rows (1 dark, 0 light) as one SVG path with a 4-module quiet zone; null when the rows are malformed. */
export function qrPath(rows: unknown): { size: number; d: string } | null {
  if (
    !Array.isArray(rows) ||
    !rows.every((r) => typeof r === 'string' && /^[01]+$/.test(r) && r.length === rows.length)
  )
    return null;
  let d = '';
  (rows as string[]).forEach((r, y) => {
    for (let x = 0; x < r.length; x++) if (r[x] === '1') d += `M${x + 4} ${y + 4}h1v1h-1z`;
  });
  return { size: rows.length + 8, d };
}

export type PairingView =
  | { kind: 'error'; text: string }
  | { kind: 'expired'; text: string }
  | {
      kind: 'code';
      code: string;
      until: string;
      qr: { size: number; d: string } | null;
      qrNote: string;
      hint: { tone: 'warn' | 'muted'; text: string } | null;
    };

/**
 * The pairing block from POST /api/device/codes, an error or expiry. `pageHost` is this page's host name: a link to a
 * loopback address warns that a phone cannot open it (B-128).
 */
export function pairingView(answer: unknown, pageHost: string, language: DateLanguage): PairingView {
  const w = WORDS[language],
    p = obj(answer);
  if (p['expired']) return { kind: 'expired', text: w.expired };
  if (typeof p['error'] === 'string') return { kind: 'error', text: p['error'] };
  const host = linkHost(p['link']);
  const hint = loopbackHost(host.replace(/:\d+$/, ''))
    ? {
        tone: 'warn' as const,
        text: `${w.opens} ${host}, ${w.phoneCannot} ${typeof p['phoneHint'] === 'string' ? p['phoneHint'] : w.tailscale}`,
      }
    : loopbackHost(pageHost)
      ? { tone: 'muted' as const, text: `${w.opens} ${host}, ${w.thisMac}` }
      : null;
  const qr = qrPath(p['qr']);
  return {
    kind: 'code',
    code: String(p['code'] ?? ''),
    until: formatDate(new Date(Number(p['expiresAt'])).toISOString(), language).time,
    qr,
    qrNote: qr ? '' : `${w.noQr} ${typeof p['qrError'] === 'string' ? p['qrError'] : w.none}`,
    hint,
  };
}

/** The words for a refused pairing request: a paired device may not mint codes (403). */
export function pairingRefusal(status: number, message: string, language: DateLanguage): string {
  return status === 403 ? WORDS[language].deviceCannot : message;
}

const SOURCE_WORDS = {
  en: {
    'updatePolicy.schedule': 'Update schedule',
    'brief.at': 'Daily brief',
    timeZone: 'Time zone',
    channelFreshSeconds: 'Telegram freshness',
    common: 'common',
    base: 'this base',
    revoked: 'from revoked base',
    seq: 'seq',
  },
  it: {
    'updatePolicy.schedule': 'Orario aggiornamenti',
    'brief.at': 'Riepilogo quotidiano',
    timeZone: 'Fuso orario',
    channelFreshSeconds: 'Freschezza Telegram',
    common: 'comune',
    base: 'questa base',
    revoked: 'da base revocata',
    seq: 'seq',
  },
} satisfies Record<DateLanguage, Record<string, string>>;
const SOURCE_KEYS = ['updatePolicy.schedule', 'brief.at', 'timeZone', 'channelFreshSeconds'] as const;

export interface SettingSource {
  key: (typeof SOURCE_KEYS)[number];
  label: string;
  text: string;
  overridden: boolean;
}

/**
 * F-110-T05/T09: where each setting's value comes from, from GET /api/settings/common: "common" with its issuer and
 * seq (marked when that base was revoked) or "this base" (overridden). Empty on a base not on the Kaji line.
 */
export function settingSources(view: unknown, language: DateLanguage): SettingSource[] {
  const w = SOURCE_WORDS[language],
    settings = obj(obj(view)['settings']);
  return SOURCE_KEYS.flatMap((key): SettingSource[] => {
    const s = obj(settings[key]);
    if (s['from'] === 'base') return [{ key, label: w[key], text: `${w[key]}: ${w.base}`, overridden: true }];
    if (s['from'] !== 'common') return [];
    const issuer = String(s['issuer'] ?? '');
    return [
      {
        key,
        label: w[key],
        text: `${w[key]}: ${w.common} · ${s['revokedIssuer'] ? `${w.revoked} ${issuer}` : issuer} · ${w.seq} ${Number(s['seq'])}`,
        overridden: false,
      },
    ];
  });
}

/** F-110-T05, on the main base: the common values Apply sends for every base (PUT /api/settings/common). */
export function commonWrite(writes: { policy: Obj; schedule: Obj }): { values: Obj } {
  return { values: { 'updatePolicy.schedule': writes.policy['schedule'], 'brief.at': writes.schedule['brief'] } };
}
