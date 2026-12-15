/**
 * F-208-T01 (owner 2026-12-11: "the to do and decide cards details dont clearly tell what the problem is and what to do /
 * decide"): the two lines an owner step's details open with, read from its sources with no model call: the problem is
 * the first sentence of its record's Issue; what to decide is the lettered options of its acceptance, each in one line.
 * What to do is the text to paste (pasteTexts). No framework.
 */

const MAX_LINE = 280;

function oneLine(text: string): string {
  return text.length > MAX_LINE ? text.slice(0, MAX_LINE - 1).trimEnd() + '…' : text;
}

/** The first sentence of a record's `## Issue` section, without Markdown; a sentence end inside quotes does not count. */
export function problemOf(markdown: string): string | null {
  const body = /^## Issue[ \t]*\n((?:(?!## )[^\n]*\n?)*)/m.exec(markdown)?.[1];
  const para = body
    ?.split(/\n[ \t]*\n/)
    .map((p) => p.trim())
    .find(Boolean);
  if (!para) return null;
  const plain = para
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ');
  let quoted = false;
  for (let i = 0; i < plain.length; i++) {
    if (plain[i] === '"') quoted = !quoted;
    else if (!quoted && plain[i] === '.' && (i + 1 === plain.length || plain[i + 1] === ' '))
      return oneLine(plain.slice(0, i + 1));
  }
  return oneLine(plain);
}

/** A decision's options: the first acceptance line with two or more "(A) …" markers, each "A: text" to its sentence end. */
export function decisionOptions(json: string): string[] {
  let acceptance: unknown;
  try {
    acceptance = (JSON.parse(json) as { acceptance?: unknown }).acceptance;
  } catch {
    return [];
  }
  if (!Array.isArray(acceptance)) return [];
  for (const line of acceptance) {
    if (typeof line !== 'string') continue;
    const marks = [...line.matchAll(/\(([A-Z])\)\s+/g)];
    if (marks.length < 2) continue;
    return marks.slice(0, 6).map((m, i) => {
      const end = marks[i + 1]?.index ?? line.length;
      const text = line.slice(m.index + m[0].length, end).trim();
      const stop = /\.(?=\s|$)/.exec(text);
      const sentence = (stop ? text.slice(0, stop.index + 1) : text).replace(/[;,]$/, '').trim();
      return oneLine(`${m[1]}: ${sentence}`);
    });
  }
  return [];
}
