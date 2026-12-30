# NERV Agency

**Your machines, connected.** A local-first proactive personal agent built in TypeScript with an Angular frontend.

## What works today

- **Local core & gate:** CLI and loopback HTTP/WebSocket API (`127.0.0.1:4317`) with SQLite reminders, durable inbox, restart catch-up, Misato step-by-step planning, Casper local intent review, Scrolls gate rules, and Lilith confirmed memory.
- **Models & pilots:** Local S² routes (Ollama/LM Studio), optional Umbilical cloud route (Claude for Misato), Dummy Plug outage detection, specialist pilots, and SQLite token/cost accounting.
- **Channels & UI:** Bilingual (EN/IT) Angular workspace (pages below), Aoba Telegram bot, Hyuga daily briefs and proactive watches, web push in the installed app, and macOS menu-bar companion preview.
- **Coding agents:** Queues of planned steps that run coding agents batch by batch. You save a queue once on the signed-in page; its batches then start and its jobs open their pull requests without a card, until you pause or stop it, or it reaches an end time or step limit you set. NERV's lander merges the pull requests you tell it to land, once their checks pass; when a queue waits at its limit of open pull requests, the lander also merges the approved ones with green checks by itself.
- **Terminals, files and SSH hosts:** On the Coding page you open terminals on this Mac, read files in the Files window and edit those of a worktree there, and save SSH hosts to open a terminal on. Only the dashboard's sign-in or a paired phone may open them; a program's token (the admin token) is refused.
- **3D printing:** Starts a sliced file on a Bambu Lab A1 over the local network, after you approve the exact file, material and printer. Asking for the printer's status and pausing or resuming a print from chat are built, but not yet confirmed on a real print.
- **Multi-base & operations:** Signed Kaji line over Tailscale, remote worker execution, `nerv nodes` discovery/inspection/bootstrap, [updates](docs/guides/updates.md) rehearsed on a copy of your data, CycloneDX BOM, and versioned evaluations.
- **Planned & open work:** See [the areas](docs/areas.json) (ordered across projects on the coordinator's live index) and [the backlog](https://github.com/voidbrain/nerv/blob/backlog-views/docs/BACKLOG.md) (published from `main`; `npm run work:build` then `node tools/backlog-recap.mjs` builds it locally) for upcoming milestones, platform adapters, and open features.

## Pages

The service serves them on `http://127.0.0.1:4317`. The commands below open a page signed in; the Workshop, Coding and Gauntlet pages are links on the full dashboard.

| Page | What it is for |
|---|---|
| `/` | Home: how NERV is, what waits for your yes, the chat with Misato (typed or spoken), the coming reminders and your messages (`nerv open`; on a Mac also `nerv open chrome`, `firefox`, `safari` or `edge`) |
| `/full` | The full dashboard (`nerv open full`) |
| `/workshop` | Planning: the River (each queue's batches, with the Landing zone where pull requests merge), the Timeline and the solution's steps |
| `/coding` | The coding jobs, each with its own job view, the terminals, the Files window and the saved SSH hosts |
| `/apps` | Your registered apps and web pages: how each one is, Open, and Start or Stop for an app on this Mac (a link on Home) |
| `/gauntlet` | Evaluation packs, the models measured and their results |
| `/dashboard/` | The older dashboard, which `nerv launch` still opens (`nerv open dashboard`) |

## Quick start

Requires **Node 24+**.

```bash
npm ci
npm run build
npm link            # optional: adds the `nerv` command
npm start -- init --base NERV-01 --name "Neo Tokyo-3"
npm start -- launch # starts service and opens http://127.0.0.1:4317/dashboard/
```

Common commands (`nerv <cmd>` or `npm start -- <cmd>`):

```bash
nerv doctor
nerv remind "Renew car insurance" "2030-01-15T09:00:00+01:00"
nerv chat "What reminders do I have?"
nerv service install   # macOS launchd, Linux systemd --user, Windows Task Scheduler
nerv update --check    # is a newer version available? changes nothing
nerv update            # update the installed service (docs/guides/updates.md)
nerv update-policy on  # scheduled automatic update: checked 20:00, applied 03:00 unless you say "aspetta" (times and notify-only mode in updatePolicy.schedule)
```

Verification: `npm test`, `npm run typecheck`, `npm run test:headless`, `npm run test:browser` (Chrome/Chromium after build).

## Where things are

| Path | Owns |
|---|---|
| `src/` | Local backend, CLI, persistence, and Kaji network contracts |
| `web/` | Angular workspace, NERV dashboard, and brand marks |
| `test/` | Unit, integration, headless, and browser acceptance tests |
| [docs/README.md](docs/README.md) | Full documentation map and ownership |
| [docs/INSTALL.md](docs/INSTALL.md) | Installation, user services, and topic guides |
| [docs/STYLE-GUIDE.md](docs/STYLE-GUIDE.md) | Brand tokens, accessibility, and UI specifications |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System boundaries, trust, and vocabulary |
| [docs/areas.json](docs/areas.json) & [backlog](https://github.com/voidbrain/nerv/blob/backlog-views/docs/BACKLOG.md) | Areas, open work, and queue order |

## Contributing

Read [AGENTS.md](AGENTS.md), [area notes](docs/agents/areas.md), [backlog rules](docs/BACKLOG-RULES.md), [periodic procedures](docs/periodic-procedures.md) (including [Suitable models review](docs/agents/models-review.md)), and [verification mapping](docs/verification.md). Author backlog changes in `docs/work/records/` and `docs/work/tasks/`, then run `npm run work:build` and `npm run check:fast` before pushing.
