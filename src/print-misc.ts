import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { checkModel, droppedFor, lastDropped, miscMaterial } from './model-file.ts';
import { printLibraryRoot } from './print-library.ts';
import { readSlicerProfiles, type SlicerProfile } from './slicer.ts';
import { spoolWords, type WantedSpool } from './printer-spools.ts';
import { readSlicedFile, type SlicedFile } from './sliced-file.ts';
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
  /** F-121-T12: "print this", "stampa questo": the last file dropped on the page. */
  last?: true;
}

const MISC =
  /^(?:per\s+favore\s+|please\s+)?(?:stampa(?:mi|re)?|print)\s+(.+?)\s+(?:da|dalla\s+cartella|from)\s+(?:the\s+)?misc(?:\s+folder)?((?:[\s,;.!?].*)?)$/iu;
const countOf = (text: string) => (/^\d+$/.test(text) ? Number(text) : NUMBER_WORDS[text.toLowerCase()]);
const LEADING = /^(\d{1,3}|\p{L}+)\s+(?:(?:pezzi|copie|pieces|copies)\s+(?:di|of)\s+)?(.+)$/iu;
const TRAILING =
  /^(.+?)[,;]?\s+(?:(?:e|and|anche|also|in)\s+)*(?:x\s*(\d{1,3})|(\d{1,3})\s*x|(\d{1,3}|[a-z]+)\s+(?:pezzi|copie|pieces|copies))$/iu;
