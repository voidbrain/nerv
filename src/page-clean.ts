/**
 * B-647-T06: takes out of an HTML page what makes a browser act by itself or on a press: a browser does not hold all of
 * it to the page's policy (src/file-page.ts). The page is read with parse5, by the rules browsers read it by, without
 * scripts. What stays has no element that loads, sends or runs and no address but one inside the page. A browser also looks
 * ahead in the text by simpler rules, and can take any text that is not escaped for a part of the page: so none goes out,
 * and the text is looked at once more at the end.
 *
 * The page may be anyone's, and made to be slow or deep: it is read in a process of its own, for a few seconds and with
 * little memory, and no more than two are read at the same time.
 */
import { parse, serialize, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import { answerApart, askApart } from './apart.ts';
import { escapeHtml } from './markdown.ts';

const OUT = new Set('link script base iframe frame frameset object embed applet portal fencedframe webview'.split(' '));
/** They only name an address, or hold a page. */
const NO_ATTRIBUTES = new Set(
  'ping srcdoc srcset imagesrcset attributionsrc action formaction manifest codebase archive classid profile longdesc'.split(
    ' ',
  ),
);
const ADDRESSES = new Set('href xlink:href src poster background data lowsrc dynsrc'.split(' '));
const SVG = 'http://www.w3.org/2000/svg';

const named = (e: Tree.Element, name: string) => e.attrs.find((a) => a.name.toLowerCase() === name)?.value;
/** A drawing can give an element its address later, without a script. */
const setsAddress = (e: Tree.Element) =>
  /^(?:animate|set)/i.test(e.tagName) && /href/i.test(named(e, 'attributename') ?? '');
const acts = (e: Tree.Element) =>
  OUT.has(e.tagName.toLowerCase()) ||
  (e.tagName.toLowerCase() === 'meta' && named(e, 'http-equiv') !== undefined) ||
  setsAddress(e);

/** An address stays when it is what it stands for (`data:`), or a part of the same drawing. No link leads anywhere. */
function stays(e: Tree.Element, { name, value }: { name: string; value: string }): boolean {
  const attribute = name.toLowerCase();
  if (NO_ATTRIBUTES.has(attribute)) return false;
  if (!ADDRESSES.has(attribute)) return true;
  if (['a', 'area'].includes(e.tagName.toLowerCase())) return false;
  return /^\s*data:/i.test(value) || (e.namespaceURI === SVG && value.startsWith('#'));
}

const HTML = 'http://www.w3.org/1999/xhtml';
/** Like `style`, their text would go out as it stands. They become an element whose text is escaped. */
const AS_IT_STANDS = new Set('xmp noembed noframes plaintext'.split(' '));
const NO_END = new Set(
  'area base basefont bgsound br col embed frame hr img input keygen link meta param source track wbr'.split(' '),
);
/** A reader takes away the first new line in them. */
const FIRST_LINE = new Set(['pre', 'listing', 'textarea']);
/** A mark in a name goes out as it stands. */
const ODD_NAME = /[\s"'<>/=\p{Cc}]/u;
const DOCTYPE = '!DOCTYPE html';

/** The name of an attribute as it is written. */
const written = ({ name, prefix }: { name: string; prefix?: string }) => (prefix ? `${prefix}:${name}` : name);

/** The text of a style without the start of an old comment, and with each `<` as CSS writes it in a string. */
const styleText = (text: string) => text.replace(/^\s*<!--/, '').replaceAll('<', '\\3c ');

function rename(e: Tree.Element): void {
  if (!AS_IT_STANDS.has(e.tagName.toLowerCase())) return;
  e.tagName = e.nodeName = e.namespaceURI === HTML ? 'pre' : 'g';
}

/** The page without what acts, and the tags that were let out. */
function clean(html: string): { text: string; tags: string[] } {
  const options = { scriptingEnabled: false };
  const page = parse(html, options);
  const waiting: Tree.ParentNode[] = [page];
  for (let node = waiting.pop(); node; node = waiting.pop()) {
    node.childNodes = node.childNodes.filter((child) => ('tagName' in child ? !acts(child) : !('data' in child)));
    const name = 'tagName' in node && node.namespaceURI === HTML ? node.tagName : '';
    const [first] = node.childNodes;
    if (FIRST_LINE.has(name) && first && 'value' in first && first.value.startsWith('\n'))
      first.value = `\n${first.value}`;
    for (const child of node.childNodes) {
      if (child.nodeName === '#documentType') (child as Tree.DocumentType).name = 'html';
      if (name === 'style' && 'value' in child) child.value = styleText(child.value);
      if (!('tagName' in child)) continue;
      rename(child);
      child.attrs = child.attrs.filter((a) => stays(child, a) && !ODD_NAME.test(a.name));
      waiting.push(child);
      if ('content' in child) waiting.push(child.content);
    }
  }
  return { text: serialize(page, options), tags: tagsOf(page) };
}

/** The tags of a page that is let out, in order: `p class id`, `/p`. */
function tagsOf(page: Tree.Document): string[] {
  const tags: string[] = [];
  const waiting: (Tree.ChildNode | string)[] = [...page.childNodes].reverse();
  for (let node = waiting.pop(); node !== undefined; node = waiting.pop()) {
    if (typeof node === 'string') tags.push(node);
    else if (node.nodeName === '#documentType') tags.push(DOCTYPE);
    else if ('tagName' in node) {
      tags.push([node.tagName, ...node.attrs.map(written)].join(' '));
      if (node.namespaceURI === HTML && NO_END.has(node.tagName)) continue;
      waiting.push(`/${node.tagName}`);
      const { childNodes } = 'content' in node ? node.content : node;
      for (let i = childNodes.length - 1; i >= 0; i--) waiting.push(childNodes[i]!);
    }
  }
  return tags;
}

/**
 * The last look: goes through the text by itself, and knows nothing of how a page is read. Each `<` in it begins the next
 * of `tags`, with its attributes in their order and nothing else, and none of them is left over.
 */
export function onlyTags(page: string, tags: string[]): boolean {
  let next = 0;
  for (let at = page.indexOf('<'); at >= 0; at = page.indexOf('<', at)) {
    const tag = tags[next++];
    if (tag === undefined || (tag === DOCTYPE && at > 0)) return false;
    const [name = '', ...attributes] = tag === DOCTYPE ? [tag] : tag.split(' ');
    if (/[<>]/.test(tag) || !page.startsWith(name, ++at)) return false;
    at += name.length;
    for (const attribute of attributes) {
      if (!page.startsWith(` ${attribute}="`, at)) return false;
      const from = at + attribute.length + 3;
      at = page.indexOf('"', from) + 1;
      if (!at || /[<>]/.test(page.slice(from, at))) return false;
    }
    if (page[at] !== '>') return false;
  }
  return next === tags.length;
}

/**
 * The page as it goes out, or nothing when it cannot go out as a page; then it is shown as its text. All of this holds:
 *
 * - Read again it says the same, so the page that a browser builds has nothing that was not seen here.
 * - No comment goes out. Text and attributes are escaped. Only the text of a style goes out as it stands, with no `<` in
 *   it: in a string and in a picture of the style that is written so that it still means the same.
 * - The last look (`onlyTags`) at the text itself: each `<` begins a tag that was let out, whatever the parser took it for.
 *   It is for a browser that looks ahead by simpler rules than a parser's, and for a form that nobody thought of.
 *
 * What a browser really does with such pages is counted in test/file-page-network.browser.mjs.
 */
export function cleaned(html: string): string | undefined {
  for (let before = html, round = 0; round < 6; round++) {
    const { text, tags } = clean(before);
    if (text === before) return onlyTags(text, tags) ? text : undefined;
    before = text;
  }
  return undefined;
}

const CHILD_FLAG = '--clean-page';
const CLEAN_MS = 5000;
/** In MB. The largest page that is shown needs less; one made to need more shows as its text. */
const CLEAN_MEMORY = 256;

/** Runs no more than `most` at the same time; the others wait their turn. */
export function inTurn(most: number): <T>(work: () => Promise<T>) => Promise<T> {
  const waiting: (() => void)[] = [];
  let busy = 0;
  return async (work) => {
    if (busy < most) busy++;
    else await new Promise<void>((next) => waiting.push(next));
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else busy--;
    }
  };
}
const turn = inTurn(2);

interface CleanOptions {
  ms?: number;
  /** For the process, besides its memory. */
  execArgv?: string[];
}
/** The page without what acts, or its text when it cannot be cleaned: too slow, too deep, or not let out (`cleaned`). */
export async function cleanPage(
  html: string,
  { ms = CLEAN_MS, execArgv: more = [] }: CleanOptions = {},
): Promise<{ page: string; asText: boolean }> {
  const { page } = await turn(async () => {
    const execArgv = [`--max-old-space-size=${CLEAN_MEMORY}`, ...more];
    const { answer, gone } = askApart<{ page?: string }>(
      import.meta.url,
      CHILD_FLAG,
      { html },
      { ms, threads: 4, execArgv },
    );
    const said = await answer.catch(() => ({ page: undefined }));
    // Its turn is over when its process is.
    await gone;
    return said;
  });
  return page === undefined
    ? { page: `<!doctype html><pre>${escapeHtml(html)}</pre>`, asText: true }
    : { page, asText: false };
}

answerApart<{ html: string }>(CHILD_FLAG, async ({ html }) => {
  try {
    return { page: cleaned(html) };
  } catch {
    return {};
  }
});
