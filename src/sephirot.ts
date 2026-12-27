/**
 * F-130-T07: Eva's drawing of the sortie flow: the old page's tree of life with the MAGI at its heart (index.html
 * #sephirot; dashboard.js renderFlow and drawEdges). What a sortie did comes from src/sortie-flow.ts; here are the
 * tree's own words and the way its lines run between the boxes. Plain TypeScript, no framework.
 */
import type { DateLanguage } from './dates.ts';
import { SYNC_THRESHOLD } from './needs-view.ts';
import type { MarkKey } from './pixel-mark.ts';
import {
  flowRoutes,
  flowStages,
  flowVote,
  type Flow,
  type FlowRoute,
  type Stage,
  type StageCard,
} from './sortie-flow.ts';

/** Each stage's place on the tree of life, and whose portrait stands on it. */
const SEPHIROT: Record<Stage, { hebrew: string; name: string; mark?: MarkKey }> = {
  detect: { hebrew: 'כתר', name: 'Keter', mark: 'aoba' },
  intake: { hebrew: 'בינה', name: 'Binah', mark: 'naoko' },
  route: { hebrew: 'חכמה', name: 'Chokhmah', mark: 'gendo' },
  consult: { hebrew: 'גבורה', name: 'Gevurah' },
  plan: { hebrew: 'חסד', name: 'Chesed', mark: 'misato' },
  magi: { hebrew: 'תפארת', name: 'Tiferet', mark: 'magi' },
  sync: { hebrew: 'הוד', name: 'Hod' },
  apt: { hebrew: 'נצח', name: 'Netzach', mark: 'penpen' },
  plug: { hebrew: 'יסוד', name: 'Yesod', mark: 'ritsuko' },
  eva: { hebrew: 'מלכות', name: 'Malkuth', mark: 'eva-01' },
  debrief: { hebrew: 'דעת', name: "Da'at" },
};

const WORDS = {
  en: {
    system: 'MAGI system',
    /** What each stage is for, where the sortie says nothing of it. */
    about: {
      detect: 'Aoba comms · Hyuga watch',
      intake: 'intake · provenance',
      route: 'route · battery',
      consult: 'no vote · advice into the LCL',
      plan: 'next action',
      magi: 'no action',
      sync: `≥ ${SYNC_THRESHOLD}% · not Blue`,
      apt: 'you · Pen Pen card',
      plug: 'Ritsuko signs the A.T. Field',
      eva: 'sandbox · field enforced',
      debrief: 'Central Dogma · what is now known',
    },
    enforced: 'field enforced',
    seats: { balthasar: 'mother', casper: 'woman', melchior: 'scientist' },
    judges: { balthasar: 'protection', casper: 'intent', melchior: 'rules' },
    idle: 'idle',
    read: 'read by a local model',
    notNeeded: 'not needed',
    pattern: 'Pattern',
    then: 'then',
  },
  it: {
    system: 'Sistema MAGI',
    about: {
      detect: 'comunicazioni di Aoba · guardia di Hyuga',
      intake: 'accettazione · provenienza',
      route: 'percorso · batteria',
      consult: 'nessun voto · consiglio nella LCL',
      plan: 'prossima azione',
      magi: 'nessuna azione',
      sync: `≥ ${SYNC_THRESHOLD}% · non Blue`,
      apt: 'tu · scheda di Pen Pen',
      plug: "Ritsuko firma l'A.T. Field",
      eva: 'sandbox · campo imposto',
      debrief: 'Central Dogma · ciò che ora si sa',
    },
    enforced: 'campo imposto',
    seats: { balthasar: 'madre', casper: 'donna', melchior: 'scienziata' },
    judges: { balthasar: 'protezione', casper: 'intento', melchior: 'regole' },
    idle: 'in attesa',
    read: 'letto da un modello locale',
    notNeeded: 'non serve',
    pattern: 'Pattern',
    then: 'poi',
  },
} as const;

/** Balthasar over Casper and Melchior, as the old page: number, kanji and shape (viewBox 0 0 100 100). */
const SEATS = [
  { seat: 'balthasar', n: 1, kanji: '母', shape: '0,0 100,0 100,62 82,100 18,100 0,62' },
  { seat: 'casper', n: 2, kanji: '女', shape: '0,0 80,0 100,26 100,100 0,100' },
  { seat: 'melchior', n: 3, kanji: '科学者', shape: '20,0 100,0 100,100 0,100 0,26' },
] as const;
const VOTE_KANJI: Partial<Record<string, string>> = { ok: '承認', danger: '否決', info: '審議中' };

export interface TreeStage extends StageCard {
  hebrew: string;
  sephirah: string;
  mark: MarkKey | null;
  /** For a screen reader: the stages the sortie went to from here. */
  then: string;
}

