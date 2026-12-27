# F-163-T04: the multi-base dashboard on the phone

Owner steps for [F-163](https://github.com/voidbrain/nerv/blob/backlog-views/docs/BACKLOG.md#f-163), step F-163-T04. About half an hour: the phone with the installed NERV PWA, and the Mac of NERV-01 (the configured base) to power off. Stop at the first unexpected result and note its text in F-163; do not work around it.

## 0. Before you start

Both bases (NERV-01 and NERV-02) must run a NERV version that holds F-163-T01 (the switch offer, the switcher), F-163-T02 (each base shows its version) and F-163-T03 (the "Update this base" button): `main` at or after the merge of PR #2782 and the commit of F-163-T03. An older base shows no version and no button. If either is older, update it first (`nerv update` on that machine) and wait until its service is back.

Also needed:

- The phone has the installed PWA, opened once while NERV-01 was on, so its shell and the list of bases are cached. It points at NERV-01.
- NERV-02 is enrolled (`nerv kaji list` shows `enrolled` for both), on, and reachable from the phone over the tailnet. Both bases have announced their address (a minute of both being on is enough).
- You can power NERV-01 off and on again.

## 1. The switcher lists both bases (phone, both bases on)

1. On the phone, open the PWA. It loads from NERV-01.
2. Open the base switcher in the header (the menu with the base name).

Expected: NERV-01 and NERV-02 are listed, each with its version; the serving base is marked. Nothing switches by itself.

## 2. The offer with the base off (phone, NERV-01 off)

1. Power NERV-01 off (Mac: shut it down, or stop its service).
2. On the phone, close the PWA fully and open it again.

Expected: the installed PWA loads from its cache and shows the offer "NERV-01 is off, NERV-02 is up." with a button. The page stays on NERV-01's address: it does not move to NERV-02 on its own, however long you wait.

3. Tap the button.

Expected: the PWA opens NERV-02's dashboard, on NERV-02's own address. (NERV-02 may ask you to sign in or pair once, since it is another origin; note what it asks.)

## 3. Switching explicitly and back (phone, NERV-01 still off, then on)

1. On NERV-02's dashboard, open the base switcher.

Expected: NERV-01 is listed but cannot be chosen while it is off; NERV-02 is the serving base.

2. Power NERV-01 on and wait until its dashboard answers.
3. Open the switcher on the phone again and choose NERV-01.

Expected: the PWA opens NERV-01's dashboard, only after your tap. Close and reopen the PWA: it opens the base you last chose.

4. Switch to NERV-02 from the switcher, then back to NERV-01.

Expected: each switch happens on your tap only, and the page shows the base you chose.

## 4. Both bases' versions (phone)

On either dashboard open the Bases panel (and the switcher).

Expected: each base shows the version it runs. A base that is off keeps the last version it announced, marked as such. Both versions match what `nerv version` shows on each machine (note both).

## 5. Update the serving base (phone)

Run this only when a newer revision is available, or note that none was.

1. On the base you are serving from, open Health and tap "Update this base".

Expected: a dialog names the base and the revision; nothing starts before you confirm. Cancel once and see that nothing happened.

2. Tap it again and confirm.

Expected: the update starts through the lifecycle updater, the dashboard goes away while the service restarts and returns on the new version, which the switcher and the Bases panel then show.

3. The other base shows no update button (a base that does not serve the dashboard cannot be updated from here until the remote-update design lands).

Expected: no button on the other base's card or in the switcher.

## 6. Record the result

In F-163 write the date, both versions, what each step showed (or the first step that did not match, with its text), and whether NERV-02 asked you to pair. Then close F-163-T04.
