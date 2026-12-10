# Owner live checks from the closing sweep (F-195)

Written 2026-12-10 by the closing sweep 𖣂 NERV:F-195-T01. Each record below has its code merged on green CI and its
tests passing on `main`; what is left is a look at the live service, which only the owner can do. Each check is one
owner step on its record. Open the pages on the Mac where NERV runs, after the update that carries the fix has reached
the service (`nerv doctor` shows the revision).

**Superseded 2026-12-10.** The owner decided that the `/full` workspace replaces the old dashboard for these looks ("replaced by the new /full workspace (dont lose, report in new /full or superseed"). None of the nine below is checked on the old dashboard any more: each is a line of 𖣂 NERV:F-130-T14, the owner's walk through `/full` after F-130-T13 retires the old dashboard, and the Sephirot routes (B-096, B-112) are also in F-130-T07's acceptance. The sections below stay as the record of what each look was.

The old dashboard is the **Old dashboard** link on the `/full` page header, or `/dashboard/`.

## B-096

Sephirot flow, a sortie that stopped at Misato's apartment.

1. Run `nerv open dashboard`, open the old dashboard and pick a sortie that asked you something and ran no action (a
   declined Blue approval).
2. Expected: an apartment → Debrief route in the decision colour, beside plan → Debrief; Entry Plug and EVA cages read
   as skipped. A sortie whose action ran still goes Sync Ratio → Entry Plug.

## B-107

Pilot cards on the old dashboard.

1. Run `nerv open dashboard`, open the old dashboard, hard-reload (Cmd+Shift+R) and find Marduk Institute · Pilots.
2. Expected: two cards per row; call name and second name each on their own full-width line; the Model select stays
   inside its card.

## B-110

One Update now, in Health.

1. When an update is available, run `nerv open dashboard` and open the old dashboard.
2. Expected: Health shows **Update now** beside "Update availability"; Settings has no update button. When NERV is up to
   date there is no button.

## B-112

Sephirot routes on the old dashboard.

1. Run `nerv open dashboard`, open the old dashboard and open a few sorties: one answered without an action, one that
   asked you something; then deselect the sortie.
2. Expected: a route lights only when the sortie took it; the answer route shows once Misato planned; with no sortie
   picked every route is drawn, the conditional ones dashed and dimmed.

## B-113

Signed in across an update.

1. With the next update available, press **Update now** on the old dashboard.
2. Expected: the page stays signed in, shows Updating… until NERV answers on the new revision, then shows no button.

## B-134

A Web Push reaches the iPhone.

1. Follow [the phone push procedure](f004-t06-phone-push-procedure.md) with the `nerv remind` command there.
2. Expected: the iPhone shows the notification, and the old dashboard's Health reads
   "Phone push · 1 device · last ok (201) · <time>".

## B-141

Updater status and Settings layout.

1. Run `nerv open dashboard` and open the old dashboard.
2. Expected: under Update availability the updater status is a bordered box in its state colour with a bold title;
   Settings shows the update schedule on the left and Paired devices and Notifications on the right. On the phone (Home
   Screen app) Settings keeps two columns.

## B-142

Health rows on one line.

1. Run `nerv open dashboard`, open the old dashboard and look at Health (on the phone too).
2. Expected: "Service sample" and every "Link · …" row read on one line, label left and ✓, ✗ or · with the value right,
   like Scheduler; Update availability is the last row.

## B-146

Settings on the phone.

1. Open the Home Screen app on the iPhone and go to Settings on the old dashboard.
2. Expected: two columns with no sideways scroll; Enable notifications shows only when this phone can turn them on;
   once on, it reads Turn off.

## B-194

Dragging in the Order list on the phone (added 2026-12-10 by 𖣂 NERV:F-195-T02).

1. On the iPhone, open the Home Screen app, open the Workshop's Order tab and drag one item a few places.
2. Expected: the item (or a clear ghost of it) follows your finger and the drop position is shown; letting go puts it
   there. On the Mac, the same list still reorders with the keyboard.
