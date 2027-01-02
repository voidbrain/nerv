# B-516-T09: why a finished step is held, and how to put it back in the queue

Drawing for the owner before B-516-T10 builds it. Source: [held-step.html](held-step.html), drawn with the River's existing parts (queue line, ⋯ menu, confirmation dialog) and NERV's dark colours; no new part, so no Bricks need.

Shown, in English and Italian: the line for a card that waits, the line for a push that failed, the ⋯ menu entry "Put <step> back in the queue…", its confirmation, and the result (done, failed).

- The held step names no new state: the line reuses the River's words for "the card waits" and adds one for a failed push ("its PR did not open", with the reason).
- Putting it back needs a confirmation: the step is done again from the start, and the finished work stays on the job's branch, unused.
- At 390 px the rows are one column; the buttons wrap under the words.

Pictures, made from the HTML in Chrome on 2026-12-27 and again with the new words on 2026-12-30: [1440 px](held-1440.png) and [390 px](held-390.png).

The owner approved the drawing on 2026-12-30 ("groups 1 and 2 ok") and asked of its words: "33 'lascia andare lo step'. what does this do? re-put in backlog?". So "Let the step go" / "Lascia andare" became "Put back in the queue…" / "Rimetti in coda…" that day, in the title, the button, the confirmation, the result and the failure.
