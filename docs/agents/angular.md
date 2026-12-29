# Angular conventions

Read before changing Angular code (`web/`). Moved from AGENTS.md unchanged (harness 8.12.0, rules by trigger).

You are an expert in TypeScript, Angular, and scalable web application development. You write functional, maintainable, performant, and accessible code following Angular and TypeScript best practices.

## TypeScript Best Practices

- Use strict type checking
- Prefer type inference when the type is obvious
- Avoid the `any` type; use `unknown` when type is uncertain

## Angular Best Practices

- Always use standalone components over NgModules
- Must NOT set `standalone: true` inside Angular decorators. It's the default in Angular v20+.
- Do NOT set `changeDetection: ChangeDetectionStrategy.OnPush` explicitly. `OnPush` is the default in Angular v22+.
- Use signals for state management
- Implement lazy loading for feature routes
- Do NOT use the `@HostBinding` and `@HostListener` decorators. Put host bindings inside the `host` object of the `@Component` or `@Directive` decorator instead
- Use `NgOptimizedImage` for all static images.
  - `NgOptimizedImage` does not work for inline base64 images.

## Accessibility Requirements

- It MUST pass all AXE checks.
- It MUST follow all WCAG AA minimums, including focus management, color contrast, and ARIA attributes.
- One axe pass per main route in the browser suite, with `tools/axe-routes.mjs` (copied from the harness, F-109-T01): a serious or critical violation fails the route, a moderate or minor one is reported. The project keeps its route list in the browser test that runs the pass (one constant, for example `ROUTES = ['/', '/settings']`), and adds a route there when it adds a main page. Tag that test `@axe` (in its title or with the `tag` option): the CI snippet runs it as its own step. The helper takes the suite's own driver (`open(route)` and `evaluate(expression)`) and needs the `axe-core` dev dependency; its header shows the call.
- NERV runs `tools/axe-routes.mjs` on its own CDP driver (`test/fixtures/browser.mjs`): `test/axe-routes.browser.mjs` holds `ROUTES` (`/`, `/full`, `/workshop`, `/coding`, `/apps` and the old `/dashboard/`) and runs in the `browser` evaluation group, so in CI's "Angular bilingual browser acceptance" step, not a step of its own (F-190-T01); the per-page axe checks with `test/fixtures/axe.mjs` stay. <!-- project -->

### Components

