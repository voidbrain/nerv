# F-087: print over the LAN on the A1 (setup and first test print)

Owner page for nerv:F-087-T10, written 2026-12-16 with nerv:F-087-T08. Owner decisions in chat on 2026-12-16: "dev mode yes" (F-087-T06), "should be all automated, so can print on command if printer on and set", material "Generic TPU" on the external spool (the AMS lite takes PLA only), first test model `gps_o4_v2.stl`. The record stays the status source.

What it does: a print request on the Mac (NERV-01) slices the part on Tabgha (NERV-02) as before (F-121). Because Tabgha now has a LAN printer, the reply proposes `printer.start` on Tabgha instead of the Bambu Connect hand-off. Your approval card (Blue) is the go: Tabgha checks the printer is not printing and that its external spool holds the plate's material, uploads the file to the printer and starts it once. Nothing is queued or retried. When the printer is not in Developer Mode, `bambu.handoff` (Bambu Connect) stays the path.

Never paste the access code into chat, a commit, a log or this page: it goes only into the hidden prompt of `nerv printer code` on Tabgha.

## 1. On the printer (A1 screen)

1. Settings ▸ WLAN ▸ turn on **LAN Only**, then **Developer Mode**. Bambu Handy, Bambu Cloud and Bambu Connect stop reaching the printer while it is on.
2. On the same WLAN page read and write down (on paper, not in chat): the printer's **IP address**, its **Access Code** (8 characters).
3. Read the printer's **serial number** (Settings ▸ Device, or the label on the printer).
4. In your router, reserve that IP address for the printer (a DHCP reservation), so it does not change.
5. Load Generic TPU on the **external spool** and, on the printer screen, set the external spool's filament to **TPU** (Generic TPU). NERV refuses to start when the printer reports another material there.

Expected: the printer shows LAN Only and Developer Mode on.

## 2. On Tabgha (NERV-02, PowerShell, as you)

Replace `192.168.1.50` and `0300AA000000000` with the IP address and serial from step 1 (invented examples here).

```powershell
# 2a. Slicer profile allowlist: the A1 0.4 nozzle with Generic TPU and the 0.20mm Standard process (Bambu Studio's system presets).
$bbl = "C:\Program Files\Bambu Studio\resources\profiles\BBL"
Test-Path "$bbl\machine\Bambu Lab A1 0.4 nozzle.json"
Test-Path "$bbl\filament\Generic TPU @BBL A1.json"
Test-Path "$bbl\process\0.20mm Standard @BBL A1.json"
Test-Path "C:\Program Files\Bambu Studio\resources\cert\printer.cer"
```

