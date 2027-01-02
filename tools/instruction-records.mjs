// F-173-T26: what the pages about records and steps ask (docs/backlog/, docs/agents/parallel-work*.md) and a script can
// see. Copied from the project harness `core/tools/`; check-instructions.mjs runs these rules and says what `counted` is.
// `asks` are the instructions a rule answers (tools/rules-enforced.json, "procedures").
import { byBot } from './finished-steps.mjs';
import { closingProblems } from './repair-lines.mjs';

const DONE = ['verified', 'closed'];
const OPEN = ['planned', 'ready'];
const words = (text, n) => (String(text ?? '').match(/\p{L}{2,}/gu) ?? []).length >= n;
// the failing test comes first: its commit says so with its prefix, or in these words
const FIRST = /^test(?:\([^)]*\))?!?:|\bfailing first\b/i;
// a line that says its step is done. What it says of something else (another pull request, a dialog) is no closing, and
// neither is a line that also names what is left; the first three forms leave nothing to name
const REASON =
  '(?:superseded|done|built|completed?|fixed|verified|resolved|met|(?:an? )?duplicate|obsolete|cancelled|replaced|no longer needed|not needed)';
const DONE_LINE = [
  /(?:^|[.:;)] )Nothing (?:remains|(?:is )?left)(?: to (?:check|verify|do))?\.?$/,
  /^(?:20\d\d-\d\d-\d\d,? )?closed(?:[:.;]|$)/i,
  /[.;] Closed\.?$/,
];
const SAYS_CLOSED = new RegExp(
  `(?:^|[.:;,)] |^20\\d\\d-\\d\\d-\\d\\d )(?:closed as ${REASON}|superseded by)\\b|(?<!\\b(?:after|before|once|when|until|if) )\\b(?:the|this) step (?:is|was) (?:closed|superseded)\\b|\\bnothing (?:else |more )?(?:remains|(?:is )?left)(?: to (?:check|verify|do))?(?=[.;]|$)|\\b(?:the|this) step can be closed(?=[.;]|$)`,
  'i',
);
const NAMES_REST = /\b(?:still|remains?|missing|(?:kept|stays) (?:implemented|open)|waits? for|left:)/i;
// "no test is missing" and "nothing remains" name nothing that is left
const NOTHING = /\b(?:no|nothing|none)\b[^.;:,]{0,40}?\b(?:remains?|missing)\b/gi;
const saysDone = (l) =>
  DONE_LINE.some((re) => re.test(l)) || (SAYS_CLOSED.test(l) && !NAMES_REST.test(l.replace(NOTHING, '')));
const day = (text) => /\b20\d\d-\d\d-\d\d\b/.test(text);
/** Each step file this branch adds or changes: as it was (null for a new one) and as it is. */
const steps = (here) =>
  [...here.is('A', /\.json$/), ...here.is('M', /\.json$/)]
    .filter((f) => f.startsWith(`${here.tasksDir}/`))
    .map((file) => ({ file, was: here.parse(here.was(file) ?? ''), is: here.parse(here.read(file)) }))
    .filter((s) => s.is);
