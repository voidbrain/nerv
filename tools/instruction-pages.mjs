// F-173-T26: what the pages about reports, documents, skills and workflows ask (docs/agents/, docs/backlog/
// documentation.md) and a script can see. Copied from the project harness `core/tools/`; check-instructions.mjs runs
// these rules and says what `counted` is. `asks` are the instructions a rule answers.
import { spawnSync } from 'node:child_process';
import { dirname, join, normalize } from 'node:path';
import { triggers } from './ci-commands.mjs';

const REPORT = /^docs\/reviews\/(architecture|token|skills)\/\d{4}-\d{2}-\d{2}\.md$/;
const AUDIT = /^docs\/audits\/\d{4}-\d{2}-\d{2}[^/]*\.md$/;
const cells = (line) =>
  line
    .split(/(?<!\\)\|/)
    .slice(1, -1)
    .map((c) => c.trim());
/** The cells under one column of every table of a page. */
function column(text, name) {
  const out = [];
  let at = -1;
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (!/^\s*\|/.test(line)) at = -1;
    else if (/^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? '')) at = cells(line).findIndex((c) => name.test(c));
    else if (at >= 0 && !/^\s*\|[\s:|-]+$/.test(line)) out.push(cells(line)[at] ?? '');
  });
  return out;
}
/** What a page lacks of what its instruction asks: { "<what>": <pattern> }. */
const lacks = (text, asked) =>
  Object.entries(asked)
    .filter(([, re]) => !re.test(text))
    .map(([what]) => what);
/** Whether an answer (a table cell) starts with one of the words, marked or not. */
const says = (cell, answers) => new RegExp(`^[\\W_]*(?:${answers})\\b`, 'i').test(cell);

// ---------------------------------------------------------------------------------------------------------- workflows

