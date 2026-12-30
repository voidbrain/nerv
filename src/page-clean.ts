/**
 * B-647-T06: takes out of an HTML page what makes a browser act by itself or on a press: a browser does not hold all of
 * it to the page's policy (src/file-page.ts). The page is read with parse5, by the rules browsers read it by, without
 * scripts. What stays has no element that loads, sends or runs, no address but one inside the page, and no comment: a
 * browser also looks ahead in the text by simpler rules, and can take what stands in a comment for a part of the page.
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
/** Their text goes out as it stands, with what looks like the start of a comment in it; any other text is escaped. */
const AS_IT_STANDS = new Set('style xmp noembed noframes plaintext'.split(' '));

function clean(html: string): string {
  const options = { scriptingEnabled: false };
  const page = parse(html, options);
  const waiting: Tree.ParentNode[] = [page];
  for (let node = waiting.pop(); node; node = waiting.pop()) {
    node.childNodes = node.childNodes.filter((child) => ('tagName' in child ? !acts(child) : !('data' in child)));
    const raw = 'tagName' in node && node.namespaceURI === HTML && AS_IT_STANDS.has(node.tagName);
    for (const child of node.childNodes) {
      if (raw && 'value' in child) child.value = child.value.replaceAll('<!--', ' ');
      if (!('tagName' in child)) continue;
      child.attrs = child.attrs.filter((a) => stays(child, a));
      waiting.push(child);
      if ('content' in child) waiting.push(child.content);
    }
  }
  return serialize(page, options);
}

/**
 * The page as it goes out: read again it says the same, so the page that a browser builds has nothing that was not seen
 * here. That says nothing about a browser that looks ahead by other rules: for that no comment goes out, and the marks in
 * an attribute or a text are escaped. test/file-page-network.browser.mjs counts what a browser really does.
 */
export function cleaned(html: string): string | undefined {
  for (let before = html, round = 0; round < 6; round++) {
    const after = clean(before);
    if (after === before) return after;
    before = after;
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

/** The page without what acts, or its text when it cannot be cleaned: too slow, too deep, or never twice the same. */
export async function cleanPage(html: string, ms = CLEAN_MS): Promise<string> {
  const { page } = await turn(async () => {
    const execArgv = [`--max-old-space-size=${CLEAN_MEMORY}`];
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
  return page ?? `<!doctype html><pre>${escapeHtml(html)}</pre>`;
}

answerApart<{ html: string }>(CHILD_FLAG, async ({ html }) => {
  try {
    return { page: cleaned(html) };
  } catch {
    return {};
  }
});