const archives = (here) => here.files.filter((f) => /^docs\/archive\/backlog-\d{4}\.md$/.test(f));
const archived = (here, id) =>
  archives(here)
    .flatMap((f) => here.read(f).split(/^(?=### )/m))
    .find((b) => new RegExp(`^### \\S*?${id}(?![\\w-])`).test(b));
const opened = (here, file, text) =>
  file.endsWith('.json') ? here.parse(text)?.opened : /^\| Opened \| *(\S+) *\|/m.exec(text)?.[1];
const recordFiles = (here, re = /\.md$/) =>
  here.files.filter((f) => f.startsWith(`${here.recordsDir}/`) && /\/[BF]-\d+\.\w+$/.test(f) && re.test(f));
const section = (text, name) =>
  new RegExp(`^## ${name}[ \\t]*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm').exec(text ?? '')?.[1] ?? '';

/** Each bug record this branch closes, as [file, id, its text]: new in an archive, or closed in its place (F-154-T02). */
function closedBugs(here) {
  const blocks = (text) =>
    (text ?? '')
      .split(/^(?=#{2,3} )/m)
      .map((b) => b.trim())
      .filter((b) => /^### \S*?B-\d+/.test(b));
  const changed = [...here.changed.keys()].filter((f) => /^docs\/archive\/backlog-\d{4}\.md$/.test(f));
  const count = (list) => Map.groupBy(list, (b) => /B-\d+/.exec(b)[0]);
  // an entry may move to another archive, and an old one may get a dated note: only one more of its ID is a closing
  const before = count(changed.flatMap((f) => blocks(here.was(f))));
  const now = count(changed.flatMap((f) => blocks(here.read(f))));
  const moved = [...now]
    .filter(([id, list]) => list.length > (before.get(id)?.length ?? 0))
    .map(([id, list]) => {
      const text = list.findLast((b) => !before.get(id)?.includes(b)) ?? list.at(-1);
      return [changed.find((f) => here.read(f).includes(text)), id, text];
    });
  const notes = `${here.recordsDir.replace(/[^/]+$/, '')}notes`;
  const inPlace = here.records
    .filter((r) => /^B-\d+$/.test(r.id) && r.status === 'closed' && here.changed.has(r.file))
    .filter((r) => here.parse(here.was(r.file) ?? '')?.status !== 'closed')
    .map((r) => {
      const own = here.files.filter((f) => f === r.file.replace(/json$/, 'md') || f.startsWith(`${notes}/${r.id}/`));
      return [r.file, r.id, own.map(here.read).join('\n\n')];
    });
  return [...moved, ...inPlace];
}

/** A record's Markdown without its code, and each table row that a blank line or a missing head cuts off. */
const plain = (text) => text.replace(/^ {0,3}(`{3,}|~{3,})[\s\S]*?^ {0,3}\1.*$/gm, '').replace(/`[^`\n]*`/g, '');
function brokenTables(text) {
  const lines = plain(text).split('\n');
  const row = (l) => /^\s*\|.*\|\s*$/.test(l ?? '');
  return lines.filter((l, i) => row(l) && !row(lines[i - 1]) && !/^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? ''));
}
/** Its local links that lead to no file. */
function deadLinks(here, file) {
  const known = new Set(here.files);
  const from = file.split('/').slice(0, -1);
  return [...plain(here.read(file)).matchAll(/\]\(\s*<?([^)>\s#?]+)[^)]*\)/g)]
    .map(([, url]) => url)
    .filter((url) => !/^(?:[a-z][a-z\d+.-]*:|\/|\{)/i.test(url))
    .filter((url) => {
      const at = [...from];
      for (const part of decodeURI(url).split('/'))
        if (part === '..') at.pop();
        else if (part && part !== '.') at.push(part);
      const path = at.join('/');
      return !known.has(path) && !here.files.some((f) => f.startsWith(`${path}/`)) && path !== 'docs/BACKLOG.md';
    });
}

// F-173-T54: a step of a queue job (code, docs, research, or no category yet) that is open and larger than the limit
const JOB_KINDS = ['code', 'docs', 'research'];
const LIST = 'docs/instruction-counts.json';
const stepHours = (here) => (Number.isFinite(here.stamp.rules?.stepHours?.limit) ? here.stamp.rules.stepHours : null);
const tooLarge = (t, limit) =>
  OPEN.includes(t.status) && (!t.category || JOB_KINDS.includes(t.category)) && (t.effort?.agentHours ?? 0) > limit;

export const RECORDS = [
  {
    name: 'step-hours',
    asks: ['859b6b2c'],
    counted: true,
    find: (here) => {
      const setting = stepHours(here);
      if (!setting) return null;
      return here.tasks
        .filter((t) => tooLarge(t, setting.limit))
        .map((t) => {
          const n = t.effort.agentHours;
          return [
            t.file,
            `${t.id} has ${n} h, over the ${setting.limit} h a queue job finishes: split it with npm run new -- step <record> … once for each part, the first part under this ID with fewer hours`,
            n,
          ];
        });
    },
  },
  {
    name: 'step-hours-list',
    asks: [],
    find: (here) => {
      const setting = stepHours(here);
      if (!setting)
        return here.stamp.rules?.stepHours
          ? [['.harness.json', 'rules.stepHours.limit is no number, so no step is looked at']]
          : null;
      const listed = Object.keys(here.parse(here.read(LIST))?.['step-hours'] ?? {});
      return [
        ...(setting.measure
          ? []
          : [['.harness.json', 'rules.stepHours has a limit and no measure: write beside it what the limit rests on']]),
        ...listed
          .filter((f) => !here.tasks.some((t) => t.file === f && tooLarge(t, setting.limit)))
          .map((f) => [
            LIST,
            `${f} excuses nothing: it is not over ${setting.limit} h any more; node tools/check-instructions.mjs --write`,
          ]),
      ];
    },
  },
  {
    name: 'record-kept',
    asks: ['6a051dce', 'd0f6d97e'],
    find: (here) =>
      here
        .is('D', /\/[BF]-\d+\.(?:json|md)$/)
        .filter((f) => f.startsWith(`${here.recordsDir}/`))
        .filter((f) => !here.files.includes(f.replace(/\.\w+$/, '.json')))
        .filter((f) => !archived(here, /([BF]-\d+)\.\w+$/.exec(f)[1]))
        .map((f) => [f, 'this branch drops the record, and no archive has it: keep both sides of a merge']),
  },
  {
    name: 'opened-kept',
    asks: ['121f96e7', '0fbf2af6', '8029b512'],
    find: (here) =>
      [...here.changed.keys()]
        .filter((f) => f.startsWith(`${here.recordsDir}/`) && here.files.includes(f))
        .flatMap((f) => {
          const id = /([BF]-\d+)\.\w+$/.exec(f)?.[1];
          const old =
            here.was(f) === null ? opened(here, '.md', archived(here, id) ?? '') : opened(here, f, here.was(f));
          const is = opened(here, f, here.read(f));
          return old && is && old !== is ? [[f, `opened was ${old} and is ${is}: it keeps its first date`]] : [];
        }),
  },
  {
    name: 'frozen-archive',
    asks: ['6f6c59ac', 'f0a12ff5'],
    find: (here) => [
      ...[...here.changed.keys()]
        .filter((f) => /^docs\/archive\/evidence-\d{4}\.md$/.test(f) && here.added(f).length)
        .map((f) => [f, "it is frozen: evidence goes in the step's evidence field"]),
      ...[...here.changed.keys()]
        .filter((f) => /^docs\/archive\/[^/]+\/.*\.md$/.test(f) && !f.endsWith('/README.md') && here.lost(f).length)
        .filter((f) =>
          here.lost(f).some((l) => !here.files.some((g) => g.startsWith('docs/archive/') && here.read(g).includes(l))),
        )
        .map((f) => [f, `an archive only grows, and this one lost "${here.lost(f)[0].trim().slice(0, 60)}"`]),
    ],
  },
  {
    name: 'note-in-its-file',
    asks: ['516df9db'],
    find: (here) =>
      here
        .is('M', /\.md$/)
        .filter((f) => f.startsWith(`${here.recordsDir}/`) && here.files.includes(f.replace(/\.md$/, '.json')))
        .filter((f) => {
          const old = new Set(section(here.was(f), 'Notes').split('\n'));
          return section(here.read(f), 'Notes')
            .split('\n')
            .some(
              (l) =>
                day(l.slice(0, 20)) && !old.has(l) && ![...old].some((o) => o && o.slice(0, 24) === l.slice(0, 24)),
            );
        })
        .map((f) => [f, 'a new note is a file of its own: npm run new -- note <ID> --text …']),
  },
  {
    name: 'record-size',
    asks: ['c0ea7df0'],
    counted: true,
    find: (here) => {
      const most = here.stamp.rules?.budgets?.record ?? 1500;
      return recordFiles(here)
        .map((f) => [f, Math.ceil(here.read(f).length / 4) - most])
        .filter(([, over]) => over > 0)
        .map(([f, over]) => [f, `over its ${most} tokens: move old evidence to the step it proves`, over]);
    },
  },
  {
    name: 'record-links',
    asks: ['b4221189', '07bd4445'],
    counted: true,
    find: (here) => {
      let log;
      const merged = (n) =>
        (log ??= here.base ? (here.git(['log', '--format=%s', here.base]).stdout ?? '') : '').match(
          new RegExp(`(?:pull request |\\()#${n}\\b`),
        );
      return recordFiles(here).flatMap((f) => [
        ...deadLinks(here, f).map((url) => [f, `the link ${url} leads nowhere`]),
        ...brokenTables(here.read(f)).map((l) => [f, `a table row stands alone: ${l.trim().slice(0, 50)}`]),
        ...[...here.read(f).matchAll(/\bclose[sd]? (?:it )?when (?:PR )?#(\d+) merges\b/gi)]
          .filter(([, n]) => merged(n))
          // it turned true when #n merged, not by a change here
          .map(([, n]) => [f, `#${n} has merged, and the record still waits for it`, 'warn']),
      ]);
    },
  },
  {
    // what was so before is work-items check's to name: a warning, for two pull requests can each close one of the last two
    name: 'record-of-closed-steps',
    asks: ['ee0af048'],
    find: (here) => {
      const of = Map.groupBy(here.tasks, (t) => t.parent);
      const closed = steps(here).filter(({ was, is }) => is.status === 'closed' && was?.status !== 'closed');
      return here.records
        .filter((r) => of.get(r.id)?.every((t) => t.status === 'closed'))
        .map((r) => [r, closed.filter(({ is }) => is.parent === r.id)])
        .filter(([, here]) => here.length)
        .map(([r, here]) => [
          r.file,
          'every step is closed, and the record is open: close it, or add the step that is left',
          here.every(({ is }) => byBot(is)) ? 'warn' : 'refuse',
        ]);
    },
  },
  {
    // F-173-T58: a merge alone closes no repair
    name: 'repair-closed',
    asks: ['277a21d0'],
    find: (here) =>
      closedBugs(here).flatMap(([file, id, text]) => {
        const said = here.tasks
          .filter((t) => t.parent === id)
          .flatMap((t) => [t.acceptance, t.evidence, t.history])
          .flatMap((list) => (Array.isArray(list) ? list : []))
          .map((e) => String(e?.text ?? e));
        const all = [text, ...said].join('\n\n');
        if (words(/\bNo repair: *([^\n]*)/.exec(all)?.[1], 3)) return [];
        return closingProblems(all).map((p) => [
          file,
          `${id} closes without its proof (docs/backlog/closure.md): ${p}`,
        ]);
      }),
  },
  {
    name: 'estimate-kept',
    asks: ['fc340dac', 'bef364f9'],
    find: (here) =>
      steps(here).flatMap(({ file, was, is }) => {
        const out = ['baselineAgentHours', 'baselineDays']
          .filter((k) => was?.effort?.[k] !== undefined && was.effort[k] !== is.effort?.[k])
          .map((k) => [file, `effort.${k} was ${was.effort[k]} and is ${is.effort?.[k] ?? 'gone'}: set once`]);
        const e = is.effort ?? {};
        const told =
          e.actualAgentHours !== undefined ||
          e.actualDays !== undefined ||
          byBot(is) ||
          /No actual:|cancel|supersed/i.test(`${e.basis} ${(is.acceptance ?? []).join(' ')}`);
        if (is.status === 'closed' && was && was.status !== 'closed' && is.effort && !told)
          out.push([
            file,
            'closed without what it took: effort.actualAgentHours, or "No actual: <reason>" in its basis',
          ]);
        return out;
      }),
  },
  {
    // B-236: it stays in the list of steps that wait for a check, though the check was made
    name: 'closed-in-words',
    asks: ['5fe3b82e'],
    find: (here) => {
      const lines = (t) =>
        [t.acceptance, t.evidence, t.history]
          .flatMap((list) => (Array.isArray(list) ? list : []))
          .map((e) => String(e?.text ?? e));
      return steps(here)
        .filter(({ was, is }) => was?.status === 'implemented' && is.status === 'implemented')
        .map(({ file, was, is }) => {
          const old = new Set(lines(was));
          const fresh = lines(is).filter((l) => !old.has(l));
          return [file, fresh.find(saysDone)];
        })
        .filter(([, said]) => said)
        .map(([file, said]) => [
          file,
          `"${said.slice(0, 60)}" says it is done, and its status stays implemented: close the step, or write what is left and who does it`,
        ]);
    },
  },
  {
    name: 'bug-test-first',
    asks: ['a66403e4'],
    find: (here) => {
      const finished = steps(here).filter(
        ({ was, is }) =>
          /^B-/.test(is.id) &&
          ['implemented', ...DONE].includes(is.status) &&
          !['implemented', ...DONE].includes(was?.status),
      );
      if (!finished.length) return [];
      const commits = (
        here.git(['log', '--reverse', '--no-merges', '--name-only', '--format=%x01%s', `${here.base}..HEAD`]).stdout ??
        ''
      )
        .split('\x01')
        .slice(1)
        .map((c) => c.split('\n').filter(Boolean))
        .map(([subject = '', ...files]) => ({ subject, files }));
      const isTest = (f) => /(?:^|\/)(?:tests?|e2e|specs?|__tests__)\/|[._-](?:test|spec|e2e)\.|(?:^|\/)test-/i.test(f);
      const code = (f) => /\.(?:[cm]?[jt]sx?|html|s?css|py|go|rs|sh)$/.test(f) && !isTest(f);
      return finished.flatMap(({ file, is }) => {
        const text = JSON.stringify(is);
        if (/No test:/.test(text)) return [];
        const named = (text.match(/[\w@./-]+\.[cm]?[jt]sx?\b/g) ?? []).filter((p) => isTest(p) && here.changed.has(p));
        const touching = commits.filter((c) => named.some((p) => c.files.includes(p)));
        // a commit that says it is the failing test may touch a page the test needs
        const first = (c) => !c.files.some(code) || FIRST.test(c.subject);
        const said = commits.some((c) => c.subject.includes(is.parent) && FIRST.test(c.subject));
        return !touching.length || said || touching.some(first)
          ? []
          : [[file, `${is.id}: ${named[0]} came with its repair: commit the failing test first, on its own`]];
      });
    },
  },
  {
    name: 'mock-named',
    asks: ['8de1e4ee'],
    counted: true,
    find: (here) => {
      const folders = new Set(here.files.map((f) => /^(docs\/design\/[^/]+)\//.exec(f)?.[1]).filter(Boolean));
      const said = here.files
        .filter(
          (f) =>
            f.startsWith('docs/') &&
            !f.startsWith('docs/design/') &&
            /\.(?:md|json)$/.test(f) &&
            f !== 'docs/instruction-counts.json',
        )
        .map(here.read)
        .join('\n');
      return [...folders]
        .filter((d) => !said.includes(`${d.slice(5)}/`))
        .map((d) => [d, 'no record or page names this folder of a mock']);
    },
  },
  {
    name: 'mock-owner-check',
    asks: ['20ad55f5'],
    counted: true,
    find: (here) => {
      const of = Map.groupBy(here.tasks, (t) => t.parent);
      return here.records
        .filter((r) => r.mock && of.get(r.id)?.some((t) => t.capabilities?.includes('ui')))
        .filter((r) => !of.get(r.id).some((t) => t.effort?.ownerKind || t.category === 'owner-check'))
        .map((r) => [r.file, 'a mock and no last step in which the owner compares the build with it']);
    },
  },
  {
    name: 'step-area',
    asks: ['68635a3c'],
    counted: true,
    find: (here) => {
      const areas = here.parse(here.read('docs/areas.json'))?.areas?.map?.((a) => a.id) ?? [];
      if (!areas.length) return [];
      return here.tasks
        .filter((t) => OPEN.includes(t.status) && !(t.areas?.length && t.areas.some((a) => areas.includes(a))))
        .map((t) => [t.file, `an open step names an area of docs/areas.json (${t.areas?.join(', ') || 'none here'})`]);
    },
  },
  {
    name: 'page-after-code',
    asks: ['8fb19625'],
    counted: true,
    find: (here) => {
      const of = new Map(here.tasks.map((t) => [t.id, t]));
      return here.tasks
        .filter((t) => OPEN.includes(t.status) && t.ownerLink && t.effort?.ownerKind === 'procedure')
        .filter((t) => (t.dependsOn ?? []).some((d) => of.has(d) && OPEN.includes(of.get(d).status)))
        .map((t) => [t.file, `${t.id} has its page before the steps it waits on are built: they write it`]);
    },
  },
  {
    name: 'broad-claim',
    asks: ['0868783b'],
    counted: true,
    find: (here) =>
      here.tasks
        .filter((t) => OPEN.includes(t.status))
        .map((t) => [t, (t.resources ?? []).filter((r) => /^(?:[^/*:]+|docs\/work\/(?:records|tasks))\/\*\*$/.test(r))])
        .filter(
          ([t, broad]) => broad.length && !words(/Whole folder:([^\n]*)/.exec((t.escalation ?? []).join('\n'))?.[1], 3),
        )
        .map(([t, broad]) => [
          t.file,
          `${broad.join(', ')} holds every other step back: name the files, or say why in escalation ("Whole folder: …")`,
        ]),
  },
  {
    name: 'agents-md-claim',
    asks: ['43bc57bc'],
    find: (here) => {
      const reconcile = here.parse(here.was('.harness.json') ?? '')?.version !== here.stamp.version;
      if (here.changed.get('AGENTS.md') !== 'M' || reconcile) return [];
      const worked = steps(here).filter(({ was, is }) => (is.prs?.length ?? 0) > (was?.prs?.length ?? 0));
      if (!worked.length || worked.some(({ is }) => is.resources?.includes('contract:agents-md'))) return [];
      return [
        [worked[0].file, 'this branch edits AGENTS.md, and none of its steps lists contract:agents-md in resources'],
      ];
    },
  },
];
