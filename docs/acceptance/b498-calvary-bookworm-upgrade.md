# B-498: upgrade Calvary (NERV-03) to Debian 12 bookworm

Plan for [B-498](../work/records/B-498.md), written 2026-12-21 as B-498-T01. Owner steps are B-498-T02; the after-upgrade check is B-498-T03. Host names only; no keys, tokens or addresses belong here.

**Not measured on the host.** This plan was written from the records (Debian 11 bullseye, arm64, kernel 5.10.17-v8+, ClockworkPi DevTerm with a CM4, `systemd --user` with linger, Node 24 from the checksum-verified nodejs.org build, security source repointed to archive.debian.org on 2026-12-20). The agent job that wrote it had no ssh. Step 0 below reads the facts that the choice depends on; if an answer differs, stop and tell the agent.

## Decision: in-place upgrade, with a full card image first

| | In-place bullseye → bookworm | Reflash (Debian 12 or Raspberry Pi OS bookworm) |
|---|---|---|
| DevTerm hardware (display, keyboard, audio, power) | Kept: the vendor kernel `5.10.17-v8+`, its modules and device-tree overlays are not Debian packages and the upgrade leaves them alone; bookworm userland (glibc 2.36) runs on a 5.10 kernel | At risk: a stock bookworm kernel (6.x) lacks the DevTerm patches; the vendor images are bullseye-based, so a clean bookworm needs the kernel and drivers rebuilt by hand |
| NERV state | Stays in place | Must be backed up and restored |
| Time | about 1 h of apt work | about 2 h plus driver work |
| Rollback | Write the card image back | Write the card image back |

**Chosen: in-place**, because it is the only path that does not touch the vendor kernel and drivers. **Reflash only if** step 0 shows the kernel or drivers are packages from the clockworkpi apt source that bookworm would remove, or the upgrade stalls; then reflash (the vendor image first, then the kernel and drivers kept and the userland moved to bookworm) and the backup/restore list below applies. That is a new plan, not part of this one.

## What stays and what to check

- **Kernel and drivers.** Hold the kernel and vendor packages during the upgrade (`apt-mark hold` on the exact names step 0 lists, if any), reboot, and confirm display, keyboard and Wi-Fi come up. `uname -r` must still read `5.10.17-v8+`.
- **Node runtime** ([upgrade decision](../decisions/node-upgrades.md)): `package.json` declares `>=24.0.0` and the update path checks the service's own Node against it. Node 24 is the nodejs.org arm64 build in its own prefix, independent of the Debian release, and stays: do not install Debian's `nodejs` package (bookworm ships Node 18). After the upgrade run `node --version` with the service's Node and `ldd` it once to confirm no library is missing. Re-run the checksum verification only if the binary is replaced.
- **clockworkpi apt source** (`raw.githubusercontent.com/clockworkpi/apt`). Decision: **drop it after the upgrade**, unless step 0 shows an installed package from it that the device needs (then keep it only with a signed key: `signed-by=` pointing at a key file fetched once and checked against the vendor's published fingerprint, never `trusted=yes`, and `bookworm` or the vendor's suite line reviewed). Kernel and firmware already installed stay installed when the source is removed. Record which of the two was done in B-498-T03.
- **apt sources after the upgrade:** `deb http://deb.debian.org/debian bookworm main contrib non-free non-free-firmware`, `… bookworm-updates …`, `deb http://security.debian.org/debian-security bookworm-security …`. No `archive.debian.org` line may remain (the 2026-12-20 backup is `/etc/apt/sources.list.bak.2026-12-20`). If the card is Raspberry Pi OS, its `archive.raspberrypi` source moves to `bookworm` with them (step 3). Every other source is off during the upgrade and comes back on `bookworm` in step 4, so no two Debian releases are ever mixed.

## NERV state: back up, restore, re-join

