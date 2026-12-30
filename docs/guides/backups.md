# Backups

NERV keeps reminders, memory, the ledger, enrolment and grants in one SQLite database per base. The service protects it in two layers:

- **Nightly snapshot (local):** at 03:30 in your time zone the service takes a consistent copy with SQLite's backup API, checks it, and keeps the newest 7 in `<data home>/snapshots/`. Up to 24 h of changes can be lost.
- **Encrypted off-host copies:** after each snapshot, the service encrypts the newest one and writes it to every folder you list, for example on an external disk. It keeps the newest 7 there too (`keep` changes that).
- **Copies to another base:** the same encrypted copy can go over the Kaji line to an enrolled base, such as Tabgha. That base stores it but cannot open it.

The service only holds the backup **public** key. It can write copies but cannot read them. Only the private key file and its passphrase can open a copy, so keep both away from the machine.

## Set it up (once)

1. Create the backup key on a USB stick or another place off the machine:

   ```bash
   nerv backup keygen --out /Volumes/USB/nerv-backup-key.pem
   ```

   Pick a passphrase of 12 or more characters and store it in your password manager. The command prints a `backup` block.

2. Create the folder on the external disk (for example `/Volumes/Backup/nerv-backups`) and add the printed block to `config.json` in the data home, with your folder:

   ```json
   "backup": { "publicKey": "MCowBQYDK2VuAyEA…", "copies": ["/Volumes/Backup/nerv-backups"] }
   ```

   The service picks it up within a minute. Up to 4 folders are allowed. A folder inside the data home is refused, because it would not be off host.

3. Check it:

   ```bash
   nerv backup status
   ```

   Each folder shows `available`, its newest copy and `current: true` once it holds the newest snapshot.

## Send copies to another base (Kaji line)

On the base that sends (for example the Mac), add the receiving base's ID to `peers`:

```json
"backup": { "publicKey": "MCowBQYDK2VuAyEA…", "copies": ["/Volumes/Backup/nerv-backups"], "peers": ["NERV-02"] }
```

On the base that receives (for example Tabgha), accept the sender. It needs no key:

```json
"backup": { "accept": ["NERV-01"] }
```

The receiver keeps the newest 7 copies per sender in `<data home>/kaji-backups/NERV-01/`. `nerv backup status` shows them there under `received`. If the receiver is offline, the sender logs one line and tries again every 10 minutes. If the receiver does not accept copies, the sender logs it once and waits for the next night.

To restore from a received copy, copy the `.nbk` file to a machine with your backup key and use `nerv backup decrypt` as below.

## When the disk is not connected

The service never creates the folder itself. If the disk is unplugged it logs one line a night ("Off-host copy 1 … waits: its folder is not available") and writes the copy within a minute of the disk being connected again.

## Restore a copy

```bash
nerv backup decrypt /Volumes/Backup/nerv-backups/nerv-2026-11-14.sqlite.nbk \
  --key /Volumes/USB/nerv-backup-key.pem --out ~/restore/nerv.sqlite
```

The command asks for the passphrase, checks the result and never overwrites a file. A changed, truncated or wrong-key copy is refused with nothing written. It does not touch the live database. Replace the live database only with the service stopped.

## A backup that was never put back is not green

Every hour the keeper of the machine reads the age of the last good backup of each data folder: NERV's own, and that of each registered Mac app that keeps data. Once a month it puts the newest backup of each back into an empty temporary folder, compares it with the backup (every table and its number of rows, or every byte), and removes the folder. The backup is only read; the live data is not touched. What it found is in **Health**, "Load, disk, backups and restores". A restore counts only while the backup it was tried on is still there with the same content.

Try it now, or see what is due:

```bash
nerv backup drill --all
```

`"drillDays": 7` in the `backup` block of `config.json` tries it every week instead (1 to 365 days, default 30).

NERV cannot open an encrypted copy: only you have the key. So it reminds you in Health when a copy was not put back within those days, or never. This restores one into a new empty folder and records the day:

```bash
nerv backup restore /Volumes/Backup/nerv-backups/nerv-2026-11-14.sqlite.nbk \
  --key /Volumes/USB/nerv-backup-key.pem --target ~/restore-try
```
