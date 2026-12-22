# B-498: upgrade Calvary (NERV-03) to Debian 12 bookworm

Plan for [B-498](../work/records/B-498.md), written 2026-12-21 as B-498-T01. Owner steps are B-498-T02; the after-upgrade check is B-498-T03. Host names only; no keys, tokens or addresses belong here.

**What the host said (read by the owner on 2026-12-22):**

- Debian 11 with the Raspberry Pi desktop, not brought up to date since 2022, so the first upgrade of step 3 is a large one. 17 GB free, `Linger=yes`, no package on hold.
- Kernel `5.10.17-v8+` and its modules belong to the vendor package `devterm-kernel-cm4-rpi` 0.1. Seven more `devterm-*` packages and `raspberrypi-bootloader` 1.20220331 are installed. `raspberrypi-kernel` is removed; only its configuration is left.
- Network: `dhcpcd5` 1:8.1.2-1+rpt5, `wpasupplicant`, `ifupdown` and `raspberrypi-net-mods` 1.3.3. NetworkManager is not installed.
- `debian-archive-keyring` is 2021.1.1, which lacks bookworm's keys: apt would refuse the bookworm sources.
- Sources: Debian, `raspi.list`, `clockworkpi.list` (no `signed-by`) and `tailscale.list`. `sense-hat` 1.3 and `tailscale` 1.64.0 are installed.

**What the public package lists said on 2026-12-22**, and so what the steps do about it:

- The vendor source offers `devterm-kernel-cm4-rpi` 0.13, which would replace the kernel, and `devterm-thermal-printer` 0.38, which conflicts with the installed `-cm4` package: all `devterm-*` packages are held and that source is turned off first.
- `raspberrypi-net-mods` on bookworm needs NetworkManager, which would run beside `dhcpcd`: it is held, and NetworkManager is masked. Raspberry Pi's `dhcpcd5` counts as newer than Debian's, so it stays.
- `sense-hat` 1.5 needs `raspi-firmware`, which could write other boot files beside the held `raspberrypi-bootloader`: `raspi-firmware` is refused by a pin. `sense-hat` then stays at 1.3 or is removed; the DevTerm needs neither.
- `debian-archive-keyring` 2021.1.1+deb11u1 has the bookworm keys and comes with the first upgrade: its version is checked before the sources change.

