// One axe pass per route (F-109-T01): fails on serious and critical violations, reports moderate and minor ones.
// Copied from the project harness `angular/tools/`. The project lists its main routes and passes its own browser
// driver: `open(route)` loads the route and `evaluate(expression)` runs an expression in the page and resolves its value
// (Playwright: `(r) => page.goto(base + r)` and `(x) => page.evaluate(x)`). Needs the `axe-core` dev dependency.
//
//   const results = await axeRoutes(ROUTES, { open, evaluate });
//   const { failed, text } = axeReport(results);
//   assert.equal(failed, false, text);
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const FAILING = new Set(['serious', 'critical']);
const RUN = `axe.run(document).then((r) => r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, targets: v.nodes.map((n) => n.target.join(' ')) })))`;

/** A route's violations split into those that fail it (serious, critical) and those only reported. */
export const verdict = (route, violations) => ({
  route,
  failing: violations.filter((v) => FAILING.has(v.impact)),
  reported: violations.filter((v) => !FAILING.has(v.impact)),
});

/** Opens each route, loads axe-core into the page and runs it once; one verdict per route, in order. */
export async function axeRoutes(routes, { open, evaluate }) {
  const source = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
  const results = [];
  for (const route of routes) {
    await open(route);
    await evaluate(source);
    results.push(verdict(route, await evaluate(RUN)));
  }
  return results;
}

/** Whether any route failed, and one line per violation: failing ones first, then the reported ones. */
export function axeReport(results) {
  const line = (route, v, label = '') =>
    `${route}: ${label}${v.id} (${v.impact}): ${v.targets.join(', ')}${v.help ? ` (${v.help})` : ''}`;
  return {
    failed: results.some((r) => r.failing.length),
    text: [
      ...results.flatMap((r) => r.failing.map((v) => line(r.route, v))),
      ...results.flatMap((r) => r.reported.map((v) => line(r.route, v, 'reported '))),
    ].join('\n'),
  };
}
