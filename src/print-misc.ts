import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { printLibraryRoot } from './print-library.ts';
import { readSlicerProfiles, type SlicerProfile } from './slicer.ts';
import { checkPrintability } from './printability.ts';
import {
  NUMBER_WORDS,
  phraseLanguage,
  type LibraryRead,
  type PreparedPrint,
  type PrintPartReply,
} from './print-job.ts';

/**
 * F-121-T10: "stampa <name> da misc" / "print <name> from misc": loose files in `<NERV home>/prints/misc` print by
 * name without being a drone's part. This file parses the phrase, picks the file and the profile and prepares the
 * request; print-job.ts slices it and proposes the hand-off like any part.
 */

export interface MiscPhrase {
  /** The words that name the file. */
  name: string;
  count?: number;
  /** The material the owner named ("in PLA"); absent: the only profile of the base, or a question. */
  material?: string;
}

const MISC =
  /^(?:per\s+favore\s+|please\s+)?(?:stampa(?:mi|re)?|print)\s+(.+?)\s+(?:da|dalla\s+cartella|from)\s+(?:the\s+)?misc(?:\s+folder)?((?:[\s,;.!?].*)?)$/iu;
const countOf = (text: string) => (/^\d+$/.test(text) ? Number(text) : NUMBER_WORDS[text.toLowerCase()]);
const LEADING = /^(\d{1,3}|\p{L}+)\s+(?:(?:pezzi|copie|pieces|copies)\s+(?:di|of)\s+)?(.+)$/iu;
const TRAILING =
  /^(.+?)[,;]?\s+(?:(?:e|and|anche|also|in)\s+)*(?:x\s*(\d{1,3})|(\d{1,3})\s*x|(\d{1,3}|[a-z]+)\s+(?:pezzi|copie|pieces|copies))$/iu;
