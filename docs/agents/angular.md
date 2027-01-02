# Angular conventions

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

- It MUST follow all WCAG AA minimums, including focus management, color contrast, and ARIA attributes.
- One axe pass per main route in the browser suite, with `tools/axe-routes.mjs` (copied from the harness, F-109-T01): a serious or critical violation fails the route, a moderate or minor one is reported. The project keeps its route list in the browser test that runs the pass (one constant, for example `ROUTES = ['/', '/settings']`), and adds a route there when it adds a main page. Tag that test `@axe` (in its title or with the `tag` option): the CI snippet runs it as its own step. The helper takes the suite's own driver (`open(route)` and `evaluate(expression)`) and needs the `axe-core` dev dependency; its header shows the call.
- NERV runs `tools/axe-routes.mjs` on its own CDP driver (`test/fixtures/browser.mjs`): `test/axe-routes.browser.mjs` holds `ROUTES` (`/`, `/full`, `/workshop`, `/coding`, `/apps` and the old `/dashboard/`) and runs in the `browser` evaluation group, so in CI's "Angular bilingual browser acceptance" step, not a step of its own (F-190-T01); the per-page axe checks with `test/fixtures/axe.mjs` stay. <!-- project -->
- Every page passes the page check, `tools/page-check.mjs` (F-173-T48), in the browser suite: 390, 768 and 1440 px, light and dark, every language, long words, the keyboard, the colours and the words a person reads. A new route is added to `pageCheck.routes` in `.harness.json` in the same change. How to run it and what an exception needs: [convention checks](angular-checks.md), "Every page".
- NERV's routes stand in `web/src/app.ts`, which `check:rules` does not read: `test/page-check-settings.test.mjs` compares them with `pageCheck.routes`. No browser test runs the page check yet, so nothing refuses a page that breaks the line above: F-191-T28 brings it. <!-- project -->

### Components

What `check:conventions` checks about shared parts, the UI library, literal colours and where it looks: [convention checks](angular-checks.md).

- Keep components small and focused on a single responsibility
- A component that draws what another component already draws, or grows past one responsibility, is a finding of the audit's code area: reuse the shared one (the design system first) or split it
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

- Use `computed()` for derived state
- Keep state transformations pure and predictable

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
