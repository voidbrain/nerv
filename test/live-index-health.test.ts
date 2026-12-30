// F-166-T02: the Workshop's Summary tab reads the coordinator's `project_health` read tool (coordinator:F-033-T09):
// fake coordinator index (streamable HTTP MCP) -> real tools process -> GET /api/live-index/health -> projects.
// Neutral invented data.
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { fingerprint } from '../src/mcp.ts';
import { ProcessClient } from '../src/process-client.ts';
import { readLiveIndexHealth } from '../src/runtime-tools.ts';
import {
  bricksBehind,
  versionMark,
  procedureCell,
  procedureColumns,
  projectProcedures,
  readHealthAnswer,
  optInColumns,
  solutionGuide,
  summaryRows,
} from '../src/workshop-health.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const TOOL = {
  name: 'project_health',
  description: 'Per repository: harness version, last audit and each periodic review against its interval.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false },
};
const PROJECTS = [
  {
    repo: 'beta',
    harnessVersion: '11.1.0',
    lastAudit: '2026-12-02',
    reviews: [
      { kind: 'audit', last: '2026-12-02', days: 7, due: '2026-12-09', overdue: false },
      { kind: 'token', last: null, days: 30, due: null, overdue: true },
    ],
  },
  { repo: 'gamma', harnessVersion: null, lastAudit: null, reviews: [] },
];
const SOLUTION = {
  repo: 'delta',
  activities: [
    {
      kind: 'cross-project-audit',
      trigger: 'event',
      last: '2026-11-30',
      next: null,
      state: 'fine',
      evidence: 'docs/audits/2026-11-30-cross-project.md',
    },
    { kind: 'gap-review', trigger: 'event', last: '2026-12-05', next: null, state: 'due', evidence: null, gaps: 3 },
  ],
};

function fakeIndex(extra: Record<string, unknown> = {}): Promise<Server> {
  const s = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const m = JSON.parse(raw);
      if (m.id === undefined) return res.writeHead(202).end();
      const json = (result: unknown) =>
        res.setHeader('content-type', 'application/json').end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
      if (m.method === 'initialize') return json({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
      if (m.method === 'tools/list') return json({ tools: [TOOL] });
      const a = {
        version: 1,
        snapshot: new Date().toISOString(),
        updated: [],
        unknown: [],
        projects: PROJECTS,
        solution: SOLUTION,
        ...extra,
      };
      json({ content: [{ type: 'text', text: JSON.stringify(a) }], structuredContent: a });
    });
  });
  return new Promise((done) => s.listen(0, '127.0.0.1', () => done(s)));
}

describe('F-166-T02 project_health answers are read only in the contract shape', () => {
  it('reads projects and their reviews and refuses malformed answers', () => {
    assert.deepEqual(readHealthAnswer({ version: 1, projects: PROJECTS }), { projects: PROJECTS });
    for (const bad of [
      null,
      {},
      { version: 1, projects: 'no' },
      { version: 1, projects: [{ repo: '../x', harnessVersion: null, lastAudit: null, reviews: [] }] },
      { version: 1, projects: [{ repo: 'a', harnessVersion: 3, lastAudit: null, reviews: [] }] },
      {
        version: 1,
        projects: [{ repo: 'a', harnessVersion: null, lastAudit: null, reviews: [{ kind: 'audit', last: 'soon' }] }],
      },
    ])
      assert.throws(() => readHealthAnswer(bad), Error);
  });

  it('B-649: keeps which workflows failed on main, and leaves out what is no name', () => {
    const ci = { kind: 'ci', last: null, next: null, state: 'overdue', evidence: null };
    const of = (failing: unknown) => {
      const alpha = { repo: 'a', harnessVersion: null, lastAudit: null, reviews: [], activities: [{ ...ci, failing }] };
      return readHealthAnswer({ version: 1, projects: [alpha] }).projects[0]!.activities![0]!.failing;
    };
    assert.deepEqual(of(['Native macOS', 7, '']), ['Native macOS']);
    assert.equal(of('Native macOS'), undefined);
  });
});