**What the rehearsal said (run twice on 2026-12-22, read-only, the same both times; every source was read, with bookworm's keys):**

- Bringing bullseye up to date: 473 packages upgraded, 11 new, none removed, 7 kept.
- Then bookworm: 1366 upgraded, 569 new, 22 removed, 4 kept. No kernel, `devterm-*`, network, ssh, Tailscale, X server or `lightdm` package is removed, and `raspberrypi-sys-mods` goes from 20220224 to 20250930. apt names 23 packages and counts 22, because one is taken out and put back at once: from the package lists that is `cron`, whose old version bookworm's `cron-daemon-common` does not allow. The 23 names (**the expected list**, used in step 3):

```text
python3.9-venv python-pip-whl libsemanage1 hardlink libgs9 android-libadb arandr
rpi-wayland gnome-session-noshell raspberrypi-ui-mods mutter libmutter-7-0 libgnome-desktop-3-19 libnfsidmap2
libnode72 raspinfo rpi-eeprom libraspberrypi-bin libwacom2 lxinput lxplug-ptbatt system-config-printer cron
```

- 16 GB of 29 are free. `lightdm` runs and the default target is graphical. No Sense HAT board was seen (the owner has not confirmed it yet).

**The fan (B-498-T04).** It was not working on 2026-12-22, before any upgrade: the vendor's script asks `/opt/vc/bin/vcgencmd` for the temperature, that file did not exist, and the script then takes the temperature as 0 and keeps the fan off. The owner added a link to the real program the same day, at about 11:45, and the link answers (`temp=52.1'C`). The script starts the fan only above 80 degrees, and **nobody has seen it start yet**: step 0 tries the fan by hand before the long upgrade.

**What comes back after the upgrade:**

- `cron`: yes, it must be there. Step 4 installs it if it is missing and checks it before the reboot.
- `vcgencmd`, which the fan needs: its package today, `libraspberrypi-bin`, is removed, and `raspi-utils-core` brings it back at the same place. Steps 4 and 5 check it.
- `raspberrypi-ui-mods` (the look and the panel of the Raspberry Pi desktop): not before the reboot, and only if the owner wants it. NERV does not need it. Its bookworm version brings two new Wayland desktops and deletes `/etc/X11/xorg.conf.d/99-vc4.conf`, a risk for the DevTerm's own screen. Without it `lightdm` starts a plainer X desktop. Step 5 has the optional lines, to run once everything else is right.
- `rpi-eeprom`, `raspinfo` and `libraspberrypi-bin`: no. `rpi-eeprom` updates the board's boot chip, which is not wanted here, and `raspi-utils` replaces the tools of the other two.
- `python3.9-venv`: a Python environment made with 3.9 has to be made again; NERV uses none.
- `system-config-printer`, `arandr`, `lxinput` and the rest: only if the owner misses one (`sudo apt install NAME`).

The plan itself was written from the records, without ssh. If an answer differs from what a step expects, stop and tell the agent.

## Decision: in-place upgrade, with a full card image first

| | In-place bullseye → bookworm | Reflash (Debian 12 or Raspberry Pi OS bookworm) |
|---|---|---|
| DevTerm hardware (display, keyboard, audio, power) | Kept: the vendor kernel, its modules and drivers are packages, which are held, and the boot files are compared before the reboot; bookworm userland (glibc 2.36) runs on a 5.10 kernel | At risk: a stock bookworm kernel (6.x) lacks the DevTerm patches; the vendor images are bullseye-based, so a clean bookworm needs the kernel and drivers rebuilt by hand |
| NERV state | Stays in place | Must be backed up and restored |
| Time | about 1 h of apt work | about 2 h plus driver work |
| Rollback | Write the card image back | Write the card image back |

**Chosen: in-place**, because it is the only path that keeps the vendor kernel and drivers. The rehearsal of 2026-12-22 removes no vendor package. **Reflash only if** a later removal check shows one, or the upgrade stalls; then reflash (the vendor image first, then the kernel and drivers kept and the userland moved to bookworm) and the backup/restore list below applies. That is a new plan, not part of this one.

## What stays and what to check

- **Kernel and drivers.** Hold the kernel and vendor packages during the upgrade (`apt-mark hold`, step 3), reboot, and confirm display, keyboard and Wi-Fi come up. `uname -r` must still read `5.10.17-v8+`.
- **Node runtime** ([upgrade decision](../decisions/node-upgrades.md)): `package.json` declares `>=24.0.0` and the update path checks the service's own Node against it. Node 24 is the nodejs.org arm64 build in its own prefix, independent of the Debian release, and stays: do not install Debian's `nodejs` package (bookworm ships Node 18). After the upgrade run `node --version` with the service's Node and `ldd` it once to confirm no library is missing. Re-run the checksum verification only if the binary is replaced.
- **clockworkpi apt source** (`raw.githubusercontent.com/clockworkpi/apt`). Decision: **off, not deleted**. The device needs its packages, and they stay installed and held without the source. It goes off before the first upgrade of step 3 and stays `clockworkpi.list.off`. It comes back only with a signed key (`signed-by=` pointing at a key file fetched once and checked against the vendor's published fingerprint, never `trusted=yes`); B-498-T03 records whether that was done.
- **One network manager.** `dhcpcd` runs the network. Step 4 checks before the reboot, and step 5 after it, that NetworkManager and systemd-networkd do not. The holds, the mask and the `raspi-firmware` pin stay after the upgrade.
- **apt sources after the upgrade:** `deb http://deb.debian.org/debian bookworm main contrib non-free non-free-firmware`, `… bookworm-updates …`, `deb http://security.debian.org/debian-security bookworm-security …`. No `archive.debian.org` line may remain (the 2026-12-20 backup is `/etc/apt/sources.list.bak.2026-12-20`). If the card is Raspberry Pi OS, its `archive.raspberrypi` source moves to `bookworm` with them (step 3). The Tailscale source is off during the upgrade and comes back on `bookworm` in step 4, so no two Debian releases are ever mixed.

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

Needs physical access: the card out once, and one more reboot of a live base. Do not start before NERV-01 is on and `nerv kaji list` is healthy. Each step names the machine.

**0. On Calvary: read the facts the plan depends on.**

```bash
cat /etc/os-release
uname -r
dpkg -S "/lib/modules/$(uname -r)" /boot/kernel*.img
df -h /
dpkg-query -W -f='${db:Status-Abbrev} ${Package} ${Version}\n' | grep '^.i' | grep -i -E 'clockwork|devterm|uconsole|raspberrypi-kernel|raspberrypi-bootloader|linux-image'
ls /etc/apt/sources.list.d/
grep -r -E '^(deb|URIs|Suites)' /etc/apt/sources.list /etc/apt/sources.list.d/
systemctl is-active NetworkManager dhcpcd networking systemd-networkd wpa_supplicant ssh
loginctl show-user "$USER" -p Linger
```

Done on 2026-12-22; the answers are at the top of this page. The rehearsal was done too, with the same method; the lines below repeat it when some days have passed since. Run this as your normal user, **without `sudo`**. It downloads package lists into a new temporary folder, asks apt what it would do with them, and deletes the folder. It installs, removes and holds nothing.

```bash
bash <<'EOF'
[ "$(id -u)" != 0 ] || { echo 'STOP: run this without sudo'; exit 1; }
export LC_ALL=C
T=$(mktemp -d) && cd "$T" || exit 1
trap 'cd /; rm -rf "$T"' EXIT
sed -E '/^Package: (devterm-.*|raspberrypi-bootloader|raspberrypi-net-mods)$/,/^$/ s/^Status: install /Status: hold /' /var/lib/dpkg/status > status
echo "held in the rehearsal: $(grep -c '^Status: hold ' status)"
printf '%s\n' 'Package: raspi-firmware' 'Pin: version *' 'Pin-Priority: -1' > pin
rehearse() {
  mkdir -p "$1/lists/partial" "$1/cache/archives/partial" "$1/parts"
  cat > "$1/sources.list"
  a=(apt-get -o "Dir::Etc::sourcelist=$T/$1/sources.list" -o "Dir::Etc::sourceparts=$T/$1/parts" -o "Dir::Etc::preferences=$T/pin" -o "Dir::State::lists=$T/$1/lists" -o "Dir::State::status=$T/status" -o "Dir::Cache=$T/$1/cache")
  echo "== $1"
  "${a[@]}" update 2>&1 | grep -E '^(Err|W:|E:)' | cut -c1-200
  want=$(grep -c '^deb ' "$1/sources.list"); got=$(find "$1/lists" -maxdepth 1 -name '*InRelease' | grep -c .)
  echo "sources read: $got of $want"
  [ "$got" -eq "$want" ] || { echo 'NOT VALID: a source was not read'; return; }
  "${a[@]}" -s full-upgrade > "$1/plan" 2>&1 || echo 'NOT VALID: apt found no plan'
  grep -E '^(E:|WARNING)|upgraded,' "$1/plan"
  echo "REMOVED: $(awk '/^Remv/{printf "%s ",$2}' "$1/plan")"
  echo "KEPT BACK: $(awk '/kept back:$/{p=1;next} /^[^ ]/{p=0} p' "$1/plan" | tr -s ' \n' ' ')"
  echo "WATCH: $(grep -E '^Inst (network-manager|dhcpcd|wpasupplicant|ifupdown|raspi-firmware|linux-image|raspberrypi-(kernel|bootloader|net-mods)|devterm|openssh-server|debian-archive-keyring)' "$1/plan" | cut -c1-90 | tr '\n' ';')"
}
rehearse bullseye < <(grep -h '^deb ' /etc/apt/sources.list /etc/apt/sources.list.d/raspi.list)
(cd bullseye && "${a[@]}" download debian-archive-keyring </dev/null >/dev/null 2>&1; ls debian-archive-keyring_*.deb && dpkg-deb -x debian-archive-keyring_*.deb "$T/key")
K="[signed-by=$T/key/usr/share/keyrings/debian-archive-keyring.gpg]"
rehearse bookworm <<LIST
deb $K http://deb.debian.org/debian bookworm main contrib non-free non-free-firmware
deb $K http://deb.debian.org/debian bookworm-updates main contrib non-free non-free-firmware
deb $K http://security.debian.org/debian-security bookworm-security main contrib non-free non-free-firmware
deb http://archive.raspberrypi.org/debian/ bookworm main
LIST
echo '== end'
EOF
```

Expected: `held in the rehearsal: 10`; for both releases `sources read: 4 of 4` and no `NOT VALID`; `debian-archive-keyring_2021.1.1+deb11u1_all.deb`; no package in a `REMOVED` line that the removal check of step 3 names; no `network-manager`, `raspi-firmware`, `linux-image`, `raspberrypi-…` or `devterm-…` in a `WATCH` line; `== end` as the last line. Paste all of the output into chat and wait for the reply. With `NOT VALID` the lists mean nothing. It is an indication only: the second rehearsal starts from today's system, not from the first upgrade's result, so the removal checks of step 3 decide.

Then check that the system folders are links, which bookworm needs:

```bash
ls -ld /bin /sbin /lib
```

Expected: three lines that end with `-> usr/bin`, `-> usr/sbin` and `-> usr/lib` (they did on 2026-12-22). If one does not, stop and tell the agent.

**The fan.** The link is in place since 2026-12-22; it was made with these two commands, which are **not** to be run again:

```text
sudo mkdir -p /opt/vc/bin
sudo ln -s /usr/bin/vcgencmd /opt/vc/bin/vcgencmd
```

(To undo it: `sudo rm /opt/vc/bin/vcgencmd`.) Check that the script now reads a real temperature:

```bash
sudo /opt/vc/bin/vcgencmd measure_temp
systemctl is-active devterm-fan-temp-daemon
sleep 15; sudo journalctl -u devterm-fan-temp-daemon --since '-12 s' --no-pager | grep -c 'not found'
```

Expected: `temp=` with a number near 50, `active`, and `0`: the script asks every 5 seconds, so without the link the last line would be 2 or 3. If the second line says something else, paste the output and wait. Then hear the fan once, by hand:

```bash
sudo systemctl stop devterm-fan-temp-daemon
sudo gpio mode 17 out && sudo gpio write 17 1
```

Expected: the fan turns. Then give it back to the script, which stops it again while Calvary is below 80 degrees:

```bash
sudo systemctl start devterm-fan-temp-daemon
```

If the fan did not turn, do not start the upgrade: tell the agent.

**1. On Calvary: stop the service and take the restorable copies.**

```bash
nerv service stop
systemctl --user is-active nerv.service
```

Expected: `inactive`. If it says anything else, do not go on: a copy of a running database may be damaged. Paste the output and wait. Then:

```bash
mkdir -p -m 700 ~/.nerv-private
umask 077
tar -C ~ -czf ~/.nerv-private/calvary-nerv-state-2026-12.tgz .nerv .config/systemd/user
chmod 600 ~/.nerv-private/calvary-nerv-state-2026-12.tgz
ls -l ~/.nerv-private/calvary-nerv-state-2026-12.tgz
sha256sum ~/.nerv-private/calvary-nerv-state-2026-12.tgz
```

The archive holds the base's private key and credentials. On the owner's Mac, make a private folder that no cloud service syncs (not `~/Documents` or `~/Desktop`, which OneDrive or iCloud may sync) and copy it there:

```bash
mkdir -p -m 700 ~/calvary-rollback
scp Calvary:.nerv-private/calvary-nerv-state-2026-12.tgz ~/calvary-rollback/
chmod 600 ~/calvary-rollback/calvary-nerv-state-2026-12.tgz
shasum -a 256 ~/calvary-rollback/calvary-nerv-state-2026-12.tgz
```

Expected: the archive exists and only its owner can read it (`-rw-------`), and both checksums are the same.

**2. On the owner's Mac: image the card (the rollback).** Power Calvary off (`sudo poweroff`). On the Mac, run this once before and once after putting the card in the reader:

```bash
diskutil list physical
```

Expected: the second time one more disk is listed, with the card's size and a Linux partition. That is the card: use its number for `N` in every line below. The image is as large as the whole card, so check the space on the Mac:

```bash
diskutil info /dev/diskN | grep 'Disk Size'
df -h ~
```

Expected: `Avail` in the second output is at least 5 GB more than the card's size. If it is not, free some space first: a full disk cuts the image short. Then:

```bash
diskutil unmountDisk /dev/diskN
sudo dd if=/dev/rdiskN of="$HOME/calvary-rollback/calvary-bullseye-2026-12.img" bs=4m
sudo chown "$USER" ~/calvary-rollback/calvary-bullseye-2026-12.img
chmod 600 ~/calvary-rollback/calvary-bullseye-2026-12.img
cd ~/calvary-rollback && shasum -a 256 calvary-bullseye-2026-12.img | tee calvary-bullseye-2026-12.img.sha256
diskutil unmountDisk /dev/diskN
sudo dd if=/dev/rdiskN bs=4m | shasum -a 256
```

Expected: `dd` ends with a byte count equal to the card size, and the last two checksums are the same: the image is the card. If they differ, do not go on. The image also holds the base's key and credentials, so it stays in `~/calvary-rollback` (or on a USB stick kept by the owner) until step 6. Put the card back and boot Calvary.

**3. On Calvary: upgrade in place.** Work at Calvary's own screen and keyboard, or over ssh inside `tmux` (`tmux new -s upgrade`; after a lost connection `tmux attach -t upgrade`): an upgrade cut in the middle leaves the system half changed.

**Watch the temperature all the time.** Open a second terminal (or a second `tmux` window: `Ctrl-b`, then `c`) and leave this running:

```bash
watch -n 5 vcgencmd measure_temp
```

- Do not start one of the upgrade commands below above 70 degrees: wait until it cools.
- While the packages change, `watch` may show an error instead of a temperature: `vcgencmd` is being replaced. Its number comes back later.
- **Above 80:** check that the fan turns, keep the power connected and let the upgrade finish. Do not switch off, do not press Ctrl-C and do not pause it: a cut leaves the system half changed. Tell the agent.

**Questions the upgrade may ask.** "Restart services during package upgrades without asking?": Yes. A page of news in a text viewer (`:` or `END` at the bottom): press `q`. A changed config file: "keep the current version".

NERV started again by itself at the boot. Stop it once more and check that it is stopped:

```bash
nerv service stop
systemctl --user is-active nerv.service
```

Expected: `inactive`. If it says `active`, do not go on.

First hold the vendor packages, the boot firmware and the network package, turn off the vendor source, mask NetworkManager and refuse `raspi-firmware`:

```bash
sudo apt-mark hold devterm-audio-patch devterm-backlight-rpi-cm4 devterm-fan-temp-daemon-cm4 devterm-kernel-cm4-rpi devterm-thermal-printer devterm-thermal-printer-cm4 devterm-thermal-printer-cups devterm-wiringpi-cm4-cpi raspberrypi-bootloader raspberrypi-net-mods
sudo mv /etc/apt/sources.list.d/clockworkpi.list /etc/apt/sources.list.d/clockworkpi.list.off
sudo systemctl mask NetworkManager
printf '%s\n' 'Package: raspi-firmware' 'Pin: version *' 'Pin-Priority: -1' | sudo tee /etc/apt/preferences.d/no-raspi-firmware
```

Then check all four:

```bash
apt-mark showhold
ls /etc/apt/sources.list.d/
systemctl is-enabled NetworkManager
cat /etc/apt/preferences.d/no-raspi-firmware
```

Expected: the ten names of the `hold` line; `clockworkpi.list.off` and no `clockworkpi.list`; `masked`; the three lines of the pin. If anything differs, do not go on: paste the output and wait. Now **turn the fan on by hand and leave it on until the reboot of step 4**. While `vcgencmd` is being replaced the vendor's script would read 0 degrees and switch the fan off:

```bash
sudo systemctl stop devterm-fan-temp-daemon
sudo gpio mode 17 out && sudo gpio write 17 1
systemctl is-active devterm-fan-temp-daemon
```

Expected: the fan turns, and `inactive`. If the fan does not turn, do not go on. Look again before each upgrade command: if the fan has stopped, or Calvary was restarted, run the three lines again. The reboot gives the fan back to the script.

Then see what bringing bullseye up to date would remove:

```bash
find /boot -type f \( -name 'kernel*' -o -name 'vmlinu*' -o -name '*.dtb' -o -name '*.dtbo' -o -name 'start*.elf' -o -name 'fixup*.dat' -o -name 'config.txt' -o -name 'cmdline.txt' \) -exec sha256sum {} + > ~/boot-before.sha256
wc -l ~/boot-before.sha256
sudo apt update
apt-get -s full-upgrade | grep '^Remv'
```

Expected: the first count is above 0, and the last line prints the packages the upgrade would remove. **The removal check**, used each time below: none of them may be a kernel, `raspberrypi-bootloader` or `devterm-*` package, the X server or login screen (`xserver-xorg`, `lightdm`, `openbox`), `openssh-server`, `sudo`, `tailscale`, or a network package (`network-manager`, `dhcpcd5` or `dhcpcd`, `ifupdown`, `wpasupplicant`, `firmware-brcm80211`, and those the reply to step 0 named). If one is, stop and tell the agent. In the rehearsal this first list was empty. Then:

```bash
sudo apt full-upgrade
sudo apt clean
df -h /
dpkg-query -W debian-archive-keyring
```

This is years of updates: keep the power connected. Answer "keep the current version" for config files the vendor changed. Expected: the upgrade ends without errors, at least 8 GB are free on `/`, and the last line reads `debian-archive-keyring 2021.1.1+deb11u1` or newer: that version has bookworm's keys. Go on only then; at an `E:` line, "Errors were encountered", less space or an older version, change no source: paste the output and wait. Then turn off the other extra sources:

```bash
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

Turn the Raspberry Pi source back on, on bookworm:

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
```

Expected: no line begins with `W:`, `E:` or `Err:`. With one, a source was not read and the next lists would be wrong: stop and paste it. Then:

```bash
sudo apt upgrade --without-new-pkgs
apt-get -s full-upgrade | grep '^Remv'
```

Do the removal check on that list, and compare it with the expected list at the top of this page: `raspberrypi-ui-mods` and `cron` may be on it. If it names a package that is not on the expected list, paste it and wait. Then:

```bash
sudo apt full-upgrade
```

Its own "will be REMOVED" list must be the same. Answer "keep the current version" for config files the vendor changed. Expected: both upgrades end without errors.

**4. On Calvary: the extra sources, then reboot.** The clockworkpi source stays off: do not delete `clockworkpi.list.off`, and do not turn it back on. Turn the Tailscale source back on, on bookworm:

```bash
sudo mv /etc/apt/sources.list.d/tailscale.list.off /etc/apt/sources.list.d/tailscale.list
sudo sed -i 's/bullseye/bookworm/g' /etc/apt/sources.list.d/tailscale.list
```

Any other `.off` file stays off: name it in the reply to step 5. Then check `cron`:

```bash
sudo apt install cron
dpkg-query -W -f='${db:Status-Abbrev} ${Package}\n' cron
systemctl is-enabled cron
```

Expected: apt installs it or says it is already the newest version; then `ii  cron` and `enabled`. With anything else (`rc` means removed), do not reboot: paste the output and wait. Then check that the fan still gets a temperature:

```bash
dpkg -S /usr/bin/vcgencmd
sudo /opt/vc/bin/vcgencmd measure_temp
```

Expected: `raspi-utils-core: /usr/bin/vcgencmd`, then `temp=` with a number. If the file is missing, run `sudo apt install raspi-utils-core` and both lines again. Without a temperature do not reboot: the fan would stay off. Then:

```bash
sudo apt update
sudo dpkg --audit
sudo sshd -t && echo sshd ok
systemctl is-enabled ssh
dpkg-query -W -f='${db:Status-Abbrev} ${Package}\n' openssh-server sudo tailscale
sha256sum --quiet -c ~/boot-before.sha256 && echo boot files same
ls -d /lib/modules/5.10.17-v8+
apt-mark showhold
systemctl is-enabled dhcpcd NetworkManager systemd-networkd lightdm
update-alternatives --query x-session-manager | grep '^Value'
```

Expected: `dpkg --audit` prints nothing; `sshd ok`; `enabled`; the three packages read `ii`; `boot files same`; the modules folder is listed; the ten held names; `dhcpcd` is `enabled`, NetworkManager `masked`, systemd-networkd anything but `enabled`, and `lightdm` is `enabled` or `indirect`; the last line names a program, the desktop that `lightdm` will start. If any differs, do not reboot: paste the output and wait. Then:

```bash
sudo reboot
```

Expected: Calvary boots to the DevTerm screen with the keyboard working. The fan stops: its script has it again and starts it only above 80 degrees. The desktop looks plainer than before: that is expected.

**5. On Calvary: confirm and start.**

```bash
grep VERSION_CODENAME /etc/os-release
uname -r
node --version
sudo systemctl is-active ssh
systemctl is-active dhcpcd networking wpa_supplicant NetworkManager systemd-networkd
sudo /opt/vc/bin/vcgencmd measure_temp
systemctl is-active devterm-fan-temp-daemon cron
sleep 15; sudo journalctl -u devterm-fan-temp-daemon --since '-12 s' --no-pager | grep -c 'not found'
nerv service start
nerv doctor
```

Expected: `bookworm`; `5.10.17-v8+`; `v24.x`; `active`; then `active` three times and `inactive` twice, so only `dhcpcd` manages the network, as before the upgrade; `temp=` with a number, `active` twice and `0`, so the fan's script reads the temperature; the service starts (or already runs, since the boot); `doctor` shows no problem and no revision skew. Then on NERV-01: `nerv kaji list`: NERV-03 enrolled and online within 90 s.

**If any result is wrong**, do not clean up and do not go on: paste the output of all the commands and wait. The reply names the repair or the rollback: B when the system is right and only NERV's data is not, A when the system itself is wrong. If Calvary does not boot, or its screen or keyboard does not work, and ssh does not answer either, use rollback A.

Only when all of this is right, clean up on Calvary:

```bash
apt-get -s autoremove --purge | grep -E '^(Remv|Purg)'
```

Do the removal check on that list: parts of the old desktop may be on it. Then `sudo apt autoremove --purge`.

Optional, only if the owner wants the Raspberry Pi desktop's look and panel back. First keep the screen's own settings and look at what would change:

```bash
sudo cp -a /etc/X11/xorg.conf.d /etc/X11/xorg.conf.d.before-ui
apt-get -s install --no-install-recommends raspberrypi-ui-mods | grep -E '^(Remv|Inst (raspi-firmware|linux-image|network-manager|devterm))'
```

Expected: the second command prints nothing. If it prints a line, do not install it: paste the line. Then:

```bash
sudo apt install --no-install-recommends raspberrypi-ui-mods
diff -r /etc/X11/xorg.conf.d.before-ui /etc/X11/xorg.conf.d
```

Expected: the install ends without errors and `diff` prints nothing. If it names a missing file, put it back with `sudo cp -a /etc/X11/xorg.conf.d.before-ui/. /etc/X11/xorg.conf.d/`. At the login screen choose "Raspberry Pi Desktop on X", not a Wayland one. If the screen stays black, over ssh: `sudo apt remove raspberrypi-ui-mods`, then `sudo reboot`.

 Reply `B-498-T02 done` with those outputs; the agent runs B-498-T03.

**6. Delete the copies.**

**STOP: do not run this step before the agent says that B-498-T03 has passed.** It deletes the only way back to bullseye.

The copies hold the base's key and credentials. On Calvary:

```bash
rm -f ~/.nerv-private/calvary-nerv-state-2026-12.tgz ~/boot-before.sha256
rm -rf ~/.nerv.before-restore
ls -A ~/.nerv-private
```

On the owner's Mac: `rm -r ~/calvary-rollback`. If a copy of the image or of the archive was put on a USB stick, delete it there too and empty the Mac's Trash while the stick is still plugged in (Finder keeps deleted files on the stick until then). Expected: no copy is left on Calvary, on the Mac or on a stick.

**Rollback A: the whole card (any step from 3 on).** Power Calvary off. On the Mac, unplug every other external disk, check the image, and list the disks once before and once after putting the card in the reader:

```bash
cd ~/calvary-rollback && shasum -a 256 -c calvary-bullseye-2026-12.img.sha256
diskutil list physical
```

Expected: `OK`, and the second time one more disk, with the card's size and a Linux partition. **The next lines erase the disk they name**: `N` is that new disk's number, never `disk0`.

```bash
diskutil unmountDisk /dev/diskN
sudo dd if="$HOME/calvary-rollback/calvary-bullseye-2026-12.img" of=/dev/rdiskN bs=4m
diskutil unmountDisk /dev/diskN
sudo dd if=/dev/rdiskN bs=4m | shasum -a 256
cat ~/calvary-rollback/calvary-bullseye-2026-12.img.sha256
```

Expected: the last two checksums are the same (on the same card). Then put the card back and boot: Calvary is as before the upgrade, on archive.debian.org.

**If they differ**, the card may still be good: a Mac mounts the card's small boot partition by itself as soon as `dd` ends, and writes its own hidden files there. It cannot write to the Linux partition. So compare the card with the image in three parts, in this order; a part counts only when its whole expected result is there, because two failed reads look the same too. If `diskutil list` shows another layout than `s1` (boot) and `s2` (Linux), stop and tell the agent.

a. Open the image, read-only:

```bash
hdiutil attach -nomount -readonly -imagekey diskimage-class=CRawDiskImage ~/calvary-rollback/calvary-bullseye-2026-12.img
```

Expected: `hdiutil` may print a warning first. The first line that begins with `/dev/disk` is the image's own disk: its number is `M` below. It is not `N`.

b. Compare the start of both disks (the partition table and the disk ID that the boot needs):

```bash
diskutil unmountDisk /dev/diskN
sudo dd if=/dev/rdiskN bs=512 count=2048 | shasum -a 256
sudo dd if=/dev/rdiskM bs=512 count=2048 | shasum -a 256
```

Expected: `dd` says `1048576 bytes transferred` both times, and the two checksums are the same.

c. Compare the Linux partitions (this takes as long as the write):

```bash
sudo dd if=/dev/rdiskNs2 bs=4m | shasum -a 256
sudo dd if=/dev/rdiskMs2 bs=4m | shasum -a 256
```

Expected: `dd` prints no error, both `bytes transferred` counts are the same and not 0, and the two checksums are the same.

d. Mount both boot partitions, read-only:

```bash
mkdir -p ~/calvary-rollback/card ~/calvary-rollback/image
diskutil mount readOnly -mountPoint ~/calvary-rollback/card /dev/diskNs1
diskutil mount readOnly -mountPoint ~/calvary-rollback/image /dev/diskMs1
mount | grep calvary-rollback
```

Expected: the last command prints two lines, one for `calvary-rollback/card` and one for `calvary-rollback/image`, both with `read-only`. With fewer, do not go on: the next compare would mean nothing.

e. Compare their files, without the Mac's own hidden ones:

```bash
diff -rq -x .fseventsd -x .Spotlight-V100 -x .Trashes -x '._*' ~/calvary-rollback/card ~/calvary-rollback/image && echo boot files same
```

Expected: only `boot files same`.

f. Close both:

```bash
diskutil unmountDisk /dev/diskN
hdiutil detach /dev/diskM
```

Expected: `diskN` is unmounted and `diskM` is ejected.

If b, c, d and e all gave their expected result, the card is good: put it back and boot. If a command failed, repeat that part once. If b, c or e shows a difference, it is a bad write: do not boot it, run the write again once, and if it differs again use another card of at least the same size and tell the agent. On another, larger card the first compare always differs, so use this one.

**Rollback B: only NERV's data, when the system is fine.** The present folder is moved aside first: files left in it, such as SQLite's `-wal`, would otherwise be replayed over the restored database. On Calvary:

```bash
nerv service stop
systemctl --user is-active nerv.service
```

Expected: `inactive`. Then:

```bash
mv ~/.nerv ~/.nerv.before-restore
tar -C ~ -xzpf ~/.nerv-private/calvary-nerv-state-2026-12.tgz
systemctl --user daemon-reload
nerv service start
nerv doctor
```

Expected: `doctor` shows no problem. Step 6 deletes `~/.nerv.before-restore` with the other copies: it holds the same key. Tell the agent which rollback was used; B-498 stays open.

## After the upgrade (B-498-T03)

The agent verifies over ssh: `/etc/os-release` reads bookworm; no `archive.debian.org` line; `nerv doctor`, the heartbeat and `nerv kaji list` ok; tshark, adb, binwalk and a JDK are installed from the normal mirrors (installed again if apt removed any); Ghidra still starts: Debian bookworm has no Ghidra package for arm64, so it stays the upstream release archive, checked against its published SHA-256, with the JDK version that release asks for; the clockworkpi source is off, the ten packages are held, NetworkManager is masked and `raspi-firmware` is refused, as decided above. Commands and output go into B-498.
