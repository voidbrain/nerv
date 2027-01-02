// Scope-aware audit freshness. Narrative-only historical reports are never silently promoted to full audits.
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
export const AUDIT_AREAS = ['code', 'logic', 'tests', 'documentation', 'harness', 'security', 'delivery', 'backlog'];
// F-167-T01: from this review date a checked documentation area carries its README result in `readme`, or its limits say
// that the README was not compared; without either it counts as blocked. Earlier reports stay as they were published. The
// date lies after every project has taken the release: an audit done the old way before that must not turn blocked.
const README_RESULT_FROM = '2027-02-01';
// within one sentence; the dot of a file name does not end it
const README_NOT_COMPARED =
  /\breadme\b(?:[^.;]|\.(?=\S))*\bnot compared\b|\bnot compared\b(?:[^.;]|\.(?=\S))*\breadme\b/i;
export function auditStatus(root, now = Date.now()) {
  root = realpathSync(root);
  const stamp = JSON.parse(readFileSync(resolve(root, '.harness.json'), 'utf8'));
  const days = stamp.audit?.days ?? stamp.freshness?.auditDays ?? 7;
  if (!Number.isInteger(days) || days < 1) throw Error('Audit days must be positive');
  const safe = (path) => {
    if (typeof path !== 'string' || isAbsolute(path) || path.split(/[\\/]/).some((p) => p === '..' || p === '.git'))
      throw Error('Invalid audit path');
    const full = resolve(root, path),
      rel = relative(root, realpathSync(full));
    if (rel.startsWith('..') || isAbsolute(rel)) throw Error('Audit path escapes repository');
    return full;
  };
  const dir = resolve(root, 'docs/audits');
  if (!existsSync(dir))
    return {
      days,
      lastFull: null,
      areas: Object.fromEntries(AUDIT_AREAS.map((a) => [a, { status: 'missing' }])),
      due: [...AUDIT_AREAS],
      reports: 0,
    };
  safe('docs/audits');
  const reports = [];
  for (const name of readdirSync(dir)
    .filter((n) => n.endsWith('.audit.json'))
    .sort()) {
    const row = JSON.parse(readFileSync(safe('docs/audits/' + name), 'utf8'));
    const time = Date.parse(row.reviewed);
    if (
      row.schemaVersion !== 1 ||
      !['full', 'scoped'].includes(row.kind) ||
      !Number.isFinite(time) ||
      new Date(time).toISOString() !== row.reviewed ||
      time > now + 60000 ||
      !/^[0-9a-f]{40}$/.test(row.baseline ?? '') ||
      !row.areas ||
      Array.isArray(row.areas)
    )
      throw Error(`Invalid audit manifest ${name}`);
    const date = new Date(time).toISOString().slice(0, 10),
      keys = Object.keys(row.areas);
    if (
      !name.startsWith(date) ||
      !keys.length ||
      keys.some((a) => !AUDIT_AREAS.includes(a)) ||
      (row.kind === 'full' && keys.length !== AUDIT_AREAS.length)
    )
      throw Error(`Incomplete or unknown audit scope ${name}`);
    if (typeof row.report !== 'string' || !row.report.startsWith('docs/audits/' + date) || !row.report.endsWith('.md'))
      throw Error(`Dated report required: ${name}`);
    const report = safe(row.report);
    if (!readFileSync(report, 'utf8').trim().startsWith('#')) throw Error('Audit report must have a title');
    for (const [area, value] of Object.entries(row.areas)) {
      if (
        !value ||
        !['checked', 'not-applicable', 'blocked'].includes(value.result) ||
        typeof value.evidence !== 'string' ||
        !value.evidence.trim() ||
        typeof value.limits !== 'string' ||
        !value.limits.trim()
      )
        throw Error(`Missing audit result/evidence/limits: ${name} ${area}`);
      if (value.result === 'blocked' && (typeof value.blocker !== 'string' || !value.blocker.trim()))
        throw Error(`Named blocker required: ${name} ${area}`);
    }
    // F-134-T01: optional findings, each a stable id, its text and its evidence (a repository path or URL, or null)
    if (row.findings !== undefined) {
      const text = (v) => typeof v === 'string' && v.trim() !== '';
      if (
        !Array.isArray(row.findings) ||
        row.findings.some((f) => !f || !text(f.id) || !text(f.text) || !(f.evidence === null || text(f.evidence)))
      )
        throw Error(`Each finding needs an id, its text and its evidence (a path, a URL or null): ${name}`);
      const ids = row.findings.map((f) => f.id);
      if (new Set(ids).size !== ids.length) throw Error(`Repeated finding id: ${name}`);
    }
    const docs = row.areas.documentation;
    if (
      docs?.result === 'checked' &&
      date >= README_RESULT_FROM &&
      !(typeof docs.readme === 'string' && docs.readme.trim()) &&
      !README_NOT_COMPARED.test(docs.limits)
    )
      row.areas.documentation = {
        ...docs,
        result: 'blocked',
        blocker: 'no README result (areas.documentation.readme; docs/agents/audit-outputs.md, "README result")',
      };
    reports.push({ ...row, time, file: name });
  }
  reports.sort((a, b) => a.time - b.time || a.file.localeCompare(b.file));
  const areas = Object.fromEntries(AUDIT_AREAS.map((a) => [a, { status: 'missing' }]));
  let lastFull = null;
  for (const row of reports) {
    if (row.kind === 'full' && Object.values(row.areas).every((a) => a.result !== 'blocked'))
      lastFull = { reviewed: row.reviewed, report: row.report, baseline: row.baseline };
    for (const [area, value] of Object.entries(row.areas)) {
      const ageDays = (now - row.time) / 86400000;
      areas[area] = {
        status: value.result === 'blocked' ? 'blocked' : ageDays > days ? 'stale' : 'fresh',
        result: value.result,
        reviewed: row.reviewed,
        report: row.report,
        baseline: row.baseline,
        blocker: value.blocker ?? null,
      };
    }
  }
  return {
    days,
    lastFull,
    areas,
    due: AUDIT_AREAS.filter((a) => areas[a].status !== 'fresh'),
    reports: reports.length,
  };
}
// F-173-T24: a finding ends with an outcome and its date: fixed (the pull request, commit or step), a step (its number,
// `repo:` before another project's), declined or nothing (why, and the second reader who confirmed it). A published manifest is not rewritten: outcomes.json
// answers it, by manifest and finding.
const OUTCOMES_FROM = '2026-12-30';
export function findingOutcomes(root) {
  const dir = resolve(root, 'docs/audits'),
    problems = [],
    count = { fixed: 0, step: 0, declined: 0, nothing: 0 };
  if (!existsSync(dir)) return { problems, count };
  const read = (name) => JSON.parse(readFileSync(resolve(dir, name), 'utf8'));
  const later = existsSync(resolve(dir, 'outcomes.json')) ? read('outcomes.json') : {};
  const manifests = readdirSync(dir)
    .filter((n) => n.endsWith('.audit.json'))
    .map((name) => ({ name, ...read(name) }))
    .filter((m) => Array.isArray(m.findings) && m.findings.length)
    .sort((a, b) => String(a.reviewed).localeCompare(String(b.reviewed)));
  const words = (v, n) => (String(v ?? '').match(/\p{L}{2,}/gu) ?? []).length >= n;
  manifests.forEach(({ name, reviewed, findings }, i) => {
    const day = String(reviewed).slice(0, 10);
    for (const f of findings) {
      const o = f.outcome ?? later[name]?.[f.id];
      const say = (what) => problems.push(`docs/audits/${name}: ${f.id}: ${what}`);
      if (!o) {
        if (day >= OUTCOMES_FROM || i === manifests.length - 1)
          say('no outcome (fixed, step, declined or nothing; docs/agents/audit-outputs.md, "Outcomes")');
        continue;
      }
      if (!(o.by in count)) {
        say('by must be fixed, step, declined or nothing');
        continue;
      }
      count[o.by]++;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(o.date ?? '')) say('its outcome has no date (YYYY-MM-DD)');
      else if (o.date < day) say(`its outcome is dated before the audit (${o.date})`);
      if (o.by === 'step') {
        if (!/^(?:[a-z0-9-]+:)?[BF]-\d{3}(?:-T\d{2})?$/.test(o.ref ?? '')) say('ref must be a step or a record');
        else if (
          !o.ref.includes(':') &&
          !['tasks', 'records'].some((d) => existsSync(resolve(root, `docs/work/${d}/${o.ref}.json`)))
        )
          say(`${o.ref} does not exist`);
      } else if (o.by === 'fixed') {
        if (!/#\d+|\b[0-9a-f]{7,40}\b|[BF]-\d{3}/.test(o.ref ?? ''))
          say('ref must be a pull request, a commit or a step');
      } else {
        if (!words(o.why, 3)) say(`${o.by} needs its reason in words (why)`);
        if (!words(o.confirmed, 2)) say(`${o.by} names no second reader (confirmed)`);
      }
    }
  });
  for (const [name, answers] of Object.entries(later))
    for (const id of Object.keys(answers))
      if (!manifests.find((m) => m.name === name)?.findings.some((f) => f.id === id))
        problems.push(`docs/audits/outcomes.json: ${name} ${id} names no finding`);
  return { problems, count };
}
const isMain = () => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
};
if (isMain()) {
  try {
    const args = process.argv.slice(2);
    if (args.some((a) => a !== '--github' && a !== '--json') || new Set(args).size !== args.length)
      throw Error('Unknown or duplicate audit flag');
    const root = fileURLToPath(new URL('..', import.meta.url)),
      stamp = JSON.parse(readFileSync(resolve(root, '.harness.json'), 'utf8'));
    const result = auditStatus(root);
    const { problems } = findingOutcomes(root);
    if (problems.length) {
      console.error(problems.join('\n'));
      process.exitCode = 1;
    }
    if (args.includes('--json')) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(
        `Audit scope: ${result.reports} manifest(s); last complete full report: ${result.lastFull?.report ?? 'unknown (legacy prose is not classified)'}`,
      );
      for (const [area, value] of Object.entries(result.areas))
        console.log(
          `${area}: ${value.status}${value.report ? ' — ' + value.report : ''}${value.blocker ? ` (${value.blocker})` : ''}`,
        );
      if (result.due.length)
        console.log(
          `${args.includes('--github') ? '::warning title=Audit scope::' : '! '}Audit review due: ${result.due.join(', ')}. A scoped report refreshes only its declared areas.`,
        );
    }
    // the clock alone turns no pull request and no push red (due.mjs, byChange): the session start and the daily run fail
    const byChange = /^(?:pull_request|push|merge_group)/.test(process.env.GITHUB_EVENT_NAME ?? '');
    if (stamp.audit?.enforce && result.due.length && !byChange) process.exitCode = 1;
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
