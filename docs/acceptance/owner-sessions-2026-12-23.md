# Owner sessions, 23 December 2026

Owner checks that need the same phone, app or machine, joined into one sitting each. One step holds the sitting; every other step is now an agent step that records its own result from your answer. The commands stay on the pages linked here, so there is one copy of each. Commands run in Terminal on the Mac that is NERV-01.

Answer with the session's name and what differed, for example `Phone session: all ok` or `Phone session: 4 Telegram came anyway`.

<a id="phone"></a>

## Phone session (F-004-T10)

About 60 minutes, most of it waiting for the 10-minute Telegram delay; the waits overlap. You need the iPhone with the installed app, Telegram and the Mac. Do 1 to 3 first, then the rest in any order.

1. **One subscription** (B-183-T02, B-170-T06). On the phone: Settings → Notifications → **Turn off**, then **Enable notifications**. Then steps 1 and 2 of [Tap recorded](f004-t06-phone-push-procedure.md#tap-recorded-retest-b-170-t06). Expected: one row with `this_phone` = `1`; in Health on the Mac, Phone push reads `1 device`.
2. **Tapped, then Done** (B-170-T06). Steps 3 and 5 of the same section. Expected: `opened_at` has a time, **Done** takes the reminder off the list, nothing on Telegram after 12 minutes.
3. **The push line** (F-152-T10). On the phone open `/dashboard/` and scroll to the NERV-01 card. Expected: `Phone push · 1 device`, with the last result and the last opened time (the tap of 2).
4. **Not tapped, app opened** (B-170-T06, F-004-T10). Step 4 of the same section. Expected: about 10 minutes after it was due, Telegram shows it once.
5. **Read in the app, not tapped** (B-149-T03). The steps of [Read in the app](f004-t06-phone-push-procedure.md#read-in-the-app-not-tapped-b-149-t03). Expected: nothing on Telegram.
6. **Mark as read** (B-180-T02). The steps of [Mark as read](b180-t02-mark-read-live.md). Expected: the reminder you marked does not reach Telegram.
7. **Shopping list** (F-082-T04). In Telegram send `aggiungi alla lista spesa latte, uova, pane`. In the dashboard chat send `mostra la lista spesa` and tick latte. In Telegram send `mostra la lista spesa`. Expected: latte is ticked there.
8. **Pairing code** (B-128-T02). Steps 1 to 3 of [the pairing page](b128-pairing-qr-tailnet.md). Expected: the phone's camera opens the dashboard at the Mac's tailnet address.
9. **Fingers** (F-181-T59, B-194-T03, B-182-T03). In the Workshop on the phone: hold a step chip in "Not in a batch yet" on the River; drag one item in the Order list, if that tab is still there; tap into any text field. Expected: "Assign to…" opens; the item follows your finger; the page does not zoom. On iPhone Safari the long press may do nothing: then say so.
10. **Push off** (F-004-T10). Step 4 of [Push first](f004-t06-phone-push-procedure.md#push-first-telegram-as-fallback-f-004-t10). Expected: Telegram shows the reminder at once. Turn notifications on again afterwards.
11. **Next morning** (F-133-T04). Tap the morning brief within 10 minutes. Expected: no copy on Telegram.

<a id="update"></a>

## Update session (B-190-T02)

About 10 minutes, at your next `nerv update`. Have the installed app open on the phone, on the full dashboard, and leave it open.

1. In Terminal: `nerv update --check`. Expected: it says how many commits you are behind (F-117-T05).
2. `nerv update`. Expected: a moving sign on the running step, a time on each step, and `NERV is updated: old → new` at the end (F-267-T02).
3. Meanwhile on the phone. Expected: a line says that NERV is updating, then the app reloads once by itself and shows the new version (B-190-T02).
4. Leave the phone's "Update … applied" notice untapped and the app closed. Expected: about 10 minutes later Telegram shows it once (F-133-T04).
5. `nerv update --check`. Expected: up to date, and the dashboard answers (F-117-T05).

<a id="main-off"></a>

## Main base off (F-006-T35)

About 25 minutes, with an agent session open and NERV-02 on. No coding job should be running.

1. Step 1 of [the auditor page](f006-t35-auditor-unavailable-mac.md): stop NERV-01 and reply `F-006-T35 stopped`. The agent runs its check meanwhile.
2. Leave NERV-01 off for 17 minutes. Expected: one notice on the phone or Telegram that the main base does not answer, 15 to 16 minutes after the stop (F-135-T04).
3. Step 2 of the same page: start NERV-01 again. Expected: one notice that it is back.

<a id="mac-app"></a>

## Mac app (B-543-T02)

About 45 minutes, at the Mac.

1. The steps of [Update the installed app](companion-live-checks.md#update-the-installed-app) (B-543-T02).
2. [Part B](companion-live-checks.md#part-b): a refused renewal says why (B-056-T02).
3. [Part D](companion-live-checks.md#part-d), step 1 and 2, without the rebuild of step 0, which 1 did: the changed certificate has its own message (B-057-T02).
4. In the app: **Stop NERV**, then **Start NERV**. Expected: Start can be pressed after Stop, and `nerv service status` says that it runs (B-068-T02).
5. When it suits you, log out of the Mac and in again. Expected: the NERV icon appears in the menu bar by itself (F-011-T07).

<a id="read-tools"></a>

## Two read tools for Misato (F-159-T08)

About 10 minutes: the page for [bom_check](f159-t08-blueprints-bom-check.md), then the page for [project_links](f159-t10-coordinator-project-links.md) (F-159-T10).

<a id="print-one"></a>

## Print one part (F-121-T03)

About 30 minutes, next to the printer. In the dashboard chat ask for one small part, for example `stampa un piedino di Smoke`. Expected: the card names the file, the count and the profile; after your yes the print starts, or Bambu Connect opens with that file and you start it there; the checklist matches the printer (F-087-T04). Pause and resume (F-087-T17) is a check of its own, with a print that may be lost: [its page](f087-lan-print-setup.md).

**Two parts in one request** (B-483-T02, B-585-T08). In Telegram send `stampa la pinna e le antenne di Smoke`. Expected: when a card comes before the slicing, it says `Will be sliced:` (or `Verrà preparato:`) with both parts, and nothing is sliced before your yes; after it NERV slices once, names both parts, and the printer has a card of its own. Decline that one if you do not want the print.
