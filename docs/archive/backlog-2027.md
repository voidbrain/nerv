# Closed backlog — 2027

Closed records, moved from the [active backlog](../BACKLOG.md) with their full history. Dated evidence, not current status.

<!-- archive-recap:start -->
## Weekly closure recaps

Closed records in this archive, grouped by closing date (Monday–Sunday). Links open the first section for that week; current status stays in the active backlog.

| Closing week | Features closed | Bugs closed |
|---|---:|---:|
| [2026-12-28 – 2027-01-03](#archive-week-2026-12-28) | 0 | 1 |
<!-- archive-recap:end -->

<a id="archive-week-2026-12-28"></a>
## Closed 2027-01-01

### B-442

**Tabgha (NERV-02) refused every update since 2026-11-26 and nobody was told: it runs a 3-week-old NERV**

| Signal | Priority | Status | Effort |
|:---:|---|---|---|
| 🔵 | ◻️ P1 | Closed | 🟢 Small |

💻 **→ Human action required: No**<br />Closed 2027-01-01: PR #3321 merged on 2026-12-31 with green CI; the scheduled update of 2027-01-01 03:00 started by itself on Tabgha and completed at 03:17 (51c30f31, health ok). Test: test/updater-job.test.ts, test/refused-update-other-base.test.ts. No review: this pull request changes records only; NERV reviewed the repair on #3321.

| | |
|---|---|
| **Issue** | 2026-12-17: ~/.nerv/updater-status.json on Tabgha: state refused since 2026-11-26T20:15Z, revision 40615c4af (6561 commits behind main), reasons 'Service or runtime ownership is unknown or belongs elsewhere.' and 'The definition must exactly match this profile, source and Node.' The service runs from C:\\Projects\\nerv through ~/.nerv/nerv-service.vbs (Node v24.22.2 under nvm), not a lifecycle-owned definition, so every automatic update refuses. No notice reached the owner in 3 weeks; F-087-T08's LAN print (#1839) and the F-121 slicing for the Mac are not live there, which blocks nerv:F-087-T10. |
| **Reproduce** | ssh Tabgha, type %USERPROFILE%\\.nerv\\updater-status.json: state refused, at 2026-11-26. |
| **Check** | Tabgha's service is lifecycle-owned (adopted or moved like the Mac's 2026-11-23 nerv service move) and updates to main on its own; a refused update on any base reaches the owner within a day with its reason (joins B-441's proactive notices); failing test first for the notice. |

<details>
<summary>Next action, estimates and evidence</summary>

**Next action / closure evidence:** Closed 2027-01-01: PR #3321 merged on 2026-12-31 with green CI; the scheduled update of 2027-01-01 03:00 started by itself on Tabgha and completed at 03:17 (51c30f31, health ok). Test: test/updater-job.test.ts, test/refused-update-other-base.test.ts. No review: this pull request changes records only; NERV reviewed the repair on #3321. 2026-12-31: 2026-12-31: the cause of November (an install not owned by the lifecycle) is gone. The three weeks of silence are covered by the daily digest since F-249; a test now holds the whole way (test/refused-update-other-base.test.ts). The first update to a version with the Windows updater job has to start in Tabgha's desktop session; the ones after it start by themselves at 03:00. The proof is one of those. 2026-12-17: opened; first step B-442-T01.

**Estimates:** No remaining effort.

| Field | Value |
|---|---|
| PR / evidence | — |
| Components | — |
| Decisions | — |
| Opened | 2026-12-17 |
| Verification | Pending |
| Reviewed | 2026-12-17 |

</details>

---