/** The whole tree for a sortie, or for none. `now` counts the time of the running stage. */
export function sephirotTree(f: Flow | null, now: number, language: DateLanguage) {
  const w = WORDS[language];
  const cards = flowStages(f, now, language, true);
  const ballot = f?.actions.at(-1)?.ballot;
  const name = (id: Stage) => cards.find((c) => c.id === id)!.name;
  const taken = flowRoutes(f).filter((r) => r.tone === 'ok' || r.tone === 'decision');
  const stages = cards.map((card): TreeStage => {
    const { hebrew, name: sephirah, mark } = SEPHIROT[card.id];
    const executor = card.id === 'eva' && card.note ? ballot?.executor.toLowerCase() : undefined;
    const to = taken.filter((r) => r.from === card.id).map((r) => name(r.to));
    return {
      ...card,
      hebrew,
      sephirah,
      mark: executor && /^eva-0[0-3]$/.test(executor) ? (executor as MarkKey) : (mark ?? null),
      note: f && card.note ? card.note + (executor ? ` · ${w.enforced}` : '') : w.about[card.id],
      then: to.length ? `${w.then} ${to.join(', ')}` : '',
    };
  });
  const vote = flowVote(f, language, true);
  const seats = SEATS.map((s) => {
    const card = vote.seats.find((v) => v.seat === s.seat)!;
    const asked =
      s.seat !== 'casper'
        ? ''
        : !vote.result
          ? w.idle
          : card.tone !== 'neutral'
            ? w.read
            : w.notNeeded + (vote.result.pattern === 'green' ? ' (Green)' : '');
    return {
      ...s,
      name: card.name,
      vote: card.vote,
      tone: card.tone,
      voteKanji: VOTE_KANJI[card.tone] ?? '',
      role: w.seats[s.seat],
      judges: w.judges[s.seat] + (asked && ` · ${asked}`),
    };
  });
  return { stages, seats, extras: vote.seats.slice(3), result: vote.result, system: w.system, pattern: w.pattern };
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
export interface TreeLine {
  key: string;
  d: string;
  tone: FlowRoute['tone'] | 'plain';
  dashed: boolean;
}

/** The lanes right of the tree, from the outside in: the ways back to Misato, then the two straight to Debrief. */
const LANES = ['magi>plan', 'apt>plan', 'eva>plan', 'plan>debrief', 'apt>debrief'];

/**
 * The lines, as the old page's drawEdges: each leaves and enters a box at the middle of a side and turns at right
 * angles in the gaps between boxes; the ways back run in lanes in the right margin (44 px), the relay in the left one.
 * Lines that part from one stage downwards, or meet at one from above, turn at the same height.
 */
export function treeLines(routes: readonly FlowRoute[], boxes: Record<Stage, Box>, width: number): TreeLine[] {
  const side = (id: Stage) => {
    const b = boxes[id];
    return {
      x: b.left + b.width / 2,
      y: b.top + b.height / 2,
      l: b.left,
      r: b.left + b.width,
      t: b.top,
      b: b.top + b.height,
    };
  };
  const down = routes.filter((r) => !r.kind && side(r.to).t >= side(r.from).b - 2);
  const turn = (r: FlowRoute) => {
    const outs = down.filter((x) => x.from === r.from),
      ins = down.filter((x) => x.to === r.to);
    return outs.length > 1 || ins.length < 2
      ? (side(r.from).b + Math.min(...outs.map((x) => side(x.to).t))) / 2
      : (Math.max(...ins.map((x) => side(x.from).b)) + side(r.to).t) / 2;
  };
  const drawn = LANES.filter((lane) => routes.some((r) => r.kind && `${r.from}>${r.to}` === lane));
  return routes.map((r): TreeLine => {
    const key = `${r.from}>${r.to}`;
    const a = side(r.from),
      b = side(r.to);
    const lane = width - 14 - 8 * drawn.indexOf(key);
    let d: string;
    if (r.kind === 'relay') d = `M${a.l},${a.y} H6 V${b.y} H${b.l}`;
    else if (r.kind === 'loop') d = `M${a.r},${a.y} H${lane} V${b.y} H${b.r}`;
    else if (r.kind) d = `M${a.r},${a.y} H${lane} V${b.b + 6} H${b.x} V${b.b}`;
    else if (b.t >= a.b - 2) d = `M${a.x},${a.b} V${turn(r)} H${b.x} V${b.t}`;
    else if (b.l >= a.r) d = `M${a.r},${a.y} H${(a.r + b.l) / 2} V${b.y} H${b.l}`;
    else d = `M${a.l},${a.y} H${(b.r + a.l) / 2} V${b.y} H${b.r}`;
    return { key, d, tone: r.tone ?? 'plain', dashed: r.kind === 'loop' || r.from === 'consult' || r.tone === 'dim' };
  });
}