/** "di" and "of" also stand in a file's own name ("supporto di bobina"): after them only a filament is a material. */
const FILAMENT = /^(?:tpu|pla|asa|abs|petg)\b/iu;
const KNOWN = /^(?:tpu|pla|asa|abs|petg)$/iu;
const MATERIAL = /^(.+?)[,;]?\s+(in|di|of)\s+([a-z][\w-]*)$/iu;
const ARTICLE = /^(?:(?:il|lo|la|i|gli|le|the)\s+|l['’]\s*)/iu;
const POLITE = /[\s,]+(?:per\s+favore|please)$/iu;

const QUOTED = /["“]([^"“”]+)["”]/gu;
const PRINT = /^(?:per\s+favore\s+|please\s+)?(?:stampa(?:mi|re)?|print)\s+(.+)$/iu;
const THIS =
  /^(?:(?:of|di)\s+)?(?:this|quest[oa]|(?:(?:this|last|dropped|quest[oa]|ultimo)\s+(?:one|file|model|modello)))$/iu;
/** ", PLA" and ", material PLA" after "print this". */
const LISTED = /[,;]\s*(?:material[ei]?:?\s+)?(?=(?:tpu|pla|asa|abs|petg)\b)/iu;

/** Parse a misc print request; undefined when the phrase does not name misc ("da misc", "from misc") nor "this". */
export function parseMiscPhrase(phrase: string): MiscPhrase | undefined {
  // A name in quotes is taken whole, whatever words it holds ("hook in pla.stl").
  const quoted: string[] = [];
  const plain = phrase.trim().replace(QUOTED, (_all, text: string) => `quoted${quoted.push(text) - 1}`);
  const whole = (text: string) => text.replace(/^quoted(\d+)$/iu, (all, n: string) => quoted[Number(n)] ?? all);
  const found = MISC.exec(plain);
  if (!found) {
    const words = PRINT.exec(plain)?.[1];
    const request = words && miscOptions(words.replace(LISTED, ' in '), whole);
    return request && THIS.test(request.name) ? { ...request, name: '', last: true } : undefined;
  }
  // Options may stand before or after "misc": "2 copie di clip da misc", "clip da misc, 2 copie in PLA".
  const request = miscOptions(`${found[1]!.trim()}${found[2]!}`, whole);
  return THIS.test(request.name) ? { ...request, name: '', last: true } : request;
}

/** The count and the material of a request, and what is left: the words that name the file. */
function miscOptions(words: string, whole: (text: string) => string): MiscPhrase {
  let rest = words.replace(/[\s.!?]+$/u, '').replace(POLITE, '');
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
  return {
    name: whole(rest.replace(ARTICLE, '').trim()),
    ...(count ? { count } : {}),
    ...(material ? { material: whole(material) } : {}),
  };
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
  const last = misc.last && lastDropped(home);
  if (misc.last && !last)
    return say(
      it
        ? 'Non hai ancora trascinato un file nella finestra Stampa, o non c’è più: trascinalo lì, oppure di’ "stampa <nome> da misc".'
        : 'No file has been dropped in the Print window yet, or it is gone: drop it there, or say "print <name> from misc".',
      { needsAnswer: true },
    );
  const picked: MiscFile = last ? { status: 'ok', file: `misc/${last.file}` } : pickMiscFile(home, misc.name, language);
  if (picked.status === 'ask') return say(picked.question, { needsAnswer: true });
  const name = picked.file.slice('misc/'.length);
  const read = deps.read(home, picked.file);
  // F-121-T11: a sliced file is not a model: slicing it again would drop what it was sliced for; it prints as it is.
  if (/\.gcode\.3mf$/iu.test(picked.file)) return slicedPrint(picked.file, read, misc, copies, it, language);
  // F-121-T14: the owner's word first, then the file's own.
  const own = misc.material || read.status !== 'ok' ? undefined : miscMaterial(home, name, read.content);
  const profile = pickMiscProfile(readSlicerProfiles(home), misc.material ?? own, language, !!own);
  if (profile.status === 'ask') {
    const why = own ? (it ? `Il filamento del file è ${own}. ` : `The file's filament is ${own}. `) : '';
    return say(`${picked.file}: ${why}${profile.question.replace('…', () => named(name))}`, {
      needsAnswer: true,
    });
  }
  const spool = profile.material === 'TPU';
  const material = `${profile.material}${own ? (it ? ', quello del file' : ", the file's own") : ''}`;
  const plan = it
    ? `${picked.file} da misc: ${copies} ${copies === 1 ? 'copia' : 'copie'}, ` +
      `profilo ${profile.profile.name} (${material}, ${spool ? 'bobina esterna' : 'AMS'}, temperature dal profilo)`
    : `${picked.file} from misc: ${copies} ${copies === 1 ? 'copy' : 'copies'}, ` +
      `profile ${profile.profile.name} (${material}, ${spool ? 'external spool' : 'AMS'}, temperatures from the profile)`;
  if (read.status !== 'ok')
    return say(`${plan}. ${it ? 'Non affettato' : 'Not sliced'}: ${read.reason}`, { sliced: false });
  const dropped = droppedFor(home, name, read.content);
  const { check, settings } = checkModel(read.content, name, dropped, language);
  if (!check.ok) return say(`${plan}. ${check.text}`, { sliced: false });
  const rotation = check.best?.orientation;
  const orientation =
    rotation?.rotateX !== undefined
      ? { rotateX: rotation.rotateX }
      : rotation?.rotateY !== undefined
        ? { rotateY: rotation.rotateY }
        : undefined;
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
        ...(settings && Object.keys(settings).length ? { settings } : {}),
      },
      material: profile.material,
      externalSpool: spool,
      check: check.text,
      label: { parts: `${name} x${copies}`, drone: 'misc' },
      named: [{ name, said: misc.name || name }],
      ...(dropped ? { dropped } : {}),
    },
    content: read.content,
  };
}