describe('F-166-T06 a review names its result document', () => {
  it('keeps a result path under docs/ and refuses any other', () => {
    const review = (result: unknown) => ({
      version: 1,
      projects: [
        {
          repo: 'a',
          harnessVersion: null,
          lastAudit: null,
          reviews: [{ kind: 'audit', last: '2026-12-01', days: 7, due: '2026-12-08', overdue: false, result }],
        },
      ],
    });
    assert.equal(
      readHealthAnswer(review('docs/audits/2026-12-01.md')).projects[0].reviews[0].result,
      'docs/audits/2026-12-01.md',
    );
    assert.equal('result' in readHealthAnswer(review(null)).projects[0].reviews[0], false);
    for (const bad of ['../secrets.md', 'docs/../x.md', '/etc/passwd', 7])
      assert.throws(() => readHealthAnswer(review(bad)), Error);
  });
});

describe('F-166-T02 the join: the Summary tab reads every repository through project_health', () => {
  const roots: string[] = [];
  after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

  async function setup(granted: boolean, extra: Record<string, unknown> = {}) {
    const home = mkdtempSync(join(tmpdir(), 'nerv-health-'));
    roots.push(home);
    const index = await fakeIndex(extra);
    const url = `http://127.0.0.1:${(index.address() as import('node:net').AddressInfo).port}/mcp`;
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        tools: {
          mcp: [{ id: 'coordinator', url }],
          grants: granted
            ? [
                {
                  server: 'coordinator',
                  tool: 'project_health',
                  effect: 'read',
                  eva: '00',
                  fingerprint: fingerprint(TOOL),
                },
              ]
            : [],
        },
      }),
    );
    const tools = new ProcessClient(new URL('../src/tools-process.ts', import.meta.url), [home], 'tools', 30_000);
    const store = Object.assign(new Store(':memory:', undefined, { home }), {
      liveIndexHealth: () => readLiveIndexHealth({ home, toolsProcess: () => tools }),
    });
    const token = 'h'.repeat(32);
    const api = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(api.address() as import('node:net').AddressInfo).port}`;
    const get = async (query: string) => {
      const res = await fetch(`${origin}/api/live-index/health${query}`, {
        headers: { authorization: 'Bearer ' + token },
      });
      return { status: res.status, data: (await res.json()) as Record<string, unknown> };
    };
    const close = async () => {
      await new Promise<void>((done) => {
        api.close(() => done());
        api.closeAllConnections();
      });
      await new Promise<void>((done) => {
        index.close(() => done());
        index.closeAllConnections();
      });
      await tools.close();
      store.close();
    };
    return { get, close };
  }

  it('answers every repository with its reviews', async () => {
    const { get, close } = await setup(true);
    try {
      const r = await get('');
      assert.equal(r.status, 200);
      assert.equal(r.data.state, 'ready');
      assert.deepEqual(r.data.projects, PROJECTS);
      // F-166-T07: the solution-wide row reaches the page too
      assert.deepEqual(
        (r.data.solution as { kind: string; state: string; gaps?: number }[]).map((a) => [a.kind, a.state, a.gaps]),
        [
          ['cross-project-audit', 'fine', undefined],
          ['gap-review', 'due', 3],
        ],
      );
      assert.equal((await get('?x=1')).status, 400);
    } finally {
      await close();
    }
  });

  // F-166-T25: the coordinator serves the newest Bricks release once, beside the projects (latestBricks), and each
  // project's template release (latestRelease); the page reads both on every project.
  it('gives every project the newest Bricks release and its harness template release', async () => {
    const projects = [{ ...PROJECTS[0], latestRelease: '12.0.0' }, PROJECTS[1]];
    const { get, close } = await setup(true, { latestBricks: 'v0.10.0', projects });
    try {
      const r = await get('');
      assert.deepEqual(
        (r.data.projects as { repo: string; latestBricks?: string; latestHarness?: string }[]).map((p) => [
          p.repo,
          p.latestBricks,
          p.latestHarness,
        ]),
        [
          ['beta', 'v0.10.0', '12.0.0'],
          ['gamma', 'v0.10.0', undefined],
        ],
      );
    } finally {
      await close();
    }
  });

  it('says how to grant the tool when NERV may not read it yet', async () => {
    const { get, close } = await setup(false);
    try {
      const r = await get('');
      assert.equal(r.data.state, 'not-set-up');
      assert.deepEqual(r.data.commands, ['nerv tools grant coordinator/project_health']);
    } finally {
      await close();
    }
  });
});

describe('F-166-T02 summary rows join health, runway and the graph per project', () => {
  it('names each project by its label, counts its open and owner steps and its agent runway', () => {
    const node = (id: string, state: string, ownerKind: string | null = null) =>
      ({ id, repo: id.split(':')[0], state, ownerKind }) as unknown as WorkGraphNode;
    const rows = summaryRows(
      PROJECTS,
      [{ repo: 'beta', agentHours: 3.5, atLeast: true, unestimated: [], blocks: [], unblockOwnerHours: 0 }],
      [
        node('beta:F-001-T01', 'available'),
        node('beta:F-001-T02', 'locked', 'decision'),
        node('beta:F-001-T03', 'done'),
      ],
      [{ id: 'beta', emoji: '🅱️', label: 'Beta' }],
    );
    assert.deepEqual(
      rows.map((r) => [r.repo, r.label, r.emoji, r.openSteps, r.ownerSteps, r.agentHours, r.atLeast, r.overdue]),
      [
        ['beta', 'Beta', '🅱️', 2, 1, 3.5, true, 1],
        // F-166-T25 (deliberate, owner 2026-12-08: "openbando at least 0 h"): a project the runway does not name has
        // no agent work before a block: 0 h, never a blank cell.
        ['gamma', 'Gamma', null, 0, 0, 0, false, 0],
      ],
    );
    assert.equal(summaryRows(PROJECTS, null, [], [])[0].agentHours, null, 'no runway read yet: unknown');
  });
});

describe('F-166-T07 the project table and the solution-wide table', () => {
  const activity = (kind: string, state: string, last: string | null = '2026-12-01') => ({
    kind,
    trigger: 'event',
    last,
    next: null,
    state,
    evidence: null,
  });
  const answer = {
    version: 1,
    projects: [
      {
        repo: 'alpha',
        harnessVersion: '12.0.0',
        lastAudit: '2026-12-01',
        reviews: [{ kind: 'audit', last: '2026-12-01', days: 7, due: '2026-12-08', overdue: false }],
        activities: [activity('ci', 'overdue'), activity('coverage', 'fine')],
      },
      {
        repo: 'beta',
        harnessVersion: '11.0.0',
        lastAudit: null,
        reviews: [{ kind: 'audit', last: null, days: 7, due: null, overdue: true }],
        activities: [activity('ci', 'never run', null)],
      },
    ],
    solution: { repo: 'delta', activities: [activity('order-age', 'unknown', null)] },
  };

  it('reads each project activity and the solution row, and refuses malformed ones', () => {
    const read = readHealthAnswer(answer);
    assert.deepEqual(
      read.projects[0].activities?.map((a) => [a.kind, a.state, a.last]),
      [
        ['ci', 'overdue', '2026-12-01'],
        ['coverage', 'fine', '2026-12-01'],
      ],
    );
    assert.deepEqual(
      read.solution?.map((a) => a.kind),
      ['order-age'],
    );
    assert.equal(
      readHealthAnswer({ version: 1, projects: [] }).solution,
      undefined,
      'an old cache has no solution row',
    );
    const withActivity = (a: unknown) => ({ version: 1, projects: [{ ...answer.projects[0], activities: [a] }] });
    for (const bad of [
      { kind: '../x', state: 'fine' },
      { kind: 'ci', state: 'fine', last: 'soon' },
      { kind: 'ci', evidence: 7 },
    ])
      assert.throws(() => readHealthAnswer(withActivity(bad)), Error);
    assert.equal(
      readHealthAnswer(withActivity({ kind: 'ci', state: 'odd' })).projects[0].activities?.[0].state,
      'unknown',
    );
  });

  it('puts the procedures every project runs first, then those only some run', () => {
    const { projects } = readHealthAnswer(answer);
    assert.deepEqual(procedureColumns(projects), [
      { kind: 'audit', shared: true },
      { kind: 'ci', shared: true },
      { kind: 'coverage', shared: false },
    ]);
  });

  it('gives each project its state per procedure, null where it does not run it', () => {
    const [alpha, beta] = readHealthAnswer(answer).projects;
    assert.deepEqual(procedureCell(alpha, 'audit'), { state: 'fine', last: '2026-12-01' });
    assert.deepEqual(procedureCell(beta, 'audit'), { state: 'overdue', last: null });
    assert.deepEqual(procedureCell(alpha, 'ci'), { state: 'overdue', last: '2026-12-01' });
    assert.deepEqual(procedureCell(beta, 'ci'), { state: 'never run', last: null });
    assert.equal(procedureCell(beta, 'coverage'), null);
  });
});

describe('F-166-T24 the project panel lists every procedure the project runs, in the columns order', () => {
  it('gives each review and check its state, last and next run, and leaves out what the project does not run', () => {
    const answer = {
      version: 1,
      projects: [
        {
          repo: 'alpha',
          harnessVersion: null,
          lastAudit: null,
          reviews: [{ kind: 'audit', last: '2026-12-01', days: 7, due: '2026-12-08', overdue: false }],
          activities: [
            { kind: 'ci', trigger: 'event', last: '2026-12-02', next: '2026-12-09', state: 'due', evidence: null },
          ],
        },
        {
          repo: 'beta',
          harnessVersion: null,
          lastAudit: null,
          reviews: [{ kind: 'skills', last: null, days: 30, due: null, overdue: true }],
          activities: [{ kind: 'ci', trigger: 'event', last: null, next: null, state: 'never run', evidence: null }],
        },
      ],
    };
    const projects = readHealthAnswer(answer).projects;
    const columns = procedureColumns(projects);
    assert.deepEqual(projectProcedures(projects[0], columns), [
      { kind: 'ci', state: 'due', last: '2026-12-02', next: '2026-12-09' },
      { kind: 'audit', state: 'fine', last: '2026-12-01', next: '2026-12-08' },
    ]);
    assert.deepEqual(projectProcedures(projects[1], columns), [
      { kind: 'ci', state: 'never run', last: null, next: null },
      { kind: 'skills', state: 'overdue', last: null, next: null },
    ]);
  });
});

describe('F-166-T11 each project names the Bricks version it depends on', () => {
  const project = (more: Record<string, unknown>) => ({
    version: 1,
    projects: [{ repo: 'alpha', harnessVersion: null, lastAudit: null, reviews: [], ...more }],
  });
  it('reads the version and the newest release when the index serves them, and refuses malformed ones', () => {
    const p = readHealthAnswer(project({ bricksVersion: '^0.9.2', latestBricks: '0.10.0' })).projects[0];
    assert.deepEqual([p.bricksVersion, p.latestBricks], ['^0.9.2', '0.10.0']);
    assert.equal(readHealthAnswer(project({ bricksVersion: null })).projects[0].bricksVersion, null);
    assert.equal('bricksVersion' in readHealthAnswer(project({})).projects[0], false, 'an index without it');
    for (const bad of [{ bricksVersion: 3 }, { latestBricks: ['0.1.0'] }])
      assert.throws(() => readHealthAnswer(project(bad)), Error);
    // F-166-T25: the newest release served beside the projects is refused the same way.
    for (const bad of [['0.1.0'], 3])
      assert.throws(() => readHealthAnswer({ ...project({}), latestBricks: bad }), Error);
  });
  // F-166-T25 (owner 2026-12-08: "✓ if last, ✗ if old, - if not used"): a version as a mark.
  it('reads a version as latest, behind, not used, or unknown when the index does not say', () => {
    assert.equal(versionMark('^0.10.0', 'v0.10.0'), 'latest');
    assert.equal(versionMark('11.1.0', '12.0.0'), 'behind');
    assert.equal(versionMark(null, '12.0.0'), 'unused');
    assert.equal(versionMark(undefined, '12.0.0'), 'unknown', 'a cache from before the version');
    assert.equal(versionMark('11.1.0', null), 'unknown', 'no newest release to compare');
    assert.equal(versionMark('11.1.0', undefined), 'unknown');
  });
  it('marks a project behind when its version is older than the newest release', () => {
    assert.equal(bricksBehind('^0.9.2', '0.10.0'), true);
    assert.equal(bricksBehind('0.10.0', '0.10.0'), false);
    assert.equal(bricksBehind('~1.2.3', '1.2.0'), false);
    assert.equal(bricksBehind(null, '0.10.0'), false, 'a project without Bricks is not behind');
    assert.equal(bricksBehind('0.9.2', null), false, 'unknown newest release');
  });
});

describe("F-166-T32 each review names its guide and the guide's first sentence", () => {
  const answer = (review: Record<string, unknown>, more: Record<string, unknown> = {}) => ({
    version: 1,
    projects: [
      {
        repo: 'alpha',
        harnessVersion: null,
        lastAudit: null,
        reviews: [{ kind: 'audit', last: null, days: 7, due: null, overdue: true, ...review }],
      },
    ],
    ...more,
  });
  it('reads the guide under docs/ and its sentence, and leaves out a guide elsewhere', () => {
    const [v] = readHealthAnswer(
      answer({ guide: 'docs/agents/audit.md', guideSentence: 'Checks what changed against the rules.' }),
    ).projects[0].reviews;
    assert.deepEqual([v.guide, v.guideSentence], ['docs/agents/audit.md', 'Checks what changed against the rules.']);
    const [w] = readHealthAnswer(answer({ guide: '../outside.md', guideSentence: null })).projects[0].reviews;
    assert.equal('guide' in w, false, 'a guide outside docs/ is not linked');
    assert.equal(w.guideSentence, null);
    assert.equal('guide' in readHealthAnswer(answer({})).projects[0].reviews[0], false, 'an index without it');
    // Design review of #1673's follow-up (2026-12-14): an optional guide never takes the Summary down.
    assert.equal(readHealthAnswer(answer({ guideSentence: 7 })).projects[0].reviews[0].guideSentence, null);
    assert.equal('guide' in readHealthAnswer(answer({ guide: 'docs/x.json' })).projects[0].reviews[0], false);
  });
  it("finds a solution check's guide among the solution repository's reviews", () => {
    const health = readHealthAnswer({
      version: 1,
      projects: [
        {
          repo: 'hub',
          harnessVersion: null,
          lastAudit: null,
          reviews: [
            {
              kind: 'cross-project',
              last: null,
              days: 7,
              due: null,
              overdue: true,
              guide: 'docs/agents/cross-project-audit.md',
              guideSentence: 'Compares the projects.',
            },
            {
              kind: 'gap-review',
              last: null,
              days: 7,
              due: null,
              overdue: true,
              guide: 'docs/agents/gap-review.md',
              guideSentence: null,
            },
          ],
        },
      ],
      solution: { repo: 'hub', activities: [] },
    });
    assert.equal(health.solutionRepo, 'hub');
    assert.deepEqual(solutionGuide(health.projects, health.solutionRepo, 'cross-project-audit'), {
      repo: 'hub',
      guide: 'docs/agents/cross-project-audit.md',
      sentence: 'Compares the projects.',
    });
    assert.deepEqual(solutionGuide(health.projects, health.solutionRepo, 'gap-review'), {
      repo: 'hub',
      guide: 'docs/agents/gap-review.md',
      sentence: null,
    });
    assert.equal(solutionGuide(health.projects, health.solutionRepo, 'snapshot-age'), null);
    assert.equal(solutionGuide(health.projects, undefined, 'gap-review'), null);
  });
});

describe("F-166-T38 each project's harness opt-ins", () => {
  const answer = (optIns: unknown) => ({
    version: 1,
    projects: [{ repo: 'alpha', harnessVersion: null, lastAudit: null, reviews: [], harnessOptIns: optIns }],
  });
  it('reads on, off and absent per opt-in, absent for one the index does not name or names oddly', () => {
    const p = readHealthAnswer(answer({ builtViews: 'on', estimates: 'off', unknownFlag: 'on' })).projects[0];
    assert.equal(p.harnessOptIns?.builtViews, 'on');
    assert.equal(p.harnessOptIns?.estimates, 'off');
    assert.equal(p.harnessOptIns?.entities, 'absent', 'not named: not adopted');
    assert.equal('unknownFlag' in (p.harnessOptIns ?? {}), false, 'only the opt-ins NERV knows');
    assert.equal(readHealthAnswer(answer(null)).projects[0].harnessOptIns, null, 'a cache from before it');
    // Design review (2026-12-14): a state NERV does not know reads absent rather than failing the whole Summary.
    assert.equal(readHealthAnswer(answer({ builtViews: 'partial' })).projects[0].harnessOptIns?.builtViews, 'absent');
    for (const bad of [[], 'on', 3]) assert.throws(() => readHealthAnswer(answer(bad)), Error);
  });
  it("lists the opt-ins in the coordinator's order", () => {
    assert.deepEqual(optInColumns, [
      'builtViews',
      'jsonRecords',
      'axePerRoute',
      'entities',
      'auditEnforced',
      'coverageEnforced',
      'pinnedCiActions',
      'workOrder',
      'estimates',
    ]);
  });
});
