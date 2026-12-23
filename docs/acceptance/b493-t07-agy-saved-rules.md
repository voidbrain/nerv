# B-493-T07: move the allow rules agy shares with the Antigravity app

Owner steps for [B-493](https://github.com/voidbrain/nerv/blob/main/docs/work/records/B-493.md) (step B-493-T07). Do them only after the security review B-493-T09 has approved agy jobs, NERV is updated and an agent asked you to.

**Why.** "Always allow" rules are in two files: agy's own settings and one agy shares with the Antigravity app. Only the shared ones also apply to a NERV job, so NERV refuses agy jobs while one is there. Moved into agy's own settings they hold for you and not for a job.

**What changes for you.** In agy nothing: the moved rules still hold. Rules that each name one file, folder or branch go away. The Antigravity app may ask again before the moved commands: it is not known to read agy's own settings.

## 1. Close both

Quit the Antigravity app and end every agy session, so that none writes its settings back.

## 2. Move the rules

```bash
node ~/.nerv-app/tools/agy-shared-rules.mjs --general
```

Expected: `Moved to agy's own settings` with the rules, then `Left out, each names one file, folder or branch` with the others.

## 3. Check

```bash
node ~/.nerv-app/tools/agy-shared-rules.mjs
```

Expected: `Nothing to move: no shared rule applies to a NERV job.`

## To undo

```bash
node ~/.nerv-app/tools/agy-shared-rules.mjs --undo
```

Expected: `Both files are as they were before the last move.` NERV then refuses agy jobs again.

## Later

If you choose "always allow" in the Antigravity app, or in agy's remote control in a browser, the rule is shared again. The queue then stops and names the rule: run the line of step 3 once, which moves it, and press Pause, then Resume, on the queue.

Reply "ok", or paste what a step printed; the agent records the result in B-493-T07.
