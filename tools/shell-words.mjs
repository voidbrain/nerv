// How guard.mjs reads a command line: its simple commands, their words, and where each command starts.

// where a command starts: past variable assignments, and the words that run the next one with their options
const WRAPPERS = new Set(['env', 'sudo', 'command', 'exec', 'nohup', 'time', 'npx', 'do', 'then', 'else', '!', '{']);
const RUNS_NEXT = /^(nice|timeout|caffeinate|xargs|corepack|if|elif|while|until)$/;
// their options that take a value which is no number (B-212-T02)
const VALUED = {
  env: /^(-u|--unset)$/,
  sudo: /^(-[ug]|--user|--group)$/,
  timeout: /^(-s|--signal)$/,
  xargs: /^-[IJEda]$/,
};
export const QUEUE = /(^|\/)tools\/heavy\.mjs$/;
export const startOf = (w) => {
  let i = 0;
  while (/^\w+=/.test(w[i]) || WRAPPERS.has(w[i]) || RUNS_NEXT.test(w[i])) {
    const valued = VALUED[w[i]];
    for (i++; /^(-|\d)/.test(w[i] ?? ''); i++) if (valued?.test(w[i])) i++;
  }
  // F-173-T25: `node tools/heavy.mjs -- <command>` runs the next one too
  if (/(^|\/)node$/.test(w[i]) && QUEUE.test(w[i + 1] ?? ''))
    return i + 2 + startOf(w.slice(i + 2).filter((x, k) => k || x !== '--')) + (w[i + 2] === '--');
  return i;
};

// Shell words of each simple command, split on separators; a quoted word that holds a command (bash -c "…", eval '…')
// is split again. Enough to see a git push and its arguments, not a shell parser: the pre-push hook is the full check.
// The simple commands of a command line: split on ; | & && || ( ) $( ` and newlines outside quotes; a heredoc's body
// is text, not commands (B-179 review: a commit message or PR body naming `gh pr merge` is not a merge).
// parts() keeps the empty ones, what ended each (`end`), so a reader can follow && chains and subshells, and the
// commands substituted inside its double quotes (`subs`). Comments are left out.
const HEREDOC = /^<<-?\s*(['"]?)([\w.-]+)\1/;
/** Where the closing line of the heredoc opened at `from` ends; -1 when it has none. */
function bodyEnd(line, from, end) {
  for (let at = line.indexOf('\n', from); at >= 0;) {
    const next = line.indexOf('\n', at + 1),
      stop = next < 0 ? line.length : next;
    if (line.slice(at + 1, stop).trim() === end) return stop;
    at = next;
  }
  return -1;
}
/** Where a `$(…)` whose text starts at `from` ends, past its quotes, escapes, comments and heredoc bodies; -1 when no
 * end is found. */
function closing(line, from) {
  let quoted = false;
  for (let i = from; i < line.length; i++) {
    const c = line[i];
    const end = !quoted && c === '<' && line[i - 1] !== '<' && line.slice(i).match(HEREDOC)?.[2];
    const body = end ? bodyEnd(line, i, end) : -1;
    if (body >= 0) i = body - 1;
    else if (c === '\\') i++;
    else if (c === '"') quoted = !quoted;
    else if (c === '$' && line[i + 1] === '{') i = Math.max(i, line.indexOf('}', i));
    else if (c === '(' && (!quoted || line[i - 1] === '$')) {
      i = closing(line, i + 1);
      if (i < 0) return -1;
    } else if (quoted) continue;
    else if (c === ')') return i;
    else if (c === "'" || (c === '#' && /[\s;(]/.test(line[i - 1]))) {
      i = line.indexOf(c === '#' ? '\n' : c, i + 1);
      if (i < 0) return -1;
    }
  }
  return -1;
}
// With `plain` a quoted string is only text: how a line is read when a substitution in it never ends, so that nothing
// after it is hidden.
export function parts(line, plain = false) {
  const out = [];
  let cur = '',
    quote = null,
    subs = [],
    heredocs = [],
    ticked = false;
  const cut = (end) => {
    out.push({ text: cur.trim(), end, subs });
    cur = '';
    subs = [];
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\' && quote === '"') cur += c + (line[++i] ?? '');
      else if (!plain && quote === '"' && (c === '`' || line.startsWith('$(', i))) {
        const to = c === '`' ? line.indexOf('`', i + 1) : closing(line, i + 2);
        if (to < 0) return parts(line, true);
        subs.push(line.slice(i + (c === '`' ? 1 : 2), to));
        cur += line.slice(i, to + 1);
        i = to;
      } else {
        cur += c;
        if (c === quote) quote = null;
      }
    } else if (c === '\\') cur += c + (line[++i] ?? '');
    else if (c === '#' && /^$|[\s;|&(]/.test(line[i - 1] ?? '') && !/\\\s$/.test(cur)) {
      // a comment: nothing of it runs, up to the end of the line
      const to = line.indexOf('\n', i);
      i = (to < 0 ? line.length : to) - 1;
    } else if (c === '"' || c === "'") cur += quote = c;
    else if (line.startsWith('<<', i) && line[i + 2] !== '<' && line[i - 1] !== '<') {
      const m = line.slice(i).match(HEREDOC);
      if (m) {
        heredocs.push(m[2]);
        i += m[0].length - 1;
      } else cur += c;
    } else if (c === '\n' && heredocs.length) {
      cut(c);
      // skip each body up to its closing line
      let at = i + 1;
      for (const end of heredocs) {
        const lines = line.slice(at).split('\n');
        const n = lines.findIndex((l) => l.trim() === end);
        at = n < 0 ? line.length : at + lines.slice(0, n + 1).join('\n').length + 1;
      }
      heredocs = [];
      i = at - 1;
    } else if (line.startsWith('&&', i) || line.startsWith('||', i) || line.startsWith('$(', i)) {
      cut(line.slice(i, i + 2));
      i++;
    } else if (c === '&' && (line[i - 1] === '>' || line[i + 1] === '>')) cur += c;
    // `…` is $(…): it ends what is before it in the same way, and closes as one
    else if (c === '`') {
      cut(ticked ? ')' : '$(');
      ticked = !ticked;
    } else if (';|&\n()'.includes(c)) cut(c);
    else cur += c;
  }
  cut('');
  return out;
}
/** A command without its redirections (`2>&1`, `> file`, `&>>file`, `<<< "text"`): they are no arguments of it. */
function withoutRedirections(part) {
  let out = '';
  for (let i = 0; i < part.length; i++) {
    const c = part[i];
    if (c === '\\') out += c + (part[++i] ?? '');
    else if (c === '"' || c === "'") {
      const to = part.indexOf(c, i + 1);
      const end = to < 0 ? part.length : to;
      out += part.slice(i, end + 1);
      i = end;
    } else if (c === '<' || c === '>') {
      const [all] = /^[<>]+[&|]?\s*(?:"[^"]*"|'[^']*'|\\.|[^\s<>"'\\])*/.exec(part.slice(i));
      out = `${out.replace(/(^|\s)\d+$|&$/, '$1')} `;
      i += all.length - 1;
    } else out += c;
  }
  return out;
}
/** The words of one command; `all`: its redirections too. */
export const wordsOf = (part, all = false) =>
  (all ? part : withoutRedirections(part)).match(/"[^"]*"|'[^']*'|\S+/g)?.map((x) => x.replace(/^["']|["']$/g, '')) ??
  [];
