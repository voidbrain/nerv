# Open, stop and update an app from NERV (F-265-T08)

About fifteen minutes, on the Mac that runs NERV and on your phone, after `nerv update`. It uses the stand-in, an invented
app with no data. While you try it, macOS runs it as a small background service of its own (`com.voidbrain.standin`); it
never starts at login, and step 8 removes it. The words in brackets are the Italian page's.

1. In Terminal, install the stand-in and register it. When NERV asks, type `standin`.

   ```bash
   node ~/.nerv-app/test/fixtures/stand-in-app/by-hand.ts install
   nerv apps add standin
   ```

   Expected: "Stand-in 1.2.0 is in …/.standin", then what will run, then "standin is registered".

2. Close Terminal. Open `http://127.0.0.1:4317/apps` in the browser of that Mac. Expected: a card "Stand-in" that says
   **Off** (Spenta), with **Open** (Apri).
3. Press **Open** (Apri). Expected: a new tab opens and shows "Stand-in"; the card says **Running** (In funzione).
4. Press **Stop** (Ferma) on the card. Expected: "Stand-in is off." (Stand-in è spenta.) and the card says **Off**. Close
   the stand-in's tab.
5. In Terminal, give it a short time without use, then close Terminal:

   ```bash
   nerv apps idle standin 3
   ```

   Expected: "Stand-in stops after 3 minutes without use." Press **Open** (Apri), then close the stand-in's tab and leave it
   alone for five minutes, with the Mac awake. Expected: the card says **Off** (Spenta) by itself.

6. In Terminal, make a newer version. It goes into a small repository inside `~/.standin`; nothing is downloaded.

   ```bash
   node ~/.nerv-app/test/fixtures/stand-in-app/by-hand.ts newer
   ```

   Reload the Apps page. Expected: the card says **Needs an update** (Da aggiornare). Press **Update** (Aggiorna), and
   **Update** again in the question. Expected: "Stand-in now has version 1.3.0." (Stand-in ora ha la versione 1.3.0.), and
   **Open** (Apri) still opens it. Press **Stop** (Ferma) after that.

7. OpenBando: if the page has no card for it, register its public address and type `openbando` when asked.

   ```bash
   nerv apps add-site openbando --name OpenBando --url https://voidbrain.github.io/openbando/
   ```

   On the phone, open NERV as you always do and go to Apps (App). Expected: **Open** (Apri) on OpenBando opens its site; the
   stand-in's card has no **Open**.

8. Remove the stand-in. It must be **Off** first.

   ```bash
   nerv apps remove standin
   launchctl bootout gui/$(id -u)/io.nerv.app-update.standin
   rm -r ~/.standin
   launchctl print gui/$(id -u)/com.voidbrain.standin
   ```

   Expected: "standin is no longer registered", nothing from the next two lines, and at the end "Could not find service".
   Without an update the second line says "No such process": that is fine. The card is gone. `~/.standin` held everything: the app, its repository and its launchd file. NERV keeps four small files
   about the update in `~/.nerv/app-updates`; they start nothing. OpenBando's card stays.

Reply "apps ok", or the number of the step and what you saw. If you stop halfway: press **Stop** (Ferma), then do step 8.

Not needed: if an app of yours that is not always on is there, open and stop that one too.

## What was tried before you

On 2026-12-27 an agent did every step once on a Mac, with a home and a NERV data folder made for the try, the real pages in
both languages, real git and the real stand-in. Your NERV and your home were not used. **Not tried:**

- macOS's own launchd: a stand-in for `launchctl` started and stopped the app and ran the update. So steps 3 to 6 on the real
  service, and the two `launchctl` lines of step 8, are proven only by you.
- A real phone: the phone's page was opened 390 px wide under another address, and OpenBando's site was not loaded.
- The commands from `~/.nerv-app`: they ran from a copy of the same version.
