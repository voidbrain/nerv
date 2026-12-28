import { colourName, colourOfHex, knownColour } from './print-colour.ts';
import type { PreparedPrint, PrintPartReply } from './print-job.ts';
import type { PrinterReading } from './printer-status.ts';

export { colourOfHex } from './print-colour.ts';

/**
 * F-087-T21: the spools the printer reports, which one a print takes, and its name on the owner's card. A print starts
 * from the external spool or from the AMS spool that holds its material; the card names the spool, the approval is
 * bound to it, and the start (src/printer-lan.ts) checks the same spool again just before anything is sent.
 */
export interface Spool {
  /** AMS spools count from 1, four to a unit: place 0 of unit 0 is spool 1. */
  slot: 'external' | number;
  /** As the printer and the sliced file write it: PLA, TPU, ASA-AERO. */
  material: string;
  /** "#00AE42", when the printer knows it. */
  colour?: string;
  /** The report did not tell that this spool's filament is the one in the print head: said on the card. */
  unsure?: true;
  /** The printer says another spool's filament is in the print head. A warning only: its word was wrong once (2026-12-28). */
  head?: 'external' | number;
}

type Language = 'it' | 'en';
const MAX_SLOT = 16;
/** `ams.tray_now`: the external spool's filament is in the print head, or none is. */
const HEAD_EXTERNAL = 254;
const HEAD_EMPTY = 255;

/** A printer's word (a state, a material) as it may appear in a reply. */
export const word = (value: string): string =>
  value
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 20);

/** B-497-T05: the filament types a LAN print may name, as Bambu Studio writes them in the sliced file (ASA Aero: ASA-AERO). */
const FILAMENTS = new Set(['TPU', 'PLA', 'ASA-AERO', 'ASA', 'ABS', 'PETG']);
export const filamentType = (material: string): string | undefined => {
  const type = material
    .trim()
    .toUpperCase()
    .replace(/^ASA AERO$/, 'ASA-AERO');
  return FILAMENTS.has(type) ? type : undefined;
};

// --- The printer's report ---------------------------------------------------------------------------------------------

const isSlot = (slot: unknown): slot is Spool['slot'] =>
  slot === 'external' || (Number.isInteger(slot) && (slot as number) >= 1 && (slot as number) <= MAX_SLOT);

