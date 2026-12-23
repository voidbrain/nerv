# F-266: what an action shows while it works, and after

Owner, 2026-12-22 in chat, about the queue buttons: "a loader when something doing, like buttons, a feedback if failed, done etc".

![The four states, 1440 px](four-states-1440.png)

On the phone: [four-states-390.png](four-states-390.png). Source: [four-states.html](four-states.html), drawn by hand with NERV's dark colours, not yet with 🧱 Bricks parts.

## The rule

| State | What shows | Until |
|---|---|---|
| Ready | The button | A press |
| Busy | A spinner in the button, same width; a second press does nothing. After 5 seconds, words say what it waits for | The service answers |
| Done | A short line beside the button, such as "Saved" | 4 seconds |
| Failed | The reason in plain words, with Try again | The owner closes it, or the action works |

- In a ⋯ menu the menu closes, and the ⋯ button that opened it shows the spinner.
- An action that needs the owner's approval ends in "waits for your approval", with a button that opens the card. That is neither done nor failed.
- When NERV cannot tell how a change ended, there is no Try again, because it could act twice: "Check again" reads the state.
- A read that the page makes by itself shows no spinner on a button. When it fails, the page says so where the data would be.

## Actions that say nothing when they fail

Read in `web/src` on 2026-12-22 (#2392's head): 67 changes are sent to the service, from 27 files. These 19 say nothing when they fail.

| Where | Action | Today |
|---|---|---|
| River, `forecast-store.ts` `control` | Pause, Stop, Resume | Nothing (B-545) |
| Workshop, `live-index-card.ts` `grantAgain` | Grant again | The button comes back, nothing said |
| Summary, `summary-panel.ts` `grantAgain` | Grant again | The button comes back, nothing said |
| Workshop, `positions-draft.ts` `drop` | Discard the reorder draft | The draft goes from the page, not from NERV |
| Workshop, `positions-draft.ts` `commit`, `fail` | Clearing the saved draft after a commit or a failure (2) | Nothing |
| Workshop, `live-index-card.ts` `clearDraft` | Discard the order draft | Swallowed |
| Workshop, `live-index-card.ts` | Baseline saved with a reorder | Swallowed |
| Graph, `work-graph.ts` `saveNote`, `removeNote` | Save or remove a note on a step (2) | Swallowed |
| Workshop, `workshop-views.ts` `set` | A view's setting | Swallowed; back at the next load |
| Home, `nodo.ts` `preparePttDraft`, `confirmPttDraft`, `speakReply` | Push to talk: draft, confirm, spoken reply (3) | Nothing |
| Home, `nodo.ts` `onChecklistToggle` | A checklist item | Stays ticked on the page only |
| Full page, `away-panel.ts` `seen`, `readBrief` | Mark as read (2) | Swallowed |
| Full page, `inbox-panel.ts` `reportRead` | A message counted as read | Swallowed |
| Full page, `health-panel.ts` `dismiss` | Dismiss the update's result | Swallowed |

The other 48 say a failure, each in its own way: a note, a signal or a line in the chat. The list was made by a script that reads each request and its `catch`; F-266-T04 turns it into a test.
