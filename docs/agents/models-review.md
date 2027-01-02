# Suitable models periodic review

**Cadence:** Every 30 days, once per solution (owned by NERV; other repositories reuse NERV's results).
**Output:** `docs/reviews/models/<YYYY-MM-DD>.md` (proposals only; this review does not edit code, rules, config, or pilot assignments directly).
**Summary location:** Workshop Summary tab under **Solution-wide checks** (*"Find better models: a cheaper or better model for a role, measured first"*), with `To check`, `Accepted`, or `Declined` per proposal.

## What this review reads

1. **Local models (Ollama library):** Newly released or updated models that fit the memory and latency envelope of the configured Mac and mini PC hosts.
2. **Cloud models:** Current models offered by the cloud providers NERV is configured for (read from provider catalogues and release notes, with pricing per 1M input/output tokens).
3. **NERV roles and packs:** Misato, the pilots, and coding agents, together with the Gauntlet evaluation packs each role relies on (including Italian cases).
4. **Current baseline:** Existing pilot qualification ledger entries (pass rate, cost per run, and latency for each role's active model).

## Measurement rule

- Every candidate model is evaluated against the relevant pilot test suite (F-155) before it can be proposed as a replacement.
- A candidate that has not been measured is recorded under **Not measured yet** (with why), and is not listed as an actionable swap proposal.
- Running real-model evaluations is an owner-approved campaign (the `gauntlet-runs` impact row in `docs/agents/impact-map.md`): it never runs in a job, and a candidate waits under **Not measured yet** until the owner approves the run.

## Result document format (`docs/reviews/models/<YYYY-MM-DD>.md`)

Include:

1. **Header:** Review date, previous review date, baseline commit, and configured hosts/providers checked.
2. **Proposals (measured):** Table with columns `Role`, `Current model`, `Candidate`, `Pass rate (before → after)`, `Cost / run`, `Latency`, `Recommendation`.
3. **Not measured yet:** Candidates seen in catalogues or release notes that look promising but were not yet run through pilot tests.
4. **No-change roles:** Roles whose current model remains the best measured fit, with the evidence date.

When the owner accepts a proposal in the Workshop Summary, the pilot model table picks up the approved change in a dedicated PR.
