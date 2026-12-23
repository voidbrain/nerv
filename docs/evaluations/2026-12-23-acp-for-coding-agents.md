# One shared connection (Agent Client Protocol) for agy, Codex, OpenCode and Claude Code, 2026-12-23

## Question

Should NERV speak the Agent Client Protocol (ACP) to its coding agents instead of keeping one adapter per agent, and would each agent keep what its jobs have today?

## Setup

Documentation, changelogs and source code of the protocol, the four agents and the two adapters were read at the versions under Sources. No agent was started and nothing was installed. For the last section, two versions of NERV's own code ran against invented Git folders.

## Results

| What | agy | Codex | OpenCode | Claude Code |
|---|---|---|---|---|
| Speaks ACP | Itself: `agy acp`, since 1.5.0 | Through codex-acp 2.17.0 | Itself: `opencode acp` | Through claude-agent-acp 0.119.2 |
| Whose, licence, upkeep | Google, proprietary, fixes in nearly every release | The protocol's organisation (JetBrains copyright), Apache-2.0, released 2026-12-22 | The project itself, MIT, released 2026-12-22 | The protocol's organisation (Zed), Apache-2.0, released 2026-12-22 |
| Sandbox and file limits | Partly: `--sandbox` yes. A deny list for one session has no documented way in, one for a project has, not checked with `agy acp` | Kept: workspace-write, network off unless the Codex settings turn it on | None, as today: "OpenCode does not sandbox the agent" | Kept, as read: the SDK's sandbox, hooks and settings options are passed on |
| Questions to the owner while it runs | New: allow or deny | New: allow or deny | New, where a rule says ask | Possible today through the SDK |
| Stop and resume | Yes, both | Resume yes, cancel is part of the protocol, not checked in the adapter | Yes, both | Yes, both, as read in its code |
| Chosen model | Yes, a session option | Yes, a session option | Yes, a session option | Yes, a session option |
| Usage | Tokens per turn (changelog 1.5.15), form not verified | Tokens per turn, no cost | Tokens per turn | Tokens and cost |
| Live output | Yes | Yes | Yes | Yes |

## Reading

**Recommendation: A, keep the adapters.** ACP gives one language for messages. It gives no sandbox: its own pages say "ACP itself does not sandbox it" and call permission requests advisory. What takes work in NERV is the containment of each agent, and that stays different for each one.

For agy the way to pass the deny list would change. B-493-T06 passes it for one session with `--settings`, and the documented flags of `agy acp` do not have that one. agy also documents rules for one project, kept in `~/.gemini/config/projects/` and stronger than the global ones. That would be a saved file in the owner's home folder for each job, where today nothing is saved. Whether `agy acp` reads it, whether a deny rule there closes the folder in the sandbox too, and how a job's folder becomes a project is not documented.

OpenHands, where the idea comes from, approves every permission request of an ACP agent by itself. NERV should not copy that.

What ACP would add: questions to the owner while a job runs, for agy, Codex and OpenCode; the queue's MCP server for agy; tokens for OpenCode, which NERV counts as 0 today.

**The owner's choice**

- **A. Keep the adapters (recommended).** Nothing new to build. The agy work goes on as built, to its security review (B-493-T09). Look at ACP again when `agy acp` takes rules for one session, or when the check under C has been made for another reason.
- **B. ACP for OpenCode only.** It speaks ACP itself and would gain questions and token counts. It stays without a sandbox (B-491). One more connection to maintain beside the four adapters.
- **C. ACP for agy too.** One check decides it: a deny rule in agy's Project scope, then the canary's write through `agy acp --sandbox`. It needs a real agy run. If the write is refused, C is possible, and the security review then waits for the new connection.

Codex and Claude Code are not worth moving in any case: each needs an adapter package between NERV and the agent that changes every few days (8 and 11 releases since 1 December), and Claude's wraps the SDK NERV already uses directly.

**What happens to what is built for agy**

