# Updating NERV

NERV runs as a service from its install folder (`~/.nerv-app`, or the folder `NERV_INSTALL` names). Your development checkout is never what the service runs, and pulling it changes nothing for the service. Update the install folder with `nerv update`, the dashboard's **Update now**, or the automatic update policy.

## Check first

```bash
nerv update --check
```

It prints the install folder and one of:

- `Up to date with origin/main at <revision>.`
- `<revision> is behind origin/main by N commits (<revision>).`
- `<revision> already contains origin/main (<revision>).`
- `Could not compare with origin/main: <reason>`

It downloads the missing commits to count them and changes nothing else: no ref moves, the service keeps running.

## Update

```bash
nerv update
```

On a base that is behind, NERV:

1. fetches origin/main into the install folder and previews the update;
2. refuses before stopping anything when the update cannot run (the reasons are printed, the service is untouched). Too little free disk space is one of them: it says how much is needed and how much is missing. On a Mac the terminals of the Coding page go on through an update. When the new version cannot show those that are open, `nerv update` names them and asks first; an update that nobody can answer is refused with their names;
3. stops the service, backs up the data, rehearses the update, builds, starts and verifies the new revision;
4. starts the previous revision again when the update is refused after the stop and nothing was changed. That includes a backup, a download, a trial or a checkout that fails and leaves code and data as they were; NERV reads them again to know it.

While it works, `nerv update` shows each step with its time: checking for a new version, waiting for coding jobs, fetching, checking the plan, stopping, copying the data, trying the new version on that copy, dependencies, build, start, health check. In a terminal the running step moves; in a log, with `--background` and in the updater's own log each step is a plain line when it starts and when it ends. `NO_COLOR` leaves out the colours. The Health page shows the same steps in the same words, in the language NERV is set to.

Every open page of the workspace (`/`, `/full`, the Workshop, Gauntlet and Coding) says it too, whoever started the update: one line at the top with the running step and its time. While NERV is off the page keeps what it shows, says that NERV restarts and comes back by itself, and waits. After 3 minutes without an answer the line says so and gives the command that shows where the update is. When the new version answers the page reloads once by itself; if you have typed something that is still on the page, it offers **Reload** instead. An update that did not complete says why, until you close the line. The old dashboard (`/dashboard/`) shows the steps only beside its Update now button.

It ends with `NERV is updated: <old> → <new>.`, or with the outcome, `Why:` and `Next:` lines that say what to do. When NERV was only slow to answer its health check, the first line says that nothing changed and to try again in a minute. The result also reaches the inbox once.

When the outcome is `uncertain`, NERV may be stopped: `Why:` names what did not match, for example another commit or a process that changed; follow the `Next:` lines. If the update stopped NERV and it stays stopped, the updater writes that to the linked Telegram chat, because the inbox and push need NERV running. On a base whose right to use the bot ended while NERV was off, the message says so: which base sends it, and that it may no longer be the one in charge. Without a linked chat, or on a base known not to be in charge, nothing is sent: `~/.nerv/updater.log` and the output of `nerv update` say it. When NERV is stopped and no update is unfinished, `nerv service start` starts it.

### An update that ended uncertain while NERV runs

When an update stops at its last check, the first `Next:` line names this command. Try it before you stop NERV or go back to the old version:

```bash
nerv update --confirm-running 412
```

The number is the update's fence, printed in that line. The command stops nothing, starts nothing and installs nothing. It asks the full health check again and compares the service, the installed commit, the running process, the database schema, the configuration and the install folder. When all of it is right, it closes the update, the dashboard shows it as completed, and later updates work again. Running it a second time only says that the update is already closed. If the dashboard still shows the update as running, the answer names the time after which to run it once more.

Otherwise it changes nothing and says what to do:

- **Try again in a few minutes**: NERV is busy, still starts or was just restarted, or the updater still runs. Leave NERV running. When NERV's processes take no connection, the answer names their pids: other pids at the next try mean that NERV crashes, so go on with the next steps.
- **Put that back**: NERV runs, but its key or a file in the install folder changed since the update.
- **Go on with the next steps**: the update is not healthy. Follow the other `Next:` lines.

A setting you changed meanwhile does not stop it: the answer names the setting, or counts it when NERV does not know it. Only when the update's backup is gone, and it cannot tell what changed, it asks you to put the configuration back.

It also refuses an update that ended before its last check.

### A stop that did not finish

