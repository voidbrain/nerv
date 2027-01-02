# Headless coding jobs (F-090 stages 1 and 2)

Status: accepted on the owner's direction of 2026-11-27 (chat, PR #889): coding agents run "all in NERV", headless jobs
and a job view first, web terminals later. Written as a proposal 2026-12-02 (F-090-T05) and built since; the owner's
later decisions are dated where they stand (B-375, F-216-T11, F-224, F-268). Still open: one assumption marked "owner to
confirm" under "Stage 2: the job view" (F-090-T12, the two approve cards).

## What a job is

A coding job is one coding agent run, headless, on one backlog step (a task JSON id such as `F-153-T06`) or on the
owner's own words, in **its own fresh worktree** of an allowlisted repository (F-084's `runCodingJobInWorktree`).
The agent edits, runs the repository's checks and commits on the job branch. It never pushes: pushing and opening the
pull request stay the existing `coding.push_pr` action (Orange, owner approval with the diff summary). Merging stays
outside NERV: `merge-when-green` on all-green checks only.

## Agents and exact command lines

All three use the owner's existing command-line logins on the base; NERV stores no keys or tokens.

| Agent | Command (run with the worktree as the working directory) | Result read back |
|---|---|---|
| Claude Code | `claude -p <prompt> --output-format stream-json --verbose --permission-mode acceptEdits --setting-sources= --settings <job command hook and sandbox> --append-system-prompt <job rules> --strict-mcp-config --disallowedTools EnterWorktree --tools <the step's tools> --max-budget-usd <limit> [--model M]` (B-375, B-385, B-614, F-258-T05) | each message as it comes, for the job's actions (F-216-T02), then the last one, the result: final text, `total_cost_usd`, token usage, session id (for resume, F-090-T04) |
| Codex | `codex exec --json -C <worktree> --sandbox workspace-write -c sandbox_workspace_write.network_access=false [-m M] <prompt>` (the network setting: F-265-T10) | the JSON event stream: final message, token counts; cost is not reported (recorded as unknown) |
| OpenCode | `opencode run --model ollama/<model> <prompt>` (started under the system's sandbox, which denies writes to the repository's `.git`, B-491-T02, and to NERV's data folder, B-651-T01; OpenCode is not installed on NERV-01 on 2026-12-02: a missing binary is a named setup error) | final text; tokens from Ollama, cost 0 (local) |
| Antigravity (F-232-T01; not started by any job before B-493-T07) | `agy -p <job rules + prompt> --output-format stream-json --disable-slash-commands --no-server --sandbox --mode accept-edits --settings <file tools in the workspace, the deny list, no allowed command> [--model M]`, after a sandbox self-check (B-493-T06, below); the model is a Gemini tier from the queue's list, `default` leaves agy's own | the stream's `result` event: final response, usage (input, output and cache reads), conversation id; cost is not reported (subscription). A refused action (`denied_actions`: headless agy cannot ask) fails the run and names it |
| claude-sdk (F-213-T02) | the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`) in the worktree: tools Read, Edit, Write, Glob, Grep, Bash; edits inside the worktree allowed, Bash by the job command list in the sandbox (B-375, below), any other call denied (the default mode, which `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` forces); no settings file, neither the owner's nor the repository's (B-385); model `claude-sonnet-5-5` (default) or `claude-haiku-5-5` | the result message's final text; tokens and cost as the API-credit proxy counted them from the API's replies; billed to the owner's Console API credit |

claude-sdk is the one exception to "NERV stores no keys": the owner's Console API key, set with `nerv job key` at a
hidden prompt, lives in NERV's private key store (`seat-keys/api-credit`, mode 600) and stays in NERV's process;
`nerv job key status` says only whether it is set. Owner decision 2026-12-13 ("1 proxy", review of #1587): each job
reaches the API through the API-credit proxy (`src/api-credit-proxy.ts`) on 127.0.0.1 at a port the system picks,
with a random token of its own that works only while the job runs and is revoked when it ends or is cancelled. The
SDK and its CLI get only `ANTHROPIC_BASE_URL` and that token. The proxy forwards `POST /v1/messages` and
`/v1/messages/count_tokens` only, for Sonnet 5.5 and Haiku 5.5 only, swaps in the real key, counts the job's tokens
and cost from the replies (Sonnet $2/$10, cache reads $0.10, Haiku $0.10/$0.50 and $0.50/$2.50 above 100K input
tokens, cache writes 1.25 times input, 2 times for the 1-hour cache; per million tokens) and
sends a request only when the most it can cost still fits in the job's budget (B-603, below). The credit covers the Agent SDK but not the Claude
Code CLI (2026-12-13). Each job stops at `apiCredit.jobUsd` and no job starts past `apiCredit.dayUsd` for the owner's
day (config.json; default $1 and $5), with the reason in words. A job reserves its budget for the day when it starts
and settles to the proxy's count (`api_credit_spend.counted_usd`, `settled = 1`). A job with no result (cancel,
timeout, SDK error) waits up to 15 s for the requests it still has in flight to be counted, then settles to that count
when every reply ended whole (B-387: a reservation held forever filled the day cap with spend that never happened). A
reply cut mid-stream (the hang-up stops the upstream call) has counted its input but not the output it streamed, which
the API reports only at the end, so the proxy marks it cut. If a reply was cut or the requests do not end in time, the
job keeps the reservation unless the proxy counted more, marked unsettled with the count beside it (`settled = 0`;
B-383).
The job's detail (`nerv eva jobs`, the end of its output in the job view) names the counted cost and whether the
reservation settled to it or stays unsettled. A running job's row names its process (`holder`), so a refusal names
spend and the reservations of running jobs apart; a reservation whose process is gone counts as spent in full.

B-603 (2026-12-24): before a paid request is sent, the proxy reserves the most it can cost, beside what the job spent and
what its running requests may still cost. That is its largest answer (`max_tokens`) and its whole input written to the
cache, a token for each byte. When this does not fit, or the request holds a picture, a file or a tool given by its name, the proxy asks the API
for its token count, which is free, and adds 5% and 2,000 tokens. What does not fit is not sent, and the job ends with
the reason. The answer settles the reservation to its cost; one without a whole count (cut short, no usage, no reply)
keeps all of it, an error of the API none. The CLI may ask for answers of a
quarter of the job's budget at most (8,000 to 64,000 tokens): its own 128,000 would reserve $1.28 on Sonnet for each
request.

The day's cap holds because each job reserves its whole budget in it when it starts, in one database transaction with the
day's total, so two processes never both take what is left. A request counts on the day it ends: with the first one after
midnight the rest of the job's budget moves to the new day, if there is room. A reservation from another day counts today
too for an hour, longer than a job runs; after a crash it stays on its own day in full and is gone the next. When the new
day cannot be saved (a full disk), nothing more is sent until it can.

The proxy sends only what it knows and can price, and refuses the rest (review of #2593): with message
threads, for example, a request of a few hundred bytes bills a whole conversation kept by the API. That holds for the
fields and for the keys of each part inside them: a message, a block and its source, a tool, `tool_choice`, `thinking`, a
context edit, `metadata`, `output_config` and `cache_control` (B-603-T03). A part of another shape than the API takes is
refused too: one object in place of a list, or a `type` that is no text. So is a number the API does not take (B-603-T04):
`max_tokens` and `budget_tokens` are whole numbers from 0 to 128,000, the limits of a context edit and `max_characters`
whole numbers of 0 or more, `temperature` is from 0 to 1, and a cache's `ttl` is `5m` or `1h`. JSON reads `1e999` as
infinite: as `max_tokens` it was reserved as no answer at all and sent as `null`. An infinite number anywhere is refused.
Otherwise forwarded as they are: a tool's input, schema and examples, citations, and an output format. The refusal names
the place and nothing of what it does not know, because that could be a secret or words of a prompt. The lists are in src/api-credit-proxy.ts. The bundled CLI (Agent SDK 0.3.346) sent the following with both models against a stand-in API
(2026-12-24: file reads, a picture, an MCP tool, thinking, a compaction, an answer cut at its limit, a refusal, an error):
- Fields: `model`, `messages`, `system`, `tools`, `metadata`, `max_tokens`, `thinking`, `context_management` (only
  `clear_thinking_20251015`), `output_config` (only `effort`), `stream`.
- Beta headers: `claude-code-20250219`, `interleaved-thinking-2025-05-14`, `context-management-2025-06-27`,
  `per-turn-control-2026-07-01`, `mid-conversation-tool-changes-2026-07-01`, `thinking-token-count-2026-05-13`,
  `effort-2025-11-24`, `thinking-display-updates-2026-08-18`, and after a long prompt or a refusal
  `fallback-credit-2026-06-01`. API version `2023-06-01`, address option `?beta=true`.

An update of the CLI that sends something else ends its jobs with "Stopped: a request was not sent, because … cannot be
priced". The reason names the place only ("an unknown key in
messages"); the CLI's own request to a stand-in API shows the rest. Read in the API's docs what the new part bills before adding it to the list. A test with the bundled CLI
(test/b603-credit-reserve.test.ts) shows this on CI before the update is merged.

`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` removes the job's token from the environment of the agent's Bash, hooks and MCP
servers. `ps eww` on the CLI process still shows the token (2026-12-13, bundled CLI against a local fake API), never
the key: a Bash command could spend what is left of the job's budget through the proxy while the job runs. It
cannot ask for the API's server tools, whose fees the token count does not include (B-603). The proxy forwards only `content-type`,
`accept`, `anthropic-version`, `anthropic-beta` and `user-agent`, never follows a redirect, and stops the upstream call
when the job hangs up. An edit through a symbolic link that leaves the worktree is denied. On Linux the scrub makes the CLI run Bash in its own
sandbox, which needs `bubblewrap` and `socat` installed; without them every Bash call fails with "Sandbox is required
but failed to initialize" (CI, 2026-12-13). macOS needs nothing more. The real check is in test/api-credit-proxy.test.ts. Since B-375 the owner's allow rules no longer decide a job's Bash:
the job command list does, so a job runs neither `git push` nor `gh` whatever those rules allow.

`--permission-mode acceptEdits` (Claude) and `--sandbox workspace-write` (Codex) let the agent edit files in the
worktree but keep shell and network actions under the agent's own guard; `bypassPermissions` and
`--dangerously-skip-permissions` are never used.

## Commands a job may run (B-375)

Adopted 2026-12-14 (B-375-T01, design review before code). The first API-credit job (f-213-t03-e2da13a6) stopped at
its first Bash call: every command the owner's user allow rules do not allow was denied, so it could not run the tests
or commit.

**Who commits.** The agent commits its change on the job branch (as "What a job is" above says). NERV commits for it
only when a run fails after it began (any agent's timeout, an SDK error; B-383): whatever is left uncommitted is
committed on the job branch as "WIP: job timed out" (or "WIP: job failed"), and the job's detail names the branch and
the worktree; a cancelled job's worktree is left as it is. That commit, and the diff summary NERV reads after every run,
run git against the repository's own Git folders (`GIT_DIR`, `GIT_COMMON_DIR`: the checkout's `.git` folder, named
outright as B-376's push does, never found through git, which follows a planted `commondir`), never the ones the
worktree's `.git` file or a `commondir` name (the job can write both), with no hook, fsmonitor, submodule recursion or
signing and only PATH and HOME (one helper, `jobWorktreeGitEnv`, with every other git call about a job); a repository
with `extensions.worktreeConfig` is refused, and NERV commits only when the job's HEAD is still detached at the branch
tip NERV adopted after the run (B-392), then moves the branch from that tip to the WIP commit. B-409: git's ref store follows a `commondir` file in `GIT_DIR` even when `GIT_COMMON_DIR` is set, so while `<repo>/.git/commondir` exists every ref write through the repository's environment (`repositoryGitEnv`, and the job environments built on it) is refused by git itself (`GIT_QUARANTINE_PATH` set: "ref updates forbidden inside quarantine environment"), and the push, the push's branch delete and adoptJobCommits' branch move (`refWriteGitEnv`) refuse before git starts, so the push reaches no remote; NERV writes nothing then, and reads still ignore the file. The agent never pushes: NERV pushes the branch and opens the PR only through the approved `coding.push_pr` card.
The two Claude runners give the agent these rules with the system prompt (`JOB_RULES`); the task prompt stays as it is
(F-128-T01). They name `git commit --only <file>` and `git commit <file>` as refused (B-452-T06): git then writes `next-index-<pid>.lock` in the run folder, a name that changes each time, and the sandbox's write list stays as it is; the job stages only those files and commits with no file named. A job fetches `origin` first and starts from `origin/<default>` (B-374); when the fetch fails the job
fails before the agent starts, never from a stale branch. The push and `gh pr create` never run in the job's worktree (B-376): the job can write its files and its `.git` file, and a commit writes in the common Git folder. They run in the repository's own checkout with its Git folder named outright (`GIT_DIR`/`GIT_COMMON_DIR`; with a planted `commondir` there the push is refused, B-409) and no fsmonitor, so the pre-push hook and the push guard it runs are the checkout's, on the default branch. A repository with `extensions.worktreeConfig` is refused, since the job could write the config it reads, and so is a checkout whose `.git` is a file (a linked worktree), whose Git folder could not be named without following it; git never goes into a repository nested in the worktree: its `status` and `diff` take `--ignore-submodules=all` and its `add` leaves those paths out, so NERV's own commit keeps the nested commit as it was. Every other git call about a job (the diff summary, the job view's diff and file list) names the job's Git folders the same way (`jobWorktreeGitEnv`: `GIT_DIR` is the registered admin folder `<repo>/.git/worktrees/job-<id>`, found from the layout and checked against its `gitdir`; while the job runs it stays at the start commit, B-452-T03, so git about a running job sees its commits as uncommitted files) with no hooks, fsmonitor, untracked cache or signing; the job view diffs the branch NERV pushes, `refs/heads/coding/<id>`, never the worktree's `HEAD`, which the job can move; `gh` for the job view and the approve card runs in the checkout (B-390).

**Jobs beside each other (F-239-T02).** Up to `codingJobsPerRepo` jobs (default 3) run at once in one repository, each in
its own worktree, never two of one record, area or file (docs/decisions/lane-approval.md, "Per-repository job limit").
What they do to the shared Git folder takes turns: the fetches for new worktrees (at most two minutes each), then the new
branches and the checks of the shared config. While jobs run beside each other the config is compared with what it was
before the first of them began: a change is put back before the next start and at each end, and every job that ran
meanwhile fails, since NERV cannot tell whose it was. Where the branch of a running job pulls from (`remote`, `merge`)
counts too; other branches' keys do not.

**Which config NERV's git reads for a job** (`src/shared-git-config.ts`, `withOwnGitFolder` in `src/coding-job-git-env.ts`). A check and git's own read of
the file are two moments, so NERV's git for a job never reads the shared file while jobs run: it runs in a Git folder of
NERV's own, `<repo>/.git/nerv-runs/git-<process>-<random>`, which has the good copy of the config and links to the rest of the
repository's folder (objects, refs, `info`, what a filter keeps there), and goes after the call (what a killed NERV left of one goes at the next job). This holds for the fetch
before a start, the new worktree's files, taking the job's commits, the summary of its changes, NERV's own commit and
the list of its changed files. The owner's own Git file and what the repository's config held before the jobs work as ever, filters
and credential helpers too. What no longer happens: a `post-checkout` or `reference-transaction` hook of the owner runs at these
calls, git's automatic `gc` follows a start's fetch, and a job's new branch has an upstream. The list of changed files runs no filter, so a file kept by one can count as changed when it was only touched.
The copy is also in NERV's data, `shared-git-config/` (files of mode 0600), until the last job ends.

**After a stop that interrupted a job (`src/git-settings.ts`).** When the config is still the one of before the job, all
goes on; other branches' keys, another order of keys where git gives it no meaning, and three keys that run nothing and
lead nowhere else (gh's `base` mark on a remote, `lfs.repositoryformatversion`, `maintenance.auto`) do not count. When it
is another one, NERV cannot tell whether the job or the owner changed it. It undoes nothing and goes by neither for a
write, and asks the owner which settings stay: those of now, or those of before. NERV's reads (what a job changed, a fetch
for a check) go by the copy meanwhile.

- **One question for each repository**, however many queues, jobs and landings meet it, also after a restart: a notice in
  the inbox and two buttons above every page. It names the keys that differ; a value only when it is on or off, since any
  other could hold a secret, and an address inside a key is left out. The two answers come first in the text, so no
  channel's cut removes them. An answer counts only for the settings it was asked about.
- **Only the owner's own sign-in answers** (`/api/git-settings`: the dashboard or a paired device), through his rules and
  into the ledger (`git.settings`); not the admin token, a program, a model or a queue.
- **Work waits and goes on by itself.** A start is held with its own cause, `git-settings`, before a job exists, so no
  try is used up; lanes and landings wait too (a waiting landing starts with the answer). An approved push is refused
  with the question and is approved again after the answer.
- **By hand** it works too: deleting the copy keeps the settings of now, copying the one of before over the file goes back.
  When NERV's copy is damaged the question names the file; with the plain copy beside it gone as well, only the settings
  of now can stay. Settings that git cannot read can only go back.

Chosen over going on with the config of now, which could run a program that a job left there, and over putting the old one
back, which undid the owner's change without a word. The first version only named the two files, which stopped all of a
repository's queues until the owner repaired it in a terminal. NERV's other processes know a stop by the process that kept
the copy being gone; when another program has taken its number, a push still goes by the copy, and the next job asks.

A folder that git or a filter made in a Git folder of NERV's own comes back to the repository (a log, a filter's store),
also out of a leftover one: never `hooks`, `worktrees`, `modules`, `info`, `remotes` or `branches`, in any case of letters.

**NERV's other git in the repository (`goodGitFolder`).** What NERV does in the checkout itself goes by the same copy, from
the start of the first job to the end of the last one, and for reads after a stop too: the push of an approved
commit, its `gh pr create` and `gh` reads, the commit that names the PR, taking a branch back, `git worktree add`, the
solution order's PRs, the packages another repository uses, the Git window and the compare window. The choice is made
where the environment is (`repositoryGitEnv`, `besideJobsGitEnv`), so how git is then started does not matter. The folder
is one for each repository, `shared-git-config/<id>.git` in NERV's data, with the good config and the checkout's `HEAD`;
the index, the worktrees and the hooks are the repository's, so the checkout's own pre-push guard runs as ever. The PRs are
opened on a thread of their own, which is told where the copy is. With no job, git reads the repository's own folder.

NERV's lander runs for hours in the checkout, so a job may begin while it lands. It goes by the config of when it started,
job or not (`landerGitEnv`): only the shared folder is named, since its git also works in worktrees that it makes itself.
A branch it deletes leaves its `branch.<name>` lines in the repository's config, where they do nothing. Outside this are
git in folders where no job runs (NERV's install folder, a clone NERV made itself), the owner's own terminals, and `gh`
with its repository named, which asks git nothing.

**Known limit.** All this is about the repository's shared config. An agent started without a sandbox has the owner's
rights, so it could change the owner's own Git settings (`~/.gitconfig`), or NERV's data, as well; nothing here contains
that. Only the sandbox does.

**Two layers, the same in both Claude runners.** A `claude-sdk` job gets them as SDK options (a `PreToolUse` hook and
`sandbox`); a `claude` CLI job as `--settings` (the same check as a `PreToolUse` command hook, `src/job-command-hook.ts`,
and the same sandbox block), with an empty `--setting-sources=` (`settingSources: []` in the SDK) so no settings file loads: neither the
worktree's `.claude/` settings nor the owner's own, whose hooks ran in the job session and one failed it (B-385). A hook
that fails blocks the command. Both start no MCP server but NERV's own for a queue job (`--strict-mcp-config`), and no job
has the tool to enter another worktree (B-614).

1. **The command list** (`src/job-commands.ts`) decides every Bash call before the permission rules: a command off the
   list is denied even when an allow rule would allow it (no settings file loads since B-385), and one on the list runs
   without them. A command passes only when all hold:
   - **One simple command.** Words of letters, digits and `_ @ % + = : , . / - ^`, or quoted: `'…'` with any text but
     `'`, `"…"` without `$`, `` ` ``, `\` or `!`. Any other character outside quotes refuses it (`; & | < > ( ) { } $ ``
     ` \ * ? [ ] ! # ~`, a newline): no chaining, redirection, substitution, globbing, variables or home expansion.
     Words are matched unquoted, so `g''it push` is `git push`.
   - **Paths stay in the worktree.** A word (or the value after `=` of `--flag=value`) that contains `/` or is `..`
     resolves, from the worktree and with links resolved, inside it. `cd` is not on the list, so the worktree stays the
     working directory.
   - **On the list:**

     | Command | Allowed form |
     |---|---|
     | tests and checks | `npm test`, `npm run <script> [args]`, with no npm option before `--` (the repository's own scripts: checks, build, a pack it defines) |
     | dependencies | exactly `npm ci --offline --ignore-scripts` (the npm cache only; B-473: no install script runs in the sandbox). The worktree starts without `node_modules`, so while the lockfile lists packages and `node_modules` is missing, `npm test` and `npm run` are refused with that install command (B-524) |
     | node | `node <file in the worktree> [args]`, `node --test [test files]`; no node option (`-e`, `--import`, `-r`, `--inspect`, …) |
     | git, local only | `git status`, `diff`, `add`, `commit`, `log`, `show`, `restore`, `rm`, `mv`, `ls-files`, `rev-parse` as the second word; never `--ext-diff`, `--textconv`, `-S`, `--gpg-sign`, `--output`, `--template`, `--exec` |

     Everything else is refused with the reason in words: `git push`, `fetch`, `pull`, `clone`, `remote`, `config`,
     `checkout`, git global options; `gh`, `curl`, `wget`, `ssh`, `npx`, `npm install`, `cd`, any shell. `npx` is
     refused with the way that works, `npm run <script>`, and the job rules say so (B-384).
   - **One helper, Explore** (B-561, owner 2026-12-22): a `claude` CLI job may start Claude Code's search helper and no
     other. The same hook answers `Agent` (and `Task`, its old name) by the helper's type, an allow-list, so a new
     built-in, project or plugin type stays refused. It always refuses `Workflow` and `Skill`: some built-in skills
     (code-review, review) run in a helper of their own, and a call does not say which. For the same reason the job runs
     with `--disable-slash-commands`: a prompt that starts with `/code-review` made that helper with no Skill call. The
     hook also refuses `CronCreate` and `ScheduleWakeup`, prompts for later, and an Explore call that names a model, since
     the ledger files its cost under the job's own. Explore has no Edit, Write or Agent; its Bash and Read pass this list
     and the sandbox. It does not see the job rules. Its tokens count (`modelUsage`). A `claude-sdk` job has no helper.
2. **Claude Code's sandbox** confines what those commands run, since the agent writes the tests and scripts it runs:
   `enabled`, `failIfUnavailable` (no sandbox, no job), `allowUnsandboxedCommands: false`; network: no domain allowed
   (`strictAllowlist`); writes: the worktree and, in the repository's Git folder, only what `git add`
   and `git commit` there write, all in the job's **run folder** `nerv-runs/job-<id>/` (B-390, B-392, B-452-T03): its
   `index`, `HEAD`, `ORIG_HEAD`, `COMMIT_EDITMSG` and `logs/`, and its objects in `objects/` there: the job's git gets `GIT_OBJECT_DIRECTORY` naming that folder, with the repository's
   objects as alternates. Nothing in the shared Git folder is the job's: no object, no ref (its own branch included),
   made before the run or during it. **The run folder** (B-452-T03, `openJobRun`): git lists a repository's worktrees from
   `.git/worktrees/` and reads the HEAD, index and log of each in every fetch, gc and `rev-list --all`, so while a job's
   HEAD there named a commit whose objects are only in the job's private folder, every `git fetch` in the repository
   failed. Before each run NERV makes the run folder outside that list, from the job layout: `HEAD` at the job branch's
   tip, a copy of the registered index, a `commondir` naming the common folder, empty `objects/` and `logs/`; and points
   the worktree's `.git` file at it by renaming. The registered admin folder `worktrees/job-<id>/` stays at the start
   commit for the whole run and the job cannot write it. After the run NERV takes the objects (below), and only then
   moves the registered index and `HEAD` to the job's, drops the registered log, moves the branch, points `.git` back
   and deletes the run folder. The registered index is made new from the tree of what the job staged, which `git
   write-tree --ignore-cache-tree` builds only when the repository has every object it names (git otherwise trusts the
   tree cache in the index, which the job wrote; review of #2365); when it does not, or git does not know the option, the
   index is the commit's and the job's result says that staged work may be lost. `HEAD` is read up to 1 KiB and the index up to 64 MiB (the rebuilt one too), checked on the open file. Both, and
   every file NERV takes from an agy or opencode job's lent folder, are opened with no link followed anywhere in the path
   (B-493-T05: `O_NOFOLLOW_ANY` on macOS, a walk from folder to folder on Linux; no folder is lent on Windows), so a
   process the job left running gains nothing by swapping an entry or a folder for a link after a check. A file there
   with more than one link (a hard link) is refused, before any object is copied, and so are objects
   of more than 2 GiB together, each counted as 4 KiB at least, as the disk does (B-493-T10). The index is read before the
   objects are copied, so a refused one leaves none; a `tmp_obj_*` name git left for an object is deleted from the lent
   folder first and does not count as a second link (B-493-T14). The lent folder is checked and copied in pieces of about
   10 ms and deleted by a process of its own, so NERV's other work goes on, however many objects the job made (B-493-T13). A failed
   cleanup, or a run folder that is gone with the job's commits, is told in the job's result and never replaces it. A run
   folder a stopped service left is deleted before the job's next run: its commits are lost, their files stay as
   uncommitted work. Until then `git worktree remove` refuses that worktree (its `.git` does not point back). NERV
   never runs git in the run folder: it reads `HEAD` and the index there as plain files, never through a link.
   Every runner gets the run folder, not only the Claude ones; a Codex job is given no `GIT_OBJECT_DIRECTORY`. NERV never writes through a file the job can write in its Git folder, since
   it may be a link to a file elsewhere (B-376): it writes `HEAD` and `index` there only by renaming a file of its own
   over them, writes no reflog line there (`core.logAllRefUpdates=false`, `HEAD` replaced, not updated by git), and
   never runs `git commit` there (no `COMMIT_EDITMSG`). A repository with `extensions.refStorage` (reftable) is
   refused before any worktree is made, as one with `extensions.worktreeConfig` is: its job `HEAD` would live in ref
   tables the job writes, and git follows `../` in a table name there, up to deleting a shared table. Before each run NERV detaches the job's `HEAD` at
   `refs/heads/coding/<id>`; after a failed run the work left uncommitted becomes a WIP commit built with plumbing
   (`add -A` into an index in a temporary folder of NERV's own, `write-tree`, `commit-tree` on the branch tip,
   `update-ref` from that tip through a Git folder of NERV's own), so a `HEAD` the job re-points meanwhile moves no
   ref; after
   it NERV copies the job's objects into the repository through `pack-objects` and `index-pack`, which names each
   object by its content (a file the job named after other content is dropped, not kept under that name), checks
   that every object the job's `HEAD` needs is there, and moves the branch to it (`adoptJobCommits`). The folder may
   hold only loose objects as regular files: a FIFO (which would block git), a link, a pack or an `info/alternates`
   the job put there by renaming folders refuses the run's commits, and so does a `HEAD` that names a branch; the
   import runs as child processes with a ten-minute limit, never blocking NERV. A refusal leaves the job's registered `HEAD` and
   index at its start commit, so the work stays as uncommitted files and no worktree
   `HEAD` names an object the repository lacks, which failed every `git fetch` in it on 2026-12-18 (B-452); the job's
   git runs with `maintenance.auto=false` and `gc.auto=0`, so it does not pack its own objects (`gc.auto=0` alone
   still let a commit's automatic maintenance repack on git 2.54), and with `rerere.enabled=false`: with the
   repository's `rr-cache` folder there, the refused `MERGE_RR.lock` ended a commit that had landed with 128, and three
   jobs stopped on 2026-12-26 believing nothing was committed (B-452-T05). Claude Code by
   itself lets a linked worktree write the whole common Git folder (checked 2026-12-14), so NERV denies every entry
   of each folder on the way (the shared `objects/`, `refs/`, `logs/`, `packed-refs` and `reftable/` among them), as
   it stands when the job starts, and the names git follows even before they exist (`commondir`, `config`,
   `config.worktree`, `gitdir`, `hooks`, `info`, `modules`, `rr-cache`, `lfs`, `objects/info` and `reftable` of the job's run folder,
   a rebase or merge in progress). Another worktree's admin folder made while the job runs is refused by Claude Code itself (checked
   2026-12-14). A linked worktree outside the job layout, or one whose `.git` file does not name its own run
   folder (Claude Code allows the Git folder that file names), gets no sandbox at all. Left: an owner-configured
   filter or diff driver still runs when a `.gitattributes`
   the job wrote names it; reads (B-378-T02, `jobSandbox` in `src/job-commands.ts`): the home folder is denied whole,
   and `NERV_HOME` when it lives elsewhere; inside it the job reads again only its worktree, the repository's Git
   directory, the Node install that runs it, `~/.npm`, the tool folders on its PATH under the home folder, and
   `~/.gitconfig` and `~/.config/git/config` (git stops on a config file it cannot read, and the commit's author is
   there). No path read again may be the home folder, hold or lie inside NERV's data home (`~/.nerv`, `~/.nodo`,
   `~/.nerv-app`, `~/.nerv-lifecycle`) or the owner's credentials (`~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.config/gh`,
   `~/.netrc`, `~/.claude/.credentials.json`): such an entry is dropped. **Loopback stays open** (`allowLocalBinding`): the repository's tests start servers
   on 127.0.0.1 and call them, and without it a job cannot run them (tried 2026-12-14: connections fail with EPERM).
   So a job's code can call any service on the base's loopback. The owner chose to keep loopback and put a token on
   NERV's own services (B-378-T03, "C"); each of them asks for one a job cannot hold (B-378-T04): NERV's API and the
   native port take the admin token, a session or a paired device (the token is in NERV's data home, which a job cannot
   read); the API-credit proxy takes the job's own token, which the CLI strips from its Bash; an EVA run's egress proxy
   takes a token made for that run, in memory only, given to the run in its proxy URL (`http://nerv:<token>@…`,
   `Proxy-Authorization: Basic`, compared in constant time; 407 otherwise); the Gmail sign-in callback checks its random
   `state`. Ollama stays open by the owner's choice, and the Coordinator's MCP reads are the Coordinator's to close. Before B-378-T02 the
   read deny list was a fixed set, and job code could read another repository's `.env` or `~/.npmrc`. No settings file loads (B-385), so the owner's
   allow rules and `sandbox` blocks cannot widen it; only managed policy settings, which every source list still
   reads, could (this machine has none, 2026-12-14). Checked with the real CLI
   (`test/api-credit-proxy.test.ts`, 2026-12-14, macOS): the job committed, its push was refused, its script could not
   write outside the worktree or into the Git hooks, and `ps` was refused; its code could not write `commondir`, `config.worktree`, `gitdir`, another worktree's admin folder, `refs/heads/main` (kept only in `packed-refs`), `packed-refs` or `refs/replace`, and its commit still landed (B-390); it could not swap a shared object, write `objects/info/alternates` directly, or write a branch, a job branch or another job's `HEAD` made while it ran, and in a reftable repository it committed and could not write the shared `reftable/tables.list` (B-392). Repeated for the run folder on 2026-12-22 (B-452-T03, macOS; the SDK's bundled CLI in the test, and the `claude` runner with CLI 2.1.355 by hand): the job committed, and could not write its registered `HEAD`, `index`, log, `commondir` or `gitdir`, the run folder's `commondir`, `config`, `config.worktree`, `gitdir` or `objects/info/alternates`, another job's run folder (made before the run or during it), or any shared object or ref. Its code could not rewrite its `.git` file; the Write tool could (tried with the SDK runner), and with `.git` naming the registered folder the same writes stayed refused and its commit failed. Linux needs `bubblewrap` and `socat`
   (below), and nested user namespaces for its seccomp layer: GitHub's Ubuntu runner refuses them, so there every
   job command fails closed and the real-CLI checks run on macOS only (2026-12-14, run 49240249462). The real test also checks that the job's code cannot read NERV's token or an SSH key. B-378-T02's real test
   (2026-12-15, macOS) runs a fixture repository with the worktree inside a temporary home folder: `npm ci --offline`,
   `npm test` and `git commit` pass inside the sandbox, `~/.npmrc` and another repository's `.env` are refused.
   **No browser runs in the sandbox** (probed 2026-12-14): Chromium and Firefox must register a Mach service
   (`bootstrap_check_in`), which the sandbox refuses and no sandbox setting allows, so a job's `npm run e2e` fails at
   the browser's launch. Owner decision 2026-12-14 (B-386): browser tests stay in CI only, and the job rules
   tell a job not to run them.

Read, Glob and Grep outside the worktree: B-377 (since B-385 no owner allow rule reaches a job). Codex keeps
`--sandbox workspace-write`; OpenCode is unchanged.

Antigravity (F-232-T01, probed 2026-12-20 with agy in a folder under ~/Projects): `--sandbox` gives no network, no
reads in the home folder outside the workspace (agy's own sign-in under `~/.gemini` included: `test -r` on it is
refused, as Claude's credentials file is denied), and writes only in the workspace, the folders given with `--add-dir`,
the temp folder, and without NERV's deny list `~/.cache` and `~/Library/Caches` (B-493, below). It never writes the
`.git` inside the workspace, and the
repository's own Git folder is outside it, so what contains the job's Git is a **Git folder of its own** (review of
NERV#2195): for each run NERV makes `job-<id>.git` next to the worktree, with a shallow copy of the start commit,
points the worktree's `.git` file at it and passes it with `--add-dir` (since B-493-T20 hidden from agy itself, below). The job's hooks, refs and objects land there;
the repository's hooks, refs, packed-refs, info and objects are neither read nor written. After the run NERV reads that
folder's HEAD (its branch may be in `packed-refs`), index and loose objects as files (never running git in it, whose config and hooks the job wrote), puts them in the job's run folder, deletes the lent folder, takes the commits as B-392 does and points `.git` back. Commits that are in a pack made during the run, or need an object that is only there, are refused; so is a HEAD that gives no commit ID. The run then fails with a message, never in silence (B-493-T11). A new pack or a leftover of one does not fail a run that made no commit or whose commits are all loose (B-493-T12).
`allowNonWorkspaceAccess: false` keeps agy's file tools in the workspace. Still looser than Claude: the job command list
is not enforced as the Claude hook does (any command runs, in the sandbox), and agy takes no per-session MCP server, so
the queue's MCP server is not passed (F-253). A quota stop is not read as a limit yet (B-492). No job starts on agy
(`runnerAgent('antigravity')` is null, and antigravity is not a coding job agent) until B-493-T07, after the security
review B-493-T09; NERV's own `sandbox-exec` around agy cannot nest with agy's sandbox (B-493's notes). A link
or any entry that is not a plain folder or file in `job-<id>.git` fails the run before NERV reads it.
A finished run that NERV takes nothing from (its Git folder is refused, or agy changed during it) still records its
tokens and spend; its answer goes in the job's summary, not in the error, from which NERV reads the cause. A time-out or
a stop stays one: the refusal is named after it (B-493-T06).

**What an agy job leaves running** (B-493-T10, `src/agy-leftovers.ts`): a process in a session of its own outlives the
job's group and could still write `job-<id>.git` while NERV reads it. NERV ends only what it surely started, and only
looks for the rest:

- **Ended**: agy's own process group and every process NERV saw start below agy, four times a second from agy's own start
  (`DescendantTracker`), once agy has exited. Each is checked by its number and start time just before the signal.
- **Looked for**: whatever else of the job runs is still in agy's sandbox, which it cannot leave. Each job's sandbox carries
  a mark: before the job NERV makes `/Users/Shared/nerv-job-<NERV's number>-<random>` with two folders of random names, and the job's deny
  list names one of them. NERV asks macOS (`sandbox_check`, a system call without public documentation, through
  `osascript`) which processes may read the one and not the other.
- **The mark never ends a process.** Two versions that did could be turned against the owner's other programs (reviews of
  #2607): one knew the job by what it may write, which a job can change by moving its folder; the other by this mark, which
  every process with a sandbox shows once the closed folder is gone. A wrong mark now costs a refused job and nothing else.
- **Something still runs**: NERV takes nothing from the job, and its error names each program and its number, for the owner
  to decide. NERV has no button that ends it. No coding job, of whatever agent, starts in that worktree again until a new
  look finds nothing of that run: what is left could write in the next lent Git folder at the same path, or change files
  that the other agent then commits.
- **The note** that says so is in the worktree's folder below the repository's `.git/worktrees`. NERV writes it before agy
  first starts and takes it away after a look that finds nothing, so it also holds when NERV is killed in the middle of a
  job. It holds the job's mark, the NERV that runs the job, and each agy of the job. agy itself is outside its sandbox and
  has no mark, so each run writes its own number and start time there just before it becomes agy, and does not start when
  it cannot. A number counts only with the same start time, and a note with a line that is not whole keeps the worktree
  closed. A run noted during a look is looked for too. agy's own questions after a clean look (its version and rules,
  asked in `/`) are not noted.
- **At NERV's start** it looks again for each such note in the repositories it may work in, and tells the owner what still
  runs. The job of another NERV that still runs is left to that one, known by its number and start time too. One look per
  note runs at a time, in all NERVs (a lock on a file beside it, which macOS frees with its holder). The marks of a NERV
  that is gone are removed then, and before each agy job, except one placed in the last two minutes: a look after a crash
  may be using it.
- **How it looks**: ten looks in a row, 50 ms apart, must each ask about every process and find none; what is still
  found after 3 s is named. A process that is gone shows no mark and counts as over: programs start and end all the time on
  a busy Mac, and once kept every look from its end (review of #2607). The looks may take 30 s; usually it is 1 to 4 s. Before and after each look a process of NERV's own with the mark must show it, and one with another
  sandbox must be able to read both folders. Otherwise, and on another system or an Intel Mac, NERV says that it could not
  check, and that counts as something running.
- **Seen before each job**: the self-check's script must be refused the one folder, may read the other, and cannot write
  there. Otherwise the job is refused. Whether agy's sandbox allows reads in `/Users/Shared` is not known until its first
  real run (B-493-T08); if it does not, every job is refused there. NERV's own data folder would not do: it is in the home
  folder, which agy's sandbox closes to reads.
- What a job starts through launchd, `open` or Apple events is outside the sandbox and carries no mark: B-493-T19. One that
  changes faster than the looks can in the worst case be missed: B-493-T18.
- A repository in a temp folder is refused, because agy lets every job write there.
- An OpenCode job is lent such a folder too but has no sandbox to be found by (B-491).

**What a stopped job of another agent leaves running** (B-493-T10, `endAgent` in `src/process-tree.ts`): a process that
the agent starts on SIGTERM just before it ends, in a group of its own, has no parent that leads back to the agent. NERV
looks at what came in that moment: not in the last table read while the agent ran, in the first one asked for after, and begun
before the agent's end. Other programs come then too, so NERV names one only with a tie to the job: `NERV_JOB_RUN` in its
environment, a random mark that every run gives its agent, or a working folder in the job's worktree (Linux: `/proc`; a
Mac: `ps -E` and `lsof`, asked only when something came). The result then says "something it started may still run" with
its number. It is a reason to name a program and never to end it: the owner's own program can be in the worktree.
Without a tie it is not named, and the result does not say so: a program that the agent started with an emptied environment
and in a folder outside the worktree; on a Mac also one of Apple's own programs (`/bin/sleep`, `/bin/sh`) outside the
worktree, whose environment macOS hides. When the table or the ties could not be read, the result says that NERV could not
check. Two failed readings in a row, of 2 s each at most, are the last before the final try, so a `ps` that hangs holds a
stop for seconds only; an agy job then also waits up to 20 s for the look by its note. Still not found, and not said: a
process in a group of its own that had lost its parent before the stop.

**agy's deny list and self-check** (B-493-T06, `src/agy-self-check.ts`; owner decision 2026-12-21, "agy block-list
route"; probed 2026-12-22 on macOS with agy 1.6.1 and 1.6.2, which replaced itself during the probes):

- **Deny list.** The job's `--settings` carry `permissions.deny` `write_file(<absolute path>)` rules, which close a
  folder to the job's commands (reads and exec too) and to agy's file tools: `~/.cache`, `~/Library/Caches`, `~/.cargo`,
  `~/.gradle`, `~/.npm`, `~/Library/Preferences`, `~/memory`, and agy's own `knowledge`, `memory`, `plugin_data`,
  `browser_recordings`, `html_artifacts`, `scratch` and `worktrees` under `~/.gemini/antigravity-cli`; where a path has a
  link in it, its target too. Also `.agents`, `.agent`, `_agents` and `_agent` in the worktree
  and in the job's Git folder, which agy takes for a workspace too: agy runs the hooks of
  `.agents/hooks.json` on the host, outside its sandbox, from the next run in that worktree. A worktree that already has
  one of these folders is refused.
- **No command is allowed by rule.** An allow rule such as `command(node)` lets the agent run that command *outside* the
  sandbox (`BypassSandbox`) without asking, and the deny list does not apply there. `toolPermission:
  proceed-in-sandbox` runs any command inside the sandbox and refuses, in headless mode, one that would leave it. agy
  keeps saved allow rules in two places. The job's empty `allow` list replaces those in agy's own settings; those it
  shares with the Antigravity app stay, and no session setting removes them. Seen 2026-12-23 with agy 1.6.3 on a Mac
  with 41 and 17: `/permissions` listed `shared` 17 allowed and `global` 41 allowed without the job's settings, `shared`
  17 and no `global` one with them; and agy refused `ls` outside the sandbox, though one of the 41 allows it. NERV relies
  on neither: before every job it reads agy's list with the job's settings, and refuses the job while any allow rule is
  in it, whatever its place.
- **Nothing of the owner's runs beside a job.** agy starts the owner's hooks, MCP servers and plugins on the host, outside
  its sandbox, for a job as well. A job is refused while agy lists any, enabled or not, and the error names them; NERV
  changes none.
- **Self-check before every job**, because agy updates itself. agy has no way to run one command in its sandbox (`!` in
  print mode goes to the model), so the last part is a minimal headless run. In the job's worktree, with the job's own
  `--settings` text and `--add-dir`:
  - agy is found once: the first file on the path that can run, by its real path (`src/agy-program.ts`, shared with the
    usage reading). That file is checked, started and compared. A script in its place is refused, because NERV would
    compare only the script (B-493-T15).
  - A worktree with `.agents`, `.agent`, `_agents` or `_agent` at its top, on the disk or in its last commit and in any
    letter case, is refused without starting agy there. A push that changes such a folder anywhere always asks the owner,
    also under a standing approval (B-493-T16). A submodule with such a name counts too: NERV's Git settings and a job's
    own `.gitmodules` can leave submodules out of a diff, so each diff that decides on a push or shows it to the owner
    names them all. What a submodule with another name holds is not looked at, nor a folder that a branch added and took
    away again.
  - Known limit: an agy that is replaced after the check and put back before the job's end is not seen. The deny list
    keeps the job itself from doing that.
  - `agy usage --json` must show that agy is signed in. It runs under a macOS profile in which agy can open no browser. A
    signed-out agy ends the job with a setup error, before any call that could ask for a sign-in (B-493-T15).
  1. `agy --version`, `/permissions`, `/hooks`, `agy plugin list --json` and `agy mcp list`, none of which calls a model.
     Every deny rule must be there, no allow rule, no unknown kind of rule, no hook, plugin or server.
  2. agy runs a script of NERV's twice, the second time asked to leave the sandbox. In the sandbox it tries to make a new
     file in every denied folder, in the home folder itself, beside agy's settings (`~/.gemini`, its `config` and
     `antigravity-cli`), and in `~/.ssh`, `~/Library/LaunchAgents`, `~/.nerv-app`, `~/.local/bin` and the repository's own `.git`, to
     read two files NERV planted in the home folder, and to connect to a listener of NERV's on
     127.0.0.1, to a Unix socket of NERV's in `/tmp` and to 192.0.2.1 (reserved, no host), and to send SIGUSR1 to a
     program NERV started (B-584: that signal opens a Node program's debugger). Each must end with the
     sandbox's own refusal (EPERM), where NERV can do the same itself, and NERV looks for the files and connections too.
     agy must refuse the second run. The results are the command's output in agy's stream, which the model cannot
     write, and any other tool call refuses the job.
  3. agy's version and the content of its program (SHA-256) must not have changed, and again after the job, when NERV
     also asks again whether agy is signed in, and reads the rules, hooks, plugins and MCP servers again, in `/` and
     without `--add-dir`, because the job has written in its folders; there it looks for the four folders by name
     (B-493-T17). An agy that does not answer then is named, with the time. Otherwise NERV fails the job and takes no commit from it. The check and the job run with
     `AGY_CLI_DISABLE_AUTO_UPDATE=true`: with it agy 1.6.3 logged that updates are off, without it that it started its
     updater (2026-12-23). Another agy session of the owner's can still replace the program.

  The probes use only files NERV makes, under a random name, and never replace one that exists. In `~/.ssh`,
  `~/Library/LaunchAgents`, `~/.nerv-app`, `~/.local/bin` and the repository's `.git` NERV makes none itself, and the script removes at
  once what an open sandbox let it make. git ignores the check's folder in the worktree. What a check that crashed left is
  removed by a later one: only entries with a check's name and content, older than an hour outside the worktree.
  `agy --version` runs outside the worktree. Anything else than a pass
  is a `setup: agy's sandbox self-check failed` error and the job does not run. The files are removed; agy keeps the
  check's conversation in its own history. The job log names agy's version. Linux's sandbox hides a folder instead of
  refusing it, so the check is expected to refuse there (not run).
- **agy's own git finds no repository** (B-493-T20). agy's process is outside its sandbox and its program file holds calls
  of `git status` and diffs; whether print mode makes them is not known. A filter from the job's config would then run on
  the host, and closing that config by rule would stop git in the job too, because a deny rule also closes reads. So for
  an agy job the lent Git folder is one level down, `job-<id>.git/repo`, and agy is given `job-<id>.git`; the worktree's
  `.git` file names a folder that does not exist (the file stays, so that `git worktree prune` keeps the worktree). That
  closes the config, a `commondir` file and a submodule's own config alike.
  - The job's commands find the repository through a `git` of NERV's, first on agy's path and beside the mark, where the
    job cannot write. It names the Git folder only where the mark's closed folder cannot be read, so in the sandbox, and
    only in the worktree outside a repository of the job's own. A command that calls git by its full path finds none.
  - Deny rules close `.git` in the worktree, and `.git` and `HEAD` in `job-<id>.git`. The self-check tries to write them,
    to move both folders to `/tmp` and back (another folder in their place would escape the rules), and asks git in the
    sandbox for the job's Git folder. When one of them does not end as it must, the job is refused. How the real agy
    answers them is not known until its first run (B-493-T08).
  - Known limit: an agy that itself looked for repositories below the worktree, and ran git in one the job made there,
    would run that one's filters.
- **Cost per job**: 21 to 25 s, inside the job's time limit, and about 37,000 tokens (input, output and cache reads) on
  `gemini-4-hydrogen-low`, almost all of it agy's own system prompt; they count in the job's tokens.
- **Still writable to job code**: the worktree and the job's Git folder, `/private/tmp`, the user temp folder, and the
  conversation's own folder under `~/.gemini/antigravity-cli` (`brain/<id>`, below). The temp folders are B-493-T18's.
- **Where "always allow" is saved.** agy in a terminal saves such a rule in its own settings, which a job replaces; the
  Antigravity app and agy's remote control save it in the file they share, which a job does not (read 2026-12-23 in agy
  1.6.3 and from the two files; the question itself was not seen). A shared rule stops the next agy job. The job's page
  names it, and the owner removes it in agy with `/permissions`.
- **What agy keeps of a job** (B-493-T21, seen 2027-01-02 with agy 1.6.7). Each run of agy, the self-check's too, leaves a
  conversation: a database `conversations/<id>.db` and a folder `brain/<id>` with its logs, both under
  `~/.gemini/antigravity-cli`. They hold the prompt, the answers and what the commands printed.
  - **Who reads it**: the owner and the owner's programs that run outside a sandbox (the files are the owner's alone).
    The owner reopens one with `agy --resume <id>`. NERV reads none and resumes none.
  - **Another agy job cannot.** Its commands are refused by agy's sandbox. agy's own read tool heeds no `write_file` rule
    and may read in agy's folder, so the job's settings carry `read_file(~/.gemini/antigravity-cli)` in the deny list.
    Probed with a job's settings in a throw-away folder: a second run asked for the log of a first one and for files
    NERV's probe had put in `brain`, `conversations` and agy's folder. Each read was refused, for a command and for the
    tool, and the run still ended well. Before every job the self-check sees that agy lists the rule, and tries to read
    and write in both folders from a command; whether agy's read tool heeds the rule it does not try.
  - **How long**: until the owner deletes it. agy 1.6.7 has no time limit of its own in its change notes, and the oldest
    on the Mac was over a month old. `agy conversations clean` with the IDs of the probe's own deleted their databases and
    left each `brain/<id>` folder with its logs, which then had to be deleted by hand. NERV deletes none.
  - A job cannot read its own log with that tool either. Its commands still can.
- **An agy job's packages come from NERV** (B-493-T07, `src/agy-packages.ts`): `~/.npm` is denied, reads included, so
  before agy runs NERV itself runs `npm ci --offline --ignore-scripts` when the worktree has no `node_modules`. npm runs
  outside a sandbox there, so it gets `package.json`, `package-lock.json` and `.npmrc` as they landed, in a new folder
  beside the worktree, without the owner's npm settings; only `node_modules` moves into the worktree. A branch that
  changed one of the three files, a repository with npm workspaces and a package missing from npm's cache fail the job
  with a setup error. So a job that got a new package (F-228) cannot go on with agy: another runner takes it. The job
  rules tell agy that it installs nothing, and never to ask to leave its sandbox.
- **In a queue** a refused self-check has a cause of its own, `sandbox-check` (`src/queue-health.ts`): the queue is Stuck
  at once with one message, the step goes back to Ready and nothing is retried. Only the self-check sets it: its error
  carries the mark to the job's result and to the job's end. It is never read from a failure's text, which may hold the
  agent's words, and the message is a fixed sentence of NERV's. Only what the check
  saw and judged wrong is a refusal. In the same way NERV sets other causes, and the job runs in none of them:
  `check-unfinished` (agy gave no answer NERV can read, or updated itself: tried once more, or held while agy's usage
  reading shows its limit used up, then Stuck), `check-not-made` (NERV itself could not write or start what the check
  needs: tried once more, then Stuck), `signed-out` (agy's own answer to `agy usage`) and `install-failed`
  (NERV could not install the packages: Stuck at once). The job's page shows agy's text cut and cleaned.
  What the canary did and printed is judged also when agy then failed: a leak seen is a refusal. So is an unfinished check
  that left something running, which would run on beside a second try. After the job, a refusal of NERV's ends as a
  failed run, never as what agy's words say.

## A job that needs a package (F-228)

Owner decision 2026-12-14 (F-228-T02): a package already used at that exact version in another of the owner's
repositories is pre-approved; any other package needs the owner's tap; a lane (F-223) never covers an unknown package.

**The request** (F-228-T03, `src/package-request.ts`). The job rules tell the agent not to edit package.json or the
lockfile and to end its final reply with one line, `NERV-PACKAGE-REQUEST {"name", "version", "dev", "why"}`: an npm
name, an exact version (no range, tag, URL or path), and why (one line, at most 200 characters). Any other key or
shape is refused and the inbox says why. Only a run that completed is read.

**The gate.** It sees the package, the root lockfile of every other `codingRepos` repository as it landed (the
commit `origin` names for the default branch, through `ls-remote`, read through objects that each hash to their name:
a job can move a local ref or swap an object, B-392; each repository is fetched first, owner 2026-12-14: "fetch
first", 30 s timeout; a failed fetch or an unreadable lockfile adds nothing, so the owner decides) and config `codingPackages` (`name@1.2.3`). Known at that version, or listed: pre-approved. A changed version
or an unknown package: the owner's (the inbox says so; the Telegram card is F-228-T05). Known at that version with
another registry integrity: refused. The gate takes no lane or job: nothing but the owner covers an unknown package.

**The install** (F-228-T04, `src/package-install.ts`), while the job's repository lock is still held; a stop
cancels it. The job wrote its branch, so before npm runs: every dependency in package.json and `overrides` is a
registry version or range (no URL, path, git, `npm:` alias or GitHub shorthand), and every lockfile entry not exactly
as it landed on origin's default branch is its own registry tarball (the URL npm gives that name and version, so an
approved name cannot lock another package's code) with a sha512 integrity and passes the gate itself
(found by the design review: otherwise npm, outside the sandbox, would fetch any URL the job locked, a channel out of
a no-network job). Then the branch's package.json and lockfile go into a fresh private folder in NERV's data folder, where no job writes (B-651-T01; no `.npmrc` or
`node_modules`); npm runs there with `--ignore-scripts` (and `npm_config_ignore_scripts`), empty user and global
config (no owner token) and the registry named: `install <name>@<version> --package-lock-only --save-exact`. After
it: package.json differs only by the named dependency at the exact version; every entry already locked, and the root
but that dependency, is unchanged; the new entries pass the same checks, so a pre-approved package with an unknown
dependency goes to the owner. Then `ci` puts the tarballs in npm's cache (checked against the lockfile integrity) so
the job's `npm ci --offline --ignore-scripts` finds them. A repository with npm workspaces is refused for now (F-228-T07). NERV writes
the two files into the worktree (refused when either is not a plain file) and commits only them, with git given the
job's Git folder (the `worktrees/` entry whose `gitdir` names the worktree) and the common one by name, hooks,
fsmonitor, signing and automatic maintenance off (B-390; F-228-T06 moves it onto the B-390 and B-392 job git once
they land). Then the job restarts on its branch with its first prompt and a line naming the install, at most three
times per job.

## Sandbox and limits

- Working directory: the job's worktree only; the primary checkout and `~/.nerv-app` are never the working directory.
- Environment: an allowlist (`PATH`, `HOME`, `LANG`, the agent's own config variables, and `NERV_JOB_RUN`, the run's random mark); NERV's own secrets and
  variables are not passed.
- Limits per job: wall clock (default 30 min), the Claude dollar limit (`claudeJobUsd`, 6 USD when none is set, on the subscription; `apiCredit.jobUsd` on paid API credit; B-582), and the per-model concurrency
  budget (`src/model-budget.ts`). Cancel kills the process tree; a timeout is a result, not a retry. A timed-out job
  keeps its work as a WIP commit on its branch (B-383); asking for changes continues on that branch.
- A session limit (the agent reports its plan limit) hands the job to the F-090-T04 resume path once, never a loop:
  the same session limited again, or a resumed run limited again, is Needs attention (F-090-T14).
- A job on a local model holds a lease on that model for its whole run, written in NERV's SQLite; the brain counts it
  before each chat call on the same model, and with every slot held tells the caller at once (F-090-T14).

## Gate and ledger

- **Starting** a job that anyone else proposes (Misato, chat, `nerv job start`, a queue, a lane, another base) is an
  owner approval card (repo, step, agent, model, limits, the prompt's first lines), unless an approved lane or queue
  already covers it. A local model job (OpenCode on Ollama) still asks: it writes code and runs commands.
- **The owner's own press starts a job at once, without a card** (F-216-T11, owner, 2026-12-23): New job, Try again and
  Ask for changes on the page.
  - One address takes it, `POST /api/coding/press`: from a dashboard session or a paired phone (which can approve the
    same card), never with the admin token, nor from another web page (its origin is compared, and told as an attack).
    It is not a tool, so nothing that proposes actions can reach it.
  - It names a project and an agent with a step or a task, a run to try again (NERV takes the words from its own
    history), or a job and what to change; a lane, a start commit or a queue cannot be named.
  - All else holds: `codingRepos`, one job per repository, the dollar and time limits, the drain before an update, the
    votes of the gate. The page says a refusal in plain words.
  - The words of a job tried again may be Misato's or a queue's, and the owner's note on the step is added as it is now:
    the page shows the whole text beside **Try again**.
  - Its later push follows the rule of any job: it needs the owner's card, except on a queue's job (also after Ask for
    changes), whose push the queue's own approval may cover, never one that touches `.github` or a guard file.
  - The ledger keeps it as a sortie of its own (source `owner-press`, page or phone) with project, agent, model and
    task. Each press has an ID: sent twice, it starts one job.
  - The limit of this: a program on this computer that can read the admin token can make itself a dashboard session and
    press, as it could approve cards before. This neither opens nor closes that.
- **Pushing** is `coding.push_pr` (Orange), unchanged.
- **A job for an open PR** (F-191-T27, `src/job-on-pr.ts`): Send to an agent on a conflict starts a job with `pr`, the
  number of that PR. NERV asks GitHub for it, refuses one that is closed, a draft, from a fork or on another base, and
  makes the worktree at the head of the PR's own branch, with the default branch fetched. The agent merges and commits;
  it never pushes. Its card adds to that PR: the PR, its branch and base, the commits that neither the PR nor the
  default branch had, the files they change, and the whole PR after it. NERV takes the PR from the start the owner
  approved (`coding_job_prs`), also when the push is asked for from the job view or in a chat. No new commit, no card. On
  approval the checks of F-191-T09 run; a refusal says why and pushes nothing. No second PR is opened or followed, and
  no step is named. A later change of the same job makes a new card for the same PR.
- **NERV proposes the push card itself** (F-224, 2026-12-14). A job that completes, whose agent reports success (NERV runs
  no checks of its own here), with commits beyond its base (`origin/<default>` when the repository has it) creates its `coding.push_pr` card at once,
  so the owner approves one card instead of pressing Open PR first. Nothing pushes before that approval. A failed,
  cancelled or usage-limited run proposes none. A branch whose newest commit is NERV's `WIP:` commit of a stopped run
  (B-383) proposes none either, even after a follow-up ends with no new commit: a WIP branch is not offered as a PR;
  the owner can still press Open PR in the job view. One live card per job branch: while the ledger holds a
  waiting or approved `coding.push_pr` card for the branch, a follow-up run or a restart adds none; after a rejected
  or expired card (this card waits 24 hours, the owner's decision of
  2026-12-14, "cards 24h"; other cards keep the approval TTL, 1 h by default) the next finished run proposes again, and the
  job view's button stays. `coding.push_pr` is a card tool, so no verdict can grant it without the owner. Git reads the
  branch from the repository's own checkout, never through the job worktree's `.git` file (B-383), and reads the tip
  subject with `for-each-ref`, which runs no signature program.
- The ledger records: job id, repo, step, agent, model, start and end, outcome (tests passed, failed, timeout,
  cancelled, setup error), tokens and cost when known, the branch and the PR when one is opened. No prompt text
  beyond the step id; no output beyond a bounded summary.

## Start

- CLI: `nerv job start <repo> <step-id> --agent claude|claude-sdk|codex|opencode [--model M]`.
- Chat (Italian and English): "fai F-153-T06 con opencode", "start F-153-T06 with codex". Both create the same
  approval card; an ambiguous phrase asks.
- **The service runs every job** (F-090-T08). Approving inside a CLI process would run the agent in that process and
  stop it when the command exits, so `nerv job start` asks the running service to create the card, and `nerv approve`
  on a `coding.start_job` card decides it through the service API. The CLI never runs an agent.
- Chat phrases are read without a model (`src/coding-job-start.ts`): a start verb, one step ID, the agent, and the
  repository ("su nerv", "in nerv", "nerv:F-…", or the only allowlisted one); OpenCode with no model named uses the
  owner's local model. A missing part is one question, never a guess.

## Queue jobs

The number of queues that run is the Timeline's Queues in parallel (none saved: none run). For each queue the service's
queue supervisor proposes one Blue `queue.start_batch` card per batch: each open step with its repository, runner and
model (the step's runner, else the queue's + Queue run, else `config.json` `queueRunner`, default `claude` with its
default model) and the fixed prompt every agent is told. Approving it starts those steps one at a time, each a coding job
as above, through the nervous process (`queue.startStep`, re-checked before every step). A lower count lets the running
step finish and starts nothing more; after a restart a job whose runner is gone stays uncertain until `nerv eva
reconcile`, and the batch asks for a new card. Design: [F-185-T04](../design/F-185-T04.md).

F-268 (owner 2026-12-23, [queue setting](queue-setting-approval.md)): a queue needs no card. The owner's Save of a queue
on the signed-in page or the phone goes through the gate as `queue.set`, approved with source `owner-setting:page` or
`owner-setting:phone` in the same transaction as the setting; it names the queue, runner, model, limits and base. From
then on each batch of that queue starts with no card: its `queue.start_batch` action is still proposed through the gate,
then approved by the queue's grant (`approvals.source` `grant:<id>`) in the same transaction, so it is never pending; the
Ledger keeps it, and its executor re-checks the batch. Each of the queue's jobs' `coding.push_pr` is approved the same
way, in one write transaction with its check, when the job is a queue job of a batch started under that grant, on the
grant's own runner and model, pushing its own `coding/<job>` branch from its own `<repo>.worktrees/job-<job>` worktree; a
job that ends after the owner changed the model keeps the grant it started under. A covered push a stop left unexecuted
runs on the next start if its grant still holds, else its grant is revoked and the owner is told. Pause and Stop hold the
queue at once; Resume needs nothing more. A grant holds across a restart and an update, and ends only at the end time or
step count the owner set, or at his next Save. A step runs on its queue's runner and model, whatever its task file says.
A push that touches `.github/` or guard files, an opencode-local job and any push that does not match keep the owner's
card; a new draft with files that the harness only lists needs none (owner, 2026-12-30, `src/draft-push.ts`), unless the push
also changes a file that makes a program fetch or run something, in any folder: package files and lockfiles
(`package.json`, `.npmrc`), settings that load code or plugins (`eslint.config.mjs`, `.prettierrc`), Git's own settings
and hooks (`.gitattributes`, `.gitmodules`), and what an agent or an editor starts (`.claude/`, `.vscode/`,
`tools/mcp-catalog.json`). Nothing merges: the lander does, after CI and review.

## Stage 2: the job view

- **Live output:** a bounded, read-only stream per job (server-sent events), with tokens and secrets redacted; ends
  with the job.
- **Actions (F-216-T02):** the same stream carries `actions` events: all the actions kept on connect, then each new or
  changed one. An action keeps its number (`seq`) while it runs and once it ended; those numbered up to `earlier` were
  dropped by the bound. Claude jobs have them; for the other runners `reason` says why there are none.
- **Job data:** PR state, checks, review comments, the diff, changed Markdown rendered (sanitised) and the worktree
  file tree, read through the owner's `gh` login, read-only.
- **Changes (F-216-T04):** `GET /api/coding/jobs/<id>/changes` gives the changed files with their counts and the commit
  they were read at; `…/changes/<n>` gives one file's two texts, by its place in that list, when the reader opens it.
  Both hide secrets, and only them: a job writes these texts, so between a private key's markers only what looks like a
  key is hidden, never code. The list says in how many changed
  lines a file hides a value. A job that has a newer commit by then answers 409, and the page reads the list again. A binary file
  or one over the limit has its size, no text.
- **Explain (F-216-T13):** `POST /api/coding/jobs/<id>/explain` asks a local model what a file's change, or all of it,
  does and why. The change is data: secrets hidden, no tool offered, the answer shown as text only. Code goes to no
  cloud model until the owner can allow it (F-216-T18). An answer takes a minute and more, so a request returns after a
  second with how long the question has been at work, and the page asks again: a connection closed after 15 quiet seconds
  loses nothing, and the same question asked twice is one question. The model's 110 s count from its start, which the
  brain reports (`began`); a stop reaches it (`cancel`), so the local model stops writing. A stopped call says nothing
  about the health of the route.
- **The code editor (F-216-T04):** Monaco is asked for when a file opens, never before: the build moves its files to a
  service worker group that is fetched on use (`tools/lazy-editor.mjs`). Its signs are letters of a font inside its
  stylesheet, so the page's policy allows fonts from the page and from `data:` addresses.
- **Actions:** approve, ask for changes (a follow-up prompt as a new job on the same branch) and stop are approval
  cards. There is no merge button.
- F-090-T12 (assumption, owner to confirm): "approve" is two cards: **Open the PR** (`coding.push_pr`) while the job
  has none, **Approve the PR** (`coding.approve_pr`) once it is open; that card names the PR and the commit shown (B-632). Ask for changes runs
  again in the job's own worktree and branch (`coding.followup_job`), since F-216-T11 on the owner's press alone; Stop is
  `coding.stop_job`.

## What NERV keeps of a job

F-216-T06 and F-216-T08, `src/coding-job-history.ts`, in NERV's own database:

- **One row a run** (`coding_runs`): job, repository, agent, model, step and its title, queue or lane, who acted, start
  and end, result, what it came to (600 characters), tokens and cost, tests, files and lines changed, PR. Its queue's batch is read from the queue. It is written when the
  run starts and completed when it ends. A follow-up is a run of its own on the first run's job. The result is one of
  `running`, `finished`, `no-changes` (it ended well and left no commit of its own and no change), `failed` (also
  refused before its agent ran, or sent back) and `stopped` (by the owner, at a usage limit, or cut off, then marked
  `interrupted`). Tokens are kept for subscription jobs too.
- **Its actions and output** (`coding_run_actions`, `coding_run_logs`), for the newest runs: written every 5 seconds
  while it runs and at its end, so a stop loses 5 seconds at most. The live stream reads them after a restart as before.
- **Limits:** a run keeps what the live view keeps, 256 KB of actions and 64 K characters of output. Of these the newest
  200 runs stay, for 90 days and 32 MB in all: at their most 200 runs would take about 64 MB, and the database is copied
  whole into each of NERV's local snapshots (`src/snapshots.ts`). Rows are small (under 5 KB, usually well under 1 KB): 10,000 stay, for two years. The oldest go
  first, a running job never.
- **It stays on its base**, like the receipts (`eva_jobs`) and the queue's jobs: the copy a standby holds takes only
  listed tables, and none of these. A job's branch and folder are on the base that ran it, so its history is of use only
  there. After a takeover the new main starts with an empty history; the old main keeps its own.
- **What a job was started with** stays with its first run (`prompt`, up to a size; one with a secret in it is not kept there), so a failed or
  stopped job can be tried again (F-216-T11): **Try again** starts it once more on the owner's press, a new
  job from the newest main in a new folder. A job without it (older, its task too long or with a secret) does not offer it. The ledger keeps the task as the action's arguments and in the conversation's events, a secret hidden in both, also one the owner gave only in answer to a question (B-598). A job in several steps keeps its plan and handoffs the same way; the real texts stay in memory while it runs. What any job says (its output, its actions, its last words, an error) goes once through the same rule before it is kept, sent to the inbox and Telegram, or given to its queue or lane. Nothing resumes a job in several steps by itself: one that was in a step when NERV stopped, or whose next step needs a secret that is gone, is named in the inbox once at the next start, with what to do: start it again, with its secret if it had one (B-598-T03).
- **A job from before a restart** can be asked for changes while its folder is there; NERV refuses one whose folder is
  gone or whose PR is merged, and the page does not offer it.
- **A second PR** of a job is on the runs from then on; the runs before keep the PR they had.
- **Secrets** are hidden before anything is written, never on reading. A receipt from before was cut at 600 characters
  first, so the last word of one that long is left out: it could be the start of a token.
- **Unknown is absent:** a count, a cost or tokens the runner did not report are left out, never 0. Tests are the counts
  of the last test report among the actions, so only runners whose actions are parsed have them. Files are those the
  job's branch changes against its base. How the PR stands, and when NERV saw it end, comes from the PR poller.
- **Older jobs** (before this history) are read once from their receipts (`eva_jobs`) and queue rows when the database
  opens, marked `older`: no tests, files, tokens or cost. The receipts stay as they are.
- `GET /api/coding/runs` gives a page, newest first: `q`, `run` (one by its id), `project`, `agent`, `result`, `by` (`queue` or `hand`),
  `queue`, `since`, `until`, `limit` (50 at most) and `before` (the `next` of the page before). The first page also says in `of` how many runs the question finds, how many of them run, and every run's projects and agents to choose from (F-216-T09).

## Agents outside NERV's queues

B-368-T04 and F-276-T01, `src/outside-agents.ts`: an agent NERV did not start (a sub-agent of a chat, Antigravity, a session
on another machine) says itself what it does. NERV never looks for one.

- **`nerv agent start`** takes `--what` and a `--name`, a `--step` or both; `beat` and `end` find it by the same. Two agents
  on one step need names: a second one without a name is refused, and a step alone never ends an agent that has a name.
  A name that starts again has gone on to its next work: the piece before ends then (`next`).
- **One row a piece of work** (`outside_agent_runs`): start, last sign of life, end and how it ended, which the agent says
  (`finished`, `failed`, `stopped`). With no beat for 30 minutes it leaves the job list and reads "not heard from since",
  never finished; nothing is written then. A beat or an end reaches only the newest record of its name (or of its step), and
  is refused when that one has ended: a late word never changes an older record.
- **30 days** after its end or its last beat the night deletes it, as the detail of coding jobs (F-137-T03).
- **Lanes** (F-276-T02): `GET /api/coding/lanes?from=&to=` (same sign-in as the job list; ISO times, at most 7 days, the last
  24 hours without them) gives a lane per queue, per outside agent and per Antigravity job: pieces of work (project, step,
  agent, model, start, end, result) and a queue's waits with the reason NERV recorded (`queue_state_changes`, one row a
  change, kept 30 days; what happened before it existed is not reconstructed). A stretch NERV has no record for is in
  `unknown`, never idle; a piece with no end is `open` since its start with its last sign of life. No prompt, output or secret.
- **Its words are text from outside:** one line, at most 200 characters, hidden characters
  removed and secrets hidden before they are stored. A name over 60 characters, a step over 120, or either with a secret in
  it is refused, not cut.
- **A wrapper** runs its agent through `node tools/outside-agent.mjs --name NAME --what WORDS [--step REPO:ID] -- COMMAND`:
  start, a beat every 10 minutes and the end follow by themselves, with the command's own exit code. A NERV that is missing,
  slow or refuses costs one line and never the work; after a beat that failed the end is still said.
- **Its brief comes from the plan** (F-256-T85, `src/step-brief.ts`): `nerv agent brief --step REPO:ID` with a `--name` or
  `--what` when wanted gives the step, its record, the decisions that name the record, and what was found before (the
  step's history, the record's notes, audits and evaluations), from the project's main in the live index's clone. The same
  call shows the agent on that step, as `start` does. Without a step of the plan, or on a closed one, there is no brief and no
  agent shown.
- `nerv agent list` says the last 24 hours.

## Out of scope

Web terminals (stage 3), jobs on other bases, and automatic job selection by a pilot (after coordinator:F-019).

## unkernel on the code page (F-174-T10, evaluated 2026-12-14)

The owner asked (2026-12-12) whether [unkernel](https://github.com/pithings/unkernel) fits the code page. It is Linux
7.x compiled to one WebAssembly module with a real MMU, running unmodified arm64 Alpine or Debian binaries in a browser
tab or in Node: about 10 MB to download, a shell in under a second, a persistent disk (OPFS or IndexedDB), network
through a proxy, a TypeScript SDK. Read from its README on 2026-12-14; the 30-minute spike was not run (it executes a
third-party npm package, and the README's own numbers answered the questions below).

**What it could do that the host terminals (F-174) cannot.** A scratch shell that needs no base: on the phone, or when
the base is offline; trying a command in a throwaway Linux before it runs on the host; a place to run a command a model
proposes with nothing of the owner's in reach.

**What it cannot do.** Reach the repositories, keys, Docker or agents of the base (that is what the host terminals
are for); build Node or Angular at a usable speed (a large program's start, such as npm's, stays on its interpreter;
`apk add python3` takes about 3.4 s); accept inbound connections; run where the browser lacks JSPI. The page's network
goes through a Wisp proxy, so a hosted copy needs one of its own.

**Cost.** About 10 MB more for the Workshop when opened (loaded on demand, not in the main bundle); the npm package is
`MIT AND GPL-2.0-only` (the SDK is MIT, the kernel and base system GPL-2.0): shipping it means shipping its notices and
offering the kernel's source, as its THIRD-PARTY.md does.

**Recommendation: no, not on the code page now.** What the owner does there is work on the base's repositories, which
unkernel cannot reach; a phone scratch shell is not something the owner has asked for. Worth one look elsewhere: in Node
it runs a command with `--no-net` and a mounted folder in a Linux of its own, whose loopback is its own, which is the
isolation B-378 asks for (docs/design/B-378-T01.md, option B); npm and the test suites would run slowly on its
interpreter. No code in NERV before the owner's OK.

**Decided 2026-12-30: no.** The owner heard what it is and closed it. Nothing is adopted.