| Part | A or B | C |
|---|---|---|
| Adapter of F-232-T01: start command and reading the output | Stays | Written again for ACP |
| The job's own Git folder, its limits, ending leftover processes | Stays | Stays |
| Deny list and self-check (#2379, B-493-T06) | Stays | The checks stay, but must start agy as the job does, through `agy acp`. The deny list would go in as rules of a project, if the check under C passes |

**Chosen: A, by the owner on 2026-12-23.** Asked in chat "Shall we go with A and keep NERV's separate connections to each agent?", they answered "ok". When they chose, this page gave the reason against C too strongly: it said the deny list had no known way into `agy acp`, and left out the rules for a project. The review of #2582 found that, the page was corrected, and the owner was told afterwards, with A still recommended. The answer does not cover switching agy on (B-493-T07) or a real agy run (B-493-T08). No build steps are recorded.

**Not verified.** Nothing was run: no agent, no adapter, no test client. So these are read, not seen: that `agy acp` refuses an undocumented `--settings`; that it reads the rules of a project, and that they reach the sandbox; that `agy acp --sandbox` closes the same folders as a headless run; how tokens arrive from `agy acp`, message by message; how a usage limit looks over ACP for each agent. The Codex adapter trusts a folder without a recorded decision for its session, so the repository's own Codex settings would count; what that changes for a NERV job was not checked.

## For the coordinator: one line of work

Four lines hold agy work: #2580 (8d3f79eb0), #2379 (2d3a828e4), fix/b-493-t10-links-and-size (e5c9c7291, on #2580, not pushed) and work/b-493-t06-1223 (ce62bd34c, not pushed). A fifth, 33e291aca in worktree b-493-t07-1223, continues the fourth with B-493-T07 and T08. Merging the fourth into the others conflicts in nine files, so its parts are carried over by hand, not merged.

| Order | Take | From | Leave out as built twice |
|---|---|---|---|
| 1 | Commits behind packed-refs; a refusal is said | #2580 | The same reading of packed-refs in work/b-493-t06-1223 |
| 2 | Hard links and total size, B-493-T10 points 2 and 3, with the changes below | fix/b-493-t10-links-and-size | Both points in work/b-493-t06-1223 |
| 3 | B-493-T12 (its step is recorded in draft #2379 only): take a pack instead of refusing it | work/b-493-t06-1223 (its B-493-T11) | #2580's refusal of packs |
| 4 | The self-check, the kept tokens and answer, main merged in | #2379 | The older self-check commits and the secrets fix in work/b-493-t06-1223 |
| 5 | agy compared by content, updates off, rules read again after the job, no hooks from the job's Git folder, ~/.local/bin, the signal probe, the run with agy 1.6.3 | work/b-493-t06-1223 | |
| 6 | Ending leftover processes, B-493-T10 point 1 (src/agy-leftovers.ts) | work/b-493-t06-1223 | |
| 7 | B-493-T07 and T08 | 33e291aca | |

Steps 1 to 3 also serve OpenCode jobs, so they did not depend on the owner's choice. With A chosen, steps 4 to 6 go on as built; under C only the start of agy in the self-check would change. Step 7 waits for the owner to switch agy on.

Two fixes in work/b-493-t06-1223 are not about agy and are not on main: B-586-T02 (a Git that cannot start stops NERV) and B-591-T01 (a stop ends all the agent started). Each has a local branch of its own, fix/b-586-t02-git-cannot-start and fix/b-591-stop-ends-the-agent, and can become its own PR in either outcome.

**Hard links and total size, point by point.** Both versions ran against the same eight invented Git folders; the rows on copying, tiny files and which reads refuse are read from the code. e5c9 is fix/b-493-t10-links-and-size, 1223 is work/b-493-t06-1223.

| Point | e5c9 | 1223 | Better |
|---|---|---|---|
| Refuses a hard-linked HEAD, object and index | Yes | Yes | Equal |
| A refused index leaves the job's HEAD where it was | Yes, the index is copied first | No, HEAD had already moved | e5c9 |
| Hard-linked objects found before anything is copied | Yes | No, while copying | e5c9 |
| Which reads refuse a hard link | Those that ask for it (`singleLink`); a new read can forget | All of them, also in Claude and Codex jobs | 1223's default, once those jobs are tested with it |
| Counts again while copying, so a file that grows is caught | Yes | Yes | Equal |
| Many tiny files | Counts their bytes | Counts at least 4 KiB each, as the disk does | 1223 |
| Job repacked, with a commit | Refused (from #2580) | Taken | 1223 |
| Job repacked, no commit; or a leftover tmp_pack file | Refused (from #2580) | Taken | 1223 |
| Branch named fix#12 | Refused, branch not named | Refused, branch not named | Neither, B-493-T12 |

So e5c9 is the base, with 1223's count per file on disk and its taking of packs.

## Sources

- Agent Client Protocol v1.26.1, 2026-12-22, protocol version 1, Apache-2.0: docs/protocol/v1/security.mdx and prompt-turn.mdx, https://github.com/agentclientprotocol/agent-client-protocol/tree/v1.26.1
- agy: https://antigravity.google/docs/ide/extensions/acp/, https://antigravity.google/docs/cli/reference/, https://antigravity.google/docs/permissions/, https://antigravity.google/docs/cli/commands/permissions/ (the Project, Shared and Global scopes) and https://antigravity.google/docs/cli/settings/ (pages without a version, read 2026-12-23); changelog of 1.6.3, 2026-12-23, entries 1.0.12 (rules of a project) and 1.5.0 to 1.6.3, https://github.com/google-antigravity/antigravity-cli
- The protocol's registry, antigravity-acp 1.6.2, licence proprietary, read 2026-12-23, https://github.com/agentclientprotocol/registry
- codex-acp v2.17.0, 2026-12-22: README, docs/permissions.md, docs/session-options.md, docs/air-extensions.md (`quota`, the tokens of a turn), src/AgentMode.ts, https://github.com/agentclientprotocol/codex-acp/tree/v2.17.0
- OpenCode v2.6.7, 2026-12-22, MIT: the ACP and permissions pages and SECURITY.md, https://github.com/anomalyco/opencode/tree/v2.6.7
- claude-agent-acp v0.119.2, 2026-12-22: README, src/new-session-meta.ts, src/v1/acp-agent.ts, https://github.com/agentclientprotocol/claude-agent-acp/tree/v0.119.2
- OpenHands software-agent-sdk at 0e2b2cb07efba06e1b2d57c84a3824d20655c061, 2026-12-23: https://github.com/OpenHands/software-agent-sdk/blob/0e2b2cb07efba06e1b2d57c84a3824d20655c061/.agents/skills/verify-sdk/references/feature-map/S21-acp-agent.md
- NERV: src/coding-agents.ts and docs/decisions/coding-jobs.md on main at 71d0fcf28
