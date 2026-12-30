// What a change can't get past: the commands that the workflows run on it and whose failure stops them, and the package
// scripts they reach (F-173). check-rules.mjs asks this whether a check really runs.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// what a change or its merge sends; the clock and a person's click do not judge it
const CHANGE = ['push', 'pull_request', 'pull_request_target', 'merge_group', 'workflow_call'];
/** What a condition is for one event: true, false, or undefined where its text does not say. */
function valueOf(text, event) {
  const tokens = text.match(/\|\||&&|==|!=|!|\(|\)|'[^']*'|"[^"]*"|[^\s()&|=!,'"]+(?:\([^()]*\))?|,/g) ?? [];
  let i = 0;
  const flip = (v) => (v === undefined ? v : !v);
  const bare = (t) => {
    if (/^(?:failure|cancelled)\(\)$/.test(t)) return { is: false };
    if (t === 'github.event_name') return { is: event };
    if (/^(?:true|false)$/i.test(t)) return { is: t.toLowerCase() === 'true' };
    if (/^'.*'$|^".*"$/s.test(t)) return { is: t.slice(1, -1) };
    if (/^-?\d+(?:\.\d+)?$/.test(t)) return { is: Number(t) };
    return { is: /^(?:always|success)\(\)$/.test(t) ? true : undefined };
  };
  const one = () => {
    if (tokens[i] === '!') {
      i++;
      return { is: flip(truth(one())) };
    }
    if (tokens[i] === '(') {
      i++;
      const v = { is: or() };
      i++;
      return v;
    }
    return bare(tokens[i++] ?? '');
  };
  const truth = (v) => (v.is === undefined ? undefined : Boolean(v.is));
  const equal = () => {
    const left = one();
    if (tokens[i] !== '==' && tokens[i] !== '!=') return truth(left);
    const not = tokens[i++] === '!=';
    const right = one();
    if (left.is === undefined || right.is === undefined) return undefined;
    const same = String(left.is).toLowerCase() === String(right.is).toLowerCase();
    return not ? !same : same;
  };
  const and = () => {
    let v = equal();
    while (tokens[i] === '&&') {
      i++;
      const w = equal();
      v = v === false || w === false ? false : v === undefined || w === undefined ? undefined : true;
    }
    return v;
  };
  const or = () => {
    let v = and();
    while (tokens[i] === '||') {
      i++;
      const w = and();
      v = v === true || w === true ? true : v === undefined || w === undefined ? undefined : false;
    }
    return v;
  };
  return or();
}
/** Whether a condition can hold for one of `events`, as far as its text says. */
export function mayRun(condition, events = CHANGE) {
  const text = condition
    .trim()
    .replace(/^(['"])(.*)\1$/, '$2')
    .replace(/^\$\{\{|\}\}$/g, '')
    .trim();
  return events.some((event) => valueOf(text, event) !== false);
}
const dead = (lines, events) =>
  lines.some((l) => /^\s*(?:- )?continue-on-error:\s*(?!false)\S/.test(l)) ||
  lines.some((l, i) => {
    const m = /^\s*(?:- )?if:\s*(?:([|>])[+-]?\s*$)?(.*)$/.exec(l);
    if (!m) return false;
    const more = [];
    if (m[1])
      for (const x of lines.slice(i + 1))
        if (indent(x) > indent(l)) more.push(x.trim());
        else break;
    return !mayRun([m[2], ...more].join(' '), events);
  });
const indent = (line) => line.length - line.trimStart().length;

/** The parts of a list of lines that start at its smallest indentation where `starts` holds: jobs, or steps. */
function parts(lines, starts) {
  const out = [];
  const at = Math.min(...lines.filter((l) => l.trim() && starts(l)).map(indent));
  for (const line of lines) {
    if (line.trim() && indent(line) === at && starts(line)) out.push([]);
    out.at(-1)?.push(line);
  }
  return out;
}

const RUNNERS =
  /^(?:[A-Z_]\w*=\S*\s+)*(?:(?:env|time|xvfb-run|nice|timeout)\s+(?:-\S+\s+|\d+\w?\s+|[A-Z_]\w*=\S*\s+)*)*/;
const COMMAND =
  /^(?:npm|npx|node|bash|sh|zsh|python3?|uv|uvx|go|cargo|deno|bun|pnpm|yarn|ng|pytest|py\.test|coverage|poetry|pipenv|\.?\.?\/?[\w./-]+\/[\w.-]+)\s/;
const PYTHON_TESTS = new RegExp(
  String.raw`^(?:(?:uv|poetry|pipenv) run (?:-\S+ )*|uvx )?(?:(?:\S*/)?coverage run (?:-\S+ )*-m |(?:\S*/)?python[\d.]* (?:-\S+ )*-m )?(?:\S*/)?(?:pytest|py\.test|unittest)(?:\s+discover)?(?=\s|$)(.*)$`,
);
/**
 * What a command runs of Python's tests: the paths it names, none for all, or null when it runs none. A command that
 * only names pytest (`pip install pytest`), or asks it for its version or its list, runs no test.
 */
export function pythonTests(command) {
  const rest = PYTHON_TESTS.exec(command.trim())?.[1];
  if (rest === undefined || /\s(?:--(?:version|help|co|collect-only)|-h|-V)(?=\s|$)/.test(rest)) return null;
  return rest.match(/(?<![\w./-])[\w./]+/g) ?? [];
}
/**
 * The commands of a shell text whose failure ends it. One that is only printed, piped away, tried in a condition or
 * followed by `|| <anything that goes on>` can't stop anything. `strict` is bash -e, as a workflow step has it; without
 * it, as in a package script, `a; b` answers for b only.
 */
export function binding(text, strict = true, runs = (command) => COMMAND.test(`${command} `)) {
  if (strict && /(?:^|[\n;])\s*set \+e\b/.test(text)) return [];
  const out = [];
  const end = strict ? text.search(/^\s*exit\s+0\s*$/m) : -1; // what follows is never reached
  for (const line of (end < 0 ? text : text.slice(0, end))
    .replace(/\\\n/g, ' ')
    .replace(/(&&|\|\||\|)\s*\n/g, '$1 ')
    .split('\n')) {
    // `(gh x || true)` is a part of its own
    let plain = line;
    for (let was; was !== plain;) {
      was = plain;
      plain = plain.replace(/(^|[^$])\([^()]*\)/g, '$1');
    }
    const lists = plain.split(/;(?!;)/).map((l) => l.trim());
    lists.forEach((list, i) => {
      if (!strict && i < lists.length - 1) return;
      const [tried, ...otherwise] = list.replace(/^(?:then|do|else)\s+/, '').split('||');
      // a step may note the failure and end with it: `|| failed=1` … `exit "$failed"`
      const noted = /^\s*(\w+)=\S+\s*$/.exec(otherwise.join('||'))?.[1];
      const stops =
        !otherwise.length ||
        /\b(?:exit|return)\s+[1-9]|\bfalse\b/.test(otherwise.join('||')) ||
        (noted &&
          new RegExp(`exit\\s+"?\\$\\{?${noted}\\b|\\$\\{?${noted}\\b[^\\n]*(?:&&|then)[\\s\\S]*exit\\s+[1-9]`).test(
            text,
          ));
      if (!stops || /[^&>]&\s*$/.test(tried)) return;
      for (const command of tried.split('&&').map((c) => c.trim().replace(RUNNERS, '')))
        if (!/(?:^|[^>])\|/.test(command) && runs(command)) out.push(command);
    });
  }
  return out;
}

/** What starts a workflow, by its "on" keys. */
export function triggers(lines) {
  const at = lines.findIndex((l) => /^["']?on["']?:/.test(l));
  if (at < 0) return [];
  const inline = lines[at].replace(/^["']?on["']?:/, '').trim();
  if (inline) return inline.match(/\w+/g) ?? [];
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((l) => /^\S/.test(l));
  const block = (end < 0 ? rest : rest.slice(0, end)).filter((l) => l.trim());
  const least = Math.min(...block.map(indent));
  return block
    .filter((l) => indent(l) === least)
    .map((l) =>
      l
        .trim()
        .replace(/^- /, '')
        .replace(/["']|:.*$/g, ''),
    );
}

const matcher = (glob) =>
  new RegExp(
    `^${glob
      .replace(/[.^${}()|\\]/g, '\\$&') // [a-z], + and ? mean here what they mean there
      .replace(/\*\*\/?/g, '\0')
      .replace(/\*/g, '[^/]*')
      .replaceAll('\0', '.*')}$`,
  );
const CODE = /\.(?:[cm]?[jt]sx?|html|s?css|py|vue|svelte|go|rs|sh)$/;
/** Whether an event's filter lets no change through: other branches, tags, a closed PR, or paths that hold no code. */
function narrowed(lines, event, { branch = 'main', files = [] } = {}) {
  const at = lines.findIndex((l) => new RegExp(`^\\s+["']?${event}["']?:`).test(l));
  if (at < 0) return false;
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((l) => l.trim() && indent(l) <= indent(lines[at]));
  const inline = /:\s*\{(.*)\}/.exec(lines[at])?.[1].replace(/\],?/g, ']\n').replace(/^|\n/g, '\n  ');
  const block = (inline ?? (end < 0 ? rest : rest.slice(0, end)).join('\n')).replace(/\s+#.*$/gm, '');
  const list = (key) => {
    const m = new RegExp(
      `^\\s+${key}:[ \\t]*(?:\\[((?:"[^"]*"|'[^']*'|[^\\]"'])*)\\]|((?:\\n\\s+- .*)+)|(\\S+))`,
      'm',
    ).exec(block);
    return (
      m &&
      (m[1] ?? m[2] ?? m[3])
        .split(m[2] === undefined ? ',' : /\n\s+- /)
        .map((x) => x.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean)
    );
  };
  const branches = list('branches');
  if (branches && !branches.some((b) => matcher(b).test(branch))) return true;
  if (list('branches-ignore')?.some((b) => matcher(b).test(branch))) return true;
  if (event === 'push' && !branches && list('tags')) return true;
  const types = list('types');
  if (event.startsWith('pull_request') && types && !types.includes('synchronize')) return true;
  const paths = list('paths')?.filter((p) => !p.startsWith('!'));
  return Boolean(paths && files.length && !files.some((f) => CODE.test(f) && paths.some((p) => matcher(p).test(f))));
}

/**
 * The commands of one workflow that can stop a change: its steps' `run:` texts, as far as they may not fail. One that
 * only the clock starts counts when "mainWorkflows" watches it (`watched`); one that only a person starts never does.
 */
function commands(text, watched, here) {
  const lines = text
    .replaceAll('\r', '')
    .split('\n')
    .filter((l) => !/^\s*#/.test(l));
  const by = triggers(lines);
  const events = by.filter((t) => CHANGE.includes(t) && !narrowed(lines, t, here));
  if (watched && by.includes('schedule')) events.push('schedule');
  if (!events.length) return [];
  const from = lines.findIndex((l) => /^jobs:/.test(l));
  const jobs = lines.slice(from + 1, from + 1 + [...lines.slice(from + 1), 'x:'].findIndex((l) => /^\S/.test(l)));
  const out = [];
  const all = parts(jobs, () => true).map((job) => {
    const k = job.findIndex((l) => /^\s*steps:/.test(l));
    const head = job.slice(0, k < 0 ? job.length : k);
    const needs = /^\s+needs:\s*(?:\[([^\]]*)\]|((?:\n\s+- .*)+)|(\S+))/m.exec(head.join('\n'));
    return {
      job,
      k,
      name: job[0].trim().replace(/["']|:.*$/g, ''),
      off: dead(head, events),
      always: /if:.*always\(\)/.test(head.join('\n')),
      needs:
        needs
          ?.slice(1)
          .join(' ')
          .match(/[\w-]+/g) ?? [],
    };
  });
  // a job waits on others: one that never runs takes it along
  for (let was = -1; was !== all.filter((j) => j.off).length;) {
    was = all.filter((j) => j.off).length;
    for (const j of all) j.off ||= !j.always && j.needs.some((n) => all.some((o) => o.name === n && o.off));
  }
  for (const { job, k, off } of all) {
    if (k < 0 || off) continue;
    const listed = job.slice(0, k).join('\n'); // a matrix names the scripts that `npm run ${{ matrix.x }}` runs
    for (const step of parts(job.slice(k + 1), (l) => /^\s*- /.test(l))) {
      if (dead(step, events)) continue;
      const at = step.findIndex((l) => /^\s*(?:- )?run:/.test(l));
      if (at < 0) continue;
      const own = indent(step[at].replace('- ', '  '));
      const rest = step.slice(at + 1);
      const end = rest.findIndex((l) => l.trim() && indent(l) <= own);
      const given = (end < 0 ? rest : rest.slice(0, end)).map((l) => l.trim());
      const [, folded, first] = /^\s*(?:- )?run:\s*(?:([|>])[+-]?\d*\s*$)?(.*)$/.exec(step[at]);
      const body = folded === '|' ? given.join('\n') : [first, ...given].join(' ').trim();
      for (const line of binding(body.replace(/^(["'])(.*)\1$/, '$2'))) {
        out.push(line);
        if (/npm run \S*\$\{\{\s*matrix\./.test(line))
          for (const name of listed.match(/[\w:-]+/g) ?? []) out.push(`npm run ${name}`);
      }
    }
  }
  return out;
}

/** Everything CI runs: the workflows' live steps, and the package scripts they reach. */
export function reached(root, scripts, stamp = {}) {
  const dir = join(root, '.github/workflows');
  const flows = existsSync(dir) ? readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)) : [];
  const listed = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const here = { branch: stamp.defaultBranch ?? 'main', files: (listed.stdout ?? '').split('\0').filter(Boolean) };
  let run = flows
    .flatMap((f) => commands(readFileSync(join(dir, f), 'utf8'), stamp.mainWorkflows?.includes(f), here))
    .join('\n');
  const names = new Set();
  for (let more = true; more;) {
    more = false;
    for (const [name, command] of Object.entries(scripts)) {
      const plain = name.replace(/[$.*+?^()[\]{}|\\]/g, '\\$&');
      const called = new RegExp(
        `npm (?:run(?:-script)? (?:-s |--silent |--if-present )*${plain}|${name === 'test' ? '(?:-s )?(?:test|t)' : '(?!)'})(?![\\w:-])`,
      );
      // a step may call the script's command itself: node tools/check-audits.mjs --github
      const direct = /^node \S+/.test(command) && run.split('\n').some((l) => `${l} `.includes(`${command} `));
      if (names.has(name) || !(called.test(run) || direct)) continue;
      // a script that swallows its failure, or only says something, checks nothing
      const live = binding(command, false, (c) => !!c && !/^(?:echo|printf|true|exit|:)(?:\s|$)/.test(c));
      if (!live.length) continue;
      names.add(name);
      run += `\n${live.join('\n')}`;
      more = true;
    }
  }
  return { run, names };
}
