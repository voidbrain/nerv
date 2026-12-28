# Look checks, first batch: ten implemented steps, 2026-12-27

F-247-T03, by the brief in [look checks](../../agents/look-checks.md), in the order of [the sorted list](../2026-12-27-implemented-steps.md). Checked on main `759314f21`, built, in a headless Chrome with a profile of its own and invented data, by an agent that built none of the ten. Each view was opened by the step's own browser test, which passed, and was looked at from 320 or 390 px to 1600 px.

**Seven closed, none reopened, three for the owner, none that could not be shown.**

| Step | Outcome | What was compared, and seen |
|---|---|---|
| F-164-T83 | owner | 3 cards per row at 1440 px with the side column ([picture](F-164-T83-1440-side-column.png)), 4 without ([1600 px](F-164-T83-1600-no-column.png)), 1 at 390 px, as accepted. The card size is the owner's to judge |
| F-164-T84 | owner | Each project's box in its colour, [dark](F-164-T84-projects-dark.png) and [light](F-164-T84-projects-light.png); inside a project each box in its area's colour, the same as in the Areas panel ([picture](F-164-T84-areas-dark.png)). The colours are the owner's to judge |
| F-178-T04 | closed | The page ends where the side sheet starts, also after the sheet was widened ([1440 px](F-178-T04-1440-widened.png), [1600 px](F-178-T04-1600.png)); full screen at 390 px |
| F-178-T12 | closed | 🧑‍🔧 and 🤔 on the icons of a folded queue ([picture](F-178-T12-folded-it.png)) and on the steps not in a batch yet ([picture](F-178-T12-pool-en.png)), Italian and English |
| B-343-T01 | closed | A larger plan than the test's: 160 steps, four queues of four batches, 11 dependency lines. No line over a card, a text, a queue's head or the side column, folded and unfolded, measured and looked at down the page ([top](B-343-T01-four-queues-top.png), [middle](B-343-T01-four-queues-middle.png)). Lines from one batch share their way up to a dot: the later design the owner approved (bricks:B-106-T01), in place of "two lines never share a segment"; lines from different batches never do |
| B-604-T01 | closed | The Save line names Q-01 with 28 jobs, Q-02 with no job limit and up to $20.00 in all, and the $5.00 a day all queues share ([1440 px](B-604-T01-1440-en.png), [390 px](B-604-T01-390-en.png)), Italian and English |
| B-629-T01 | closed | Beta, and All projects, picked and still there after a real reload ([picture](B-629-T01-after-reload.png)) |
| B-588-T01 | closed | The base-off and busy lines in the page's own colours and font on Home, the Workshop, Coding and the full page, the update line on Coding, Simple and Eva, dark and light, 1440 and 390 px ([Home, light](B-588-T01-home-light.png), [Workshop, Eva, 390 px](B-588-T01-workshop-eva-390.png)) |
| F-130-T20 | owner | The lists take the theme's colours and frames in Simple and Eva. Whether they look *as before* could not be compared: the old build was not made again |
| F-174-T87 | closed | The badge This Mac on the active window reads well in [light](F-174-T87-light.png) and [dark](F-174-T87-dark.png); its test measures 4.5 to 1 or more in both |

## For the owner

1. F-164-T83, Your turn: is this card size right, and are 3 or 4 cards per row right? [With the side column](F-164-T83-1440-side-column.png), [without](F-164-T83-1600-no-column.png).
2. F-164-T84, treemap: are these colours right? [Projects](F-164-T84-projects-dark.png), [areas in a project](F-164-T84-areas-dark.png).
3. F-130-T20: do you accept how these lists look? [Arrange, Simple](F-130-T20-arrange-simple.png), [Arrange, Eva](F-130-T20-arrange-eva.png), [Order tab, Simple](F-130-T20-order-simple.png), [Order tab, Eva](F-130-T20-order-eva.png).

## Seen on the way

Outside the acceptance of the ten and not changed here; they are the four steps of B-635:

- Your turn: the date field of a card stands closer to the card below it than to its own ([picture](F-164-T83-1440-side-column.png)).
- Home: with a line above the page, the field to write to Misato is below the window at 1440 × 1000 px ([picture](B-588-T01-home-light.png)).
- Arrange: a step's ID breaks at its hyphen, and the area list has the browser's grey instead of the theme's colours ([picture](F-130-T20-arrange-simple.png)).
- The Save line at 390 px breaks "Q-02" at its hyphen ([picture](B-604-T01-390-en.png)).

The next batch is the other five of the list's agent steps: F-174-T92, F-174-T82, F-174-T15, F-174-T85 and F-174-T89.
