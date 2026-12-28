import { aboutModel, type KeptSettings, type ModelAbout } from './model-view.ts';
import { spoolText, type Spool } from './spool-words.ts';

/** B-455-T02: the words of a sliced print's reply, in the language of the request. */

/** What the owner's approval card does next: start on the printer (`lan`), or open Bambu Connect. */
export function approvalCard(
  it: boolean,
  lan: boolean,
  slicedOn: string | undefined,
  filament: string,
  spool?: Spool,
): string {
  if (it) {
    if (lan)
      return `L'avvio sulla stampante aspetta la tua scheda di approvazione (${slicedOn ? `kaji.run su ${slicedOn} con lo strumento printer.start` : 'printer.start'} e gli argomenti lanPrint): una stampa per approvazione; libera il piatto prima${spool ? `; stampa dalla ${spoolText(spool, 'it')}` : ` e carica ${filament} sulla bobina esterna`}.`;
    return slicedOn
      ? `Aprirlo in Bambu Connect su ${slicedOn} aspetta la tua scheda di approvazione (kaji.run su ${slicedOn} con lo strumento bambu.handoff e gli argomenti handoff); NERV non avvia la stampa.`
      : 'Aprirlo in Bambu Connect aspetta la tua scheda di approvazione (bambu.handoff con gli argomenti handoff); NERV non avvia la stampa.';
  }
  if (lan)
    return `Starting it on the printer waits for your approval card (${slicedOn ? `kaji.run on ${slicedOn} with tool printer.start` : 'printer.start'} and the lanPrint arguments): one print per approval; clear the plate${spool ? ` first; it prints from ${spoolText(spool, 'en')}` : ` and load ${filament} on the external spool first`}.`;
  return slicedOn
    ? `Opening it in Bambu Connect on ${slicedOn} waits for your approval card (kaji.run on ${slicedOn} with tool bambu.handoff and the handoff arguments); NERV does not start the print.`
    : 'Opening it in Bambu Connect waits for your approval card (bambu.handoff with the handoff arguments); NERV does not start the print.';
}

/** The first sentence of a sliced print's reply: the plan, the estimate, the plate. */
export function slicedLine(
  it: boolean,
  p: { slicedOn?: string; plan: string; perPrint: string; wholePlate: boolean; total: string; plate?: string },
): string {
  const { slicedOn, plan, perPrint, wholePlate, total, plate } = p;
  return it
    ? `Affettato${slicedOn ? ` su ${slicedOn}` : ''} ${plan}: ${perPrint.replace(' and ', ' e ') || 'nessuna stima'} ${wholePlate ? 'per il piatto' : 'per stampa'}${total}${plate ? `, affettato per ${plate}` : ', piatto non noto, controllalo prima di approvare'}.`
    : `Sliced${slicedOn ? ` on ${slicedOn}` : ''} ${plan}: ${perPrint || 'no estimate'} ${wholePlate ? 'for the plate' : 'per print'}${total}${plate ? `, sliced for ${plate}` : ', plate not known, check it before you approve'}.`;
}

/** "1h 24m 10s" from seconds. */
export function duration(total: number): string {
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [d && `${d}d`, h && `${h}h`, m && `${m}m`, s && `${s}s`].filter(Boolean).join(' ') || '0s';
}

/** "1h 24m 10s" → seconds; undefined when the slicer's time text has another shape. */
export function seconds(text: string): number | undefined {
  const parts = [...text.matchAll(/(\d+)\s*([dhms])/gi)];
  if (!parts.length || text.replace(/(\d+)\s*([dhms])/gi, '').trim()) return undefined;
  const unit: Record<string, number> = { d: 86400, h: 3600, m: 60, s: 1 };
  return parts.reduce((sum, [, value, u]) => sum + Number(value) * unit[u!.toLowerCase()]!, 0);
}

/** F-121-T12: what a dropped file was, and the settings of its designer the slicer really used. */
export function droppedLine(
  { dropped, request, lang }: { dropped?: ModelAbout; request: { settings?: KeptSettings }; lang?: 'it' | 'en' },
  used?: KeptSettings,
  slicedOn?: string,
): string {
  if (!dropped) return '';
  const lost = request.settings && !used;
  const older =
    lang === 'it'
      ? ` Le impostazioni del suo autore non sono tenute: ${slicedOn} è più vecchio, aggiornalo.`
      : ` None of its designer's settings are kept: ${slicedOn} is older, update it.`;
  return ` ${aboutModel(dropped, lang ?? 'en', used ?? {})}${lost ? older : ''}`;
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export const profileSlug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'profile';
