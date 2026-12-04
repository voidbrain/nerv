// @ts-check
// A fake of the coordinator's area-edit job (the contract of its tools/area-edit.mjs, coordinator:F-035-T07) for
// NERV's tests: `<edit> --repo <id> --checkout <dir> [options]` reads the coordinator dir (.solution.json,
// docs/solution-areas.json) and the project at the manifest path (docs/areas.json, docs/work/tasks/*.json), and prints
// {ok, title, changes:[{repo, path, content}]} or {ok:false, message}, exiting 1 on a refusal. Read-only on git, like
// the real job. Neutral invented data.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const FLAGS = /** @type {Record<string, string>} */ ({
  '--repo': 'repo',
  '--checkout': 'checkout',
  '--area': 'area',
  '--to': 'to',
  '--title': 'title',
  '--after': 'after',
  '--solution-after': 'solutionAfter',
  '--move-to': 'moveTo',
  '--step': 'step',
  '--from': 'from',
});
const [kind, ...rest] = process.argv.slice(2);
/** @type {Record<string, string>} */
const o = { kind };
for (let i = 0; i < rest.length; i += 2) o[FLAGS[rest[i]] ?? 'bad'] = rest[i + 1];
/** @param {object} r */
const answer = (r) => {
  console.log(JSON.stringify(r));
  process.exit(/** @type {{ok: boolean}} */ (r).ok ? 0 : 1);
};
if (!['rename', 'add', 'remove', 'move-step'].includes(kind) || o.bad || !o.repo) {
  console.error('Usage: node tools/area-edit.mjs <edit> --repo <id> [--checkout <dir>] [options]');
  process.exit(2);
}
const coordinator = resolve(o.checkout ?? process.cwd());
const manifest = JSON.parse(readFileSync(join(coordinator, '.solution.json'), 'utf8'));
const entry = (manifest.repositories ?? []).find((/** @type {{id: string}} */ r) => r.id === o.repo);
if (o.repo !== manifest.id && !entry) answer({ ok: false, message: `unknown repository ${o.repo}` });
const project = o.repo === manifest.id ? coordinator : resolve(coordinator, entry.path);
/** @type {{id: string, title: string}[]} */
const areas = JSON.parse(readFileSync(join(project, 'docs/areas.json'), 'utf8')).areas;
/** @type {{items: {ref: string, note?: string}[]}} */
const order = JSON.parse(readFileSync(join(coordinator, 'docs/solution-areas.json'), 'utf8'));
const tasks = join(project, 'docs/work/tasks');
const steps = existsSync(tasks)
  ? readdirSync(tasks)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => ({ path: `docs/work/tasks/${f}`, data: JSON.parse(readFileSync(join(tasks, f), 'utf8')) }))
  : [];
const ids = areas.map((a) => a.id);
const known = (/** @type {string} */ id) => (ids.includes(id) ? null : `${id} is not in docs/areas.json`);
/** @type {{repo: string, path: string, content: string}[]} */
const changes = [];
const json = (/** @type {unknown} */ v) => JSON.stringify(v, null, 2) + '\n';
const writeAreas = (/** @type {{id: string, title: string}[]} */ next) =>
  changes.push({ repo: o.repo, path: 'docs/areas.json', content: json({ areas: next }) });
const writeOrder = (/** @type {{ref: string, note?: string}[]} */ items) =>
  changes.push({ repo: manifest.id, path: 'docs/solution-areas.json', content: json({ items }) });
const ref = (/** @type {string} */ id) => `${o.repo}:${id}`;
let title = '';
if (kind === 'rename') {
  const why = known(o.area);
  if (why) answer({ ok: false, message: why });
  const to = o.to ?? o.area;
  writeAreas(areas.map((a) => (a.id === o.area ? { id: to, title: o.title ?? a.title } : a)));
  if (to !== o.area) writeOrder(order.items.map((i) => (i.ref === ref(o.area) ? { ...i, ref: ref(to) } : i)));
  title = to !== o.area ? `Rename area ${ref(o.area)} → ${ref(to)}` : `Retitle area ${ref(o.area)}`;
} else if (kind === 'add') {
  if (ids.includes(o.area)) answer({ ok: false, message: `${o.area} is already in docs/areas.json` });
  writeAreas([...areas, { id: o.area, title: o.title }]);
  writeOrder([...order.items, { ref: ref(o.area) }]);
  title = `Add area ${ref(o.area)}`;
} else if (kind === 'remove') {
  const why = known(o.area);
  if (why) answer({ ok: false, message: why });
  const open = steps.filter((s) => s.data.areas?.length === 1 && s.data.areas[0] === o.area);
  if (open.length && !o.moveTo)
    answer({
      ok: false,
      message: `${o.area} still holds open steps: ${open.map((s) => s.data.id).join(', ')}; move them to another area`,
    });
  writeAreas(areas.filter((a) => a.id !== o.area));
  for (const s of steps)
    if (s.data.areas?.includes(o.area))
      changes.push({
        repo: o.repo,
        path: s.path,
        content: json({ ...s.data, areas: s.data.areas.map((/** @type {string} */ t) => (t === o.area ? o.moveTo : t)) }),
      });
  writeOrder(order.items.filter((i) => i.ref !== ref(o.area)));
  title = `Remove area ${ref(o.area)}${o.moveTo ? `; its steps move to ${o.moveTo}` : ''}`;
} else {
  const s = steps.find((x) => x.data.id === o.step);
  if (!s) answer({ ok: false, message: `no step ${o.step} with areas in ${o.repo}` });
  const why = known(o.from) ?? known(o.to);
  if (why) answer({ ok: false, message: why });
  const step = /** @type {{path: string, data: {areas: string[]}}} */ (s);
  changes.push({
    repo: o.repo,
    path: step.path,
    content: json({ ...step.data, areas: step.data.areas.map((t) => (t === o.from ? o.to : t)) }),
  });
  title = `Move ${o.repo}:${o.step} from area ${o.from} to ${o.to}`;
}
answer({ ok: true, title, changes });
