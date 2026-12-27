# What of the old dashboard is on the new one

For the owner, before the old page (`/dashboard/`) goes: every function of it, where it is on the full dashboard (`/full`), and a picture of it there. First compared on 2026-12-23, again on 2026-12-27 (function by function in both pages' code, on cdce25cb8). The pictures show invented data, on a test page of its own. The old page stays until the owner says that everything is there (F-130-T36).

**There**: on the new page now. **Step**: missing or different, with the step that brings it. **Dropped**: left out, with whose decision it is.

The whole page: [1440 px](../design/F-130-T35/page-1440.png). Home, the page NERV opens on: [1440 px](../design/F-130/home-built-1440.png), [390 px](../design/F-130/home-built-390.png).

## In short

**Moved**: approvals, sorties and their plan, the Sephirot and the MAGI, reminders, Comms and its commands, Debrief, Health, updates, Settings, paired devices, notifications, models and usage, bases with their map, EVA cages, pilots, tools, skills and memory. All on `/full`, in the same places under Eva; approvals, reminders and the chat are on Home too.

**No new place yet**:

| What | Step |
|---|---|
| The Mac menu's approvals entry, `nerv launch` and `nerv open dashboard` still open the old page; so does the app installed from it | F-130-T13, only after your yes |

**Left out, for your yes** (F-130-T36): the Spear for everything at once, which only worked in the demo (one sortie at a time has it), and the Executor on an approval card, which was always "—" (the plan names it).

**Yours to do**: look at the old and the new page side by side under Eva ([dark](../design/B-405-T03/old-new-dark-1440.png), [light](../design/B-405-T03/old-new-light-1440.png); B-405-T01 waits for it); try the new app on the phone, about 15 minutes ([F-130-T46](f130-t46-new-app-on-the-phone.md)); then say whether everything has moved (F-130-T36).

## Header and strip

| Old page | New page | Picture |
|---|---|---|
| NERV, clock, date, theme, mode, colour (the base's own until you choose one), CRT | There | [picture](../design/F-130-T35/header.png), [CRT](../design/F-130/header-crt-dark.png) |
| 特務機関, AGENCY, TACTICAL COMMAND // 中央作戦司令部, the line below it | There, under Eva | [picture](../design/F-130-T35/header.png) |
| LIVE line: this base, the main base or none, recent sorties, time of the last read; that a read failed | There, under Eva, in the page's language, with the links and the language beside it (B-405-T03). A screen reader hears the connection, not every new time | [old and new](../design/B-405-T03/old-new-dark-1440.png) |
| Build number, copied on a press | There | [picture](../design/F-130-T35/header.png) |
| Spear of Longinus for everything | Dropped: hidden on the live page, it only worked in the demo. To be confirmed by the owner in F-130-T36. One sortie: see its plan | — |
| Demo: Simulate model outage, Reset demo, the Dummy Plug banner | Dropped (owner, 2026-12-09: "drop demo", F-130-T27) | — |
| Five tiles, each leading to its panel | There. "Broken or stuck" is called "Health" in Simple | [picture](../design/F-130-T35/tiles.png) |

## Needs you

| Old page | New page | Picture |
|---|---|---|
| Action, pattern, arguments, sync and how it was reached, votes, why it stopped, when it expires, spelling fix | There | [picture](../design/F-130-T35/needs-you.png) |
| Approve once, Edit, Reject; several facts in one card, one by one or all | There | [picture](../design/F-130-T35/needs-you.png) |
| "undo: …" or "no undo", "asked 3 s ago" | There. The old page had them from a list of its own and from when the page was opened; the new one asks the service | [picture](../design/F-130-T35/needs-you.png) |
| Executor | Dropped: always "—" on the live page; the plan names it. To be confirmed by the owner in F-130-T36 | [the plan](../design/F-130-T35/plan.png) |
| Keys a and r, each pressed twice, Esc to cancel; the empty text | There | [picture](../design/F-130-T35/needs-you.png) |
| MELCHIOR, BALTHASAR, CASPER under Eva | There | [picture](../design/F-130-T35/needs-you.png) |

## Sorties and the plan

| Old page | New page | Picture |
|---|---|---|
| Filters, search in all history, Load older sorties, status, number of actions, why; a second click lets a sortie go | There | [picture](../design/F-130-T35/sorties.png) |
| The / key to the search, Esc to empty it | There | [picture](../design/F-130-T35/sorties.png) |
| Origin, start time, pattern letters, who thinks, the reply's last line, the marked match, Show all, search in Comms and memory | There (F-130-T42). Comms and Lilith say when the search filters them | [picture](../design/F-130-T35/sorties.png) |
| The running sortie is picked by itself, and so is the one of a request just sent | There (F-130-T49). One you picked is not taken away; the page neither jumps nor replays for its own pick | — |
| Cost "$0.000" and "Aoba", the same on every row | Under Eva the row says the true channel, and the cost where NERV has one; today no tool records a cost, so none is shown (B-405-T03) | [old and new](../design/B-405-T03/old-new-dark-1440.png) |
| Sephirot, the MAGI at its heart, times, the way a picked sortie took, played stage by stage | There (F-130-T07) | [picture](../design/F-130-T35/flow.png) |
| Plan: actions, effect, pattern, executor, outcome, sync, votes | There | [picture](../design/F-130-T35/plan.png) |
| Spear this sortie, its question and what it did | There | [picture](../design/F-130-T35/plan.png) |
| Started by, Advised by, planning rounds, timings, durations, reply, why there are no actions | There (F-130-T41) | [picture](../design/F-130-T41/before-after-plan-1440.png) |
| Inspect on another base, forwarded and answered | There (F-130-T41) | [picture](../design/F-130-T41/before-after-away-1440.png) |

## Coming up

| Old page | New page | Picture |
|---|---|---|
| Waiting requests with Cancel (the old page also puts them on top of its sorties), delivered reminders with Done, the next reminders | There | [picture](../design/F-130-T35/coming-up.png) |
| Edit and Cancel a reminder, "in 5 min", all-day and from–to, that there are more | There: on Home (F-130-T33) and on the full page, with the same parts (F-130-T39) | [picture](../design/F-130-T35/coming-up.png) |

## Comms

| Old page | New page | Picture |
|---|---|---|
| Trace; All, This sortie and Chat only; ask Misato; New conversation; "queued, 2 ahead"; checklists in a reply | There | [picture](../design/F-130-T35/comms.png) |
| Commands: /help, /status, /cards, /reminders, /why, /brief, /pilots, /bases, /spear, /log | There, from the same list of the service | [picture](../design/F-130-T35/commands.png) |
| One line each with its small portrait, colour by kind, filters in the title bar | There, under Eva (B-405-T03) | [dark](../design/B-405-T03/old-new-dark-1440.png), [light](../design/B-405-T03/old-new-light-1440.png), [390 px](../design/B-405-T03/old-new-dark-390.png) |

Only on the new page: the older messages of every conversation, page by page, in Comms, on Home and in the chat (F-250-T03).

## Debrief, Health, Settings

| Old page | New page | Picture |
|---|---|---|
| What ended, reminders delivered, open a sortie, Mark as read, Hyuga's brief | There | [picture](../design/F-130-T35/debrief.png) |
| Health rows, service sample and peer links, Run doctor, the update: apply, its progress, its outcome with Dismiss | There | [picture](../design/F-130-T35/health.png) |
| The Doctor view of the simple page: the age of each credential, which was refused, and the hints | There, in Health | [picture](../design/F-130-T35/health.png) |
| Its raw diagnostics: the last Instrumentality run, prompt sizes, silent usage sources, desktop control, the MCP servers, the coordinator’s epoch and fence; the hint under Degraded | There, in Health: the folded "All the details" and the hint (F-130-T47) | [picture](../design/F-130-T47/details-1440-en.png) |
| Update schedule, quiet hours, daily brief, time zone, Telegram fresh for, Sync Ratio 80%, Apply; Reload models under Advanced | There | [picture](../design/F-130-T35/settings.png) |
| Paired devices: Pair a device (QR and code), Refresh, Revoke | There | [picture](../design/F-130-T35/settings.png) |
| Notifications on and off, and why they cannot be turned on: blocked, not allowed, not set up | There | [picture](../design/F-130-T35/notifications.png) |

## Models, battery, bases, cages

| Old page | New page | Picture |
|---|---|---|
| Each role's and pilot's model; no model for the consultant (Off) | There, in Models: a pilot's model is changed here, no longer on its card | [picture](../design/F-130-T35/models.png) |
| Keep loaded, first reply cold and warm, the cloud route on or off, how many local models, Ollama's address, the error when they cannot be read | There, in Models (F-130-T40) | [picture](../design/F-130-T35/models.png) |
| Model usage with Older and Newer | There | [picture](../design/F-130-T35/usage.png) |
| Battery and fleet | Dropped: they are FPVBuddy's (owner, 2026-11-25) and show through it | — |
| Bases: state, main, address, key, last heard, reasons, Telegram route and API; revoked ones folded; Chronicle | There | [picture](../design/F-130-T35/bases.png) |
| The map of the bases: who hears whom, the Telegram route, a pulse for each heartbeat | There (F-130-T32) | [picture](../design/F-130-T35/bases.png) |
| EVA cages, their heartbeats, the jobs and machines in them | There (F-130-T31) | [picture](../design/F-130-T35/cages.png) |

## Pilots, tools, skills, memory

| Old page | New page | Picture |
|---|---|---|
| Pilots by stage, who thinks now, the call name and the second name | There; Edit names on each card (F-130-T31) | [picture](../design/F-130-T35/pilots.png) |
| Tools with their grants, Grant again; NERV's own tools folded | There | [picture](../design/F-130-T35/tools.png) |
| Skills by stage | There | [picture](../design/F-130-T35/skills.png) |
| Facts: add, edit, forget, shareable, history; summaries | There | [picture](../design/F-130-T35/memory.png) |

## The ways in: Mac menu, commands, the installed app

| Old page | New page | Picture |
|---|---|---|
| Mac menu: the approvals entry opens `/dashboard/` | Step: F-130-T13 points it at the full page. Its other entry already opens the new page. The approvals themselves are there | [the approvals](../design/F-130-T35/needs-you.png) |
| `nerv launch` starts NERV and opens `/dashboard/` | Step: F-130-T13. `nerv open full` already opens the full page | — |
| `nerv open dashboard` opens `/dashboard/` | Step: F-130-T13 | — |
| Installed app: own icon, full screen, stays signed in after a pairing code, notifications, a tap opens it | There: the new app does the same, opening on `/` | [picture](../design/F-130/home-built-390.png) |
| Installed app: an opened reminder is confirmed twice, by the worker and by the page, so it does not also go to Telegram | There; the owner's phone tries it in F-130-T46 | — |
| Pairing QR and link: the page shows the code and how to install the app | There (F-130-T45): the QR opens `/` | [picture](../design/F-130-T35/pairing-390.png) |
| Installed app: address and icon | Step: F-130-T13. The phone treats it as another app: install the new one, type a new pairing code and turn notifications on there; the steps are in F-130-T46 | — |