/** "di" and "of" also stand in a file's own name ("supporto di bobina"): after them only a filament is a material. */
const FILAMENT = /^(?:tpu|pla|asa|abs|petg)\b/iu;
const MATERIAL = /^(.+?)[,;]?\s+(in|di|of)\s+([a-z][\w-]*)$/iu;
const ARTICLE = /^(?:(?:il|lo|la|i|gli|le|the)\s+|l['’]\s*)/iu;
const POLITE = /[\s,]+(?:per\s+favore|please)$/iu;

/** Parse a misc print request; undefined when the phrase does not end in "da misc" / "from misc". */
export function parseMiscPhrase(phrase: string): MiscPhrase | undefined {
  const found = MISC.exec(phrase.trim());
  if (!found) return undefined;
  // Options may stand before or after "misc": "2 copie di clip da misc", "clip da misc, 2 copie in PLA".
  let rest = `${found[1]!.trim()}${found[2]!.replace(/[\s.!?]+$/u, '')}`.replace(POLITE, '');
  let count: number | undefined;
  let material: string | undefined;
  const takeMaterial = () => {
    const named = MATERIAL.exec(rest);
    if (!named || material || (named[2]!.toLowerCase() !== 'in' && !FILAMENT.test(named[3]!))) return;
    rest = named[1]!;
    material = named[3]!.toUpperCase();
  };
  takeMaterial();
  const leading = LEADING.exec(rest);
  const leadingCount = leading ? countOf(leading[1]!) : undefined;
  if (leading && leadingCount !== undefined) {
    count = leadingCount;
    rest = leading[2]!;
  }
  const trailing = TRAILING.exec(rest);
  const trailingCount = trailing ? countOf(trailing[2] ?? trailing[3] ?? trailing[4]!) : undefined;
  if (trailing && trailingCount) {
    count = trailingCount;
    rest = trailing[1]!;
  }
  takeMaterial();
  return { name: rest.replace(ARTICLE, '').trim(), ...(count ? { count } : {}), ...(material ? { material } : {}) };
}

const EXTENSIONS = ['.stl', '.3mf', '.obj', '.step'];
const key = (text: string) => text.normalize('NFC').toLocaleLowerCase().trim();
const stem = (file: string) =>
  key(file)
    .replace(/\.gcode\.3mf$/u, '')
    .replace(/\.[^.]+$/u, '');
const words = (text: string) => text.split(/[^\p{L}\p{N}.]+/u).filter(Boolean);

/**
 * A print phrase that is no printed-part phrase: a misc phrase resolves its file and reads it once (a reply already
 * when it asks or the file is missing, else the prepared request: the same printability check and profile allowlist
 * as a part); anything else is not a print request.
 */
export function prepareLoosePrint(
  home: string | undefined,
  phrase: string,
  deps: { read: (home: string, file: string) => LibraryRead; maxCopies: number },
): { reply: PrintPartReply } | { prepared: PreparedPrint; content: Buffer } {
  const misc = parseMiscPhrase(phrase);
  if (!misc) {
    return {
      reply: {
        handled: false,
        reply:
          phraseLanguage(phrase) === 'it'
            ? 'Non è una richiesta di stampa di un pezzo stampato. Scrivi "stampa i piedini di <drone>" oppure "print the <part> for <model>".'
            : 'Not a print request for a printed part. Say "stampa i piedini di <drone>" or "print the <part> for <model>".',
      },
    };
  }
  const say = (reply: string, extra: Partial<PrintPartReply> = {}) => ({ reply: { handled: true, reply, ...extra } });
  const language = phraseLanguage(phrase);
  const it = language === 'it';
  if (!home)
    return say(
      it ? 'Qui non si può stampare: manca la cartella di NERV.' : 'Printing is not available here: no NERV home.',
      { sliced: false },
    );
  const copies = misc.count ?? 1;
  if (copies > deps.maxCopies)
    return say(
      it
        ? `Su un piatto stanno al massimo ${deps.maxCopies} copie; chiedi di nuovo con meno.`
        : `At most ${deps.maxCopies} copies fit on a plate; ask again with fewer.`,
    );
  const picked = pickMiscFile(home, misc.name, language);
  if (picked.status === 'ask') return say(picked.question, { needsAnswer: true });
  // A sliced file is not a model: slicing it again would drop what it was sliced for (F-121-T11 prints it as it is).
  if (/\.gcode\.3mf$/iu.test(picked.file))
    return say(
      it
        ? `${picked.file} è già affettato: da qui NERV non lo stampa ancora; mettici il modello (.stl o .3mf), oppure aprilo tu in Bambu Connect.`
        : `${picked.file} is already sliced: NERV does not print it from here yet; put the model there (.stl or .3mf), or open it in Bambu Connect yourself.`,
      { sliced: false },
    );
  const profile = pickMiscProfile(readSlicerProfiles(home), misc.material, language);
  if (profile.status === 'ask') return say(`${picked.file}: ${profile.question}`, { needsAnswer: true });
  const spool = profile.material === 'TPU';
  const plan = it
    ? `${picked.file} da misc: ${copies} ${copies === 1 ? 'copia' : 'copie'}, ` +
      `profilo ${profile.profile.name} (${profile.material}, ${spool ? 'bobina esterna' : 'AMS'}, temperature dal profilo)`
    : `${picked.file} from misc: ${copies} ${copies === 1 ? 'copy' : 'copies'}, ` +
      `profile ${profile.profile.name} (${profile.material}, ${spool ? 'external spool' : 'AMS'}, temperatures from the profile)`;
  const read = deps.read(home, picked.file);
  if (read.status !== 'ok')
    return say(`${plan}. ${it ? 'Non affettato' : 'Not sliced'}: ${read.reason}`, { sliced: false });
  const check = checkPrintability(read.content, picked.file.slice(picked.file.lastIndexOf('.')), language);
  if (!check.ok) return say(`${plan}. ${check.text}`, { sliced: false });
  const rotation = check.best?.orientation;
  const orientation =
    rotation?.rotateX !== undefined
      ? { rotateX: rotation.rotateX }
      : rotation?.rotateY !== undefined
        ? { rotateY: rotation.rotateY }
        : undefined;
  const name = picked.file.slice('misc/'.length);
  return {
    prepared: {
      plan,
      lang: language,
      request: {
        version: 1,
        part: { file: picked.file, sha256: read.sha256, bytes: read.content.length },
        profileName: profile.profile.name,
        prints: 1,
        ...(copies > 1 ? { copies } : {}),
        ...(orientation ? { orientation } : {}),
      },
      material: profile.material,
      externalSpool: spool,
      check: check.text,
      label: { parts: `${name} x${copies}`, drone: 'misc' },
      named: [{ name, said: misc.name }],
    },
    content: read.content,
  };
}

export type MiscFile = { status: 'ok'; file: string } | { status: 'ask'; question: string };

/** The files of `prints/misc` (not its folders), by name; the closest match, a question when several match or none does. */
export function pickMiscFile(home: string, name: string, lang: 'it' | 'en' = 'en'): MiscFile {
  const it = lang === 'it';
  const folder = join(printLibraryRoot(home), 'misc');
  let files: string[];
  try {
    files = readdirSync(folder)
      .filter((file) => EXTENSIONS.some((ext) => file.toLowerCase().endsWith(ext)))
      .filter((file) => statSync(join(folder, file)).isFile())
      .sort();
  } catch {
    files = [];
  }
  if (!files.length)
    return {
      status: 'ask',
      question: it
        ? `La cartella misc è vuota o manca (${folder}). Metti prima lì il file.`
        : `The misc folder is empty or missing (${folder}). Put the file there first.`,
    };
  const wanted = key(name);
  const exact = files.filter((file) => key(file) === wanted || stem(file) === wanted);
  const wantedWords = words(wanted);
  const matches = exact.length
    ? exact
    : files.filter((file) => {
        const have = words(stem(file));
        return wantedWords.length > 0 && wantedWords.every((word) => have.some((h) => h.startsWith(word)));
      });
  if (matches.length === 1) return { status: 'ok', file: `misc/${matches[0]!}` };
  const listed = (matches.length ? matches : files).join(', ');
  return {
    status: 'ask',
    question: matches.length
      ? it
        ? `"${name}" corrisponde a più file in misc: ${listed}. Quale?`
        : `"${name}" matches several files in misc: ${listed}. Which one?`
      : it
        ? `Nessun file in misc corrisponde a "${name}". File in misc: ${listed}. Quale?`
        : `No file in misc matches "${name}". Files in misc: ${listed}. Which one?`,
  };
}

export type MiscProfile =
  { status: 'ok'; profile: SlicerProfile; material: string } | { status: 'ask'; question: string };

/** The profile for the material the owner named, or the base's only profile; the material is its own name's word. */
export function pickMiscProfile(
  allowlist: readonly SlicerProfile[],
  material?: string,
  lang: 'it' | 'en' = 'en',
): MiscProfile {
  const it = lang === 'it';
  const names = allowlist.map((profile) => profile.name).join(', ') || '(none)';
  const candidates = material
    ? allowlist.filter((profile) =>
        key(profile.name)
          .split(/[^a-z0-9]+/u)
          .includes(key(material)),
      )
    : allowlist;
  if (candidates.length === 1) {
    const profile = candidates[0]!;
    const own = words(profile.name).find((word) => /^(?:tpu|pla|asa|abs|petg)$/iu.test(word));
    return { status: 'ok', profile, material: own?.toUpperCase() ?? material ?? profile.name };
  }
  return {
    status: 'ask',
    question: material
      ? candidates.length
        ? it
          ? `"${material}" corrisponde a più profili: ${candidates.map((p) => p.name).join(', ')}. Quale?`
          : `"${material}" matches several slicer profiles: ${candidates.map((p) => p.name).join(', ')}. Which one?`
        : it
          ? `Nessun profilo per ${material}. Profili ammessi: ${names}. Quale materiale?`
          : `No slicer profile for ${material}. Allowed profiles: ${names}. Which material?`
      : it
        ? `Quale materiale? Profili ammessi: ${names}. Scrivi "stampa … da misc in <materiale>".`
        : `Which material? Allowed profiles: ${names}. Say "print … from misc in <material>".`,
  };
}