/** F-121-T11: the request for a sliced file of misc: its own plate, material, time and grams; no profile, no slicer. */
function slicedPrint(
  file: string,
  read: LibraryRead,
  misc: MiscPhrase,
  copies: number,
  it: boolean,
  lang: 'it' | 'en',
): { reply: PrintPartReply } | { prepared: PreparedPrint; content: Buffer } {
  const say = (reply: string) => ({ reply: { handled: true, sliced: false, reply } });
  if (read.status !== 'ok') return say(`${file}: ${it ? 'Non affettato' : 'Not sliced'}: ${read.reason}`);
  if (copies > 1)
    return say(
      it
        ? `${file} è già affettato: si stampa una volta com'è; per più copie serve il modello da affettare.`
        : `${file} is already sliced: it prints once as it is; for more copies put the model there to slice.`,
    );
  let sliced: SlicedFile;
  try {
    sliced = readSlicedFile(read.content);
  } catch (error) {
    const why = (error as Error).message;
    return say(
      it
        ? `${file}: ${/not sliced for the A1/.test(why) ? "il file non è affettato per l'A1" : why}: non è stato inviato nulla.`
        : `${file}: ${why}`,
    );
  }
  if (misc.material && misc.material.toUpperCase() !== sliced.material)
    return say(
      it
        ? `${file} è già affettato per ${sliced.material}, non per ${misc.material.toUpperCase()}: togli il materiale dalla richiesta, o metti il modello da affettare.`
        : `${file} is already sliced for ${sliced.material}, not ${misc.material.toUpperCase()}: leave the material out, or put the model there to slice.`,
    );
  const name = file.slice('misc/'.length);
  const spool = sliced.material === 'TPU';
  return {
    prepared: {
      plan: it
        ? `${file} da misc: già affettato, si stampa com'è (${sliced.material}, ${spool ? 'bobina esterna' : 'AMS'}, dal file)`
        : `${file} from misc: already sliced, prints as it is (${sliced.material}, ${spool ? 'external spool' : 'AMS'}, from the file)`,
      lang,
      request: {
        version: 1,
        part: { file, sha256: read.sha256, bytes: read.content.length },
        profileName: 'sliced file',
        prints: 1,
      },
      material: sliced.material,
      externalSpool: spool,
      label: { parts: `${name} x1`, drone: 'misc' },
      named: [{ name, said: misc.name || name }],
      slicedFile: sliced,
    },
    content: read.content,
  };
}

function fileMaterial(home: string, file: string): string | undefined {
  try {
    return miscMaterial(home, file, readFileSync(join(printLibraryRoot(home), 'misc', file)));
  } catch {
    return undefined;
  }
}

export type MiscFile = { status: 'ok'; file: string } | { status: 'ask'; question: string };

/** The model files of `prints/misc` (not its folders), by name. */
function miscFiles(home: string): string[] {
  const folder = join(printLibraryRoot(home), 'misc');
  try {
    return readdirSync(folder)
      .filter((file) => EXTENSIONS.some((ext) => file.toLowerCase().endsWith(ext)))
      .filter((file) => statSync(join(folder, file)).isFile())
      .sort();
  } catch {
    return [];
  }
}

/** The one that is called `name`, else each that has all its words (or their beginnings). */
function matching(files: string[], name: string): string[] {
  const wanted = key(name);
  const exact = files.filter((file) => key(file) === wanted || stem(file) === wanted);
  if (exact.length) return exact;
  const wantedWords = words(wanted);
  return files.filter((file) => {
    const have = words(stem(file));
    return wantedWords.length > 0 && wantedWords.every((word) => have.some((h) => h.startsWith(word)));
  });
}

