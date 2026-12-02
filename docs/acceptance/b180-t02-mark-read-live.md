# B-180-T02 — Mark as read stops the Telegram fallback (live check)

Owner procedure, after the lifecycle update installs [#869](https://github.com/voidbrain/nerv/pull/869) on the base. The automated join tests already pass on #869's green CI; this confirms the behaviour on the deployed service with a real reminder.

On the base (NERV-01), with push-first and the Telegram fallback enabled:

1. Deliver a reminder so it appears in the dashboard's "While you were away" panel.
2. In the dashboard, choose **Mark as read**.
3. Wait past the Telegram fallback deadline.

Expected: the covered reminder no longer arrives through the Telegram fallback (it was marked read through `POST /api/inbox/<id>/read`). A reminder outside the panel still reaches Telegram.

Reply "ok" or what still arrives. Record the result in [B-180](../work/records/B-180.md); the record closes once this passes.
