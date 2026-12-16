# Incidents

What to do when something goes wrong with a running NERV. Each case names the machine, the command to paste and the
result to expect. The bases are those of the [device matrix](../acceptance/f005-device-matrix.md): NERV-01 Neo Tokyo-3
(the main Mac), NERV-02 Tabgha (Windows), NERV-03 Calvary (Debian). The data home is `~/.nerv`; on the main Mac the
service runs from the install folder `~/.nerv-app`.

## The main Mac is down

On **NERV-01**, in Terminal:

1. `nerv service status` (on the Mac it prints launchd's view): expect `state = running`. If launchd says it
   could not find the service, or the state is not running, go on.
2. `tail -n 40 ~/.nerv/service-error.log`: the last error names the cause (a port in use, a database error, a
   missing Node).
3. `nerv doctor`: expect `"quick_check":"ok"` under `database`. If it is not `ok`, follow "The database is corrupt".
4. `nerv service start`, then `nerv service status`: expect `state = running`, and the dashboard opens with `nerv open`.

If the Mac itself is lost (it will not boot, or it is gone), on the base you choose as the new main, with the root key
at hand:

1. On the machine holding the root key: `nerv kaji relocate NEW-ID move.json --revoke NERV-01`: expect `move.json`
   written and no base told yet.
2. Copy `move.json` to the new main; there: `nerv kaji promote --relocation move.json`: it checks every base first;
   expect the new epoch stored and pushed. A refusal names the base that answered with a later epoch.
3. On the new main: `nerv kaji main`: expect `Main base: NEW-ID`. Telegram answers from the new main.

Restoring the data on the new main is "Restore from an off-host copy" below.

## The database is corrupt

On the affected base (NERV-01 unless said otherwise):

1. `nerv service stop`, then `nerv service status`: expect launchd to say it could not find the service (stopped).
   Never replace a database while it runs.
2. `nerv doctor`: a `quick_check` other than `ok` confirms the damage.
3. Keep the damaged file: `mv ~/.nerv/nerv.sqlite ~/.nerv/nerv.sqlite.damaged` (and the same for `nerv.sqlite-wal`
   and `nerv.sqlite-shm` when they exist).
4. `ls ~/.nerv/snapshots/`: the newest `nerv-YYYY-MM-DD.sqlite` is last night's (taken at 03:30, 7 kept). Copy it:
   `cp ~/.nerv/snapshots/nerv-YYYY-MM-DD.sqlite ~/.nerv/nerv.sqlite`.
5. `nerv doctor`: expect `"quick_check":"ok"`. Then `nerv service start`: expect `state = running` in
   `nerv service status`.

Everything since the snapshot (up to a day) is lost: reminders added since then are not there; check `nerv list`.

### Restore from an off-host copy

When the local snapshots are gone too, on a machine that has the backup key (the USB stick):

1. `nerv backup decrypt /Volumes/Backup/nerv-backups/nerv-YYYY-MM-DD.sqlite.nbk --key /Volumes/USB/nerv-backup-key.pem --out ~/restore/nerv.sqlite`:
   it asks for the passphrase; expect the copy written and checked. A wrong key or a changed copy is refused with
   nothing written.
2. Or restore straight into a new data home: `nerv backup restore COPY --key PATH --target DIR`: it refuses a folder
   that already holds a database.
3. With the service stopped, put the file in place as in step 4 above and start it. [Backups](backups.md) has the
   details.

## An update failed and NERV restored itself

The owner receives `⚠️ Update <revision> failed: …` with `Restored backup <revision>.` and a recovery line. NERV has
put back the previous version and its database backup and started again. On **NERV-01**:

1. `nerv service status`: expect `state = running`; `nerv doctor`: expect `"quick_check":"ok"`.
2. `nerv update-policy off`, then `nerv update-policy status`: expect automatic updates off, so the same update
   is not tried again tonight.
3. `nerv update --check`: expect `behind origin/main by N commits`: the failed revision is still waiting.
4. Send the failure text and the last lines of `~/.nerv/service-error.log` to whoever maintains the code; turn
   updates back on (`nerv update-policy on`) only after a fixed release.

If the notice says the result is uncertain and the service is not running, start it (`nerv service start`) and run
`nerv doctor`; never run `git pull` in `~/.nerv-app`.

## A credential leaked

On the base that holds it (NERV-01 for all of them today):

| Credential | First, where it was issued | Then, on NERV-01 | Expect |
|---|---|---|---|
| Telegram bot token | BotFather: `/revoke`, then `/token` for a new one | `nerv credentials rotate telegram` (paste the new token, not shown) | `Telegram credential rotated; no secret was printed.` The bot answers again. |
| Cloud API key | The provider's console: delete the key, create a new one | `nerv credentials rotate cloud` | `Cloud credential rotated; …`, and the running service reloads it |
| Admin token | nothing outside NERV | `nerv credentials rotate admin`, then `nerv sessions revoke` and `nerv devices` (revoke any device you do not recognise: `nerv devices revoke NAME`) | `Admin credential rotated; the running service uses it now.` Every dashboard asks to sign in again. |
| Gmail access | Google account, Security, Third-party access: remove NERV | `nerv gmail disconnect`, then `nerv gmail connect` | `nerv gmail status` shows connected again |

A leaked backup key cannot be rotated: make a new one with `nerv backup keygen --out PATH` and delete the old copies.

## A credential was refused or is old

`nerv credentials list` prints each credential's name, where it lives and when it was last rotated, never a value. The
dashboard's Doctor view has a **Credentials** row with each credential's age in days; it turns to a warning and names the
credential (`telegram refused on 2026-12-14`) while the last use was refused (HTTP 401 or 403, `invalid_grant`, a
rejected Web Push JWT). NERV also tells you once per streak in the inbox. A later success clears the warning.

| Credential | Why it is refused | Rotate it, on NERV-01 | Expect |
|---|---|---|---|
| `admin` | rotated elsewhere, or `NERV_TOKEN` changed | `nerv credentials rotate admin` (with `NERV_TOKEN` set, change it there instead) | `Admin credential rotated; the running service uses it now.` |
| `telegram` | revoked at BotFather | BotFather `/token`, then `nerv credentials rotate telegram` | `Telegram credential rotated; no secret was printed.` |
| `cloud` | key deleted or expired at the provider | a new key in the provider's console, then `nerv credentials rotate cloud` | `Cloud credential rotated; …` |
| `gmail` | grant revoked or expired (`invalid_grant`) | `nerv gmail connect` | `nerv gmail status` shows connected |
| `web-push` | the push service rejected the JWT, so far always its subject (B-134) | check `push.subject` in `config.json`, then `nerv reload` | the next push arrives; the row is no longer a warning |

## Two bases both act as main

Symptom: Telegram answers twice, or the log shows `refused: this base is not the active coordinator`. NERV fences the
older main by its coordinator epoch, so writes are refused on the base that lost; the steps decide which base keeps the
role.

1. On each base: `nerv kaji main`: expect the same `Main base: ID` everywhere, and under it the base's own coordinator
   epoch and fence beside the newest epoch in the registry (`nerv doctor` shows them as `coordinator`). A base that
   names another main, or whose epoch is lower than the newest, is behind: the base with the highest epoch holds the
   later state.
2. On the base that should not be main: `nerv service stop`; Telegram now answers once.
3. If the relocation stopped halfway (the target was refused after the old main was drained), on the machine with the
   root key: `nerv kaji relocate OLD-ID back.json`, then on the old main `nerv kaji promote --relocation back.json`:
   expect it to take its state back once every other base answers with no later epoch.
4. Start the stopped base again (`nerv service start`) only after `nerv kaji main` agrees everywhere.
