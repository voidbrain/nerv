// How guard.mjs reads a command line: its simple commands, their words, where each command starts and in which folder it
// runs. It reads what stands there, and runs nothing: what a program puts together while it runs is not seen.
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';

// where a command starts: past variable assignments, and the words that run the next one with their options
const WRAPPERS = new Set(['env', 'sudo', 'command', 'exec', 'nohup', 'time', 'npx', 'do', 'then', 'else', '!', '{']);
const RUNS_NEXT = /^(nice|timeout|caffeinate|xargs|corepack|if|elif|while|until|lockf|flock)$/;
const LOCKS = /^(lockf|flock)$/; // a file comes before the command
// their options that take a value which is no number (B-212-T02)
const VALUED = {
  env: /^(-u|--unset)$/,
  sudo: /^(-[ug]|--user|--group)$/,
  timeout: /^(-s|--signal)$/,
  xargs: /^-[IJEda]$/,
  lockf: /^-t$/,
  flock: /^(-w|--timeout|-E|--conflict-exit-code)$/,
};
export const QUEUE = /(^|\/)tools\/heavy\.mjs$/;
export const startOf = (w) => {
  let i = 0;
  while (/^\w+\+?=/.test(w[i]) || WRAPPERS.has(w[i]) || RUNS_NEXT.test(w[i])) {
    const valued = VALUED[w[i]],
      lock = LOCKS.test(w[i]);
    for (i++; /^(-|\d)/.test(w[i] ?? ''); i++) if (valued?.test(w[i])) i++;
    if (lock && !w[i + 1]?.startsWith('-')) i++;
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
// parts() keeps the empty ones, what ended each (`end`), so a reader can follow && chains and subshells, the commands
// substituted inside its double quotes (`subs`), and the text of its heredoc (`body`). Comments are left out.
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
        heredocs.push({ end: m[2], of: out.length });
        i += m[0].length - 1;
      } else cur += c;
    } else if (c === '\n' && heredocs.length) {
      cut(c);
      // skip each body up to its closing line
      let at = i + 1;
      for (const { end, of } of heredocs) {
        const from = at;
        out[of].body = line.slice(from);
        for (let to = -1; to < 0 && at < line.length;) {
          const stop = line.indexOf('\n', at),
            next = stop < 0 ? line.length : stop;
          if (line.slice(at, next).trim() === end) {
            to = at;
            out[of].body = line.slice(from, Math.max(from, to - 1));
          }
          at = Math.min(next + 1, line.length);
        }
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
      // the number of a stream, or &, stands right before the mark
      const last = out.length - 20;
      out = `${out.slice(0, Math.max(0, last))}${out.slice(Math.max(0, last)).replace(/(^|\s)\d+$|&$/, '$1')} `;
      i += all.length - 1;
    } else out += c;
  }
  return out;
}
/** The words of one command; `all`: its redirections too. */
export const wordsOf = (part, all = false) =>
  (all ? part : withoutRedirections(part))
    .match(/(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S]|[^\s"'\\])+|\S/g)
    ?.map((x) => (/^"(?:\\[\s\S]|[^"\\])*"$/.test(x) ? x.replace(/\\(["\\$`])/g, '$1') : x))
    .map((x) => x.replace(/^["']|["']$/g, '')) ?? [];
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
  commandsOf(command).flatMap(({ text, w, handed, subs }) => {
    if (!text) return [];
    if (depth >= 2) return [w];
    const inner = handed.flatMap((x) => words(x, depth + 1).map((v) => [...approval(w), ...v]));
    return [w, ...inner, ...subs.flatMap((x) => words(x, depth + 1))];
  });

// F-173-T29: a command may reach a shell as text in more ways than -c, and a line may name its words itself
const SH = /(^|\/)(?:ba|z|da|k)?sh$|^\$\{?SHELL\}?$/;
/** The script a shell with these arguments runs, '' when it reads its commands from what is piped in, null after -c. */
export function scriptOf(args) {
  for (let i = 0; i < args.length; i++) {
    if (/^-\w*c$/.test(args[i])) return null;
    if (/^[-+]\w*[oO]$/.test(args[i])) i++;
    else if (args[i] === '-s' || args[i] === '-') return '';
    else if (!/^[-+]/.test(args[i])) return args[i];
  }
  return '';
}
/** What a command prints, when its words say it: { text }, or { file } that it prints; null when nobody can tell. */
function prints({ w, body }) {
  if (body !== undefined) return { text: body };
  const [tool, ...args] = w.slice(startOf(w));
  const plain = args.filter((x) => !/^-[neE]+$/.test(x));
  if (/^(echo|printf)$/.test(tool)) return { text: plain.join(' ').replaceAll('\\n', '\n') };
  return tool === 'cat' && plain.length === 1 ? { file: plain[0] } : null;
}
/** The simple commands of a line, each with its words (`w`), the texts it hands to a shell (`handed`), and the file that
 * a shell reads its commands from (`reads`). */
export function commandsOf(line) {
  const all = parts(line).map((p) => ({ ...p, w: p.text ? wordsOf(p.text) : [] }));
  return all.map((p, i) => {
    const { w, text } = p,
      at = startOf(w),
      handed = handedOver(w);
    if (w.slice(0, at + 1).some((x) => /(^|\/)env$/.test(x)))
      w.forEach((x, k) => {
        const whole =
          /^(?:-\w*S|--split-string=)(.+)$/s.exec(x)?.[1] ?? (/^(?:-\w*S|--split-string)$/.test(w[k - 1]) ? x : '');
        if (/\s/.test(whole)) handed.push(whole.replace(/^["']|["']$/g, ''));
      });
    let reads;
    if (SH.test(w[at] ?? '') && scriptOf(w.slice(at + 1)) === '') {
      const here = /<<<\s*("(?:\\[\s\S]|[^"\\])*"|'[^']*'|\S+)/.exec(text)?.[1];
      const from = here
        ? { text: wordsOf(here)[0] }
        : p.body !== undefined
          ? { text: p.body }
          : all[i - 1]?.end === '|'
            ? prints(all[i - 1])
            : { file: wordsOf(/(?:^|[^<])<\s*((?:"[^"]*"|'[^']*'|[^\s<&(])+)/.exec(text)?.[1] ?? '')[0] };
      if (from?.text) handed.push(from.text);
      reads = from?.file;
    }
    return { ...p, handed, reads };
  });
}

// one or more assignments that stand alone: what they set holds for the commands after them
const VALUE = /(?:"[^"`]*"|'[^']*'|[^\s;&|()<>"'`]*)/.source;
const ASSIGNS = new RegExp(`^[ \\t]*(\\w+)(\\+?)=(${VALUE})`);
const SETS = new RegExp(
  `(?:(?:export|declare|typeset|local|readonly)\\s+(?:-\\w+\\s+)*)?\\w+=${VALUE}(?:[ \\t]+\\w+=${VALUE})*[ \\t]*(?=$|[;&|\\n)])`,
  'y',
);
/** The names that a command gives a value nobody can read here: B=$(…), B+=…, read B, for B in …, unset B. A value for
 * the command alone (B=x dig) leaves what the line knows. */
function unread(command) {
  const list = /^(?:read|readarray|mapfile|unset|for)\s([^;&|\n<]*)/.exec(command)?.[1];
  if (list) return list.match(/\b[A-Za-z_]\w*/g) ?? [];
  const names = [];
  let rest = command.replace(/^(?:export|declare|typeset|local|readonly)\s+(?:-\w+\s+)*/, '');
  for (let m; (m = ASSIGNS.exec(rest)); rest = rest.slice(m[0].length)) {
    const ends = /^(?:\s|$|[;&|)])/.test(rest.slice(m[0].length));
    if (m[2] || !ends || /`|\$\(/.test(m[3])) names.push(m[1]);
    if (!ends) break;
  }
  return names;
}
/** A line with each variable that it sets itself written out where it is used; any other stays as it is. */
export function spelled(line) {
  const known = new Map();
  let out = '',
    quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (!quote && /\w/.test(c) && /(?:^|[;&|\n({]|\b(?:do|then|else))\s*$/.test(out.slice(-20))) {
      SETS.lastIndex = i;
      const set = SETS.exec(line)?.[0];
      if (set) {
        for (const [, name, value] of set.matchAll(/(\w+)=("[^"]*"|'[^']*'|[^\s;&|()<>"'`]*)/g)) {
          const plain = value.replace(/^["']|["']$/g, '');
          const said = value.startsWith("'") ? plain : plain.replace(/\$\{?(\w+)\}?/g, (all, n) => known.get(n) ?? all);
          if (/["'`]|\\[\s\\$]|\$\(/.test(said)) known.delete(name);
          else known.set(name, said);
        }
        out += set;
        i += set.length - 1;
        continue;
      }
      for (const name of unread(line.slice(i, i + 1000))) known.delete(name);
    }
    if (c === '\\' && quote !== "'") {
      out += c + (line[++i] ?? '');
      continue;
    }
    if (quote ? c === quote : /["']/.test(c)) quote = quote ? '' : c;
    const use = c === '$' && quote !== "'" ? /^\$(?:(\w+)|\{(\w+)\})/.exec(line.slice(i, i + 80)) : null;
    const value = use && known.get(use[1] ?? use[2]);
    // outside quotes a shell takes no mark of its own from a value
    if (value !== undefined && value !== null && (quote || !/[;&|<>()#\n]/.test(value))) {
      out += value;
      i += use[0].length - 1;
    } else out += c;
  }
  return out;
}

/** The folder a word names from `from`; null when only the shell knows it (a variable, cd -). */
export function folder(from, word) {
  const path = (word ?? '~').replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, homedir());
  if (/[$`*]|^-$/.test(path)) return null;
  return isAbsolute(path) ? path : from && resolve(from, path);
}
/** The commands of a line, those it hands to a shell too, each with the folder a cd before it leads to (`dir`). */
export function located(line, cwd, depth = 0) {
  const found = [],
    outer = [];
  let here = cwd;
  for (const p of commandsOf(line)) {
    const { w, end } = p,
      at = startOf(w);
    if (w[at] === 'cd' || w[at] === 'pushd')
      here = folder(
        here,
        w.slice(at + 1).find((x) => !/^-\w|^--$/.test(x)),
      );
    if (p.text) found.push({ ...p, dir: here });
    if (depth < 2)
      for (const x of [...p.subs, ...p.handed])
        found.push(...located(x, here, depth + 1).map((c) => ({ ...c, w: [...approval(w), ...c.w] })));
    if (end === '(' || end === '$(') outer.push(here);
    else if (end === ')' && outer.length) here = outer.pop();
  }
  return found;
}
/** The files that a line writes itself, with what it says in them: Map(path, text). */
export function written(commands) {
  const made = new Map();
  for (const p of commands) {
    const to = /(?:^|[^<>&\d])(?:>>?|\btee\s+(?:-a\s+)?)\s*((?:"[^"]*"|'[^']*'|[^\s;&|<>])+)/.exec(p.text)?.[1];
    const { text } = (to && prints(p)) || {};
    const path = text !== undefined && folder(p.dir, wordsOf(to)[0]);
    if (path) made.set(path, `${made.get(path) ?? ''}${text}\n`);
  }
  return made;
}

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