Expected: `True` four times. If a line says `False`, run `Get-ChildItem "$bbl\filament" -Filter "Generic TPU*"` (or `Get-ChildItem "$bbl\process" -Filter "0.20mm Standard*"`) and use the file it lists for the A1 in the next command; for a `False` on the fourth, run `Get-ChildItem "C:\Program Files\Bambu Studio\resources\cert"` and use the printer certificate file it lists in 2c (the preset and certificate file names are assumed from Bambu Studio's resources, not checked in this repository). NERV runs `bambu-studio` from PATH, else `C:\Program Files\Bambu Studio\bambu-studio.exe`; Bambu Studio installed elsewhere needs `slicerBin` (its absolute path) next to `accept` in 2c.

```powershell
# 2b. Add the "Generic TPU" entry (keeps the entries already there). plateType is the plate on the printer: NERV slices for it and refuses an entry without one (B-613).
$f = "$env:USERPROFILE\.nerv\slicer-profiles.json"
$list = @(); if (Test-Path $f) { $list = @(Get-Content $f -Raw | ConvertFrom-Json) }
$list = @($list | Where-Object { $_.name -ne 'Generic TPU' }) + [pscustomobject]@{
  name = 'Generic TPU'
  machineProfile = "$bbl\machine\Bambu Lab A1 0.4 nozzle.json"
  materialProfile = "$bbl\filament\Generic TPU @BBL A1.json"
  processProfile = "$bbl\process\0.20mm Standard @BBL A1.json"
  plateType = "Textured PEI Plate"
}
[IO.File]::WriteAllText($f, (ConvertTo-Json -InputObject $list -Depth 5))

# 2c. config.json: accept slices from the Mac, and the printer's address, serial and Bambu's printer certificate authority (no access code here).
$c = "$env:USERPROFILE\.nerv\config.json"
$cfg = Get-Content $c -Raw | ConvertFrom-Json
$cfg | Add-Member -Force -NotePropertyName prints -NotePropertyValue ([pscustomobject]@{
  accept = @('NERV-01')
  printer = [pscustomobject]@{ host = '192.168.1.50'; serial = '0300AA000000000'; ca = 'C:\Program Files\Bambu Studio\resources\cert\printer.cer' }
})
[IO.File]::WriteAllText($c, (ConvertTo-Json -InputObject $cfg -Depth 20))

# 2d. The access code, typed at a hidden prompt into NERV's private key store.
nerv printer code

# 2e. Offer the LAN print to the Mac, keeping the actions already offered: run the first line, then add printer.start.
nerv kaji offer
nerv kaji offer <the actions it listed> bambu.handoff printer.start

# 2f. Make the running service read the change.
nerv reload
```

Expected: `nerv printer code` says "Saved to NERV's private key store"; `nerv kaji offer` lists `printer.start`; `nerv reload` prints the models without an error. A wrong `prints.printer` (a public address, a host name, another key) stops with "Invalid prints.printer".

## 3. On the Mac (NERV-01, Terminal)

```bash
# 3a. Slicing goes to Tabgha (keeps the rest of config.json).
node -e 'const f=require("os").homedir()+"/.nerv/config.json",fs=require("fs"),c=JSON.parse(fs.readFileSync(f,"utf8"));c.prints={...(c.prints||{}),slicer:"NERV-02"};fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")'

# 3b. The Mac's own allowlist names the profile parts may use (the paths are Tabgha's; the Mac only checks the name).
node -e 'const f=require("os").homedir()+"/.nerv/slicer-profiles.json",fs=require("fs"),l=fs.existsSync(f)?JSON.parse(fs.readFileSync(f,"utf8")):[];fs.writeFileSync(f,JSON.stringify([...l.filter(p=>p.name!=="Generic TPU"),{name:"Generic TPU",machineProfile:"Bambu Lab A1 0.4 nozzle.json",materialProfile:"Generic TPU @BBL A1.json",processProfile:"0.20mm Standard @BBL A1.json"}],null,2)+"\n")'

# 3c. The part library, with the test model.
mkdir -p ~/.nerv/prints/gps
cp ~/Library/CloudStorage/OneDrive-*/Documents/STL/gps_o4_v2/gps_o4_v2.stl ~/.nerv/prints/gps/

# 3d. A model with the part, in TPU on the external spool.
cat > /tmp/nerv-gps-fleet.json <<'EOF'
{"version":1,"models":[{"name":"GPS O4","parts":[{"name":"gps mount","aliases":["gps"],"file":"gps/gps_o4_v2.stl","count":1,"material":"TPU","externalSpool":true,"profile":"Generic TPU"}]}],"drones":[]}
EOF
nerv fleet import /tmp/nerv-gps-fleet.json && rm /tmp/nerv-gps-fleet.json
nerv fleet prints "GPS O4"
nerv reload
```

Expected: `fleet prints` lists `gps mount`, file `gps/gps_o4_v2.stl`, profile Generic TPU, TPU, external spool.

## 4. The first test print

Clear the build plate, printer on, TPU on the external spool. Then on the Mac:

```bash
nerv chat "stampa il gps del modello GPS O4"
```

Expected: the reply says it was sliced on NERV-02 with time and grams, and that starting it on the printer waits for your approval card. Open the card (dashboard or Telegram): it is Blue and names `printer.start` on NERV-02 with the `.gcode.3mf` file and TPU. Check the plate is clear, then approve it.

Expected after approval: "The printer started nerv-….gcode.3mf in TPU from the external spool", and the A1 begins the print (heating, then levelling). If it says the printer is busy, the spool holds another material, or "is not the configured printer" (the certificate check), nothing was sent: fix that on the printer and ask again. If it says "it has not reported the print yet", look at the printer before asking again (the command was sent once).

Record in F-087-T10: the reply, what the printer did, the first layer, and the printed part (TPU, orientation as F-087-T05 chose it).

## Ask how the print is (F-087-T11)

After both bases run a version with F-087-T11. During a real print, paste each line in NERV chat (dashboard or Telegram) and compare with the printer's screen. No approval card appears.

| Paste | Expected answer (the numbers are the printer's) |
|---|---|
| `stato stampante` | "La stampante sta stampando: 42%, strato 120 di 300, mancano circa 1 h 10 min (fine: oggi 18:40). Ugello 220 °C, piatto 60 °C." |
| `a che punto è la stampa?` | The same, in Italian. |
| `printer status` | "The printer is printing: 42%, layer 120 of 300, about 1 h 10 min left (done: today 18:40). Nozzle 220 °C, bed 60 °C." |

After the print: `stato stampante` says "L'ultima stampa è finita; ora la stampante non sta stampando." With the printer off: "La stampante non risponde: è spenta o non è in rete." With Tabgha off: "NERV-02, la base della stampante, non risponde: non so come sta la stampante."

Pass if the numbers match the screen (the time within a few minutes). If an error code is shown, note it and what the screen says.

## Pause and resume the print (F-087-T16, F-087-T17)

After both bases run a version with F-087-T16. Once, on Tabgha, add `printer.resume` to its offers: `nerv kaji offer` prints them; run it again with the same names plus `printer.resume`.

Use a print that may be lost, and stand next to the printer the whole time. Paste each line in NERV chat (dashboard or Telegram), in this order. Every answer starts with the printer's name, `A1 (NERV-02): `.

**First the pause and the resume. If either is wrong, stop here.**

| Do | Expected |
|---|---|
| Note the layer on the printer's screen, then paste `metti in pausa la stampa` | No card. Within about 30 s: "Fatto, lo conferma la stampante. La stampa è in pausa: 42%, strato 120 di 300, …". The A1 really stops. |
| `riprendi la stampa` | "La stampa è in pausa: … Per riprendere «name» approva la card entro 10 minuti, dopo aver controllato che nessuno abbia le mani nella macchina." and one card with the print's name. The printer stays paused. |
| Check that nobody has hands in the machine, then approve the card | "Approvato: …", then "A1 (Tabgha): Fatto, lo conferma la stampante. La stampante sta stampando: …". The A1 goes on with the same job, from the same layer. |

**Then the rest.**

| Paste | Expected |
|---|---|
| `metti in pausa` | A question: "Che cosa metto in pausa: la stampa o una coda? …". The printer goes on. |
| `ferma la stampa` | "NERV non può fermare o annullare una stampa: può metterla in pausa …". The printer goes on. |
| `pause the print` | "Done, the printer confirms it. The print is paused: …". |
| `pause the print` (again) | "I did not pause anything. The print is paused: …". |
| `resume the print`, and leave the card. Resume on the printer's screen, wait one layer, pause there, then approve the card | "I did not resume the print. It is no longer the print on the card, or no longer the same pause: ask again." The A1 stays paused. |
| `resume the print`, wait 5 minutes with the A1 paused, then approve the new card | The A1 prints again: the printer's line number stayed still during the pause. |
| `pause the print`, `resume the print`, and leave the card. Resume on the printer's screen, pause there again within a few seconds, before the layer changes, then approve the card | "It is no longer the print on the card, or no longer the same pause: ask again.": the line number moved while it printed. If the A1 resumes instead, it does not report the line number: note it in F-087-T17. |
| `resume the print` if it is paused, then approve the new card | The A1 prints again. |
| `pause the print?` | "Do I pause the print now? Write "now"." The printer goes on. |

After the print: `metti in pausa la stampa` says "Non ho messo in pausa niente. L'ultima stampa è finita; …" and `riprendi la stampa` says "Non ho ripreso la stampa. L'ultima stampa è finita; …", with no card.

If an answer says the printer "non ha confermato" or "non so se la stampa è in pausa", look at the printer before asking again. Pass if every answer matches what the printer does and nothing moves before the card. NERV cannot cancel a print yet (F-087-T18): use the printer's screen.
