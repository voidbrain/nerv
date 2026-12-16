# 3D Printing: Slicer, Bambu Connect Hand-Off & Base (F-087-T01)

Date: 2026-11-15  
Status: Accepted (decision for F-087); section 2 updated 2026-12-16 (Developer Mode, F-087-T08)

## 1. Base & Slicer CLI

- **Printer**: a Bambu Lab A1 on the home Wi-Fi (owner 2026-12-10); it takes jobs over Wi-Fi or from its microSD card.
- **Target base**: `NERV-02` (Tabgha, Windows 11), where Bambu Connect is installed and signed in, dispatched via `F-050` whole-job handoff.
- **Slicer CLI & profiles**: Use Bambu Studio / OrcaSlicer CLI (`--slice 0 --load-settings <machineProfile> --load-filaments <materialProfile> --export-3mf <out.gcode.3mf> <input.stl>`).
  - Material and machine profiles must match the base's explicit allowlist; any unknown profile is **refused** before slicing.
  - The allowlist is `<NERV home>/slicer-profiles.json` on the slicing base: entries `{name, machineProfile, materialProfile}`, the two profiles being Bambu Studio preset files. The A1 entry for TPU (owner 2026-12-16): name `Generic TPU`, machine profile "Bambu Lab A1 0.4 nozzle", material profile "Generic TPU" (on Tabgha `…\resources\profiles\BBL\machine\Bambu Lab A1 0.4 nozzle.json` and `…\BBL\filament\Generic TPU @BBL A1.json`; the file names are assumed, not checked against a Bambu Studio install: the [setup page](../acceptance/f087-lan-print-setup.md) checks them).
  - Slicer output reports estimated print time and filament mass/length from the sliced `.gcode.3mf` metadata.

## 2. Bambu Connect Hand-Off & Developer Mode Choice

- **Owner approval**: Opening Bambu Connect is always the owner's approval card (Blue, an `owner` tool in code), whatever Casper or the Scrolls say (owner decision 2026-11-24, F-121; it was Orange in F-087-T03). A test never opens the real app: the default launcher refuses under the test runner.
- **Import link**: Hand off the sliced `.gcode.3mf` via `bambu-connect://import-file?path=<urlEncodedLocalPath>`, accompanied by an owner pre-print checklist (printer, build plate, nozzle, filament/AMS slot mapping, clear plate, someone nearby for first layer).
- **Developer Mode is now used** (owner 2026-12-16, F-087-T06: "dev mode yes"; "should be all automated, so can print on command if printer on and set"). The owner turns on LAN-only mode and Developer Mode on the A1 (F-087-T10); Tabgha then starts prints itself with `printer.start` (F-087-T08, `src/printer-lan.ts`) and later watches them (F-087-T07). Developer Mode disconnects the printer from Bambu Cloud, Bambu Handy and Bambu Connect.
- **`printer.start`**: Blue, the owner's card, like the hand-off. The owner's chat or CLI command is not the approval: Misato reads the command, and the card shows the exact file and material (the printer is the one in Tabgha's `prints.printer`). On approval Tabgha reads the printer's state over its local MQTT broker (TLS, port 8883, user `bblp` and the LAN access code), refuses unless it runs no job (`IDLE`, `FINISH` or `FAILED`: a finished part may still be on the plate, so the reply asks to clear it) and its full status report shows the external spool holding the plate's one material (from the file's `Metadata/slice_info.config`, which must also name the A1, `N2S`, and hold one plate; also the card's material), uploads the file over the printer's FTPS service (implicit TLS, port 990) and sends one `project_file` command for plate 1 with `use_ams: false`. One print per approval: nothing is queued, and the start is never resent; it is not sent at all after 140 s (the executor's bound is 180 s, so an action recorded as failed never starts later) or when the MQTT connection dropped during the upload (kept alive with pings); when the printer does not report the job within 30 s the reply says to check the printer. Only a `.gcode.3mf` in Tabgha's own `prints-out` is sent.
- **Network and credentials**: `prints.printer` holds the printer's private IPv4 address and serial; every connection goes to that address (an FTP passive reply's address is ignored), and the printer's TLS certificate must chain to Bambu Lab's printer authority (`prints.printer.ca`, the `resources/cert/printer.cer` file Bambu Studio ships; path and chain assumed until F-087-T10) and name that serial. The access code is set with `nerv printer code` into NERV's private key store and never appears in config, Git, logs or replies. Tests use a fake printer; the real connection refuses under the test runner.
- **When the printer is not in Developer Mode** (no `prints.printer` on the slicing base, or a part on the AMS), the Bambu Connect hand-off above stays the path: NERV then **never** reports a print as started, because it cannot observe printer state.

## 3. Part Files from the Mac (F-121-T04)

- The part library stays on the Mac (`~/.nerv/prints`). A print request there resolves and hashes the part; the coordinator sends the slice request to the slicing base over the Kaji line (`POST /kaji/print`, signed both ways) and sends the file itself (base64, up to 64 MB) only when that base does not hold a copy with the same SHA-256.
- Tabgha verifies sender, size and hash before writing, writes only `%USERPROFILE%\.nerv\prints-cache\<sha256>.<ext>`, slices with its own allowlist into `prints-out`, and returns the time, grams and its own output path. The Mac's reply proposes `kaji.run` on Tabgha with `bambu.handoff`, so the owner card opens Bambu Connect where it is installed.
- Configuration: on the Mac `"prints": {"slicer": "NERV-02"}`; on Tabgha `"prints": {"accept": ["NERV-01"]}` and `bambu.handoff` in its `kaji offer` list. Without `prints.slicer` the base holding the library slices locally.

## 4. Opening Bambu Connect from the Tabgha Background Service

- **Interactive session boundary**: The NERV Windows service runs in Session 0 (non-interactive, no desktop window). Launching a `bambu-connect://` URI directly from Session 0 cannot show a window on the owner's desktop.
- **Session hand-off**: A lightweight per-user interactive helper (registered in the owner's Windows logon / scheduled task running in the active interactive session, polling or receiving the hand-off over a local user-ACL pipe/file) invokes `ShellExecute` / `Start-Process` for `bambu-connect://import-file?...` inside the owner's logged-in desktop session.
- **When nobody is logged in**: If no interactive user session is active on Tabgha, NERV keeps the sliced `.gcode.3mf` and import link staged, does **not** discard the job or pretend Bambu Connect opened, and replies on the owner channel that the slice is ready on `NERV-02` and waiting for an active desktop login to open Bambu Connect.
