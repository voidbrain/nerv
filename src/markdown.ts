import { shownName } from './files-view.ts';

export const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** http(s), mailto, or a target with no scheme at all (relative path or anchor). */
const safeHref = (href: string) => /^(https?|mailto):/i.test(href) || !/^[^/?#]*:/.test(href);

const unescaped = (s: string) =>
  s.replace(/&(?:lt|gt|quot|#39|amp);/g, (e) => ({ '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" })[e] ?? '&');

/**
 * Words that are plainly no address: between two letters or digits stands nothing but a blank or a mark that is common in
 * a sentence. Anything else could pass for the dot of an address, some letters and digits of other scripts too, and a
 * character that is not seen could hide one.
 */
const plainWords = (said: string): boolean =>
  !/[\p{Default_Ignorable_Code_Point}\p{C}\p{Lm}]|(?![0-9])\p{N}|[\p{L}\p{N}]\p{M}*[^\p{L}\p{N}\p{M}\s\-'’_,&+()"“”«»/]/u.test(
    said.replace(/[.:;!?…]+(?=\s|$)/g, ''),
  );

/** What stands after the words of a web link: where it leads, unless they say just that or are plainly no address. */
function leads(words: string, href: string): string {
  const url = /^(?:https?:|[\\/]{2})/i.test(href) ? URL.parse(unescaped(href), 'https://nerv.invalid') : null;
  if (!url) return '';
  const said = unescaped(words.replace(/<\/?(?:code|strong|em)>/g, ''))
    .trim()
    .toLowerCase();
  const start = [url.origin, url.host].find((x) => said.startsWith(x));
  const rest = start && said.slice(start.length);
  const same = rest !== undefined && /^(?:[/?#]\S*)?$/.test(rest) && !rest.includes('://');
  return same || plainWords(said) ? '' : ` (${escapeHtml(url.origin)})`;
}

/**
 * Inline markup on already escaped text: code, bold, italic and links with a safe target only. The parts of a link have
 * a longest length and no bracket in them, so a text made to be slow is not (B-647-T06).
 */
function inline(escaped: string): string {
  return escaped
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^[\]]{1,1000})\]\(([^()\s]{1,2000})\)/g, (_, text: string, href: string) =>
      safeHref(href) ? `<a href="${href}" rel="noopener noreferrer">${shownName(text)}${leads(text, href)}</a>` : text,
    );
}

/**
 * A small Markdown subset rendered to HTML. Every input character is escaped first, so raw HTML, scripts and event
 * handlers stay text; a link keeps its target only when it is http(s), mailto, an anchor or a relative path.
 * B-237: pipe tables render as tables, a `<br />` as a line break, and a `<details>` section as its summary and text.
 */
export function renderMarkdown(source: string): string {
  const out: string[] = [];
  const src = source.replace(/\r\n?/g, '\n').split('\n');
  let para: string[] = [];
  let list: string[] = [];
  const text = (s: string) => inline(escapeHtml(s)).replace(/&lt;br\s*\/?&gt;/g, '<br>');
  const cells = (row: string) =>
    row
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => text(c.trim()));
  const flush = () => {
    if (para.length) out.push(`<p>${text(para.join(' '))}</p>`);
    if (list.length) out.push(`<ul>${list.map((l) => `<li>${text(l)}</li>`).join('')}</ul>`);
    para = [];
    list = [];
  };
  for (let i = 0; i < src.length; i++) {
    const line = src[i];
    if (line.startsWith('```')) {
      flush();
      const code: string[] = [];
      while (++i < src.length && !src[i].startsWith('```')) code.push(src[i]);
      out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }
    if (/^\s*<\/?details>\s*$/.test(line)) {
      flush();
      continue;
    }
    const summary = /^\s*<summary>(.*)<\/summary>\s*$/.exec(line);
    if (summary) {
      flush();
      out.push(`<p><strong>${text(summary[1])}</strong></p>`);
      continue;
    }
    if (line.trim().startsWith('|') && /^\|?\s*:?-{3,}/.test((src[i + 1] ?? '').trim())) {
      flush();
      const head = cells(line);
      const body: string[] = [];
      for (i += 2; i < src.length && src[i].trim().startsWith('|'); i++)
        body.push(
          `<tr>${cells(src[i])
            .map((c) => `<td>${c}</td>`)
            .join('')}</tr>`,
        );
      i--;
      const thead = head.some((c) => c.trim())
        ? `<thead><tr>${head.map((c) => `<th>${c}</th>`).join('')}</tr></thead>`
        : '';
      out.push(`<table>${thead}<tbody>${body.join('')}</tbody></table>`);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const item = /^\s*[-*]\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      out.push(`<h${heading[1].length}>${text(heading[2])}</h${heading[1].length}>`);
    } else if (item) {
      if (para.length) flush();
      list.push(item[1]);
    } else if (!line.trim()) flush();
    else {
      if (list.length) flush();
      para.push(line.trim());
    }
  }
  flush();
  return out.join('\n');
}
