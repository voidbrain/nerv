/**
 * F-164-T27: an area edit from the Workshop, checked before it reaches the coordinator's area-edit job
 * (coordinator:F-035-T07: `tools/area-edit.mjs`, read-only on git, one change set per repository touched). Pure
 * parts shared by the service and the card; the job runs and the PRs open in `solution-order-job.ts`.
 */

export type AreaEditOp =
  | { kind: 'rename'; area: string; to?: string; title?: string }
  | { kind: 'add'; area: string; title: string; after?: string; solutionAfter?: string }
  | { kind: 'remove'; area: string; moveTo?: string }
  | { kind: 'move-step'; step: string; from: string; to: string };

export interface AreaEditRequest {
  /** The repository that owns the area list (`docs/areas.json`). */
  repo: string;
  op: AreaEditOp;
}

export type AreaEditProposal = { ok: true; title: string; repos: string[] } | { ok: false; message: string };

const REPO = /^[a-z][a-z0-9-]*$/;
const AREA = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const AREA_REF = /^[a-z][a-z0-9-]*:[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const STEP = /^[BF]-\d{3}-T\d{2}$/;

/** Each edit's fields: required, then optional, and the shape each must have. */
const FIELDS: Record<AreaEditOp['kind'], { required: string[]; optional: string[] }> = {
  rename: { required: ['area'], optional: ['to', 'title'] },
  add: { required: ['area', 'title'], optional: ['after', 'solutionAfter'] },
  remove: { required: ['area'], optional: ['moveTo'] },
  'move-step': { required: ['step', 'from', 'to'], optional: [] },
};
const SHAPE: Record<string, (v: string) => boolean> = {
  area: (v) => AREA.test(v) && v.length <= 40,
  to: (v) => AREA.test(v) && v.length <= 40,
  from: (v) => AREA.test(v) && v.length <= 40,
  after: (v) => AREA.test(v) && v.length <= 40,
  moveTo: (v) => AREA.test(v) && v.length <= 40,
  solutionAfter: (v) => AREA_REF.test(v) && v.length <= 100,
  title: (v) => !!v.trim() && v.length <= 120,
  step: (v) => STEP.test(v),
};

export function parseAreaEditRequest(value: unknown): AreaEditRequest {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => k !== 'repo' && k !== 'op'))
    throw new Error('An area edit takes repo and op.');
  if (typeof v.repo !== 'string' || !REPO.test(v.repo) || v.repo.length > 60)
    throw new Error('repo must be a repository id.');
  const op = v.op as Record<string, unknown> | null;
  const fields = op && typeof op === 'object' ? FIELDS[op.kind as AreaEditOp['kind']] : undefined;
  if (!op || !fields) throw new Error('op.kind must be rename, add, remove or move-step.');
  for (const key of Object.keys(op))
    if (key !== 'kind' && !fields.required.includes(key) && !fields.optional.includes(key))
      throw new Error(`${String(op.kind)} does not take ${key}.`);
  for (const key of fields.required) if (op[key] === undefined) throw new Error(`${String(op.kind)} needs ${key}.`);
  for (const key of [...fields.required, ...fields.optional])
    if (op[key] !== undefined && (typeof op[key] !== 'string' || !SHAPE[key]!(op[key])))
      throw new Error(`${key} is malformed.`);
  if (op.kind === 'rename' && op.to === undefined && op.title === undefined)
    throw new Error('rename needs a new id (to) or a new title.');
  return { repo: v.repo, op: { ...op } as AreaEditOp };
}

/** The job's command line for an edit: the kind, then `--flag value` per field. */
export function areaEditArgs(request: AreaEditRequest, checkout: string): string[] {
  const flag = (key: string) => '--' + key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
  const { kind, ...fields } = request.op;
  return [
    kind,
    '--repo',
    request.repo,
    '--checkout',
    checkout,
    ...Object.entries(fields).flatMap(([k, v]) => [flag(k), String(v)]),
  ];
}

/** The job's answer, read in its contract shape. */
export function readAreaEditAnswer(
  value: unknown,
):
  | { ok: true; title: string; changes: { repo: string; path: string; content: string }[] }
  | { ok: false; message: string } {
  const a = value as Record<string, unknown> | null;
  if (!a || typeof a !== 'object') throw new Error('the area-edit job sent no answer');
  if (a.ok === false && typeof a.message === 'string' && a.message)
    return { ok: false, message: a.message.slice(0, 300) };
  if (a.ok !== true || typeof a.title !== 'string' || !Array.isArray(a.changes))
    throw new Error('the area-edit job sent a malformed answer');
  const changes = a.changes.map((c) => {
    const change = c as Record<string, unknown>;
    if (
      !change ||
      typeof change.repo !== 'string' ||
      !REPO.test(change.repo) ||
      typeof change.path !== 'string' ||
      !/^docs\/[A-Za-z0-9/._-]+\.json$/.test(change.path) ||
      change.path.includes('..') ||
      typeof change.content !== 'string'
    )
      throw new Error('the area-edit job sent a malformed change');
    return { repo: change.repo, path: change.path, content: change.content };
  });
  return { ok: true, title: a.title.slice(0, 200), changes };
}
