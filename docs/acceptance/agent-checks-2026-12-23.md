# Agent checks, 2026-12-23

Each check ran on a throwaway NERV: a checkout of main `c63a1b801`, its own empty data folder, port and token, invented
data, headless Chrome with an empty profile. Never the live service.

## Workshop: order, lanes, critical path, areas (F-164-T09)

A made-up solution of two projects with eight open steps, at 1440 px and at 390 px with touch.

| Check | Seen at both widths |
|---|---|
| Prioritise two steps from the Graph | F-004-T01 and F-003-T02 picked, "Prioritise these": they become cards 1 and 3, and the prerequisite F-003-T01 is added as card 2 |
| Collapse a lane | in the Kanban a folded row hides its cards (8 to 5) and shows their count and hours; it opens again |
| Critical path in the Tree | F-001-T01, F-001-T02, F-002-T01 and F-002-T02 carry the star; a step's details say "On the critical path" and link to the next one |
| Minimap | it no longer exists: the Areas panel replaced it (F-164-T25). "Lamps" narrows the view to its 3 steps, and back to all |
| Page | no sideways scroll, no page error |

**Found: B-594.** On touch the move and menu buttons stick out 54 px past the card in the Graph, and the hours cross the
card's edge in the Kanban. F-164-T09 stays open until B-594 is fixed.

![Two steps first](img/checks-1223-workshop-order.png)
![A folded lane](img/checks-1223-workshop-lane.png)
![The critical path](img/checks-1223-workshop-critical.png)
![The buttons past the card on the phone, B-594](img/checks-1223-workshop-phone.png)

## Model menus (F-161-T03): passes

Invented models, at 1440 px and 390 px. "coder" in the 3D printing pilot's menu leaves a-coder:7b and z-coder:27b; "Strongest"
puts z-coder:27b (100 %) before a-coder:7b (50 %). Choosing z-coder:27b shows "Saved." and the settings file holds it;
back to aurora:12b the same way. No sideways scroll, no page error.

![At 1440 px](img/checks-1223-models-1440.png)
![At 390 px](img/checks-1223-models-390.png)