While coding-agent jobs run, `nerv update` drains NERV (F-226): no new coding job starts (a job card approved meanwhile stays pending), the running ones finish, then the update runs and NERV starts jobs again. It shows the jobs it waits for and the latest time it waits (each job's 30-minute limit plus 5 minutes); past that it gives up and changes nothing. An update never ends running agent work. The Health page shows the drain as the update's step. A job started without a card while NERV drains is refused with the reason; an approval card still expires after its hour, so approve it again if the drain outlasted it. `--cancel-drain` works only while the update waits: once it has begun to stop NERV, the update ends the drain itself.

```bash
nerv update --background    # the same update in its own session; output in ~/.nerv/updater.log
nerv update --cancel-drain  # NERV starts jobs again; the waiting update stops without changing anything
```

Right before the stop, NERV starts no action any more (F-249-T05): an approval that comes then decides nothing, the card keeps waiting, and the answer says to try again in a few minutes. The update waits up to 5 minutes for the approved actions that still run, such as a mail or a print start. It gives up and changes nothing when one does not end, or when NERV does not know whether one has ended, and names the action and the time until which it can hold the update back: one hour after it started, or after its time was up. After that the update goes ahead even if the action still runs. An update does not wait for an action when NERV is already stopped. If the update gives up or its process dies, NERV starts actions again by itself, after 15 minutes in any case. A print can always be paused with your own words. `nerv service stop` does not wait for actions.

When a drain has jobs to wait for, NERV writes one notice in the inbox: the jobs, the latest time and how to cancel. It is a debug notice, so Telegram gets it only with `/notices all` ([notice levels](channels-and-watches.md)). NERV writes one more when the drain ends; after `nerv service stop` that comes when the service next starts, and after an uninstall never. During the watch's quiet hours (`watch.quietHours`) both notices wait until the quiet hours end.

Stopping or removing the service drains the same way (F-226-T02): `nerv service stop`, `nerv service uninstall`, and `nerv nodes lifecycle-inspect` and `lifecycle-apply` with `--action stop` or `uninstall`. They wait for the running jobs, then stop. Past the time limit, or after `nerv update --cancel-drain`, they stop nothing. `lifecycle-inspect` plans once the jobs have ended and `lifecycle-apply` holds the drain again through the stop. A job that starts between the two makes the apply wait for it, or refuse with "make a fresh plan". A job whose runner has stopped never finishes, so no drain waits for it (`nerv eva jobs` reconciles it). During an unfinished coordinator promotion `nerv service stop` does not drain: no command opens the database then.

The stop gives the processes it planned to stop a few seconds to exit, then sends SIGTERM, then SIGKILL, only to the service's own processes and only while each is still the process it saw before the stop. A detached agent job or a foreground `nerv serve` and its children never get a signal. If a planned process still runs, the stop fails and every later update or start is refused until it is released. `nerv update` then says so: while a planned process is alive it names its pid; once nothing is alive it prints the command to run:

```bash
nerv update --release-stop 299
```

The number is the stop's fence, printed in that line. It checks again that the service and every process the stop planned are stopped, releases the stop, and updates (or, on an up-to-date base, leaves the service stopped for `nerv service start`).

`nerv update` works only when NERV runs as the service. A foreground `nerv launch` or `nerv serve` is refused with its pid: stop it (Ctrl-C) and run `nerv update` again.

## From the dashboard

**Update this base** (Health, beside the availability line, only when an update is available) asks first, naming the base and the revision; once you confirm, it runs the same update from an updater outside the service. It updates only the base that serves the page: another base in the lists has no update button. On the old dashboard the button is still **Update now** and does not ask. Its status stays beside the button, after a restart or a page reload too, until you press Dismiss. The updater's log is `~/.nerv/updater.log`.

## Automatic updates

Automatic updates are off by default. `nerv update-policy on|off|status` turns them on for this base: a check at 20:00 announces an available revision, and at 03:00 NERV updates through the same safe path unless you answer "aspetta" or "wait". The [install guide](../INSTALL.md) lists the times you can change.

- **Which revision:** the newest one on main whose CI is green when the update applies, so PRs merged after the check go in too. A revision whose CI is still running or failed is never installed. If no newer revision is green, or GitHub cannot be read, nothing is installed; NERV gives the reason and tries again the next night.
- **"wait":** it moves the whole update by one night, late PRs included. Say it again for one more night.
- **After a restart:** the announced update and your "wait" are kept (`~/.nerv/update-schedule.json`). If a manual update has already installed everything, the night's update is dropped.
- **If the hour is missed:** when NERV was off at the apply hour and comes back more than 10 minutes later, it installs nothing then. The update moves to the next apply hour, and NERV tells you the new time so you can still say "wait". If you updated by hand in the meantime, NERV says nothing, or announces what is new on main since then.
- **If NERV cannot save the schedule** (a full disk, for example), it tells you once, installs nothing and tries again every minute.
- **Nothing announced, nothing applied:** if the check found the base up to date, PRs merged later wait for the next check.

## Other bases

To update a base you reach over the Kaji line, see [Kaji and nodes](kaji-and-nodes.md#service-lifecycle-and-local-mac-updates).

## Apps and services besides NERV

Every hour NERV reads which version of itself, of Coordinator and of each registered Mac app runs, and which one is the newest on main with every check passed. **Health**, "Versions that run", shows both, since when it is behind and how the last update ended.

NERV updates only what you allow there; everything is off at first. **Allow** adds `service:coordinator` or `app:ID` to `updatePolicy.targets` in `config.json`. An allowed one is updated outside the hours in which nothing is updated (`quietFrom` to `quietUntil`), one at a time, with the update it already has: an app with its Update, Coordinator with a pull that only goes forward and a new start of its service. It waits, and says why, when an app has something unsaved, when its files are not the registered ones (its Open button would stay away), when it does not say how it is built, or when Coordinator's folder has changes or needs other packages. **Update now** does it once without the permission.

After every update, also one you made, NERV reads its own pages: the page answers, the Summary has every project with its steps, the Rules page answers, the queues go on. What is still wrong after 25 minutes brings the version before back, where you allowed updates, and you get a message. The same version is not tried again. After an update of NERV it also looks at each of your other bases that was on before, and at what was open (reminders, waiting cards, queues, schedules, plans, paused sessions). A base that did not come back or works worse after 25 minutes, or something open that is gone, is named in a message, also when the update itself failed or went back; a base that was away already when the update came is not; NERV does not go back for it, because the version before would not mend it, and the update counts as done. What it could not read before or after is named there too. An update that another base makes by itself, at another time, is not looked at from here. NERV itself goes back only through the same checks as any update: a copy that cannot read the data is refused.