/** The closest match in the misc folder, or a question when several match or none does. */
export function pickMiscFile(home: string, name: string, lang: 'it' | 'en' = 'en'): MiscFile {
  const it = lang === 'it';
  const folder = join(printLibraryRoot(home), 'misc');
  const files = miscFiles(home);
  if (!files.length)
    return {
      status: 'ask',
      question: it
        ? `La cartella misc è vuota o manca (${folder}). Metti prima lì il file.`
        : `The misc folder is empty or missing (${folder}). Put the file there first.`,
    };
  const matches = matching(files, name);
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
  /** The file's own word: only the name of a filament NERV knows chooses. */
  fromFile = false,
): MiscProfile {
  const it = lang === 'it';
  const names = allowlist.map((profile) => profile.name).join(', ') || '(none)';
  const usable = fromFile && !KNOWN.test(material!) ? [] : allowlist;
  const exact = usable.filter((profile) => material && key(profile.name) === key(material));
  const candidates = exact.length
    ? exact
    : material
      ? usable.filter((profile) =>
          key(profile.name)
            .split(/[^a-z0-9]+/u)
            .includes(key(material)),
        )
      : allowlist;
  if (candidates.length === 1) {
    const profile = candidates[0]!;
    const own = words(profile.name).find((word) => KNOWN.test(word));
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

// --- The owner's answers ------------------------------------------------------------------------------------------------

const TYPE = /(?<![\p{L}\p{N}])(?:tpu|pla|asa|abs|petg)(?![\p{L}\p{N}])/iu;
/** Words around an answer ("the a one", "quella b", "spool holder a, please"): they name nothing. */
const AROUND =
  /^(?:il|lo|la|l|i|gli|le|the|quell[aoe]|quelli|one|this|that|use|us[ai]|file|profil[eo]?|please|per|favore|in|of|di|from|da|misc)$/u;
const telling = (text: string) => words(key(text).replace(/[“”"]/gu, ' ')).filter((word) => !AROUND.test(word));
/** `text` without the first of each word, so what named the file does not name a spool too. */
const without = (text: string, used: string[]) =>
  used
    .reduce((left, word) => {
      const at = left.toLowerCase().indexOf(word);
      return at < 0 ? left : `${left.slice(0, at)} ${left.slice(at + word.length)}`;
    }, text)
    .replace(/(?<=^|\s)[^\p{L}\p{N}\s,]+(?=\s|$)/gu, ' ')
    .trim();
/** A name as a print phrase can carry it. */
const named = (name: string) => (/^[\p{L}\p{N}._-]+$/u.test(name) ? name : `"${name}"`);

/**
 * What fleet.print was asked: the words that say what to print, the answer, and the spool. The answer to a question
 * about a misc file ("which one?", "which material?", "which spool?", or several of them at once) goes into the request:
 * first the file while the request names none, then the material, then the spool.
 */
export function printWords(
  home: string | undefined,
  phrase: string,
  answer?: unknown,
): { phrase: string; answer?: string; want: WantedSpool } {
  const asked = spoolWords(phrase);
  const misc = phrase.length <= 500 ? parseMiscPhrase(asked.phrase) : undefined;
  if (!home || !misc || typeof answer !== 'string' || !answer.trim()) return spoolWords(phrase, answer);
  let left = answer.slice(0, 500);
  let { name, material } = misc;
  const files = miscFiles(home);
  const last = misc.last && lastDropped(home)?.file;
  if (misc.last && !last) return spoolWords(phrase, answer);
  const several = last ? [last] : matching(files, name);
  if (several.length !== 1) {
    // The whole answer first ("la 2" is the file here), then without the spool, the material and its colour.
    const placed = spoolWords(`print ${left}`).phrase.replace(/^print\s+/u, '');
    for (const text of [left, placed, placed.split(TYPE)[0]!, placed.split(/[,;]|\s(?:in|di|of)\s/iu)[0]!]) {
      const used = telling(text);
      const found = matching(several.length ? several : files, /\.\w+$/u.test(text.trim()) ? text : used.join(' '));
      if (found.length !== 1) continue;
      name = found[0]!;
      left = without(left, used);
      break;
    }
  } else name = several[0]!;
  const profiles = readSlicerProfiles(home);
  // F-121-T14: a file that says its material was not asked about one.
  const own = material || !files.includes(name) ? undefined : fileMaterial(home, name);
  if (pickMiscProfile(profiles, material ?? own, 'en', !!own).status === 'ask') {
    const used = telling(left);
    const exact = profiles.filter((p) => used.length && used.every((word) => words(key(p.name)).includes(word)));
    if (exact.length === 1) {
      material = exact[0]!.name;
      left = without(left, used);
    }
  }
  const type = TYPE.exec(left)?.[0];
  if (type) material = type;
  const count = misc.count ?? parseMiscPhrase(`print x from misc ${left}`)?.count;
  const it = phraseLanguage(phrase) === 'it';
  const { want } = spoolWords(phrase, left);
  return {
    phrase:
      `${it ? 'stampa' : 'print'} ${named(name)} ${it ? 'da' : 'from'} misc` +
      (count ? `, ${count} ${it ? 'copie' : 'copies'}` : '') +
      (material ? ` in ${named(material)}` : ''),
    want,
  };
}
