# Dashboard and Native UI Specifications

Detailed component, visual, and interaction rules for the NERV dashboard (`web/public/dashboard/`) and native macOS companion (`native/`). For palette tokens, voice, i18n, and PWA basics, see [STYLE-GUIDE.md](../STYLE-GUIDE.md).

## Dashboard themes and lore

- **Three-part selector:** **Theme** (*Eva* or *Simple*), **Mode** (*dark* or *light*), **Colour** (*orange*, *blue*, *green*, *violet*, or *ochre*).
- **Tokens:** `palette()` in `dashboard.js` is the single source of truth; `test/dashboard.test.ts` enforces WCAG AA (4.5:1) across all 20 combinations. Eva · Dark · Orange matches `:root`. Legacy names map to their nearest combination. `--qr-ink`/`--qr-paper` (pairing QR, F-118-T05) stay black on white outside `palette()`.
- **Eva lore scripts (`.jp-only`):** Japanese kanji (`.mk`, `--kanji`) for MAGI seats and Hebrew (`lang="he"`, no letter-spacing) for the 11 numbered Sephirot nodes; hidden in *Simple* theme.
- **Build badge:** outlined header button next to the clock showing `v1.N` (first-parent commits on `main`, package version fallback), with `git rev-parse --short` hover/copy state.

## CRT effects and animations

- **Brightness dips & bands:** 4–8% dips over 31 s with eased zero-velocity band passes (4.5–10 s move, 4.5–14 s rest).
- **Signal noise:** 1 px specks in text token color (12–40% alpha, ≤0.045% pixels capped at 1,800, ≤90 ms refresh).
- **Accessibility & cancellation:** animations and canvas noise stop and clear when CRT is off, *Simple* theme is active, document is hidden, or `prefers-reduced-motion` is set (reduced motion keeps static scanlines/vignette only). CRT MAGI headings use a 70% identity / 30% text mix for AA contrast. In a light mode the CRT keeps lighter scanlines (8 % black) and a softer vignette and drops the brightness dips, which faded dark text below AA (B-154); MAGI seats tint their polygon by verdict at 6 % in a dark mode and not at all in a light one, so seat text keeps AA on every verdict; the timeline's step numbers, skipped steps and unvoted MAGI seats use `--muted` instead of opacity.
- **Workspace:** `/full` draws the same overlay with `nerv-crt-overlay` (`web/src/crt-overlay.ts`, F-130-T12): the CRT toggle shows only in Eva, is off by default and is kept in this browser (`nerv.workspace.crt`); the band plan and noise density come from `src/header-chrome.ts`.
- **Sephirot paths:** reflect recorded route history; busy nodes pulse gently (disabled on reduced motion). A sortie whose action the owner declined at Misato's apartment (or that expired there) draws its own route from the apartment to Debrief in the decision colour; Entry Plug and the EVA cages stay unmarked, since nothing ran.
- **Flow header & EVA instances:** the *Sephirot · sortie flow* header names the selected sortie by its code only (for example `S-6E26`); the EVA panel lists live instances per class (`EVA-00`..`EVA-03`), per machine, with pilot, job and state, and empty classes explicitly say so (stacking class name and status on two lines).

## Panels and controls

- **Empty & degraded states:** empty panels explain why and what to do next; unimplemented live panels read *planned · not connected yet*. Poll failures preserve last data and escalate through *REFRESH DELAYED* → *STATUS UNAVAILABLE* → *SERVICE UNREACHABLE*.
- **Sortie cards & shortcuts:** each sortie carries a one-sentence service-generated *why*. Outside text inputs, `/` searches and `a`/`r` approve/reject with a two-press confirmation announced in visible text.
- **Models, Battery & Pilots:** Models and Battery share accessible tabs (preserving unsaved drafts across polls). Battery shows paged accounting with per-page estimated currency subtotals and price provenance. Pilot cards keep inline `Model` label, selector, and Apply button.
- **Map & Midori:** legend has **■ Bases** and **- Kaji line** headings; base names keep their case, and in the list under the map each name takes its status colour (`--ok`, `--warn`, `--muted`); routes to the main base are dashed `--ok` lines, moving while both ends are up, and carry the message pulses; when a main base exists, peers are also joined by a thin, still, `--muted` dotted *heartbeat mesh* line (heartbeats run between every pair; nothing is routed along it, and this base does not observe it, so it claims no state); main base uses a larger square with an outer outline circle; Midori (round Telegram node, dotted links) keeps its `--info` blue so it never reads as a base; only its small status dot and its label reflect recent Bot API checks in the bases' status colours (`--ok` responding, `--warn` failed, `--muted` unchecked), separately from message pulses (`--info` dots) and send outcomes; base pulses use the same status colours (`--ok` online, `--warn` standby, none offline). The list header reads *n/m online · ● Midori live / failed / unchecked*; revoked bases stay in the signed registry but are folded under a closed *Revoked (n)* section.
- **History & Search:** paginated `Previous page` / `Next page` controls preserve focus and label page counts; search filters loaded sorties, memory facts, and Comms without claiming full trace search.

## Native macOS companion

- **Menu bar:** monochrome seven-eye template icon, English/Italian switcher, up to 5 pending reminders with Mac-local dates. **Quit companion** leaves the daemon running; **Stop NERV Agency** requires destructive confirmation.
- **Pairing & renewal:** uses `SecureField` (never exposes admin bearer tokens); renewal preserves the active credential until the new one is saved.
- **Approval previews & notifications:** up to 5 read-only bounded cards with live TTL and a credential-free *Review in dashboard* link. Notifications use generic bilingual copy from enablement onward and never claim banner delivery or pending status.
