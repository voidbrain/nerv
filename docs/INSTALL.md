# Installation and Service Setup

## Quick local setup

Requires **Node 24+**. Keep the checkout at a stable absolute path:

```bash
npm ci
npm run build
npm link            # development only: `nerv` runs this checkout (otherwise use `npm start -- …`)
npm start -- init --base NERV-01 --name "Neo Tokyo-3"
npm start -- doctor
npm start -- launch # starts service and opens the signed-in dashboard
```

- **Worktrees:** Each worktree runs its own `npm ci`. If a worktree's `node_modules` is a symbolic link to the primary checkout, remove the link first (`rm node_modules`, not its contents) before `npm ci`, or run `npm run deps:install` (which refuses a linked `node_modules`).
- `serve` supervises three processes on loopback (`127.0.0.1:4317`): the API/UI gateway, an isolated SQLite/scheduler process, and an execution boundary. Stop the foreground process (`Ctrl-C`) before installing a background service.
- User data defaults to `~/.nerv` (`%USERPROFILE%\.nerv` on Windows; override with an absolute `NERV_HOME`). Private credentials (`token`, `anthropic-key`, `telegram-token`, `scrolls.json`) stay local and are never pasted into chat or the repo.
- Rotate a live credential with `nerv credentials rotate admin|telegram|cloud`. Secret input is hidden, old file-backed credentials stop authenticating immediately, and `doctor` reports credential ages without values. `nerv credentials list` names each credential (admin, Telegram, cloud, Gmail, the Web Push key), where it lives and when it was last rotated, never a value.
- Defaults: port `4317`, language `en`, `timeZone` `Europe/Rome`. Edit `config.json` and restart to change them. `"base": {"id": …, "name": …, "accent": "green"}` gives this base's dashboards their default colour (`orange`, `blue`, `green`, `violet`, `ochre` or `mono`); a colour chosen in a browser wins there.
- Automatic updates are off by default. `nerv update-policy on|off|status` (or the dashboard switch) opts this base in: a check every day at 20:00 announces an available revision in Telegram and the inbox with its apply time, it is applied at 03:00 through the safe update path unless you answer "aspetta" / "wait" (postponed one night), never between 08:00 and 23:00. PRs merged after the check go in too: at 03:00 NERV installs the newest revision of main whose CI is green ([Updating NERV](guides/updates.md#automatic-updates)), and the result is reported the same way. The times and the mode are settings: `updatePolicy.schedule` in `config.json` (or `POST /api/update/policy`) takes `mode` (`apply`, or `notify` to announce only), `checkHour`, `applyHour`, `quietFrom` and `quietUntil` (local whole hours; defaults 20, 3, 8 and 23); a change is used from the next minute, without a restart.
- **Update this base** (dashboard Health, beside the availability line) asks you to confirm (**Update now** on the old dashboard does not ask), then hands the update to an updater that runs outside the service. Its status stays beside the button: in progress with the current step, then completed, refused, failed or uncertain (no word for 15 minutes) with the reasons and recovery steps, after a restart or a page reload too, until you press Dismiss or start another update. The result also reaches the inbox once; the updater's log is `~/.nerv/updater.log`, and `GET /api/update/status` returns the same status.

## User services (no open terminal)

```bash
nerv service install   # install and start user service
nerv service status    # check running state
nerv service stop      # stop cleanly; ends the terminals of the Coding page
nerv service start     # start again
nerv service restart   # stop and start; on macOS the terminals go on
nerv service uninstall # remove service definition (keeps data)
```

| Platform | Manager & Unit | Logs & Notes |
|---|---|---|
| **macOS** | `launchd` (`~/Library/LaunchAgents/io.nerv.agent.plist`) | `NERV_HOME/service.log`, `service-error.log`. Runs in GUI login session; pauses during sleep. |
| **Linux** | `systemd --user` (`~/.config/systemd/user/nerv.service`) | `journalctl --user -u nerv.service`. Requires user systemd session; enable linger deliberately if needed. |
| **Windows 11** | Task Scheduler (`NERV Agency`) | `NERV_HOME/service.log`, `service-error.log`. Keep data home private to your Windows account; run `git config core.autocrlf false` if needed. |

### The `nerv` command (launcher)

An installed base runs `nerv` through a small generated launcher, not `npm link` (B-169): the same Node binary, flags and `src/cli.ts` as the service, with the service's `NERV_HOME`, so a shell command never runs another checkout than the service.

- **Where:** `~/.local/bin/nerv` on macOS and Linux (no sudo); `%USERPROFILE%\.nerv\bin\nerv.cmd` on Windows.
- **When:** `nerv service install` writes it and prints its path; `nerv service move` and `nerv update` rewrite it when the Node path or the install folder changes; `nerv service uninstall` removes it. `nerv service launcher` rewrites only the launcher and touches no service definition.
- **PATH:** NERV never edits a shell profile or the user PATH. When the launcher's folder is not on PATH, `service install` prints the one line to add (`export PATH="$HOME/.local/bin:$PATH"`, or the PowerShell line on Windows).
- **Not ours:** a `nerv` file without the generated-by marker, or a symbolic link such as an old `npm link`, is never overwritten; the install reports it and leaves it as it was.
- **Doctor:** `nerv doctor` reports `nervCommand`: ok with the launcher's path, or a warning (missing, another checkout, a foreign file or old `npm link`, its folder not on PATH or another `nerv` earlier on PATH) with the one command that fixes it, run by full path since `nerv` itself may be the problem.
- **`npm link` is for development only:** it points `nerv` at the checkout it ran in, not the installed copy the service runs. On an installed base remove it (`npm unlink -g nerv-agency`) and run `nerv service launcher` from the installed copy.

## Updating, migration, and troubleshooting

- **A look from outside:** `nerv service install` also sets an hourly timer, apart from the service (launchd on macOS, Task Scheduler on Windows), that runs `nerv silent-look`: a message on that machine says when NERV is silent. It starts and restarts nothing. Where the service was installed before, run `nerv silent-look on` once, and again after NERV moved to another folder; `nerv silent-look off` removes it and `nerv silent-look test` shows the message.
- **Updating:** Stop the service, pull, run `npm ci && npm run build`, then start again. Uninstall/reinstall the service if Node or checkout paths change. With Homebrew's Node a new install names its `opt/node` link, which survives `brew upgrade`; a service installed before B-539 names the versioned `Cellar` path and needs one reinstall: `nerv doctor` then shows `serviceNode` with the exact command. (For the managed Mac default profile, use the fenced `nerv nodes lifecycle-inspect` / `lifecycle-apply` flow in [Kaji & Nodes](guides/kaji-and-nodes.md#service-lifecycle-and-local-mac-updates); never `git pull` a running managed service checkout.) [Updating NERV](guides/updates.md) covers `nerv update --check` and `nerv update`. `nerv update` and the dashboard's Update now update the install folder only when NERV runs as the service: a foreground `nerv launch` or `nerv serve` is refused with its pid, so stop it (Ctrl-C) and run `nerv update`. With the service installed, open the dashboard with `nerv open`, not `nerv launch`.
- **Agents and scripts:** an agent or script calls the installed CLI by its path, `~/.nerv-app/src/cli.ts <command>` (for example `~/.nerv-app/src/cli.ts queue 2 done nerv:F-001-T01 --pr 12`): the file is executable and starts `node --use-system-ca` from `PATH`, so it survives a Node upgrade. Every command on the service's data folder (`~/.nerv`) except `help`, `nodes`, `backup` and `service status` first checks the service lifecycle journal (`~/.nerv-lifecycle`); a command given another data folder (`NERV_HOME`, `--home`) skips it, except `nerv service`, which drives the one OS service whatever the folder (B-365). While an update or install is unfinished it answers "Lifecycle operation is unresolved; inspect its receipt before startup." and changes nothing (B-317). Wait for the update to finish, or let the owner resolve it with `nerv service status` and the lifecycle flow; never edit the journal by hand.
- **Legacy 0.1 / Nodo data:** Existing `~/.nodo` directories and `NODO_*` env vars remain supported; `service install` replaces older `io.nodo.agent` / `nodo.service` units. Legacy checkout-local `.nodo` databases trigger migration guidance rather than silent overwrite.
- **Database upgrades:** Schema upgrades are one-way; back up `nerv.sqlite` before updating if you may roll back.
- **Frontend dev (`4318`) & Native companion (`4319`):** `npm run dev` proxies API calls to `4317` for Angular work; `npm run test:browser` runs Chrome/axe checks after build. For the macOS SwiftUI menu-bar preview, see [native/README.md](../native/README.md).
- **A panel on the home Wi-Fi (`4320`, off by default):** run `nerv native-init` once, add `"panel": {"port": 4320}` to `config.json` in the data folder and restart the service. Then `nerv pair --panel Kitchen` prints a line for the panel, good for two minutes; add `--read-only` for one that only shows, `--queues` for one that may also pause and stop a queue, `--resume` for one that may also start it again, and `--host ADDRESS` when this computer has more than one address. `nerv clients` lists panels and `nerv revoke ID` withdraws one. What it may do: [Panels](decisions/native-approvals.md#panels).

## Environment variables

`NERV_HOME` (above) is the one variable a normal install sets. The others below are test and tooling seams; set them only for the purpose named.

| Variable | Read by | Effect |
|---|---|---|
| `NERV_PORT`, `NODO_PORT` | `src/node-lifecycle-execution.ts` | Not a way to change the port (that is `config.json`). The service lifecycle (`nerv nodes lifecycle-inspect` / `lifecycle-apply`) refuses to run while either is set in its environment: it requires persistent configuration without runtime overrides. Unset it before the step. `NODO_PORT` is the legacy 0.1 name. |
| `NERV_TELEGRAM_API` | `src/telegram.ts` | Test only. Replaces the Telegram Bot API base with a loopback stand-in (`http://127.0.0.1`, `localhost` or `[::1]`). Any other address throws, because requests carry the bot token. |
| `NERV_FULL_CHECKS` | `tools/plan-verification.mjs` | CI. `true` makes the verification plan full, as `--full` does ([verification selection](verification.md)). |
| `NERV_VERIFY_GROUPS`, `NERV_VERIFY_PATHS` | `tools/selected-tests.mjs` | CI. The plan hands the selected test groups (comma list) and the changed paths (JSON array) to the selected-test runner. |
| `NERV_TEST_TIMINGS` | `tools/test-timing-reporter.mjs` | The file the test timing reporter writes (default `.test-timings.txt`). |

The `ajv-formats` and `ajv-formats-draft2019` devDependencies are used only by `test/bom.test.ts`, to validate the software bill of materials against its JSON schema; nothing at runtime imports them.

`parse5` (MIT) is a runtime dependency: `src/page-clean.ts` reads an HTML file with it before NERV shows it as a page, since it reads HTML by the standard browsers follow. It was already installed, at the same version, for the build. The software bill of materials takes it from `package-lock.json`.

## Topic guides

| Guide | Covers |
|---|---|
| [Models and Pilots](guides/models-and-pilots.md) | S² (Ollama/LM Studio), Umbilical (Claude), API keys, Dummy Plug outage handling, specialist pilots |
| [Memory, Chat, Tools, and Gate Rules](guides/memory-and-chat.md) | Misato chat, Lilith memory & Instrumentality, MCP tools, Scrolls gate rules, CycloneDX BOM |
| [A Remote MCP Server on the Tailnet](guides/remote-mcp.md) | Register an HTTPS MCP server (a hub on the tailnet), effect classes, an unreachable server |
| [An Agent's Queue Batch over MCP](guides/agent-queue.md) | `nerv mcp-queue`: an agent with no shell reads its batch and reports progress |
| [Channels, Dashboard, and Proactive Watches](guides/channels-and-watches.md) | Dashboard shortcuts & Battery, Telegram (Aoba), daily briefs, chronicle, Hyuga watches |
| [Kaji Line, Remote Workers, and Node Setup](guides/kaji-and-nodes.md) | Base enrollment, Tailscale live link, remote actions, `nerv nodes` bootstrap, lifecycle & root migration |
| [Updating NERV](guides/updates.md) | `nerv update --check` and `nerv update`, coding jobs during an update, automatic updates, recovery |
| [Backups](guides/backups.md) | Nightly snapshots, encrypted off-host copies, `nerv backup keygen\|status\|decrypt` |
| [Incidents](guides/incidents.md) | The main Mac down, a corrupt database, a failed update, a leaked credential, two bases acting as main |