- Keep components small and focused on a single responsibility
- Before a new component or view, search the shared UI library and this project's parts, and reuse or extend them, in the library first; a local copy needs a recorded reason (AGENTS.md, "Adding things")
- A component that draws what another component already draws, or grows past one responsibility, is a finding of the audit's code area: reuse the shared one (the design system first) or split it
- One version of each thing: an optional `docs/entities.json` gives each shared concept its `file` and the `names` that define it (its own and known copies); `check:conventions` reports a listed name defined in any other source file. An entity without them checks nothing. It is a text match: a local of a listed name in any scope is reported too, so list specific names (isOwnersStep, not Step). The registry is also checked for completeness (F-157-T01): an exported type, interface or class (not a function, constant or enum: owner 2026-12-19), or a module, that two or more pages (app source files, tests excluded) import must be listed (its name in an entity's `names`, or its `file` as an entity's) or allow-listed, else `check:conventions` names it. The optional top-level `allow` list holds `{ "name": "Step", "file": "src/core/steps.ts", "reason": "…" }`, or `{ "module": "steps", "file": "src/core/steps.ts", "reason": "…" }` for every name of the file; an entry without a name or module, a source file and a reason fails. No `docs/entities.json`: nothing is checked
- Reuse the shared UI library: `conventions.uiRoles` in `.harness.json` names the role map the library ships (owner 2026-12-14: the library owns and versions it; in a consumer it is read from the installed package, such as `node_modules/@voidbrain/bricks/ui-roles.json`, so CI needs no network). Each role gives the library's part and what hand-builds it, a tag (`"dialog"`) or an ARIA role (`"[role=tablist]"`, also set as `role:` in a host object or with `[attr.role]`); `check:conventions` reports a component or template that hand-builds a role, except the part itself (its selector, or its component's for a template) and a file listed in `conventions.uiExceptions` with its `role` and a `reason` (the same reason goes in the UI families table). A named map that is missing, malformed or outside the repository fails, and so does an exception whose file no longer builds its role. Not configured: nothing is checked. A project with hand-built UI left keeps `docs/ui-baseline.json` (`{ version: 1, total, files: { <file>: { <role>: count } } }`, written by `node tools/check-conventions.mjs --baseline`): then each hand-built role, and each `--bx-` token assignment outside `conventions.uiTokenMap` (the token sources; `tokens`: a file, or a list of files and folders, where an entry ending in `/` covers every file under that folder, as a library that defines the tokens sets `["projects/<lib>/styles/"]`; each entry must exist inside the repository), is counted per file instead of reported, a count above the baseline fails, and a lower total fails until `--baseline` rewrites the file in the same PR. `--baseline` refuses a role whose total rose, so hand-built code may move between files (record the move with `--baseline`) but never grow; without a file it writes the first one. Every reconcile lowers the total (the harness's APPLY.md, "Reconciling"; `check:freshness` reads `conventions.uiReconciled`).
- Every new item checks the catalogue, and the count of non-Bricks items only goes down (F-178-T11, owner 2026-12-11). `test/bricks-first.test.ts` finds a hand-built tablist, switch, dialog, disclosure, combobox, sortable list, drawing and a native select, input, textarea, button or table in `web/src`; each is an `- interim:` line in `docs/work/records/F-178.md`, and `docs/bricks-interims.json` holds the count. The test fails when the list is longer than `count` (use the Bricks part; a new interim needs an owner decision quoted on its line) and when it is shorter and `count` was not lowered in the same change. Every Queue A batch carries at least one interim replacement until the list is empty. <!-- project -->
- Styles use tokens only (F-173-T16): `check:conventions` reports a literal colour (`#hex`, `rgb()`, `hsl()` and the other colour functions) in a style, template or component file outside `conventions.tokenFiles` (the files that define the tokens, relative to the repository root). Today's cases are listed in `conventions.literalColours`, one file each; a listed file with no literal colour left fails until it is removed, so the list only gets shorter
- Use `input()` and `output()` functions instead of decorators
- Use `model()` for two-way bound properties with `[(prop)]` syntax instead of pairing `input()` with `output()`
- Use `computed()` for derived state
- Use `linkedSignal()` for state derived from multiple reactive sources that must stay synchronized
- Prefer inline templates for small components
- Prefer Signal Forms (`@angular/forms/signals`) for new forms. They are stable in Angular v22+ and provide signal-based state, type-safe field access, and schema-based validation
- When not using Signal Forms, prefer Reactive forms instead of Template-driven ones
- Do NOT use `ngClass`, use `class` bindings instead
- Do NOT use `ngStyle`, use `style` bindings instead
- Do NOT import `CommonModule`, import only the directives and pipes the template uses, such as `AsyncPipe` or `DatePipe`
- When using external templates/styles, use paths relative to the component TS file.

## State Management

- Use signals for local component state
- Use `computed()` for derived state
- Keep state transformations pure and predictable
- Do NOT use `mutate` on signals, use `update` or `set` instead

## Templates

- Keep templates simple and avoid complex logic
- Use native control flow (`@if`, `@for`, `@switch`) instead of `*ngIf`, `*ngFor`, `*ngSwitch`
- Use the async pipe to handle observables
- Do not assume globals like (`new Date()`) are available.

## Services

- Design services around a single responsibility
- Use the `providedIn: 'root'` option for singleton services
- Prefer the `@Service` decorator over `@Injectable({providedIn: 'root'})` for new singleton services (Angular v22+)
- Use the `inject()` function instead of constructor injection

## Angular pitfalls

- In an `effect()`, read every signal before any guard or optional call (`const on = this.spin(); if (r) r.spin = on`). A signal read behind a false guard, or as an argument of `this.r?.f(this.sig())` while `r` is missing, is never tracked and the effect never re-runs (`check:conventions` flags the second form).
- Signals in `effect()` that write other signals are fine in v22, but wrap reads you do not want tracked in `untracked()`.
- Bind sizes with units (`[style.height.px]`); a unit-less `[style.height]` is ignored.
- Emulated encapsulation does not apply a component's CSS to projected content: layout CSS for projected children lives in the component that owns them.

The convention checker applies default-specific rules to the installed workspace version: standalone at v20+, OnPush at v22+. Install locked dependencies before CI checks; an unknown or cross-major uninstalled range cannot establish a default. Other text checks still run. This heuristic does not replace lint, type checking, accessibility or browser tests. `check:conventions` checks the app in `src/`, or in the folders `.harness.json` names in `conventions.sourceDirs` (each an existing folder inside the repository; one with no app files is reported) when the app lives elsewhere, such as `apps/client/src`. An app outside those folders is not checked at all, so the check passing says nothing about it. An unused export is reported unless it is public API: what the files `package.json` names in `exports` and `types` export, in a package that is not `private`, and what the files `conventions.publicEntries` lists (for example `["src/index.ts"]`) export, with everything they re-export (`export *`, `export { … } from`).
