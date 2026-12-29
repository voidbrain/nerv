# Shared skills

Skills are optional workflow entry points. AGENTS.md owns project rules; APPLY.md owns harness adoption and release procedure. A skill must link those authorities rather than restate them or override existing authorization. A reusable master never relies on a derived project to supply missing instructions.

## In short

Moved from AGENTS.md in 3.3.0, unchanged in substance; AGENTS keeps the trigger.

When a workflow needs an additional skill, read this guidance. Discover existing capabilities first; review source, dependencies and project-rule compatibility before use. Shared skills are optional entry points and do not replace project rules or grant installation permissions.

Moved to [skill discovery](skills-discovery.md): "Discover additional skills" (with the OWASP AST10 checklist). Read it before you search for, recommend or run a skill the project does not already have.

## Locate and share

The harness publishes `skills/apply-harness/SKILL.md` in its repository. Locate it in the template checkout named by `.harness.json`, or read it from the selected verified template revision through GitHub. It is not copied into every consumer by default. Never install or register a copy of it: nothing compares the copy with the template, so it goes stale. Agents without skill discovery can read that file explicitly and follow the linked procedure.

Install or register another shared skill only when needed for the actual client. Check that client's current documented discovery locations and supported fields; a committed SKILL.md does not prove automatic discovery by every agent. Prefer one canonical directory with a client-supported reference or link. If the client requires a copy, record its upstream repository/path/revision and compare it on update. Review existing personal/project skills with the same name before enabling another; do not delete or overwrite them silently. This repository does not edit personal installations.

The folder format is portable where Agent Skills is supported. Runtime dependencies, scripts, MCPs, permissions, credentials and client-specific extensions are separate requirements. Offline use requires local files and dependencies; harness application/reconciliation still follows APPLY.md's online-first policy.

## Say what needs judgement

A skill has a line `Judgement: …` or a `metadata.judgement`, an agent in `.claude/agents/` the line: what in it no script can decide (`check:rules` refuses one without). With nothing to say there, write a script or a check instead.

## Package and publish standalone skills

Standalone skills under `skills/<name>/` (excluding `metadata.distribution: repo-only` skills such as `apply-harness`) are packaged into `dist/skills/<name>-<version>.zip` with `npm run skills:package`. Each archive places `SKILL.md`, `LICENSE`, and the skill's own bundled files at the zip root without external repository links or `.harness.json` dependencies. Publishing and updating external marketplace listings (such as Agensi) is a manual upload of the generated zip.

`npm run check:skills` checks every skill against the release it ships in: a standalone skill must be self-contained, carry its own `metadata.version` and name only npm scripts `package.json` defines; a repo-only skill must name only scripts, files and links that exist. Examples for the consumer belong under the skill's `templates/`, which is not checked. Before a release, `npm run skills:affected` (since the last tag, or `-- <tag>`) lists the skills that name a changed file, to re-read, and the standalone skills whose own files changed, to package and upload again (it warns when such a skill's `metadata.version` is unchanged since the tag); the release entry names both.

## Skill discovery review

Projects opt in via `reviews.skills.days` in `.harness.json` so `npm run check:freshness` warns when `docs/reviews/skills/<YYYY-MM-DD>.md` is missing or stale. Each project owns its own skills; the harness owns only its own skills and this review procedure.

Review these sources:
- Repeated agent or owner work across recent tasks
- Friction notes and recurring copy-paste owner checks
- Domain operations with clear inputs and outputs
- Long procedures re-read in every session
- Existing skills whose instructions have drifted behind their code

Record the dated report at `docs/reviews/skills/<YYYY-MM-DD>.md` and log every candidate outcome in the project's own backlog as one of:
1. **Project skill**: add or update under `skills/<name>/`
2. **Distributable skill**: self-contained skill under `skills/<name>/` (packaged via `npm run skills:package` when applicable)
3. **Harness proposal**: generic workflow proposed to the harness through "Changing the harness from a project"
4. **Not a skill**: decline with its reason

## Adopted external skills

An external skill the harness adopts has a harness skill that pins it and a review record here (owner decision, source, version, integrity, AST IDs checked, limits). Such a skill is repo-only (not copied into projects): a project uses it by reading it from the harness checkout named by `.harness.json`, or registers that file with its client, and never runs the upstream unpinned commands.

**modern-web-guidance** ([skill](https://github.com/voidbrain/project-harness/blob/main/skills/modern-web-guidance/SKILL.md); harness F-143; owner 2026-12-14: "adopt it as a shared skill, pinned to one version, with telemetry off"; [trial](https://github.com/voidbrain/project-harness/blob/main/docs/evaluations/2026-12-14-modern-web-guidance-trial.md)). For HTML, CSS and client-side JavaScript UI work in projects with a web UI.
- **Source**: npm `modern-web-guidance` 1.0.4, publisher GoogleChrome (github.com/GoogleChrome/modern-web-guidance), integrity `sha512-OudeK9K1TMmHc9v7eEwX7oULGeEzwQXry2JKNeLdqcLuWrqHCx5zyt+vTFX35PPBXsN4ym/45JQ+HWgdFiWSPA==`, skill version `2026_12_03-43a3eefc`; Apache-2.0 code, CC-BY-4.0 guides; Node 22+. Reviewed 2026-12-14.
- **Pinned and off**: installed once per machine into a version-named folder outside every repository with `--ignore-scripts`, its integrity compared with the one above; every call sets `DISABLE_TELEMETRY=1` and `--telemetry=false` (telemetry is on by default and sends the search queries and guide IDs to Google Clearcut through a spawned watchdog process). The upstream skill's `npx -y modern-web-guidance@latest` and the CLI's `install`, `update` and `remove` commands (which run `npx skills`) are not used.
- **AST checked**: AST01 (publisher, upstream SKILL.md and the CLI read), AST02 (no dependencies, no install scripts, exact version and integrity), AST03 (reads its bundled guides; writes long results to the OS temp folder; its only network call is telemetry, off), AST05 (the upstream `@latest` instruction replaced), AST06 (runs as the user, needs no secret), AST07 (a new version only through a harness step that repeats this review), AST09 (this record), AST10 (run from the shell in Claude Code; other clients not verified).
- **Limits**: the 17 MB of bundled guides and search index were not read line by line (AST08); "no other network call" is from reading `modern-web.mjs` and `search.mjs`, not a network capture; the trial was one Bricks task per side. Fallback: work without it; a guide never overrides project rules or replaces a test.
