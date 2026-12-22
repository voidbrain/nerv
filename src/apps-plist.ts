/**
 * F-265-T03: a reader for an app's launchd file. It takes only the plain XML form an installer writes: dict, array,
 * string, integer, true and false. A comment, another type, a character code, a control character or a repeated key is
 * refused, so launchd and NERV cannot read the same file in two ways.
 */
export type AgentValue = string | number | boolean | AgentValue[] | { [key: string]: AgentValue };

const HEADER =
  /^(?:<\?xml version="1\.0" encoding="UTF-8"\?>\s*)?(?:<!DOCTYPE plist PUBLIC "-\/\/Apple\/\/DTD PLIST 1\.0\/\/EN" "http:\/\/www\.apple\.com\/DTDs\/PropertyList-1\.0\.dtd">\s*)?<plist version="1\.0">/;
const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
const MAX_DEPTH = 4;

export function parseAgentFile(text: string): { [key: string]: AgentValue } {
  let at = HEADER.exec(text)?.[0].length ?? 0;
  const unexpected = () => new Error(`Unexpected content in the launchd file at character ${at}.`);
  if (!at) throw unexpected();
  const take = (word: string) => {
    if (!text.startsWith(word, at)) return false;
    at += word.length;
    return true;
  };
  const space = () => {
    while (/\s/.test(text[at] ?? '')) at++;
  };
  const words = (tag: string): string => {
    const end = text.indexOf('<', at);
    const raw = end < 0 ? '' : text.slice(at, end);
    if (end < 0) throw unexpected();
    at = end;
    if (!take(`</${tag}>`)) throw unexpected();
    const value = raw.replace(/&[^;]*;?/g, (e) => {
      if (!ENTITIES[e]) throw new Error(`The launchd file uses ${e.slice(0, 12)}: only &amp; &lt; &gt; &quot; &apos;.`);
      return ENTITIES[e];
    });
    if (/\p{Cc}/u.test(value)) throw new Error('The launchd file has a control character in a value.');
    return value;
  };
  const value = (depth: number): AgentValue => {
    space();
    if (depth > MAX_DEPTH) throw unexpected();
    if (take('<true/>')) return true;
    if (take('<false/>')) return false;
    if (take('<string/>')) return '';
    if (take('<string>')) return words('string');
    if (take('<integer>')) {
      const n = words('integer');
      if (!/^\d{1,9}$/.test(n)) throw unexpected();
      return Number(n);
    }
    if (take('<array>')) {
      const list: AgentValue[] = [];
      for (space(); !take('</array>'); space()) list.push(value(depth + 1));
      return list;
    }
    if (take('<dict>')) {
      const entries = new Map<string, AgentValue>();
      for (space(); !take('</dict>'); space()) {
        if (!take('<key>')) throw unexpected();
        const key = words('key');
        if (entries.has(key)) throw new Error(`The launchd file has ${key} twice.`);
        entries.set(key, value(depth + 1));
      }
      return Object.fromEntries(entries);
    }
    throw unexpected();
  };
  const root = value(0);
  space();
  if (!take('</plist>')) throw unexpected();
  space();
  if (at !== text.length || typeof root !== 'object' || Array.isArray(root)) throw unexpected();
  return root;
}
