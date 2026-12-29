// What a change can't get past: the commands that the workflows run on it and whose failure stops them, and the package
// scripts they reach (F-173). check-rules.mjs asks this whether a check really runs.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// a condition that is never met: false in any spelling, or an event GitHub does not send
const EVENTS =
  'push|pull_request|pull_request_target|merge_group|schedule|workflow_dispatch|workflow_call|workflow_run|release';
const NEVER = {
  test: (text) =>
    /continue-on-error:\s*(?!false)\S/.test(text) ||
    /(?:^|\s)if:\s*(?:\$\{\{)?\s*['"]?\s*false\b/.test(text) ||
    [...text.matchAll(/(?:^|\s)if:\s*[^\n]*?github\.event_name\s*==\s*'([^']*)'/g)].some(
      ([, name]) => !new RegExp(`^(?:${EVENTS})$`).test(name),
    ),
};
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
  /^(?:npm|npx|node|bash|sh|zsh|python3?|uv|uvx|go|cargo|deno|bun|pnpm|yarn|ng|\.?\.?\/?[\w./-]+\/[\w.-]+)\s/;
/**
 * The commands of a shell text whose failure ends it. One that is only printed, piped away, tried in a condition or
 * followed by `|| <anything that goes on>` can't stop anything. `strict` is bash -e, as a workflow step has it; without
 * it, as in a package script, `a; b` answers for b only.
 */
export function binding(text, strict = true, runs = (command) => COMMAND.test(`${command} `)) {
  if (strict && /(?:^|[\n;])\s*set \+e\b/.test(text)) return [];
  const out = [];
  for (const line of text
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

/**
 * The commands of one workflow that can stop a change: its steps' `run:` texts, as far as they may not fail. One that
 * only the clock starts counts when "mainWorkflows" watches it (`watched`); one that only a person starts never does.
 */
function commands(text, watched) {
  const lines = text
    .replaceAll('\r', '')
    .split('\n')
    .filter((l) => !/^\s*#/.test(l));
  const by = triggers(lines);
  if (
    !by.some((t) => ['push', 'pull_request', 'pull_request_target', 'merge_group', 'workflow_call'].includes(t)) &&
    !(watched && by.includes('schedule'))
  )
    return [];
  const from = lines.findIndex((l) => /^jobs:/.test(l));
  const jobs = lines.slice(from + 1, from + 1 + [...lines.slice(from + 1), 'x:'].findIndex((l) => /^\S/.test(l)));
  const out = [];
  for (const job of parts(jobs, () => true)) {
    const k = job.findIndex((l) => /^\s*steps:/.test(l));
    if (k < 0 || NEVER.test(job.slice(0, k).join('\n'))) continue;
    const listed = job.slice(0, k).join('\n'); // a matrix names the scripts that `npm run ${{ matrix.x }}` runs
    for (const step of parts(job.slice(k + 1), (l) => /^\s*- /.test(l))) {
      if (NEVER.test(step.join('\n'))) continue;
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
  let run = flows
    .flatMap((f) => commands(readFileSync(join(dir, f), 'utf8'), stamp.mainWorkflows?.includes(f)))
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
