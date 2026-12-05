# Summary v2: tables, marks and actions in place

**Owner decision 2026-12-05 ("ok"),** after "too dense", "format dates (everywhere)", "use tables", "i need to click on project on table to go down to repeat part of the info", "i really dont like the whole solution", "Gap review all project together?", "maybe a accept button?". It replaces the Summary of F-166-T02, T07 and T08 where they differ.

```
Projects                                                    legend: ✓ fine  • due  ✗ overdue  ? unknown
┌────┬──────┬──────┬────────┬───────┬───────┬───────┬───────┬───────┬─────┐
│    │ Open │ Your │ Runway │ Audit │ Maint.│ Token │ Arch. │ Skills│ ... │
├────┼──────┼──────┼────────┼───────┼───────┼───────┼───────┼───────┼─────┤
│ 🗺 │  39  │   5  │  42 h  │  ✗    │  ✓    │  ✓    │  ✓    │  ✓    │     │
└────┴──────┴──────┴────────┴───────┴───────┴───────┴───────┴───────┴─────┘
 a click on a mark opens a small panel right there:
 ┌ Hobo · Audit ─────────────────────────────┐
 │ Last 25 Nov · due 2 Dec · 3 days late      │
 │ 4 findings · 2 to check  [Launch] [Open result] │
 │ ✓ Backups never restore-tested  accepted → Hobo#41 │
 │ ✗ README links an old path      declined: "fine"   │
 │ • Two CI jobs unpinned  [Accept][Decline][Inspect] │
 │ • Token review missing  [Accept][Decline][Inspect] │
 │                              [Send 2 decisions]    │
 └────────────────────────────────────────────┘

Solution-wide checks   (same marks, same panel: cross-project audit, gap review, suitable models)

Gap review: all projects, one table, a project filter
┌────┬────────────────────────────────┬───────────┬─────────────┬────────────────────┐
│ 🚦 │ NERV needs closed day per step  │ evidence ↗│ Coordinator │ [Accept] [Decline] │
└────┴────────────────────────────────┴───────────┴─────────────┴────────────────────┘
```

- **Dates, everywhere in NERV** (F-166-T15): one shared formatter. A date reads "25 Nov" ("25 nov" in Italian), with the year only when it is not this year; where timing matters, a relative phrase follows ("in 5 days", "3 days late"; "fra 5 giorni", "3 giorni di ritardo"); the full date and time on hover and for screen readers. No page formats dates on its own.
- **Projects table** (F-166-T14): the project as its icon (name on hover); numbers stay numbers; every procedure cell a mark (✓ fine, • due, ✗ overdue, ? unknown or never run; states as the coordinator's project_health gives them), never colour alone; every header explains on hover what the check looks for and how often; one legend line; no word broken across lines; fits 1440 px. A click on a mark or a project opens a panel in place with last and next dates, the result, Launch, Open result and the findings with their decisions (F-166-T18). The per-project list below the table is removed.
- **Decisions per finding** (F-166-T18; owner 2026-12-05, "1 accept decline per each finding", then "ok"): a result lists its findings; each has Accept (it becomes a proposed record and first step in that project), Decline (an optional reason; it does not come back while its evidence is unchanged) and Inspect (reads the evidence only). "Send N decisions" sends every decision made in the panel as one PR behind one approval card (workshop-v2 §7, owner answer 14: one PR per panel). An accepted finding shows its PR; the mark turns ✓ when every finding is decided. This replaces the Accept and Decline of a whole result (F-166-T10), which stays as the "to check" count.
- **Solution-wide checks** (F-166-T16): the same marks and the same panel for the checks that run once for the solution (cross-project audit, gap review, suitable models).
- **Gap review** (F-166-T17): one table for every project, with a project filter. Accept drafts the missing record as a PR in the project that should own it, behind the approval card (the New record flow of F-169-T07, `solution.new_record_pr`); Decline removes the proposal, with an optional reason, and it does not come back for the same evidence.

## Reconsider when

The coordinator's project_health or gap_review contracts change, or the owner finds a procedure that needs more than a mark.
