# Closed backlog — 2027

Closed records, moved from the [active backlog](../BACKLOG.md) with their full history. Dated evidence, not current status.

<!-- archive-recap:start -->
## Weekly closure recaps

Closed records in this archive, grouped by closing date (Monday–Sunday). Links open the first section for that week; current status stays in the active backlog.

| Closing week | Features closed | Bugs closed |
|---|---:|---:|
| [2026-12-28 – 2027-01-03](#archive-week-2026-12-28) | 0 | 3 |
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

### B-648

**Late procedures are named as in the code, one line for each project, and a merge cancels the weekly scan**

| Signal | Priority | Status | Effort |
|:---:|---|---|---|
| 🔵 | ◻️ P2 | Closed | 🟢 Small |

💻 **→ Human action required: No**<br />Closed 2027-01-01: Late procedures are said in words, one line for all projects, and no push shares a group with the weekly scan; both steps are on main. Test: test/overdue-words.test.ts, test/codeql-weekly.test.mjs. No review: a display text and a workflow's group, P2.

| | |
|---|---|
| **Issue** | Your turn showed thirteen lines such as "backlog-freshness overdue since 22 Dec". They named a procedure as the code does, gave no number and no reason, and said the same thing once for each project. One of the late runs, the weekly CodeQL scan, was late because a merge to main had cancelled its Swift job. |
| **Reproduce** | - Notices: two projects whose index answer says `backlog-freshness` is overdue give two lines, with no count. - Scan: a push to main while the weekly run waits for a macOS machine; both are in the group `CodeQL-refs/heads/main`. |
| **Check** | A notice says what is late, how much, since when and why, in English and Italian, without a name from the code. Projects late with the same thing are one line. No push or pull request shares a group with the weekly scan. |

<details>
<summary>Next action, estimates and evidence</summary>

**Next action / closure evidence:** Closed 2027-01-01: Late procedures are said in words, one line for all projects, and no push shares a group with the weekly scan; both steps are on main. Test: test/overdue-words.test.ts, test/codeql-weekly.test.mjs. No review: a display text and a workflow's group, P2. 2026-12-31: 2026-12-31: B-648-T01 closed. test/overdue-words.test.ts on main holds the words in English and Italian for finished steps, the failed scheduled run, the closing pull request and the other procedures; PR #3083 merged on green CI. Nothing is left to check. 2026-12-31: 2026-12-31: B-648-T02 verified on main: .github/workflows/codeql.yml:14-16 gives the schedule event its own group (run id); test/codeql-weekly.test.mjs passes and checks it shares no group with a push, pull request or other weekly run. Closed. Nothing is left to check. 2026-12-30: opened with two steps. The counts are in the index's answer today; the jobs of a failed run and the closing pull request come with coordinator:B-056, and until then the line says less. Not every red weekly scan was a cancelled one: on 30 November and 28 December GitHub had no macOS machine for it, which a new run repairs.

**Estimates:** No remaining effort.

| Field | Value |
|---|---|
| PR / evidence | — |
| Components | — |
| Decisions | — |
| Opened | 2026-12-30 |
| Verification | Pending |
| Reviewed | 2026-12-30 |

</details>

---

### B-623

**Every new coding job is kept as an old one: the job history misses its prompt column**

| Signal | Priority | Status | Effort |
|:---:|---|---|---|
| 🔵 | ◻️ P1 | Closed | 🟢 Small |

💻 **→ Human action required: No**<br />Closed 2027-01-01: 2027-01-01: a history without the prompt column gains it when it opens; read for bugs and security by an agent who did not build it, no defect. Test: test/coding-job-history.test.ts. No review: the reading is in the note of 2026-12-31.

| | |
|---|---|
| **Issue** | On a base whose database is older than 2026-12-23, NERV cannot write a new coding job's row: the column prompt, added to coding_runs by F-216-T11, is only in CREATE TABLE IF NOT EXISTS. The row comes later from the receipt, marked as from before the history, so the job's page says that NERV no longer keeps what the job did step by step. On the live base on 2026-12-27 the error is in the service log 169 times, and all 85 runs of 26 and 27 December are marked older. |
| **Reproduce** | Open a database whose coding_runs has no prompt column, then start a job: 'table coding_runs has no column named prompt'. |
| **Check** | A history without the column gains it, keeps its rows and writes a new run with its prompt; after the live base's update, a new job's page shows its steps. |

<details>
<summary>Next action, estimates and evidence</summary>

**Next action / closure evidence:** Closed 2027-01-01: 2027-01-01: a history without the prompt column gains it when it opens; read for bugs and security by an agent who did not build it, no defect. Test: test/coding-job-history.test.ts. No review: the reading is in the note of 2026-12-31. 2026-12-31: 2026-12-31, Review: read src/coding-job-history.ts (constructor migration, lines 187-191) and its test by an agent who did not build it, for bugs and security. Outcome: no defect. The ALTER uses fixed SQL with no input, adds a nullable TEXT column so rows stay, and runs only when PRAGMA table_info lacks prompt, so reopening is a no-op; the test drops the column, reopens, keeps the old row and writes a new run with its prompt. Only a race between two processes opening the same old base at once could hit a duplicate-column error, and one service opens it. Nothing is left to check. 2026-12-30, question for the owner (B-623-T01): on the page of a new coding job, do you see its steps: yes or no? 2026-12-27: opened; first step B-623-T01.

**Estimates:** No remaining effort.

| Field | Value |
|---|---|
| PR / evidence | — |
| Components | — |
| Decisions | — |
| Opened | 2026-12-27 |
| Verification | Pending |
| Reviewed | 2026-12-27 |

</details>

---