const indent = (line) => line.length - line.trimStart().length;
/** The blocks of a list of lines that start at its smallest indentation. */
function blocks(lines) {
  const full = lines.filter((l) => l.trim());
  const least = Math.min(...full.map(indent));
  const out = [];
  for (const line of full) {
    if (indent(line) === least) out.push([]);
    out.at(-1).push(line);
  }
  return out;
}
/** A workflow's text without comments, its events, and its jobs with their steps. */
export function workflow(text) {
  const lines = text
    .replaceAll('\r', '')
    .split('\n')
    .filter((l) => !/^\s*#/.test(l));
  const after = (key) => {
    const at = lines.findIndex((l) => new RegExp(`^["']?${key}["']?:`).test(l));
    const rest = at < 0 ? [] : lines.slice(at + 1);
    const end = rest.findIndex((l) => /^\S/.test(l));
    return end < 0 ? rest : rest.slice(0, end);
  };
  const on = Object.fromEntries(
    blocks(after('on'))
      .filter((b) => b.length)
      .map((b) => [b[0].trim().replace(/["']|:.*$/g, ''), b.join('\n')]),
  );
  const jobs = blocks(after('jobs')).map((job) => {
    const at = job.findIndex((l) => /^\s*steps:/.test(l));
    return {
      name: job[0].trim().replace(/["']|:.*$/g, ''),
      head: (at < 0 ? job : job.slice(0, at)).join('\n'),
      steps: at < 0 ? [] : blocks(job.slice(at + 1)).map((s) => s.join('\n')),
    };
  });
  return { text: lines.join('\n'), events: triggers(lines), on, jobs };
}
/** The jobs a job waits on. */
const needs = ({ head }) =>
  /^\s+needs:[ \t]*(.*(?:\n\s+-[ \t].*)*)/m
    .exec(head)?.[1]
    .replace(/#.*$/gm, '')
    .match(/[\w-]*\w[\w-]*/g) ?? [];
const workflows = (here) =>
  here.files
    .filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f))
    .map((file) => ({ file, ...workflow(here.read(file)) }));
/** The one step of a workflow that runs a tool, with its job and its place there. */
const running = (flow, tool) =>
  flow.jobs.flatMap((job) =>
    job.steps.map((step, i) => ({ job, step, i })).filter(({ step }) => new RegExp(`(?<![\\w-])${tool}`).test(step)),
  );

const ID = /(?<![\w/:#.-])[BF]-\d{3}(?:-T\d{2})?\b/g;
const TOP = ['README.md', 'docs/README.md', 'docs/INSTALL.md'];
// names that stand for anybody: an example, a runner, a container
const ANYBODY =
  /^(?:you|your-?name|user(?:name)?|name|me|someone|somebody|example|runner|node|pi|ubuntu|app|git|linuxbrew|shared|test(?:er)?|dev|fixture|owner|pilot|db|day|ada|alice|bob|invented|x+|\.+|<.*|\$.*|\{.*|\*.*|\[.*|\(.*|\\.*)$/i;

/** The first line of a published report that is gone. A link may move, and a proposal gets its answer in place. */
function rewritten(was, is) {
  const lines = (text) =>
    text
      .replace(/^```proposals\n[\s\S]*?^```$/gm, '')
      .replace(/\]\([^)]*\)/g, ']')
      .split('\n')
      .filter((l) => l.trim());
  const now = new Set(lines(is));
  return lines(was).find((l) => !now.has(l));
}

// F-173-T49: the pages that tell a project of its code, and the folders a name on them may start with
export const TELLS =
  /^(?:(?:AGENTS|CLAUDE|README)\.md|docs\/(?:[A-Z][A-Z-]*\.md|agents\/.+\.md|guides\/.+\.md|backlog\/[^/]+\.md))$/;
const TOPS = ['tools', 'docs', 'core', 'src', 'e2e', '.github', '.claude'];
const STACKS = ['core', 'angular', 'solution'];
const SCRIPT = /\bnpm run (?:-[\w=-]+ +)*([\w:.][\w:.-]*)/g; // after npm's own options
const NO_PATH = /[<>{}*$|\\]|\.\.\.|:\/\/|^tools\/(?:list|call)$/; // a pattern, an address, a method of MCP
/** What a line of a page names that can be gone: [name, kind]. A name is in code (`…`, or any line of a fence) or a link. */
export function named(line, fenced, base) {
  const out = [];
  const code = fenced ? [line] : [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  for (const c of code) {
    for (const [, name] of c.matchAll(SCRIPT)) out.push([name, 'script', `npm run ${name}`]);
    for (const w of c.split(/\s+/)) {
      const p = w.replace(/^[("'=]+|[)"',;.]+$/g, '').replace(/:\d+(?::\d+)?$/, '');
      if (p.includes('/') && !NO_PATH.test(p) && TOPS.includes(p.split('/')[0]))
        out.push([p.replace(/\/$/, ''), 'path', p]);
    }
  }
  for (const m of line.matchAll(/\]\(([^)\s]+)\)/g)) {
    const to = m[1].replace(/#.*$/, '');
    if (to && !/^(?:[a-z][a-z0-9+.-]*:|\/|\$)|[<>{}*$]/i.test(to)) out.push([join(base, to), 'link', to]);
  }
  return out;
}

export const PAGES = [
  {
    name: 'page-names-exist',
    asks: ['568c622d'],
    counted: true,
    find: (here) => {
      let scripts;
      try {
        scripts = JSON.parse(here.read('package.json')).scripts;
      } catch {} // no package.json to name scripts from
      const own = here.stamp.template?.path === '.'; // a copied page is repaired in the harness, not in a project
      const top = new Set(here.files.map((f) => f.split('/')[0]));
      // no such folder at the top of the project: a path below an inner one
      const inner = (p, f) => !top.has(p.split('/')[0]) && `/${f}/`.includes(`/${p}/`);
      const has = (p) => here.files.includes(p) || here.files.some((f) => f.startsWith(`${p}/`) || inner(p, f));
      // a page of core/ only some projects get, such as solution-refresh.md, has no copy in the harness: it is read there,
      // as if it stood in a project. The pages of angular/ and solution/ name files a project makes.
      const placed = (f) => (own ? f.replace(/^core\//, '') : f);
      // F-173-T96: what git ignores is built and never committed; so is the ledger, unless the settings commit it
      const { workItems } = here.stamp;
      const views = workItems?.enabled && workItems.views !== 'committed' ? ['docs/BACKLOG.md'] : [];
      const built = (paths) =>
        new Set([
          ...views,
          ...(paths.length && here.git
            ? (here.git(['check-ignore', '-z', '--stdin'], paths.join('\0')).stdout ?? '').split('\0').filter(Boolean)
            : []),
        ]);
      const there = (p, file) => has(p) || (placed(file) !== file && STACKS.some((s) => has(`${s}/${p}`)));
      const gone = here.files
        .filter((f) => TELLS.test(placed(f)) && (placed(f) === f || !here.files.includes(placed(f))))
        .filter((f) => own || !(f in (here.stamp.copied ?? {})))
        .flatMap((file) => {
          let fenced = false;
          return here
            .read(file)
            .split('\n')
            .flatMap((line, i) => {
              if (/^\s*(?:```|~~~)/.test(line)) {
                fenced = !fenced;
                return [];
              }
              return named(line, fenced, dirname(placed(file)))
                .filter(([name, kind]) =>
                  kind === 'script' ? scripts && !(name in scripts) : !there(normalize(name), file),
                )
                .filter(([name, kind]) => kind !== 'path' || [...TOPS, ...top].includes(normalize(name).split('/')[0]))
                .map(([name, kind, shown]) => ({
                  file,
                  path: kind === 'script' ? null : normalize(name),
                  what: `line ${i + 1} names ${shown}, which ${kind === 'script' ? 'package.json lacks' : 'is gone'}`,
                }));
            });
        });
      const made = built([...new Set(gone.map((g) => g.path).filter(Boolean))]);
      return gone.filter((g) => !made.has(g.path)).map((g) => [g.file, g.what]);
    },
  },
  {
    name: 'decision-page',
    asks: ['f7974b97'],
    find: (here) => [
      ...here
        .is('A', /^docs\/decisions\/(?!README)[^/]+\.md$/)
        .map((f) => [
          f,
          lacks(here.read(f), {
            'who decided': /decided by|decision[^\n]*\b20\d\d|owner/i,
            'the date': /\b20\d\d-\d\d-\d\d\b/,
            'the rejected options': /reject|alternative|other option|instead of|not chosen|options?\b/i,
          }),
        ])
        .filter(([, missing]) => missing.length)
        .map(([f, missing]) => [f, `the decision does not say ${missing.join(', ')}: npm run new -- decision …`]),
      ...here
        .is('M', /^docs\/decisions\/(?!README)[^/]+\.md$/)
        .filter((f) => {
          const part = (text) =>
            [...text.matchAll(/^## (?:Decision|Rejected options)[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)]
              .map((m) => m[1])
              .join('\n');
          const lost = new Set(here.lost(f).filter((l) => part(here.was(f)).includes(l)));
          return lost.size && !here.added(f).some((l) => /\b20\d\d-\d\d-\d\d\b/.test(l));
        })
        .map((f) => [f, 'a decision is rewritten without a dated line: supersede it, or date the amendment']),
    ],
  },
  {
    name: 'review-report',
    asks: ['b98b4575', 'f7216734', 'e090403e', 'baf49fbb'],
    find: (here) =>
      here.is('A', REPORT).flatMap((f) => {
        const kind = REPORT.exec(f)[1],
          text = here.read(f);
        const missing = lacks(
          text,
          {
            architecture: {
              'the commit it looked at': /\b[0-9a-f]{7,40}\b/,
              'its scope': /scope|looked at|read|paths?|covers/i,
              'what it left out':
                /not (?:done|read|looked|tried|measured|checked|covered|run|in)\b|left out|exclu|limits?/i,
              'its findings': /finding|contradiction|what changed|comparison/i,
              'its decisions': /decision|retain|disposition/i,
              'what is next': /next|proposed steps|steps?\b/i,
            },
            token: {
              'the measured use (work-usage) or rule load': /usage|rule-load|always[- ]loaded|tokens/i,
              'its sources': /https?:\/\/|source/i,
            },
            skills: {
              'an outcome per candidate (project skill, distributable skill, harness proposal, not a skill)':
                /project skill|distributable|harness proposal|not a skill|no (?:new )?skill/i,
            },
          }[kind],
        );
        const answers = column(text, /^(?:disposition)$/i);
        // a review may say that its comparison is still to be made: check:freshness keeps asking for it
        if (kind !== 'skills' && !/comparison\b[^.\n]*\b(?:still open|not (?:done|complete))/i.test(text)) {
          if (!answers.length) missing.push('a table with a Disposition per concept');
          for (const a of answers)
            if (!says(a, 'adopt(?:ed)?|adapt(?:ed)?|reject(?:ed)?|watch|keep|retain') && !/^[—–-]/.test(a))
              missing.push(`adopt, adapt, reject or watch for "${a.slice(0, 30)}"`);
        }
        return missing.length ? [[f, `the report lacks ${missing.join('; ')}`]] : [];
      }),
  },
  {
    name: 'audit-report',
    asks: ['481c251e', '0b37179e'],
    find: (here) => {
      const manifests = here.files.filter((f) => /^docs\/audits\/.*\.audit\.json$/.test(f)).map((f) => here.read(f));
      return [
        ...here.is('A', AUDIT).flatMap((f) => {
          const out = [];
          // its own manifest, or that of the audit it belongs to, which it links
          const known = [f, ...[...here.read(f).matchAll(/\]\(([\w.-]+\.md)\)/g)].map((m) => `docs/audits/${m[1]}`)];
          if (!manifests.some((m) => known.some((k) => m.includes(`"${k}"`))))
            out.push([f, 'an audit without its manifest (<date>-<topic>.audit.json): npm run new -- audit …']);
          for (const cell of column(here.read(f), /^Reference$/i))
            if (!/^[—–-]?$/.test(cell) && !/\b(?:CRE[- ]?)?\d{3}-\d{3}\b|\bv\d+(?:\.\d+)*-/i.test(cell))
              out.push([
                f,
                `the reference "${cell.slice(0, 40)}" is no OpenCRE ID and names no version of its standard`,
              ]);
          return out;
        }),
        ...here
          .is('M', AUDIT)
          .map((f) => [f, rewritten(here.was(f), here.read(f))])
          .filter(([, line]) => line)
          .map(([f, line]) => [
            f,
            `a published audit is not rewritten ("${line.trim().slice(0, 50)}"): add a dated addendum`,
          ]),
        ...here.is('D', AUDIT).map((f) => [f, 'a published audit is not removed']),
      ];
    },
  },
  {
    name: 'audit-baseline',
    asks: ['dd1e680c'],
    counted: true,
    find: (here) => {
      if (here.git(['rev-parse', '--is-shallow-repository']).stdout?.trim() !== 'false') return [];
      const all = here.files
        .filter((f) => /^docs\/audits\/.*\.audit\.json$/.test(f))
        .map((f) => [f, here.parse(here.read(f))?.baseline])
        .filter(([, b]) => /^[0-9a-f]{40}$/.test(b ?? ''));
      if (!all.length) return [];
      const { stdout } = here.git(['cat-file', '--batch-check'], all.map(([, b]) => `${b}\n`).join(''));
      return all
        .filter((_, i) => !/ commit \d+$/.test(stdout.split('\n')[i]))
        .map(([f, b]) => [f, `its baseline ${b.slice(0, 12)} is no commit of this repository`]);
    },
  },
  {
    name: 'doc-length',
    asks: ['a93e2fbd'],
    counted: true,
    find: (here) =>
      // the style guide is a reference that people search, no page to enter by
      TOP.filter((f) => here.files.includes(f))
        .map((f) => [f, here.read(f).trimEnd().split('\n').length - 200])
        .filter(([, over]) => over > 0)
        .map(([f, over]) => [f, 'over 200 lines: an entry page is short and links the rest', over]),
  },
  {
    name: 'doc-shipped-only',
    asks: ['5210a3f5'],
    counted: true,
    find: (here) =>
      TOP.filter((f) => here.files.includes(f)).flatMap((f) => {
        const text = here
          .read(f)
          .split('<!--')
          .map((part, i) => (i ? part.split('-->').slice(1).join('-->') : part))
          .join('')
          .replace(/```[\s\S]*?```/g, '');
        return [
          ...(text.match(ID) ?? []).map((id) => [
            f,
            `it names ${id}: a guide says what is there, the backlog what is planned`,
          ]),
          ...(text.match(/^.*\b(?:not yet (?:shipped|built|available)|coming soon)\b.*$/gim) ?? []).map((l) => [
            f,
            `it lists what is not there yet: ${l.trim().slice(0, 50)}`,
          ]),
        ];
      }),
  },
  {
    name: 'own-folder-path',
    asks: ['d69906fe'],
    counted: true,
    find: (here) => {
      const { stdout } = here.git(['grep', '-IEo', '--untracked', '-e', '(/Users|/home)/[A-Za-z0-9._<>$*{}-]+/']);
      return (stdout ?? '')
        .split('\n')
        .map((l) => /^(.*?):\/(?:Users|home)\/([^/]+)\/$/.exec(l))
        .filter(
          (m) =>
            m && !ANYBODY.test(m[2]) && m[1] !== 'docs/instruction-counts.json' && !(m[1] in (here.stamp.copied ?? {})),
        )
        .map(([, f]) => [f, "a path into one person's folder: write ~, or a path from the repository"]);
    },
  },
  {
    name: 'skill-source',
    asks: ['0a678f2c', '7c428447', 'c3b05b50'],
    counted: true,
    find: (here) => {
      const skills = here.files.filter((f) => /^(?:\.claude\/|\.agents\/|\.codex\/)?skills\/[^/]+\/SKILL\.md$/.test(f));
      return skills.flatMap((f) => {
        const text = here.read(f),
          name = f.split('/').at(-2);
        if (name === 'apply-harness' && !here.template)
          return [[f, 'a copy of the harness skill goes stale: read it in the harness']];
        // a skill that is somebody else's: it names a package, a repository or an address it comes from
        // or it has its user install a package of one version
        const from =
          /^\s*(?:source|upstream|homepage|repository):\s*\S+/im.test(text.split(/^---$/m)[1] ?? '') ||
          /\b(?:npx|npm (?:i|install|exec|x)|pnpm (?:add|dlx)|pip3? install)\b[^\n]*[\w/-]+(?:@|==)\d+\.\d/.test(text);
        if (!from) return [];
        const review = here.files
          .filter((g) => /^docs\/(?:agents|reviews)\/.*\.md$/.test(g) && here.read(g).includes(name))
          .map(here.read)
          .join('\n');
        const missing = lacks(`${text}\n${review}`, {
          'its version': /\b\d+\.\d+\.\d+\b|\b[0-9a-f]{40}\b/,
          'the day of its review': /review\w*[^\n]*\b20\d\d-\d\d-\d\d\b/i,
          'its limits': /limits?/i,
          'what to do without it (fallback)': /fallback|without it/i,
          'the AST IDs checked': /\bAST\d\d\b/,
        });
        return missing.length ? [[f, `an outside skill whose review does not say ${missing.join(', ')}`]] : [];
      });
    },
  },
  {
    name: 'outside-skill-command',
    asks: ['825d90c3'],
    counted: true,
    find: (here) =>
      here.files
        .filter(
          (f) =>
            /(?:^package\.json|\.(?:sh|ya?ml|mjs|cjs|js|ts))$/.test(f) &&
            !/(?:^|\/)(?:tests?\/|test-)|(?:^|\/)instruction-pages\.mjs$/.test(f),
        )
        .flatMap((f) =>
          (here.read(f).match(/\bnpx\b[^\n]*\bmodern-web-guidance\b[^\n]*/g) ?? [])
            .filter((l) => /@latest|guidance\s+(?:install|update|remove)\b/.test(l) || !/--telemetry=false/.test(l))
            .map(() => [f, 'modern-web-guidance runs pinned and with --telemetry=false']),
        ),
  },
  {
    name: 'printed-token',
    asks: ['58b31026'],
    counted: true,
    find: (here) =>
      here.files
        .filter(
          (f) => /(?:^package\.json|\.(?:sh|ya?ml|mjs|cjs|js|ts))$/.test(f) && !/(?:^|\/)(?:tests?\/|test-)/.test(f),
        )
        .flatMap((f) =>
          here
            .read(f)
            .split('\n')
            .filter(
              (l) =>
                /(?:\becho\b|\bprintf\b)[^|>#]*\$\{?(?:GH|GITHUB)_TOKEN\b[^|>]*$/.test(l) ||
                /\bconsole\.\w+\([^)]*process\.env\.(?:GH|GITHUB)_TOKEN\b/.test(l),
            )
            .map(() => [f, 'it prints a GitHub token']),
        ),
  },
  {
    name: 'impact-page',
    asks: ['e58ccdf7'],
    counted: true,
    find: (here) => {
      const page = here.stamp.impactPage ?? 'docs/agents/impact-map.md';
      if (!here.files.includes(page) || !here.files.includes('tools/impact-map.mjs')) return [];
      const run = spawnSync(process.execPath, ['tools/impact-map.mjs', '--check'], {
        cwd: here.root,
        encoding: 'utf8',
      });
      return run.status === 0 ? [] : [[page, 'it is not what .harness.json says: node tools/impact-map.mjs']];
    },
  },
  {
    name: 'held-out-scenario',
    asks: ['710d0c1b'],
    find: (here) => {
      const tool = here.template ? 'core/tools/behaviour.mjs' : 'tools/behaviour.mjs';
      if (here.changed.get(tool) !== 'M') return [];
      const before = here.parse(here.was('.harness.json') ?? '')?.behaviour?.heldOut ?? [];
      const now = here.stamp.behaviour?.heldOut ?? [];
      const scenario = (text, id) => {
        const at = text.search(new RegExp(`\\bid: '${id}'`));
        const end = at < 0 ? -1 : text.slice(at + 4).search(/\n {2}\},?\n|\bid: '/);
        return at < 0 ? '' : text.slice(at, end < 0 ? undefined : at + 4 + end);
      };
      return before
        .filter((id) => now.includes(id) && scenario(here.was(tool), id) !== scenario(here.read(tool), id))
        .map((id) => [
          tool,
          `the held-out scenario ${id} is edited: take it out of behaviour.heldOut, it no longer judges`,
        ]);
    },
  },
  {
    name: 'bounded-tests',
    asks: ['306550f5'],
    counted: true,
    find: (here) =>
      Object.entries(here.parse(here.read('package.json'))?.scripts ?? {})
        .filter(
          ([, command]) => /\bnode\b[^&|;]* --test(?=\s|$)/.test(command) && !/--test-timeout[= ]\d/.test(command),
        )
        .map(([name]) => [
          'package.json',
          `${name} runs node --test without --test-timeout=<ms>: a test that hangs never ends`,
        ]),
  },
  {
    name: 'one-run-per-head',
    asks: ['c711baa7', '2d41491d'],
    counted: true,
    find: (here) => {
      const main = here.stamp.defaultBranch ?? 'main';
      return workflows(here).flatMap(({ file, events, on, text }) => {
        const out = [];
        if (events.includes('pull_request_target')) out.push([file, 'pull_request_target gives a stranger our token']);
        if (events.includes('pull_request') && events.includes('push') && !/\b(?:branches|tags):/.test(on.push ?? ''))
          out.push([file, 'a push and its pull request both run it: limit push to the default branch']);
        const base = /branches:\s*(?:\[([^\]]*)\]|((?:\n\s*- .*)+))/.exec(on.pull_request ?? '');
        const names = (base?.[1] ?? base?.[2] ?? '').match(/[\w./*-]*\w[\w./*-]*/g) ?? [];
        if (
          /\bpassed-tree\.mjs/.test(text) &&
          events.includes('pull_request') &&
          (names.length !== 1 || names[0] !== main)
        )
          out.push([file, `it skips what a pull request passed, so pull_request names only ${main} in branches`]);
        return out;
      });
    },
  },
  {
    name: 'full-marker',
    asks: ['4dcd8ada', '6485c7d3', 'a120e2f8', 'c711baa7'],
    counted: true,
    find: (here) => {
      const full = here.stamp.verification?.fullJob;
      const flows = workflows(here);
      return flows.flatMap((flow) => {
        const { file, text, jobs } = flow;
        const out = [];
        const group =
          /^concurrency:\s*\n((?:[ \t]+.*\n?)+)/m.exec(text)?.[1] ?? /^concurrency:\s*(\S.*)$/m.exec(text)?.[1] ?? '';
        if (
          /cancel-in-progress:\s*(?:true|\$)/.test(group) &&
          !/github\.(?:ref|head_ref|event\.pull_request|run_id|sha)/.test(group)
        )
          out.push([file, "its concurrency group names no branch, so one pull request cancels another's checks"]);
        const marker = jobs.find(
          (j) =>
            full &&
            (j.name === full ||
              new RegExp(`^\\s+name:\\s*["']?${full.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']?\\s*$`, 'm').test(
                j.head,
              )),
        );
        if (marker) {
          const all = `${marker.head}\n${marker.steps.join('\n')}`;
          const of = new Map(jobs.map((j) => [j.name, needs(j)]));
          const under = (name, seen = new Set()) => {
            for (const n of of.get(name) ?? []) if (!seen.has(n)) under(n, seen.add(n));
            return seen;
          };
          const covered = under(marker.name);
          if (!covered.size) out.push([file, `${full} waits on no job, so it says nothing about the full suite`]);
          // a job after it, or one that only stands for the same jobs, has nothing of its own to say
          const stands = (j) =>
            needs(j).length &&
            needs(j).every((n) => covered.has(n)) &&
            /needs\.[\w*-]+\.result/.test(j.steps.join('\n'));
          for (const j of jobs)
            if (covered.size && j !== marker && !covered.has(j.name) && !under(j.name).has(marker.name) && !stands(j))
              out.push([file, `${full} says nothing about ${j.name}: name it in needs`]);
          if (/if:.*always\(\)/.test(marker.head) && !/needs\.\*\.result|toJSON\(needs\)/.test(all))
            for (const n of needs(marker))
              if (!all.includes(`needs.${n}.result`))
                out.push([file, `${full} runs always() and never reads the result of ${n}`]);
          // the full suite also runs by hand and by the clock: this workflow, or one that calls it
          const callers = flows.filter((f) => f === flow || f.text.includes(`uses: ./${file}`));
          for (const [event, who] of [
            ['workflow_dispatch', 'a person can start'],
            ['schedule', 'a schedule starts'],
          ])
            if (!callers.some((f) => f.events.includes(event)))
              out.push([file, `the full suite is in no workflow that ${who} (${event})`]);
        }
        if (!full && /\bpassed-tree\.mjs/.test(text) && /uses:\s*["']?\.\/|>>\s*"?\$\{?GITHUB_ENV/.test(text))
          out.push([file, 'a local action or GITHUB_ENV can choose what runs: name verification.fullJob']);
        return out;
      });
    },
  },
  {
    name: 'planner-step',
    asks: ['731e3419', '7cf46663'],
    counted: true,
    find: (here) => {
      const main = here.stamp.defaultBranch ?? 'main';
      return workflows(here).flatMap((flow) => {
        const out = [];
        const say = (what) => out.push([flow.file, what]);
        for (const { job, step, i } of running(flow, 'verification.mjs').filter(({ step }) =>
          /--github-output/.test(step),
        )) {
          if (!/continue-on-error:\s*true/.test(step)) say('the plan step needs continue-on-error: true');
          if (!new RegExp(`git show "?origin/(?:${main}|\\$)`).test(step))
            say(`the plan step runs its own copy of the planner, not origin/${main}'s`);
          if (!job.steps.slice(0, i).some((s) => /fetch-depth:\s*0/.test(s)))
            say('the plan step needs the whole history: fetch-depth: 0');
          if (job.steps.slice(0, i).some((s) => /\brun:.*\b(?:npm|pnpm|yarn) (?:ci|install|run)\b/.test(s)))
            say('the plan step comes before any step that writes a file');
        }
        for (const { job, step } of running(flow, 'passed-tree.mjs')) {
          if (!/continue-on-error:\s*true/.test(step)) say('the tree step needs continue-on-error: true');
          if (!/git show "?HEAD\^1:/.test(step))
            say('the tree step runs its own copy, not the one before the merge (git show HEAD^1:…)');
          if (!/GH_TOKEN/.test(`${step}\n${job.head}`)) say('the tree step needs GH_TOKEN');
          if (!/if:.*push/.test(step) && !/if:.*push/.test(job.head)) say('the tree step runs on pushes only');
        }
        for (const job of flow.jobs)
          if (/^\s+if:.*records_only/m.test(job.head))
            say(`${job.name}: the condition goes on its steps, so the required check still reports`);
        return out;
      });
    },
  },
];
