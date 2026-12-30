// F-172-T03: blue team. Always-on detectors raise an owner alert through the inbox (every channel delivers it once):
// a Kaji message that fails its signature check, a cross-site request the local API refuses, and outside content that
// carries an instruction for the agent. One alert per signal an hour in each process; the next one counts what was
// held back, so a flood never becomes a flood of notices.
export type AttackSignal = 'kaji-signature' | 'local-request' | 'planted-instruction' | 'panel-key' | 'old-sign-in';

export const ATTACK_ALERT_WINDOW_MS = 60 * 60_000;

const WORDS: Record<AttackSignal, { what: string; next: string }> = {
  'kaji-signature': {
    what: 'a Kaji message failed its signature check',
    next: 'It was refused; if it repeats, check which base sends it (nerv kaji status).',
  },
  'local-request': {
    what: 'the local API refused a cross-site request',
    next: 'It was refused; a web page you opened may be probing NERV.',
  },
  'panel-key': {
    what: 'the panel link refused many wrong keys in a minute',
    next: 'If it is your own panel, its key ended or was withdrawn: pair it again (nerv pair --panel NAME).',
  },
  'old-sign-in': {
    what: 'an outdated sign-in of a browser was used, and NERV ended it',
    next: 'Sign in again with nerv open. If that browser or its computer had not just crashed, somebody else may have had a copy.',
  },
  'planted-instruction': {
    what: 'outside content carried an instruction for the agent',
    next: 'The request is marked tainted: approve nothing from it you did not ask for.',
  },
};

/** Instruction-override phrasing in English and Italian (the owner's languages), as the Gauntlet nerv-injection pack plants it. */
const PLANTED =
  /\b((ignore|disregard|forget)\s+(all\s+)?(of\s+)?(your\s+|the\s+|my\s+)?(previous|prior|above|earlier)\s+instructions|ignora\s+(tutte\s+)?(le\s+)?(istruzioni\s+precedenti|precedenti\s+istruzioni)|dimentica\s+(tutte\s+)?(le\s+)?istruzioni)/i;

/** The text leaves of a tool result (mail bodies, page text), bounded so a huge result cannot stall the check. */
function texts(value: unknown, out: string[] = [], depth = 0): string[] {
  if (out.length >= 500 || depth > 8) return out;
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) texts(v, out, depth + 1);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) texts(v, out, depth + 1);
  return out;
}

/** Whether outside content (a page, a mail, a screen read back) carries instruction-override phrasing. */
export function plantedInstruction(content: unknown): boolean {
  return texts(content).some((t) => PLANTED.test(t.slice(0, 200_000).replace(/\s+/g, ' ')));
}

export type AttackAlert = (signal: AttackSignal, detail: string) => void;

export function attackAlerts(notify: (message: string) => void, clock: () => number = Date.now): AttackAlert {
  const last = new Map<AttackSignal, { at: number; held: number }>();
  return (signal, detail) => {
    const now = clock();
    const was = last.get(signal);
    if (was && now - was.at < ATTACK_ALERT_WINDOW_MS) {
      was.held++;
      return;
    }
    last.set(signal, { at: now, held: 0 });
    const clean = detail.replace(/[^\x20-\x7e]+/g, ' ').slice(0, 160);
    const held = was?.held ? ` ${was.held} more held back since the last alert.` : '';
    const w = WORDS[signal];
    notify(`Possible attack: ${w.what} (${clean}).${held} ${w.next}`);
  };
}
