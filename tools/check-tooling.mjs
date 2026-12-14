// Does this project format and lint its source, locally and in CI? Fails when it does not (AGENTS: checks before you
// finish). A formatter and a linter are part of the harness for every stack: without them nothing keeps code readable
// between reviews. Settings live under `tooling` in .harness.json:
//   format   the npm script that checks formatting without writing (default "format:check")
//   lint     the npm script that lints (default "lint")
//   exempt   a recorded reason why the repository has no source code to format or lint (replaces both)
//   pins     "warn" to only warn on a workflow action not pinned to a commit SHA (default: fail, since 12.0.0)
// Every `uses:` in .github/workflows must be pinned to a full commit SHA (`owner/repo@<40 hex>`, a trailing `# v1.2.3`
// comment allowed), a local `./` action or a `docker://` image by `@sha256:` digest (F-108-T01): a tag can move.
// A repository without .github/dependabot.yml gets a note, never a failure: without it the pins never move (F-106-T03).
// A CI that does not run `npm run deps:audit` gets a note, and fails once `audit.dependencies` is "enforce"; nothing
// when it is "off" (F-106-T02).
// Known limits: composite actions under .github/actions are not scanned for pins. it reads npm scripts and workflow text, not what they do. A script that does nothing, a step that
// cannot fail (`|| true`, `if: false`), a workflow that never runs on pull requests and checks run only inside a
// composite action or with `--prefix` are not detected. Review covers those.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const read = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'));
let stamp = {};
const problems = [];
if (existsSync(join(root, '.harness.json')))
  try {
    stamp = read('.harness.json');
  } catch {
    problems.push('.harness.json is not valid JSON: the tooling settings cannot be read.');
  }
const settings = stamp.tooling ?? {};
// F-106-T02: the dependency audit's setting; its own problems get their own hint below.
const audit = stamp.audit?.dependencies ?? 'warn';
const auditProblems = [];
if (!['warn', 'enforce', 'off'].includes(audit))
  auditProblems.push(
    `audit.dependencies must be "warn", "enforce" or "off" in .harness.json, not ${JSON.stringify(audit)}.`,
  );
let success = '';

