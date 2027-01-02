# F-062-T07: NERV's backup on the home backup drive, and one restore

About 15 minutes, at home, on the Mac. NERV makes a copy of its data every night, but each one stays on this Mac. This
page puts an encrypted copy on the home backup drive and restores one, to see that it works. The running NERV is never
touched: a restore refuses to write where a database already stands. Agreed bounds (F-062-T01): up to 24 h of data
lost, restore within 1 h.

**You need** the home backup drive switched on, and a USB stick for the key. The key never goes on the drive: a thief or a fault would
take both. It cannot be made again, and without it or its passphrase no copy can be opened.

Not tried yet: NERV's background service writing to a network folder. Step 4 shows it.

## 1. Open the drive in Finder

1. In the drive's own app, make a folder `NERV-backups` in your own space with a folder `nerv` in it (each app has its own), and
   check that sharing for Mac (SMB) is on.
2. In Finder choose **Go → Network**, open the drive, press **Connect As…** and sign in with your name on the drive and
   password. Tick **Remember this password in my keychain**.
3. Open the shared folder that holds `NERV-backups`.

Then find its path. Type `COPIES=` in Terminal, drag the folder `nerv` inside it from Finder onto the window, press Enter,
and run the second line:

```bash
ls -ld "$COPIES" && touch "$COPIES/try" && rm "$COPIES/try" && echo "can write: $COPIES"
```

Expected: `can write: /Volumes/…/NERV-backups/nerv`. Anything else: stop and paste it. Keep this Terminal window open until the
end.

## 2. Make the key on the USB stick

Put the stick in and write its name in place of `YOUR-STICK`. It asks for a new passphrase (12 characters or more)
twice. Save the passphrase in your password manager first.

```bash
KEY=/Volumes/YOUR-STICK/nerv-backup-key.pem
nerv backup keygen --out "$KEY"
```

Expected: `Backup key created: …`, then a block with `"publicKey"`. That long value is not secret: the next step needs it.

## 3. Tell NERV where the copies go

Put the `publicKey` value between the quotes of the first line. The rest of NERV's settings stay as they are, and the
settings of before are kept in `config.before-backup.json`.

```bash
PUBLIC='PASTE-THE-PUBLIC-KEY'
cp -p ~/.nerv/config.json ~/.nerv/config.before-backup.json
COPIES="$COPIES" PUBLIC="$PUBLIC" node -e '
  const fs = require("fs"), file = process.env.HOME + "/.nerv/config.json";
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  config.backup = { ...config.backup, publicKey: process.env.PUBLIC, copies: [process.env.COPIES] };
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + "\n");
  console.log("written");'
```

Expected: `written`.

## 4. Wait for the first copy

```bash
sleep 70; nerv backup status; ls -l "$COPIES"
```

Expected: the folder stands under `"copies"` with `"available": true` and `"current": true`, and it holds a file
`nerv-<date>.sqlite.nbk`.

The Mac may ask whether `node` may open files on a network volume: press **Allow**. If NERV's first try was refused
before that, it tries again only the next night: do steps 4 to 6 the day after. `not configured`, `"available": false`, or
still no copy the day after: stop and paste the output.

## 5. Restore that copy, timed

It goes into a new folder and asks for the passphrase of step 2.

```bash
COPY=$(ls "$COPIES"/nerv-*.sqlite.nbk | tail -1); DAY=$(basename "$COPY" .sqlite.nbk)
time nerv backup restore "$COPY" --key "$KEY" --target /tmp/nerv-restore-drill
```

Expected: `Restored and verified in <n>ms: /tmp/nerv-restore-drill/nerv.sqlite`, and a `real` time well under 1 hour.

## 6. Compare it with the night's copy

It only reads, on both sides.

```bash
for t in registry grants reminders deliveries approval_deliveries; do
  printf '%-20s snapshot %-6s restored %s\n' $t \
    "$(sqlite3 -readonly ~/.nerv/snapshots/$DAY.sqlite "select count(*) from $t")" \
    "$(sqlite3 -readonly /tmp/nerv-restore-drill/nerv.sqlite "select count(*) from $t")"
done
sqlite3 -readonly /tmp/nerv-restore-drill/nerv.sqlite "select count(*) from grants where revoked is not null and revoked != 0"
```

Expected: on every line the two counts are equal; the last line is the number of revoked grants (it may be 0).

Paste the output of steps 4 to 6, without the key's block. The agent records it and closes F-062. Then put the stick
away, and clean up: `rm -rf /tmp/nerv-restore-drill ~/.nerv/config.before-backup.json`.

## Afterwards

- **The Mac restarts:** the drive has to be open again before the next copy. To have that done by itself, add its shared
  folder in **System Settings → General → Login Items**.
- **The drive is off, or you are away:** NERV says that the folder is not there and writes nothing elsewhere. The newest copy
  follows when it is back. It keeps the newest 7.
- **What this does not cover:** a fire or a theft at home takes the Mac and the drive together.
- **To stop the copies:** take the `"backup"` part out of `~/.nerv/config.json`. Copies on the drive stay until you delete them.
