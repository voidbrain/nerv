// F-174-T04: what a command starts that does not stand in its line: the commands of a shell script, of a script of
// package.json, or those a node or Python program starts by name. guard.mjs asks it for heavy runs and linked installs.
// It reads files and runs nothing, so a command that a program puts together while it runs is not seen. Copied from the
// project harness `core/tools/`.
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { isHeavy, MANAGER, scriptsOf, skipsLine, VALUED } from './heavy.mjs';
import { located, QUEUE, scriptOf, startOf, words, written } from './shell-words.mjs';

// A program that starts another names it in a call, with its arguments as text
const CALL =
  /(?:\b(?:execSync|execFileSync|execFile|spawnSync|spawn|check_call|check_output|Popen|popen|system)|(?<![.\w])exec|child_process['"]\)\.exec|\b\w+\.(?:run|call)(?=\(\s*\[))\(\s*/g;
const TEXT = /^\s*,?\s*\[?\s*(?:"((?:\\.|[^"\\\n])*)"|'((?:\\.|[^'\\\n])*)'|`([^`$]*)`)\s*/;
/** The text of a program without its lines of comment, and without one that follows code. */
const uncommented = (text) => text.replace(/^[ \t]*(?:\/\/|\*|#).*$/gm, '').replace(/(?<=[;,{}()][ \t]*)\/\/.*$/gm, '');
/** What a program sets a name to, where it does so first; each name is looked for once. */
function setsOf(code) {
  const known = new Map();
  return (name) => {
    if (!known.has(name)) known.set(name, new RegExp(`(?<![.\\w])${name} *= *([^;\\n]*)`).exec(code)?.[1] ?? '');
    return known.get(name);
  };
}
/** The commands that the text of a program starts by name. */
function callsOf(text, look) {
  const code = uncommented(text);
  const sets = setsOf(code);
  return [...code.matchAll(CALL)].flatMap(({ 0: call, index }) => {
    look.inTime();
    let rest = code.slice(index + call.length, index + call.length + 2000);
    const list = [];
    const own = /^\[?\s*(?:process\.execPath|sys\.executable)\b/.exec(rest);
    const name = own ? null : /^([A-Za-z_]\w*)\s*,/.exec(rest);
    if (own) list.push('node');
    else if (name) {
      // const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
      const set = sets(name[1]);
      const said = [...set.matchAll(/['"]([\w./-]+)['"]/g)].at(-1)?.[1];
      if (!said) return [];
      list.push(said);
    }
    if (list.length) rest = rest.slice((own ?? name)[0].length);
    for (let m; (m = TEXT.exec(rest)); rest = rest.slice(m[0].length)) {
      list.push((m[1] ?? m[2] ?? m[3]).replace(/\\(.)/g, '$1'));
      if (/^\s*[\])]/.test(rest.slice(m[0].length))) break;
    }
    if (list[0]) list[0] = list[0].replace(/\.cmd$/, '');
    // node --test with files that only the running program knows: it may be one, so it is no suite
    if (list.includes('--test') && /^\s*,?\s*(?:\.\.\.|[A-Za-z_$])/.test(rest)) return [];
    return list.length === 1 && /\s/.test(list[0]) ? words(list[0]) : list.length ? [list] : [];
  });
}
/** What a command starts that stands elsewhere than in the line: the commands of a script, of a package's script, or of
 * the text of a program (`code`), as far as it can be read. `look`: one look at a line, see lookFor(). */
function startedBy({ w, dir, reads }, look) {
  const at = startOf(w),
    tool = w[at]?.split('/').pop() ?? '',
    rest = w.slice(at + 1),
    none = { commands: [], code: '' };
  if (!dir || !tool || w.slice(0, at).some((x) => QUEUE.test(x))) return none;
  const file = (name) => {
    const path = name && resolve(dir, name);
    if (!path) return '';
    return look.text(path);
  };
  const script = (text) => ({ commands: located(text, dir), code: '' });
  const program = (text) => ({ commands: callsOf(text, look).map((x) => ({ w: x, dir })), code: text });
  if (reads) return script(file(reads));
  if (/^(?:source|\.)$/.test(w[at])) return script(file(rest[0]));
  // one word handed over is a command by itself: bash -c ./run.sh
  if (w[at] === 'eval') return /\s/.test(rest[0] ?? '') ? none : { commands: [{ w: rest, dir }], code: '' };
  if (/^(?:ba|z|da|k)?sh$/.test(tool)) {
    const name = scriptOf(rest);
    if (name !== null) return script(file(name));
    const one = rest[rest.findIndex((x) => /^-\w*c$/.test(x)) + 1] ?? '';
    return one && !/\s/.test(one) ? { commands: [{ w: [one], dir }], code: '' } : none;
  }
  if (/^(?:node|python[\d.]*)$/.test(tool)) {
    const given = rest.findIndex((x) => (tool === 'node' ? /^(?:-e|-p|-pe|--eval|--print)$/ : /^-\w*c$/).test(x));
    if (given >= 0) return program(rest[given + 1] ?? '');
    // tests: isHeavy says which; `-`: the program comes as input, and what follows is its own
    if (rest.some((x) => /^(?:--test|-m|-)$/.test(x))) return none;
    return program(file(rest.find((x, i) => !x.startsWith('-') && !VALUED.node.test(rest[i - 1]))));
  }
  if (MANAGER.test(tool)) {
    const [verb, name] = rest.filter((x, i) => !x.startsWith('-') && !VALUED[tool].test(rest[i - 1]));
    const [from, scripts] = scriptsOf(dir);
    const asked = /^run(-script)?$/.test(verb) ? name : tool === 'npm' ? '' : verb;
    const texts = [`pre${asked}`, asked, `post${asked}`].map((n) => (Object.hasOwn(scripts, n) ? scripts[n] : ''));
    return { commands: texts.flatMap((text) => located(text, from)), code: '' };
  }
  if (!w[at].includes('/')) return none;
  const text = file(w[at]),
    by = /^#!.*?\b(node|python|sh|bash|zsh|dash|ksh)\b/.exec(text)?.[1];
  return /^(?:node|python)$/.test(by) ? program(text) : by || /\.sh$/.test(tool) ? script(text) : none;
}
/** One look at a line: the files it writes itself (`made`), each file read once, and an end after `limit` ms in all. */
function lookFor(made, limit) {
  const end = performance.now() + limit;
  const texts = new Map(made);
  const inTime = () => {
    if (performance.now() >= end) throw Error(SLOW);
  };
  const text = (path) => {
    inTime();
    if (!texts.has(path)) texts.set(path, '');
    else return texts.get(path);
    try {
      const size = statSync(path, { throwIfNoEntry: false });
      if (size?.isFile() && size.size < 300_000) texts.set(path, readFileSync(path, 'utf8'));
    } catch {
      /* a text that is no name of a file, or a file this session may not read */
    }
    return texts.get(path);
  };
  return { inTime, text };
}
const SLOW = 'the reading took too long and was ended';
/** What a command starts out of sight, each once: into `all.commands`, `all.lists` (those of one script) and `all.links`
 * (a program that links an install). What is in there when a reading fails stands. */
function gather(command, look, all, seen = new Set()) {
  const key = [command.dir, command.reads, ...command.w].join('\0');
  if (seen.has(key)) return;
  seen.add(key);
  look.inTime();
  const { commands, code } = startedBy(command, look);
  if (commands.length) all.lists.push(commands.map((c) => c.w));
  for (const c of commands) {
    all.commands.push(c.w);
    gather(c, look, all, seen);
  }
  if (code && linksOne(code, look)) all.links.push(command.w);
}
const LINK = /\bsymlink(?:Sync|_to)?\s*\(/g;
const INSTALL = /(?:^|[/'"`])node_modules\/?['"`][\s)]*$/;
/** Whether the text of a program links an install: one of the things that a link is given ends in one, or is a name that
 * the program sets to one. A program that makes a temporary folder is left alone as a whole. */
function linksOne(text, look) {
  const code = uncommented(text);
  if (/\b(?:mkdtemp(?:Sync)?|TemporaryDirectory)\s*\(/.test(code)) return false;
  const sets = setsOf(code);
  return [...code.matchAll(LINK)].some(({ 0: call, index }) => {
    look.inTime();
    const given = [''];
    const from = index + call.length;
    for (let i = from, deep = 1; i < code.length && i < from + 1000; i++) {
      if (/[([{]/.test(code[i])) deep++;
      else if (/[)\]}]/.test(code[i]) && !--deep) break;
      if (code[i] === ',' && deep === 1) given.push('');
      else given[given.length - 1] += code[i];
    }
    return given.some((x) => INSTALL.test(/^\s*[A-Za-z_]\w*\s*$/.test(x) ? sets(x.trim()) : x));
  });
}
const SERVER = /(?:^|[/.-])(?:serve|server)\.[cm]?[jt]s$|^http\.server$/;
/** Whether a command stays until somebody ends it: a watcher, or a server. It has no turn in the line of heavy runs. */
export function stays(w) {
  const at = startOf(w),
    tool = w[at]?.split('/').pop() ?? '',
    rest = w.slice(at + 1);
  if (rest.some((x, i) => /^--watch(?:=true)?$/.test(x) && rest[i + 1] !== 'false')) return true;
  if (MANAGER.test(tool)) {
    const [verb, name] = rest.filter((x, i) => !x.startsWith('-') && !VALUED[tool].test(rest[i - 1]));
    return /^(?:start|serve|dev|preview)(?::|$)/.test((verb === 'run' ? name : verb) ?? '');
  }
  if (tool === 'ng') return rest[0] === 'serve';
  return (
    /^(?:nodemon|http-server|serve)$/.test(tool) ||
    (tool === 'vite' && /^(?:dev|serve|preview)?$/.test(rest.find((x) => !x.startsWith('-')) ?? '')) ||
    (/^(?:node|python[\d.]*)$/.test(tool) && rest.some((x) => SERVER.test(x)))
  );
}
/** Of a command line: each command that starts a heavy run, or links an install, out of sight: { w, heavy, links, waits }.
 * `failed` takes the commands that could not be read, and why: one failed reading leaves the others as they are. All
 * together take `limit` ms at most: the hook has an end of its own, and with it every rule would be off. */
export function hidden(line, cwd, linksInstall, failed = [], limit = 3000) {
  const found = [],
    lines = located(line, cwd),
    look = lookFor(written(lines), limit);
  for (const c of lines) {
    const all = { commands: [], lists: [], links: [] };
    let why = '';
    try {
      gather(c, look, all);
    } catch (e) {
      why = e.message;
      failed.push([c.w, why]);
    }
    const skips = () => all.lists.map(skipsLine).find(Boolean);
    const heavy = isHeavy(c.w) ? undefined : (all.commands.find(isHeavy) ?? skips());
    const links = all.links[0] ?? all.commands.find(linksInstall);
    if (heavy || links) found.push({ w: c.w, heavy, links, waits: Boolean(heavy && all.commands.some(stays)) });
    if (why === SLOW) break;
  }
  return found;
}