if (settings.exempt !== undefined) {
  if (typeof settings.exempt !== 'string' || settings.exempt.trim().length < 20)
    problems.push('tooling.exempt needs a recorded reason (20 characters or more) in .harness.json.');
  else console.log(`Tooling: exempt from formatter and linter (${settings.exempt.trim()}).`);
} else {
  const names = { format: settings.format ?? 'format:check', lint: settings.lint ?? 'lint' };
  let scripts = {};
  if (!existsSync(join(root, 'package.json')))
    problems.push('No package.json: add format and lint scripts, or record tooling.exempt with its reason.');
  else scripts = read('package.json').scripts ?? {};
  const workflows = existsSync(join(root, '.github/workflows'))
    ? readdirSync(join(root, '.github/workflows'))
        .filter((file) => /\.ya?ml$/.test(file))
        .map((file) => readFileSync(join(root, '.github/workflows', file), 'utf8'))
    : [];
  // a commented-out step does not count
  const steps = workflows.flatMap((text) => text.split('\n').filter((line) => !/^\s*#/.test(line)));
  // `npm run x`, `npm run-script x`, `pnpm x`, `pnpm run x`, `yarn x`, `yarn run x`, with an optional silent flag
  const invokes = (text, name) =>
    new RegExp(
      `(?:npm run(?:-script)?|pnpm(?: run)?|yarn(?: run)?) (?:-s |--silent )?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$|["'&;|)])`,
    ).test(text);
  // scripts CI reaches: the ones a workflow names, and the ones those run in turn (`npm run check` running lint)
  const reached = new Set(Object.keys(scripts).filter((name) => steps.some((line) => invokes(line, name))));
  for (const name of reached)
    for (const other of Object.keys(scripts))
      if (typeof scripts[name] === 'string' && invokes(scripts[name], other)) reached.add(other);
  for (const [kind, name] of Object.entries(names)) {
    if (typeof scripts[name] !== 'string' || !scripts[name].trim())
      problems.push(`No "${name}" npm script: the project has no ${kind === 'format' ? 'formatter check' : 'linter'}.`);
    else if (!reached.has(name))
      problems.push(`No CI workflow runs "npm run ${name}": a check nobody runs is not enforced.`);
  }
  // F-135-T01: a project carrying the archive check (copied from core) runs it in CI, every project alike.
  if (existsSync(join(root, 'tools/archive-recap.mjs')))
    if (typeof scripts['check:archive-recap'] !== 'string')
      problems.push('No "check:archive-recap" npm script: copy it from core/package-scripts.json.');
    else if (!reached.has('check:archive-recap'))
      problems.push('No CI workflow runs "npm run check:archive-recap": archive blocks and their recap go unchecked.');
  if (names.format === names.lint)
    problems.push('tooling.format and tooling.lint name the same script: both are required.');
  if (!problems.length) success = `Tooling: "${names.format}" and "${names.lint}" exist and run in CI.`;
  if (audit !== 'off' && !reached.has('deps:audit')) {
    const missing =
      'No CI workflow runs "npm run deps:audit": known vulnerabilities in production dependencies go unseen.';
    if (audit === 'enforce') auditProblems.push(missing);
    else console.log(`! ${missing} See docs/apply/write-tools.md, "Dependency audit".`);
  }
}

// F-108-T01: actions and reusable workflows pinned to a commit SHA, whatever tooling.exempt says. Lines inside a block
// scalar (`run: |`) are script text, not steps.
const workflowDir = join(root, '.github/workflows');
const pinProblems = [];
if (existsSync(workflowDir))
  for (const file of readdirSync(workflowDir).filter((name) => /\.ya?ml$/.test(name))) {
    let block = -1; // the indent a block scalar's lines are deeper than, or -1 outside one
    readFileSync(join(workflowDir, file), 'utf8')
      .split('\n')
      .forEach((line, i) => {
        const indent = line.search(/\S/);
        if (block >= 0) {
          if (indent < 0 || indent > block) return;
          block = -1;
        }
        const scalar = /^(\s*(?:-\s+)?)[\w-]+:\s*[|>][-+0-9]*\s*(?:#.*)?$/.exec(line);
        if (scalar) {
          block = scalar[1].length;
          return;
        }
        const m = /^\s*(?:-\s+)?(?:\{\s*)?uses:\s*(["']?)([^\s"'#,}]+)\1/.exec(line);
        if (!m) return;
        const ref = m[2];
        if (ref.startsWith('./') || /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/.test(ref)) return;
        if (/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/.test(ref)) return;
        pinProblems.push(
          `.github/workflows/${file}:${i + 1} uses ${ref}: pin it to a full commit SHA (owner/repo@<40 hex> # vX.Y.Z), a local ./ action or a docker:// image by @sha256: digest.`,
        );
      });
  }

// F-108-T09: unpinned actions fail by default since 12.0.0; tooling.pins "warn" keeps 11.1.0's warning.
if (settings.pins !== undefined && settings.pins !== 'warn' && settings.pins !== 'fail')
  problems.push(`tooling.pins must be "warn" or "fail" in .harness.json, not ${JSON.stringify(settings.pins)}.`);
const pinsFail = settings.pins === 'warn' ? 0 : pinProblems.length;
if (pinsFail) problems.push(...pinProblems);
else for (const pin of pinProblems) console.log(`! ${pin}`);
// F-106-T03: without Dependabot, pinned actions never receive updates (a note, never a failure).
if (!['yml', 'yaml'].some((ext) => existsSync(join(root, `.github/dependabot.${ext}`))))
  console.log(
    '! No .github/dependabot.yml: pinned workflow actions never receive updates. Copy core/.github/dependabot.yml (docs/apply/write-tools.md).',
  );
problems.push(...auditProblems);
if (!problems.length && success) console.log(success);
if (problems.length) {
  for (const problem of problems) console.error(`✗ ${problem}`);
  if (problems.length > pinsFail + auditProblems.length)
    console.error('See APPLY.md, "Lint and format config". The harness requires both for every stack.');
  if (pinsFail) console.error('See docs/apply/reconcile.md, "Updating GitHub Actions pins".');
  if (auditProblems.length) console.error('See docs/apply/write-tools.md, "Dependency audit".');
  process.exitCode = 1;
}