/** Spools with only their known fields, each a plain value; undefined when there is no list. */
export function checkedSpools(value: unknown): Spool[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.slice(0, MAX_SLOT + 1).flatMap((v): Spool[] => {
    const { slot, material, colour } = (v ?? {}) as Record<string, unknown>;
    if (!isSlot(slot) || typeof material !== 'string' || !material || word(material) !== material) return [];
    return [{ slot, material, ...(typeof colour === 'string' && /^#[0-9A-F]{6}$/.test(colour) ? { colour } : {}) }];
  });
}
export const checkedHead = (value: unknown): number | undefined =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= HEAD_EMPTY ? (value as number) : undefined;

/** The spools with a filament set, and what is in the print head, from a full status report. */
export function reportedSpools(report: Record<string, unknown>): { spools: Spool[]; head?: number } {
  const spool = (slot: Spool['slot'], tray: unknown): Spool[] => {
    const { tray_type: type, tray_color: colour } = (tray ?? {}) as Record<string, unknown>;
    const material = typeof type === 'string' ? word(type.trim()) : '';
    // RRGGBBAA; with no alpha the printer has no colour for it.
    const rgb = typeof colour === 'string' ? /^([0-9A-F]{6})(?!00)[0-9A-F]{2}$/i.exec(colour)?.[1] : undefined;
    return material ? [{ slot, material, ...(rgb ? { colour: `#${rgb.toUpperCase()}` } : {}) }] : [];
  };
  const { ams: units, tray_now: now } = (report.ams ?? {}) as { ams?: unknown; tray_now?: unknown };
  const inAms = (Array.isArray(units) ? (units as ({ id?: unknown; tray?: unknown } | null)[]) : []).flatMap((unit) =>
    (Array.isArray(unit?.tray) ? (unit.tray as ({ id?: unknown } | null)[]) : []).flatMap((tray) => {
      const [u, t] = [Number(unit?.id), Number(tray?.id)];
      return isSlot(u * 4 + t + 1) && t >= 0 && t < 4 ? spool(u * 4 + t + 1, tray) : [];
    }),
  );
  const head = checkedHead(typeof now === 'string' && /^\d{1,3}$/.test(now) ? Number(now) : now);
  return { spools: [...spool('external', report.vt_tray), ...inAms], ...(head !== undefined ? { head } : {}) };
}

// --- The argument of printer.start ------------------------------------------------------------------------------------

/** "AMS spool 1, PLA, #00AE42": what the approval is bound to; the card says it in the owner's words. */
export const spoolArg = ({ slot, material, colour, unsure, head }: Spool): string =>
  [
    slot === 'external' ? 'External spool' : `AMS spool ${slot}`,
    material,
    ...(colour ? [colour] : []),
    ...(unsure ? ['head not known'] : head ? [`head ${placeText(head, 'en')}`] : []),
  ].join(', ');
const ARG =
  /^(?:External spool|AMS spool ([1-9]|1[0-6])), ([A-Z0-9_-]{1,20})(?:, (#[0-9A-F]{6}))?(?:, head (?:(not known)|(external spool)|AMS spool ([1-9]|1[0-6])))?$/;
export function parseSpool(value: unknown): Spool | undefined {
  const m = typeof value === 'string' && !value.includes('\n') ? ARG.exec(value) : null;
  if (!m) return undefined;
  return {
    slot: m[1] ? Number(m[1]) : 'external',
    material: m[2]!,
    ...(m[3] ? { colour: m[3] } : {}),
    ...(m[4] ? { unsure: true as const } : {}),
    ...(m[5] ? { head: 'external' as const } : m[6] ? { head: Number(m[6]) } : {}),
  };
}

// --- Words --------------------------------------------------------------------------------------------------------------

const placeText = (slot: Spool['slot'], language: Language) =>
  slot === 'external'
    ? language === 'it'
      ? 'bobina esterna'
      : 'external spool'
    : `${language === 'it' ? 'bobina AMS' : 'AMS spool'} ${slot}`;
function filamentText({ material, colour }: Spool, language: Language): string {
  const name = colour && colourOfHex(colour);
  if (!name) return material;
  return language === 'it' ? `${material} ${colourName(name, 'it')}` : `${name} ${material}`;
}
/** "AMS spool 1, green PLA" / "bobina AMS 1, PLA verde": only beside words that say it is the printer's list. */
export const listedText = (spool: Spool, language: Language): string =>
  `${placeText(spool.slot, language)}, ${filamentText(spool, language)}`;
/** The printer knows of a spool only what it was told: one listed as green printed gold (2026-12-28). */
export const spoolText = (spool: Spool, language: Language): string =>
  `${placeText(spool.slot, language)}, ${language === 'it' ? 'la stampante segna' : 'the printer lists'} ${filamentText(spool, language)}`;

/** The lines of a printer.start card that name its spool. */
export function spoolLines(arg: unknown, language: Language): string[] {
  const spool = parseSpool(arg);
  if (!spool) return [];
  const it = language === 'it';
  return [
    it
      ? `Bobina: ${spoolText(spool, 'it')} (controllata di nuovo subito prima dell'avvio)`
      : `Spool: ${spoolText(spool, 'en')} (checked again just before the start)`,
    ...(spool.unsure
      ? [
          it
            ? 'La stampante non dice quale filamento è nella testina: guardalo prima di approvare'
            : 'The printer cannot tell which filament is in the print head: look before you approve',
        ]
      : []),
    ...(spool.head ? [headWarning(spool, spool.head, language)] : []),
  ];
}

/** The other spool whose filament the printer says is in the head, where that matters; undefined when none. */
function otherInHead(spool: Spool, head: number | undefined): Spool['slot'] | undefined {
  const inHead = head === HEAD_EXTERNAL ? 'external' : head !== undefined && head < MAX_SLOT ? head + 1 : undefined;
  // The AMS changes between its own spools by itself.
  return inHead === spool.slot || (inHead !== 'external' && spool.slot !== 'external') ? undefined : inHead;
}
const headWarning = ({ slot }: Spool, head: Spool['slot'], language: Language): string =>
  language === 'it'
    ? `La stampante dice che nella testina c'è il filamento della ${placeText(head, 'it')}. Vai avanti se la testina ha già quello della ${placeText(slot, 'it')}; se no, prima scaricalo dallo schermo della stampante (Filamento, Scarica)`
    : `The printer says the ${placeText(head, 'en')}'s filament is in the print head. Go on if the head already has the filament of ${slot === 'external' ? 'the ' : ''}${placeText(slot, 'en')}; if not, unload it first on the printer's screen (Filament, Unload)`;

// --- Which spool a print takes ----------------------------------------------------------------------------------------

/** What the owner said of the spool: its place, or a colour. */
export interface WantedSpool {
  slot?: Spool['slot'];
  colour?: string;
}

/**
 * The spool for a plate of `material`: the one the owner named, the only one that holds it, or the one of the colour
 * asked for. Else a reply: a question (`ask`) when several are left, or why nothing can print. Neither when the printer
 * was not read or is an older base's: the print then goes on as before F-087-T21.
 */
export function chooseSpool(
  print: { material: string; colour?: string; lang?: Language; want?: WantedSpool },
  reading: PrinterReading | undefined,
): { spool?: Spool; reply?: string; ask?: true } {
  const { want = {}, lang: language = 'en' } = print;
  const it = language === 'it';
  const material = filamentType(print.material);
  if (!material || !reading || reading.state === 'NONE') return {};
  const { spools, head } = reading;
  if (!spools) {
    if (want.slot === undefined) return {};
    return {
      reply: it
        ? 'Non riesco a leggere le bobine della stampante, quindi non so che cosa c’è in quella che hai detto. Accendila o aggiorna la sua base, poi chiedi di nuovo.'
        : 'I cannot read the spools of the printer, so I do not know what the one you named holds. Turn it on or update its base, then ask again.',
    };
  }
  const list = (some: Spool[]) => some.map((s) => listedText(s, language)).join('; ');
  const holds = spools.length
    ? `${it ? 'La stampante segna' : 'The printer lists'}: ${list(spools)}.`
    : it
      ? 'La stampante non segnala nessun filamento.'
      : 'The printer reports no filament.';
  // Soft filament jams in the AMS.
  const usable = (s: Spool) => s.material === material && (material !== 'TPU' || s.slot === 'external');
  let matches = spools.filter(usable);
  if (want.slot !== undefined) {
    const named = spools.find((s) => s.slot === want.slot);
    const place = placeText(want.slot, language);
    if (!named)
      return {
        reply: it
          ? `Per la ${place} la stampante non segna niente. ${holds}`
          : `The printer lists nothing on ${place}. ${holds}`,
      };
    if (named.material !== material)
      return {
        reply: it
          ? `Per la ${place} la stampante segna ${filamentText(named, 'it')}, al piatto serve ${material}. ${holds}`
          : `On ${place} the printer lists ${filamentText(named, 'en')}, the plate needs ${material}. ${holds}`,
      };
    matches = [named].filter(usable);
  }
  if (!matches.length) {
    if (material === 'TPU' && spools.some((s) => s.material === 'TPU'))
      return {
        reply: it
          ? `Il TPU si stampa solo dalla bobina esterna: mettilo lì. ${holds}`
          : `TPU prints from the external spool only: put it there. ${holds}`,
      };
    return {
      reply: it ? `La stampante non segna ${material}. ${holds}` : `The printer lists no ${material}. ${holds}`,
    };
  }
  const colour = want.colour ?? knownColour(print.colour);
  const coloured = matches.filter((s) => colour && s.colour && colourOfHex(s.colour) === colour);
  if (matches.length > 1 && coloured.length === 1) matches = coloured;
  if (matches.length > 1)
    return {
      ask: true,
      reply: it
        ? `La stampante segna ${material} su più bobine: ${list(matches)}. Quale uso?`
        : `The printer lists ${material} on several spools: ${list(matches)}. Which one do I use?`,
    };
  const spool = matches[0]!;
  const other = otherInHead(spool, head);
  if (other) return { spool: { ...spool, head: other } };
  // The AMS loads its own filament; for the external spool only the head tells that it is really loaded.
  const unsure = head === undefined || (spool.slot === 'external' && head !== HEAD_EXTERNAL);
  return { spool: { ...spool, ...(unsure ? { unsure: true as const } : {}) } };
}

/** What this base's printer reports now, and what the owner said of its spools. */
export interface SpoolsNow {
  want?: WantedSpool;
  reading?: PrinterReading;
}

/** F-087-T21: the print with the spool it takes, or the reply when none or several can: then nothing is sliced. */
export function withSpool(
  prepared: PreparedPrint,
  reading: PrinterReading | undefined,
): { prepared: PreparedPrint } | { reply: PrintPartReply } {
  const { spool, reply, ask } = chooseSpool(prepared, reading);
  if (reply)
    return {
      reply: { handled: true, sliced: false, ...(ask ? { needsAnswer: true } : {}), request: prepared.request, reply },
    };
  if (!spool) return { prepared };
  const plan = prepared.plan.replace(
    /, (?:AMS|external spool|bobina esterna), (?=temperat)/,
    `, ${spoolText(spool, prepared.lang ?? 'en')}, `,
  );
  return { prepared: { ...prepared, spool, plan, externalSpool: spool.slot === 'external' } };
}

/** The filament line of a Bambu Connect hand-off: the spool, or the side the material usually comes from. */
export const mappingText = ({ spool, externalSpool }: PreparedPrint, filament: string): string =>
  spool ? spoolText(spool, 'en') : `${externalSpool ? 'External spool' : 'AMS'} (${filament})`;

/** Just before the start: why `wanted` cannot be used, from a fresh report; undefined when it is still the same. */
export function spoolChanged(wanted: Spool | undefined, material: string, report: Record<string, unknown>) {
  const { spools, head } = reportedSpools(report);
  const slot = wanted?.slot ?? 'external';
  const place = slot === 'external' ? 'the external spool' : `AMS spool ${slot}`;
  const now = spools.find((s) => s.slot === slot);
  if (!now) return `The printer lists nothing on ${place} now`;
  if (now.material !== material) return `On ${place} the printer lists ${now.material}, the plate needs ${material}`;
  if (wanted && now.colour !== wanted.colour)
    return `On ${place} the printer lists ${filamentText(now, 'en')} now, not the ${filamentText(wanted, 'en')} of the card`;
  const other = otherInHead(now, head);
  if (wanted && other && other !== wanted.head)
    return `The printer says the ${placeText(other, 'en')}'s filament is in the print head, which the card did not say. Ask again`;
  return undefined;
}

// --- The owner's words -------------------------------------------------------------------------------------------------

const JOIN = String.raw`(?:from|in|on|with|using|da|dal|dalla|dallo|su|sul|sulla|sullo|nel|nella|nello|con)\s+(?:(?:the|la|lo|il)\s+)?`;
const NAMED = String.raw`(?:(?:ams\s+)?(?:slot|spool|bobina)(?:\s+ams)?|ams)\s*(?:n\.?\s*)?(\d{1,2})|(bobina\s+esterna|external\s+spool|spool\s+esterno)`;
const TYPE = String.raw`tpu|pla|asa|abs|petg`;
const END = String.raw`(?=[\s.!?]*$|\s*,)`;
/** "from spool 2", "su n1" anywhere after the thing to print; "slot 2" or, after a filament or a comma, "n1" at the end. */
const PLACES = [
  new RegExp(String.raw`,?\s+${JOIN}(?:${NAMED})(?=[\s.!?]*$|\s*,|\s+(?:in|da|dalla|from|per|please)\s)`, 'iu'),
  new RegExp(String.raw`,?\s+${JOIN}n\s?(\d{1,2})()${END}`, 'iu'),
  new RegExp(String.raw`,?\s+(?:${NAMED})${END}`, 'iu'),
  new RegExp(String.raw`(?:,\s*|(?<=\s(?:${TYPE}))\s+)n\s?(\d{1,2})()${END}`, 'iu'),
];
/** "PLA pronto su n1", "pla ready on n1": the material and where it is. */
const READY = new RegExp(
  String.raw`[.,;]?\s+(${TYPE})\s+(?:(?:is|è)\s+)?(?:ready|loaded|pront[oa]|caricat[oa])(?=\s+(?:on|in|su|sul|sulla|nel|nella)\s)`,
  'iu',
);
const slotOf = (m: RegExpExecArray): Spool['slot'] | undefined =>
  m[2] ? 'external' : isSlot(Number(m[1])) ? Number(m[1]) : undefined;

function takePlace(text: string, wordsBefore: number): { text: string; slot?: Spool['slot'] } {
  for (const place of PLACES) {
    const m = place.exec(text);
    const slot = m ? slotOf(m) : undefined;
    // "stampa bobina 2 da misc" names a file: what is left must still say what to print.
    if (!m || slot === undefined || text.slice(0, m.index).trim().split(/\s+/u).filter(Boolean).length < wordsBefore)
      continue;
    return { text: `${text.slice(0, m.index)}${text.slice(m.index + m[0].length)}`.trim(), slot };
  }
  return { text };
}

/** The whole answer to "which spool?": "n2", "la 2", "bobina esterna", "la verde", "the green one". */
function spoolAnswer(answer: string): WantedSpool | undefined {
  const said = answer
    .toLowerCase()
    .replace(/[.!?,]/gu, ' ')
    .split(/\s+/u)
    .filter(
      (w) =>
        w &&
        !/^(?:l[aoe]|il|the|quell[ao]|one|us[ae]|from|in|on|da|dalla|su|sulla|ams|slot|spool|bobina|tpu|pla|asa|abs|petg)$/u.test(
          w,
        ),
    )
    .join(' ');
  const place = /^n?\s?(\d{1,2})$/u.exec(said);
  if (place && isSlot(Number(place[1]))) return { slot: Number(place[1]) };
  if (/^(?:estern[ao]|external)$/u.test(said)) return { slot: 'external' };
  const colour = knownColour(said);
  return colour ? { colour } : undefined;
}

/**
 * Takes what the owner said of the spool out of a print phrase and of the answer to a question about it, so what is left
 * names only what to print. A colour is taken only beside its filament ("in PLA verde", "in green PLA").
 */
export function spoolWords(
  phrase: string,
  /** As a model gave it: anything but a text is no answer. */
  answer?: unknown,
): { phrase: string; answer?: string; want: WantedSpool } {
  const want: WantedSpool = {};
  // Longer than a print phrase may be: refused by its reader, as before.
  if (phrase.length > 500) return { phrase, want };
  const inPhrase = takePlace(phrase.replace(READY, ' in $1'), 2);
  let left = inPhrase.slot === undefined ? phrase : inPhrase.text;
  if (inPhrase.slot !== undefined) want.slot = inPhrase.slot;
  left = left.replace(
    new RegExp(String.raw`(\s(?:in|di|of)\s+)(?:(\p{L}+)\s+)?(${TYPE})(?:\s+(\p{L}+))?(?=[\s.!?]*$|\s*,|\s)`, 'iu'),
    (all: string, join: string, before: string | undefined, type: string, after: string | undefined) => {
      const colour = knownColour(before) ?? knownColour(after);
      if (!colour) return all;
      want.colour = colour;
      const kept = [knownColour(before) ? undefined : before, type, knownColour(after) ? undefined : after];
      return `${join}${kept.filter(Boolean).join(' ')}`;
    },
  );
  if (typeof answer !== 'string') return { phrase: left, want };
  const whole = spoolAnswer(answer);
  if (whole) return { phrase: left, want: { ...want, ...whole } };
  const { text, slot } = takePlace(answer, 1);
  return { phrase: left, answer: text, want: { ...want, ...(slot !== undefined ? { slot } : {}) } };
}