In-place keeps all of it; the copies are for rollback and for the reflash fallback. Back up to a private folder outside Git and off the card (the owner's Mac or a USB stick), never to chat or the repo.

| What | Where (per [INSTALL](../INSTALL.md)) | Note |
|---|---|---|
| Data home | `~/.nerv` (database, `config.json`, private credential files, the base's own key) | stop the service first so the SQLite file is consistent |
| Lifecycle backups | `~/.nerv-lifecycle` | optional |
| Private copies | `~/.nerv-private` | optional |
| Service unit and linger | `~/.config/systemd/user/nerv.service`; `loginctl show-user $USER -p Linger` | linger must read `yes` after the upgrade |
| Launcher and checkout | the checkout folder and the generated `nerv` launcher | the launcher names the service's Node |

**Re-join the Kaji mesh.** The base keeps its identity and the signed registry in `~/.nerv`, so after the reboot it only needs the service up and Tailscale connected (`tailscale status`; Debian's upgrade keeps the package and its node key in `/var/lib/tailscale`). Then `nerv kaji list` on NERV-01 and NERV-03 shows all bases enrolled and NERV-03 online within 90 s. Only if the data home was lost (reflash without restore) is a re-enrolment needed: on NERV-03 `nerv base pubkey`; on NERV-01 `nerv kaji revoke <old id>` then `nerv kaji enrol NERV-03 "Calvary" <PUBKEY> <tailscale ip>`, `nerv kaji export bases.json`; on NERV-03 `nerv kaji import bases.json --root <ROOT_FINGERPRINT>` ([guide](../guides/kaji-and-nodes.md)). Update all bases to the same revision before testing the link (B-125).

## Owner steps for B-498-T02

Needs physical access: one reboot of a live base. Do not start before NERV-01 is on and `nerv kaji list` is healthy. Each step names the machine.

**0. On Calvary: read the facts the plan depends on.**

```bash
cat /etc/os-release
uname -r
df -h /
dpkg-query -W -f='${db:Status-Abbrev} ${Package} ${Version}\n' | grep '^.i' | grep -i -E 'clockwork|devterm|uconsole|raspberrypi-kernel|linux-image'
ls /etc/apt/sources.list.d/
grep -r -E '^(deb|URIs|Suites)' /etc/apt/sources.list /etc/apt/sources.list.d/
loginctl show-user "$USER" -p Linger
```

Expected: `VERSION_CODENAME=bullseye`; `5.10.17-v8+`; at least 6 GB free on `/`; the package list shows the installed kernel and vendor packages (empty when there are none); the file list and the `deb` lines name every apt source and its release; `Linger=yes`. Paste the output of all the commands into chat (no secrets in it, unless a source line holds a user name or password: leave that out) and wait for the reply: it says whether to continue, and gives the exact `apt-mark hold` line for step 3, or says that nothing is held.

**1. On Calvary: stop the service and take the restorable copies.**

```bash
nerv service stop
mkdir -p ~/.nerv-private
tar -C ~ -czf ~/.nerv-private/calvary-nerv-state-2026-12.tgz .nerv .config/systemd/user
sha256sum ~/.nerv-private/calvary-nerv-state-2026-12.tgz
```

The archive holds the base's private key and credentials. On the owner's Mac, make a private folder that no cloud service syncs (not `~/Documents` or `~/Desktop`, which OneDrive or iCloud may sync) and copy it there:

```bash
mkdir -p -m 700 ~/calvary-rollback
scp Calvary:.nerv-private/calvary-nerv-state-2026-12.tgz ~/calvary-rollback/
shasum -a 256 ~/calvary-rollback/calvary-nerv-state-2026-12.tgz
```

Expected: the service is stopped, the archive exists, and both checksums are the same.

**2. On the owner's Mac: image the card (the rollback).** Power Calvary off, put the card in a reader, find the disk with `diskutil list`, then (replace `diskN`):

```bash
diskutil unmountDisk /dev/diskN
sudo dd if=/dev/rdiskN of="$HOME/calvary-rollback/calvary-bullseye-2026-12.img" bs=4m
shasum -a 256 ~/calvary-rollback/calvary-bullseye-2026-12.img
```

Expected: `dd` ends with a byte count equal to the card size; the image also holds the base's key and credentials, so it stays in `~/calvary-rollback` (or on a USB stick kept by the owner). Keep the image and checksum until B-498-T03 passes, then delete the folder. Put the card back and boot Calvary.

**3. On Calvary: upgrade in place.**

First run the `apt-mark hold` line from the reply to step 0, if there is one. Then bring bullseye up to date and turn off every extra source:

```bash
sudo apt update
sudo apt full-upgrade
sudo cp /etc/apt/sources.list /etc/apt/sources.list.bak.bullseye-final
sudo find /etc/apt/sources.list.d -type f \( -name '*.list' -o -name '*.sources' \) -exec mv {} {}.off \;
sudo nano /etc/apt/sources.list
```

In the editor, replace the file's content with these three lines (apt ignores the `.off` files):

```text
deb http://deb.debian.org/debian bookworm main contrib non-free non-free-firmware
deb http://deb.debian.org/debian bookworm-updates main contrib non-free non-free-firmware
deb http://security.debian.org/debian-security bookworm-security main contrib non-free non-free-firmware
```

Only if step 0 showed an `archive.raspberrypi` source, turn that one back on, on bookworm (use the file name step 0 printed if it is not `raspi.list`):

```bash
sudo mv /etc/apt/sources.list.d/raspi.list.off /etc/apt/sources.list.d/raspi.list
sudo sed -i 's/bullseye/bookworm/g' /etc/apt/sources.list.d/raspi.list
```

Check that no old release is left, before upgrading:

```bash
grep -r -E 'bullseye|archive\.debian\.org' /etc/apt/sources.list /etc/apt/sources.list.d/ --exclude='*.off'
```

Expected: it prints nothing. If it prints a line, stop and tell the agent. Then:

```bash
sudo apt update
sudo apt upgrade --without-new-pkgs
sudo apt full-upgrade
```

Before confirming `full-upgrade`, read its "will be REMOVED" list: if it names a kernel, a clockworkpi package or `tailscale`, answer no and tell the agent. Answer "keep the current version" for config files the vendor changed. Expected: both upgrades end without errors.

**4. On Calvary: the extra sources, then reboot.** Drop the clockworkpi source (use the file name step 0 printed), and only if step 0 listed a `tailscale.list`, turn it back on, on bookworm:

```bash
sudo rm -f /etc/apt/sources.list.d/clockworkpi.list.off
```

```bash
sudo mv /etc/apt/sources.list.d/tailscale.list.off /etc/apt/sources.list.d/tailscale.list
sudo sed -i 's/bullseye/bookworm/g' /etc/apt/sources.list.d/tailscale.list
```

Any other `.off` file stays off: name it in the reply to step 5. Then:

```bash
sudo apt update
sudo apt autoremove --purge
sudo reboot
```

Leave the clockworkpi file as `.off` and tell the agent if step 0 showed a needed vendor package; the signed-key variant is then B-498-T03's to set. Expected: Calvary boots to the DevTerm screen with the keyboard working.

**5. On Calvary: confirm and start.**

```bash
grep VERSION_CODENAME /etc/os-release
uname -r
node --version
nerv service start
nerv doctor
```

Expected: `bookworm`; `5.10.17-v8+`; `v24.x`; the service starts; `doctor` shows no problem and no revision skew. Then on NERV-01: `nerv kaji list`: NERV-03 enrolled and online within 90 s. Reply `B-498-T02 done` with those outputs; the agent runs B-498-T03.

**Rollback (any step from 3 on).** Power off, write the image back from the Mac (`sudo dd if="$HOME/calvary-rollback/calvary-bullseye-2026-12.img" of=/dev/rdiskN bs=4m`), boot: Calvary is as before the upgrade, on archive.debian.org. If only NERV fails and the OS is fine, restore the state archive instead: `nerv service stop`, `tar -C ~ -xzf ~/.nerv-private/calvary-nerv-state-2026-12.tgz`, `nerv service start`. Tell the agent which was used; B-498 stays open.

## After the upgrade (B-498-T03)

The agent verifies over ssh: `/etc/os-release` reads bookworm; no `archive.debian.org` line; `nerv doctor`, the heartbeat and `nerv kaji list` ok; tshark, adb, binwalk, a JDK and Ghidra are installed from the normal mirrors (the 2026-12-20 toolkit install is re-run if apt removed anything); the clockworkpi source is as decided above. Commands and output go into B-498.
