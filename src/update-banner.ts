import { updaterView } from './health-view.ts';

/** F-267-T03: what GET /api/update/status says of the last update (`UpdaterStatus`, as the page reads it). */
export interface UpdateShown {
  state: string;
  revision: string | null;
  release?: string;
  /** The updater began to stop NERV. */
  down?: true;
  at: string;
  step?: string;
  /** When that step began. */
  stepSince?: string;
  reasons?: string[];
  recovery?: string[];
}

/** What a page knows of an update: the last status read, since when NERV does not answer, and a reload kept waiting. */
export interface UpdateSeen {
  status: UpdateShown | null;
  offSince: number | null;
  offer: boolean;
}

export interface UpdateBanner {
  tone: 'info' | 'ok' | 'warn' | 'danger';
  /** Something is moving: the line has a spinner and the time below. */
  busy: boolean;
  text: string;
  /** `m:ss` since the step began, or since NERV stopped answering. */
  time: string;
  lines: string[];
  command?: string;
  action?: 'reload' | 'close';
}

/** NERV is normally off for less than this; after it the page says so and gives the command to look at. */
export const LATE_MS = 3 * 60_000;

const WORDS = {
  en: {
    running: (rev: string) => `NERV is updating${rev && ` to ${rev}`}`,
    started: 'started',
    runningNote: 'You can go on. NERV will be off for a few minutes, then this page comes back by itself.',
    off: 'NERV is off while it updates. It restarts and comes back by itself.',
    lastStep: 'Last step:',
    late: (minutes: number) => `NERV has not answered for ${minutes} minutes. The update can still be running.`,
    lateNote:
      'This page keeps trying. To see where the update is, paste this in a terminal on the computer NERV runs on:',
    updated: (rev: string) => `NERV is updated${rev && ` to ${rev}`}.`,
    reloading: 'This page reloads now.',
    offer: 'Something on this page is not finished, so it did not reload. Reload when you are done.',
  },
  it: {
    running: (rev: string) => `NERV si aggiorna${rev && ` a ${rev}`}`,
    started: 'avviato',
    runningNote: 'Puoi continuare. NERV sarà spento per qualche minuto, poi questa pagina torna da sola.',
    off: 'NERV è spento mentre si aggiorna. Si riavvia e torna da solo.',
    lastStep: 'Ultimo passo:',
    late: (minutes: number) => `NERV non risponde da ${minutes} minuti. L’aggiornamento può essere ancora in corso.`,
    lateNote:
      'Questa pagina continua a provare. Per vedere a che punto è, incolla questo in un terminale sul computer di NERV:',
    updated: (rev: string) => `NERV è aggiornato${rev && ` a ${rev}`}.`,
    reloading: 'Questa pagina si ricarica ora.',
    offer: 'Qualcosa in questa pagina non è finito, quindi non si è ricaricata. Ricaricala quando hai finito.',
  },
};

const elapsed = (ms: number): string => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** The one line about an update above every page, or null. The step is NERV's own word for it (`UPDATE_STEPS`). */
export function updateBanner(seen: UpdateSeen, now: number, language: 'en' | 'it'): UpdateBanner | null {
  const s = seen.status;
  if (!s) return null;
  const w = WORDS[language],
    rev = s.release ? `v${s.release}` : '';
  if (s.state === 'running') {
    if (seen.offSince === null)
      return {
        tone: 'info',
        busy: true,
        text: `${w.running(rev)}: ${s.step ?? w.started}`,
        time: elapsed(now - Date.parse(s.stepSince ?? s.at)),
        lines: [w.runningNote],
      };
    const off = now - seen.offSince,
      time = elapsed(off),
      last = s.step ? [`${w.lastStep} ${s.step}`] : [];
    return off < LATE_MS
      ? { tone: 'info', busy: true, text: w.off, time, lines: last }
      : {
          tone: 'warn',
          busy: true,
          text: w.late(Math.floor(off / 60_000)),
          time,
          lines: [...last, w.lateNote],
          command: 'tail -n 50 ~/.nerv/updater.log',
        };
  }
  if (s.state === 'completed')
    return seen.offer
      ? { tone: 'ok', busy: false, text: w.updated(rev), time: '', lines: [w.offer], action: 'reload' }
      : { tone: 'ok', busy: true, text: w.updated(rev), time: '', lines: [w.reloading] };
  const view = updaterView(s, language)!;
  return {
    tone: view.tone === 'warn' ? 'warn' : 'danger',
    busy: false,
    text: view.title,
    time: '',
    lines: [...view.reasons, ...view.recovery],
    action: 'close',
  };
}
