# F-160-T05 Owner Check — Workshop Work Graph & Eva Skill Tree

Steps for the owner (`🧑`) to verify 🚦 coordinator:F-026 + 𖣂 nerv:F-160 on NERV-01 and phone after updating both services.

## Prerequisites

1. Update coordinator on NERV-01 and restart the live index service:
   ```bash
   git -C ~/Projects/NERV/coordinator pull --ff-only
   launchctl kickstart -k gui/$(id -u)/io.voidbrain.coordinator-index
   ```
2. Grant the new read-only `work_graph` MCP tool in NERV:
   ```bash
   nerv tools grant coordinator/work_graph
   ```
3. Open the full dashboard (`nerv open full`) on the Mac and on the phone.

## Checks

1. **Coordinator live screen (`http://127.0.0.1:7380/`):**
   - Expected: a text-only **Critical path** section lists the longest open chain with total hours, followed by an open steps table with lane, remaining hours, slack, and source links at commit.
2. **NERV Workshop plain look (Simple theme):**
   - On the **Work across projects** card, click **Workshop · graph**.
   - Switch **Lanes** between **By who acts** and **By project**.
   - Filter by **Project** (e.g., `nerv`) and pick a **Goal** to verify the **Time to reach goal** summary (open steps, agent hours, owner hours, critical path).
   - Click a node and verify the detail panel shows its remaining estimate, recorded actual hours (on a done prerequisite), `Depends on` / `Unlocks` chips, and a working GitHub **Source** link at commit.
3. **Eva skill-tree skin:**
   - Switch Theme to **EVA** (check both **Dark** and **Light** modes).
   - Expected: the Workshop tab reads **Workshop · skill tree** and nodes show distinct SVG shapes, borders, and state words (**Unlocked**, **Ready**, **Sealed**, **Blocked**). Switch back to **Simple** and confirm the plain look returns.
4. **Phone width:**
   - Open `/full` on the phone (320–430 px) and switch to **Workshop**.
   - Expected: the text list appears automatically instead of the wide SVG drawing, with zero horizontal overflow.
5. **Drag reorder note:**
   - In-lane drag reorder (`F-160-T03`, `coordinator:F-026-T05`) waits on the write-path decision (`F-150-T01` / `coordinator:F-025-T02`) and is not part of this first drop.