// the commands w hands over as one text: after -c (also -lc) of a shell or a program that starts one, or after eval
const SHELL = /(^|\/)((ba|z|da|k|c|tc|fi)?sh|su|npx|script|flock)$|^\$\{?SHELL\}?$/;
export const handedOver = (w) =>
  w.filter(
    (x, i) =>
      /\s/.test(x) &&
      (w[i - 1] === 'eval' || (/^-\w*c$/.test(w[i - 1]) && w.slice(0, i - 1).some((n) => SHELL.test(n)))),
  );
// an approval written before the command w; a shell passes it on to the command it is handed
export const approval = (w) => w.slice(0, startOf(w)).filter((x) => x.startsWith('HARNESS_GUARD_ALLOW='));
export const words = (command, depth = 0) =>
  parts(command).flatMap(({ text, subs }) => {
    if (!text) return [];
    const w = wordsOf(text);
    if (depth >= 2) return [w];
    const handed = handedOver(w).flatMap((x) => words(x, depth + 1).map((v) => [...approval(w), ...v]));
    return [w, ...handed, ...subs.flatMap((x) => words(x, depth + 1))];
  });

/** F-173-T43: whether `git stash` with these words saves without a name, or takes or removes the newest entry, which is
 * whoever's came last: all worktrees of a repository share one stash. Reading it, and a named entry, are fine. `goes`: a `$(…)`
 * follows, so its last word is what that prints. */
export function blindStash(words, goes = false) {
  const rest = goes && words.length ? [...words, '$(…)'] : words;
  if (rest.some((x) => /^(-h|--help)$/.test(x))) return false;
  const verb = /^-/.test(rest[0] ?? '-') ? 'push' : rest[0];
  const args = rest.filter((x, i) => !(i === 0 && x === verb) && !x.startsWith('-'));
  if (verb === 'push' || verb === 'save') {
    const at = rest.findIndex((x) => /^-[a-z]*m|^--message/.test(x));
    const name =
      at < 0
        ? verb === 'save'
          ? args.join(' ')
          : ''
        : rest[at].replace(/^-[a-z]*?m|^--message=?/, '') || rest[at + 1];
    return !name?.trim();
  }
  if (verb === 'clear') return true;
  const entry = (verb === 'branch' ? args[1] : args[0])?.replace(/[~^].*$/, '');
  return /^(pop|apply|drop|branch)$/.test(verb) && (!entry || /^(?:0+|(?:refs\/)?stash(?:@\{0+\})?)$/.test(entry));
}
