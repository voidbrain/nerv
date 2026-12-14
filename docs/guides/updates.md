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
2. refuses before stopping anything when the update cannot run (the reasons are printed, the service is untouched);
3. stops the service, backs up the data, rehearses the update, builds, starts and verifies the new revision;
4. starts the previous revision again when a step after the stop refuses.

It ends with `Outcome: completed.` and the revision, or with the outcome, `Why:` and `Next:` lines that say what to do. The result also reaches the inbox once.

### A stop that did not finish

While coding-agent jobs run, `nerv update` drains NERV (F-226): no new coding job starts (a job card approved meanwhile stays pending), the running ones finish, then the update runs and NERV starts jobs again. It prints the jobs it waits for and the latest time it waits (each job's 30-minute limit plus 5 minutes); past that it gives up and changes nothing. An update never ends running agent work. The Health page shows the drain as the update's step. A job started without a card while NERV drains is refused with the reason; an approval card still expires after its hour, so approve it again if the drain outlasted it. `--cancel-drain` works only while the update waits: once it has begun to stop NERV, the update ends the drain itself.

```bash
nerv update --background    # the same update in its own session; output in ~/.nerv/updater.log
nerv update --cancel-drain  # NERV starts jobs again; the waiting update stops without changing anything
```

The stop gives the processes it planned to stop a few seconds to exit, then sends SIGTERM, then SIGKILL, only to the service's own processes and only while each is still the process it saw before the stop. A detached agent job or a foreground `nerv serve` and its children never get a signal. If a planned process still runs, the stop fails and every later update or start is refused until it is released. `nerv update` then says so: while a planned process is alive it names its pid; once nothing is alive it prints the command to run:

```bash
nerv update --release-stop 299
```

The number is the stop's fence, printed in that line. It checks again that the service and every process the stop planned are stopped, releases the stop, and updates (or, on an up-to-date base, leaves the service stopped for `nerv service start`).

`nerv update` works only when NERV runs as the service. A foreground `nerv launch` or `nerv serve` is refused with its pid: stop it (Ctrl-C) and run `nerv update` again.

## From the dashboard

**Update now** (Health, beside the availability line) runs the same update from an updater outside the service. Its status stays beside the button, after a restart or a page reload too, until you press Dismiss. The updater's log is `~/.nerv/updater.log`.

## Automatic updates

Automatic updates are off by default. `nerv update-policy on|off|status` turns them on for this base: a check at 20:00 announces an available revision, and it is applied at 03:00 through the same safe path unless you answer "aspetta" or "wait". The [install guide](../INSTALL.md) lists the times you can change.

## Other bases

To update a base you reach over the Kaji line, see [Kaji and nodes](kaji-and-nodes.md#service-lifecycle-and-local-mac-updates).
