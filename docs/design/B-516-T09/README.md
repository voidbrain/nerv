# B-516-T09: why a finished step is held, and how to let it go

Drawing for the owner before B-516-T10 builds it. Source: [held-step.html](held-step.html), drawn with the River's existing parts (queue line, ⋯ menu, confirmation dialog) and NERV's dark colours; no new part, so no Bricks need.

Shown, in English and Italian: the line for a card that waits, the line for a push that failed, the ⋯ menu entry "Let <step> go…", its confirmation, and the result (done, failed).

- The held step names no new state: the line reuses the River's words for "the card waits" and adds one for a failed push ("its PR did not open", with the reason).
- Letting go needs a confirmation: the finished work stays on the job's branch, but the step can start again and be done twice.
- At 390 px the rows are one column; the buttons wrap under the words.

**Not done here:** the PNG renders at 1440 and 390 px. No browser starts in a job, so open the HTML at both widths, or have the PR's CI/owner machine render it, before the owner decides.

🧑 Owner: approve the picture and its words (or change them) before B-516-T10 starts.
