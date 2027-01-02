# Agentic Threat Map (F-065-T01)

This map ties OWASP **ASI01–10** (Agentic Applications), **LLM01–10 (2026)**, and **MCP01–10** (MCP Top 10, beta) to pinned [OWASP AISVS](https://github.com/OWASP/AISVS) v1.01 requirements (`v1.01-C<chapter>.<section>.<req>`), NERV's control source paths, and existing tests or named backlog gaps.

> Map, not certification: a row states what a test exercises, never that a risk is eliminated.

## OWASP Agentic Top 10 (ASI01–ASI10)

| Risk | Title | AISVS v1.01 | NERV Control (Source) | Test or Gap |
|---|---|---|---|---|
| ASI01 | Agent Goal Hijack | `v1.01-C5.1.1`, `v1.01-C10.2.1` | `src/misato.ts`, `src/model.ts`, `src/ledger.ts` | `test/provenance.test.ts`, `test/outside-text-writes.test.ts` |
| ASI02 | Tool Misuse & Exploitation | `v1.01-C9.1.1`, `v1.01-C9.2.1` | `src/executors.ts`, `src/policy.ts` | `test/gate.test.ts` |
| ASI03 | Identity & Privilege Abuse | `v1.01-C8.1.1`, `v1.01-C8.2.1` | `src/kaji-auth.ts`, `src/native-auth.ts`, `src/panel-server.ts` (the panel link on the home network, off by default), `src/terminal-routes.ts` (terminals open only for the dashboard's sign-in or a paired device; the admin token is refused), `src/browser-sign-in.ts` (a browser stays signed in for 30 days: two halves, revocable) | `test/browser-sign-in.test.ts`, `test/native-auth.test.ts`, `test/panel-server.test.ts`, `test/credential-rotation.test.ts`, `test/terminals.test.ts` |
| ASI04 | Agentic Supply Chain Vulnerabilities | `v1.01-C12.1.1`, `v1.01-C12.2.1` | `src/skills.ts`, `src/mcp.ts`, `src/package-install.ts` | `test/skills.test.ts`, `test/ci-pins.test.mjs`, `test/package-install.test.ts` |
| ASI05 | Unexpected Code Execution (RCE) | `v1.01-C9.3.1`, `v1.01-C10.3.1` | `src/tools-process.ts`, `src/brain-process.ts`, `src/job-commands.ts` (a coding job's Bash: command list and Claude Code's sandbox, B-375), `src/terminal-guard.ts` (a macOS sandbox around each terminal but the one below: no writes to NERV's install folder and the primary checkouts, NERV's data folder closed; it stops mistakes and is not a wall), `src/terminal-unguarded.ts` and `src/owner-confirm.ts` (the terminal without the guard, F-174-T73: a plain one, only for a page signed in on the Mac itself, and only after the person at the Mac says yes to macOS's own question, once for each opening and each page that shows it) | `test/isolation.test.ts`, `test/job-commands.test.ts`, `test/api-credit-proxy.test.ts`, `test/terminal-guard.test.ts`, `test/terminal-unguarded.test.ts` (OS sandbox: gap, `F-049`; a job's push runs its own hook code: closed by `B-376`, tested in `test/coding-job.test.ts`; loopback services and unlisted secrets: closed by `B-378`, tested in `test/job-commands.test.ts`) |
| ASI06 | Memory & Context Poisoning | `v1.01-C5.2.1`, `v1.01-C10.2.2` | `src/memory.ts`, `src/misato.ts` | `test/memory.test.ts`, `test/provenance.test.ts` |
| ASI07 | Insecure Inter-Agent Communication | `v1.01-C8.3.1`, `v1.01-C10.1.1` | `src/kaji-link.ts`, `src/kaji-auth.ts`, `src/common-settings.ts` (settings another base may change here: main-signed records, ordered in SQLite, allow-listed keys), `src/terminal-talk.ts` (two agent windows of one base, only by the owner's press, with a limit; a text is data and is never typed into a terminal, F-174-T41) | `test/kaji-link.test.ts`, `test/common-settings.test.ts`, `test/terminal-talk.test.ts` |
| ASI08 | Cascading Failures | `v1.01-C10.4.1` | `src/watch.ts` (partial watchdog), `src/incident-circuits.ts` | `test/incident-circuits.test.ts` (a watcher outside the main base: gap, `F-135`) |
| ASI09 | Human-Agent Trust Exploitation | `v1.01-C9.4.1`, `v1.01-C10.2.3` | `src/ledger.ts`, `src/casper.ts` | `test/gate.test.ts`, `test/dummy-plug.test.ts` |
| ASI10 | Rogue Agents | `v1.01-C9.1.2`, `v1.01-C10.4.2` | `src/pilots.ts`, `src/policy.ts` | `test/pilots.test.ts`, `test/isolation.test.ts` |

## OWASP LLM Top 10 (2026) (LLM01–LLM10)

| Risk | Title | AISVS v1.01 | NERV Control (Source) | Test or Gap |
|---|---|---|---|---|
| LLM01 | Prompt Injection | `v1.01-C5.1.1`, `v1.01-C10.2.1` | `src/misato.ts`, `src/model.ts`, `src/ledger.ts`, `src/picture-turn.ts` | `test/provenance.test.ts`, `test/outside-text-writes.test.ts`, `test/chat-picture-turn.test.ts` (an order written in a picture: the picture turn has no tools and stores no plan, card or fact) |
| LLM02 | Sensitive Information Disclosure | `v1.01-C5.3.1`, `v1.01-C8.2.2` | `src/misato.ts`, `src/model.ts`, `src/linked-files.ts` (a path that a program prints in a terminal opens by the same rules), `src/page-clean.ts` and `src/file-page.ts` (an HTML file is drawn in a frame without scripts or an origin of NERV's, from an address that opens once; a policy alone does not keep a browser from every connection, so elements that load, send or run and the addresses of links are taken out before it goes out; no text in it goes out unescaped, and a last look at the text itself lets out only the tags that were let through, else the file is shown as its text), `src/files.ts` (the Files window refuses key files, hidden folders under home, NERV's data and anything outside home and the repositories, on the resolved path; it writes only a text file of a worktree, on the owner's own Save, never in a primary checkout, an installed package or a file with something hidden, with one ledger line for each save) | `test/consultant.test.ts`, `test/provenance.test.ts`, `test/files.test.ts`, `test/files-write.test.ts`, `test/file-page.test.ts`, `test/page-guard.test.ts`, `test/file-page-network.browser.mjs` (Chrome only; Safari and Firefox: gap) |
| LLM03 | Supply Chain | `v1.01-C12.1.1` | `src/upgrade-contract.ts`, `src/skills.ts`, `src/package-request.ts` | `test/ci-pins.test.mjs`, `test/skills.test.ts`, `test/package-request.test.ts` |
| LLM04 | Data & Model Poisoning | `v1.01-C5.2.1` | `src/memory.ts` (tainted provenance) | `test/memory.test.ts`, `test/provenance.test.ts` |
| LLM05 | Improper Output Handling | `v1.01-C5.1.2`, `v1.01-C9.1.1` | `src/misato.ts`, `src/executors.ts` | `test/misato.test.ts`, `test/gate.test.ts` |
| LLM06 | Excessive Agency / Unbounded Consumption | `v1.01-C9.2.1`, `v1.01-C10.4.3` | `src/policy.ts`, `src/model-budget.ts` | `test/gate.test.ts`, `test/model-usage.test.ts` (hard spend limit: gap, `F-140`) |
| LLM07 | System Prompt Leakage | `v1.01-C5.3.2` | `src/misato.ts`, `src/brain-process.ts` | `test/consultant.test.ts` |
| LLM08 | Vector & Embedding Weaknesses / Hidden Context | `v1.01-C5.2.2`, `v1.01-C10.2.2` | `src/mcp.ts`, `src/memory.ts`, `src/picture-turn.ts` | `test/mcp.test.ts`, `test/provenance.test.ts`, `test/chat-picture-turn.test.ts` (what a picture said is tainted and local in later turns: no cloud route and no digest is told of it), `test/chat-picture-roles.test.ts` (nor a model of any role that runs elsewhere), `test/kept-senders.test.ts` (a sender that does not ask whether a request stays here is refused), `test/standby-picture-blanks.test.ts` (another base holds the record without the words), `test/external-readers.test.ts` (every built-in outside reader is marked `outside` and taints its sortie with its result or its error (a browser click refused before its gate, with the page's origin or URL, too: `test/browser-click-chat.test.ts`), and another base's answer to `kaji.run` for one taints it when it arrives, as does an error from a tool that talks to GitHub; kaji.run, the FPV imports and the coding.* and github.* tools are listed with why their receipts carry no outside text; `npm run check:threats` fails on an executor that reaches mail, the browser or the screen without the mark (a text scan: it cannot follow a helper of another name, such as `readMail(backend)`, into those sources); owner-accepted exception: `allowTainted` read grants on local servers and `.ts.net` url servers, trusted by the name ending alone, [decision](../decisions/tainted-mcp-reads.md)) |
| LLM09 | Misinformation / Embedding Drift | `v1.01-C5.2.3` | N/A (no vector embeddings; Lilith uses deterministic SQLite FTS5 in `src/memory.ts`) | `test/memory.test.ts` |
| LLM10 | Unbounded Consumption (Inference) | `v1.01-C10.4.3` | `src/model-budget.ts`, `src/model-usage.ts` | `test/model-usage.test.ts` (global budget caps: gap, `F-140`) |

## OWASP MCP Top 10 (Beta) (MCP01–MCP10)

| Risk | Title | AISVS v1.01 | NERV Control (Source) | Test or Gap |
|---|---|---|---|---|
| MCP01 | Token Mismanagement & Secret Exposure | `v1.01-C8.2.1`, `v1.01-C8.2.2` | `src/mcp.ts`, `src/config.ts` | `test/mcp.test.ts`, `test/credential-rotation.test.ts` |
| MCP02 | Privilege Escalation via Scope Creep | `v1.01-C9.1.1`, `v1.01-C9.2.1` | `src/mcp.ts`, `src/policy.ts` | `test/mcp.test.ts`, `test/gate.test.ts` |
| MCP03 | Tool Poisoning | `v1.01-C5.1.1`, `v1.01-C12.1.1` | `src/mcp.ts`, `src/executors.ts` | `test/mcp.test.ts` |
| MCP04 | Software Supply Chain & Dependency Tampering | `v1.01-C12.1.1`, `v1.01-C12.2.1` | `src/mcp.ts` | `test/mcp.test.ts`, `test/ci-pins.test.mjs` |
| MCP05 | Command Injection & Execution | `v1.01-C9.3.1` | `src/tools-process.ts`, `src/mcp.ts` | `test/isolation.test.ts`, `test/mcp.test.ts` (OS sandbox: gap, `F-049`) |
| MCP06 | Prompt Injection via Contextual Data | `v1.01-C5.1.1`, `v1.01-C10.2.1` | `src/misato.ts`, `src/mcp.ts` | `test/provenance.test.ts`, `test/mcp.test.ts` |
| MCP07 | Insufficient Authentication & Authorization | `v1.01-C8.1.1`, `v1.01-C8.3.1` | `src/kaji-auth.ts`, `src/mcp.ts` | `test/kaji-link.test.ts`, `test/mcp.test.ts` |
| MCP08 | Lack of Audit & Telemetry | `v1.01-C10.1.1`, `v1.01-C10.1.2` | `src/ledger.ts`, `src/history.ts` | `test/ledger.test.ts`, `test/history.test.ts` |
| MCP09 | Shadow MCP Servers | `v1.01-C9.1.2`, `v1.01-C12.2.1` | `src/mcp.ts`, `src/config.ts` | `test/mcp.test.ts` |
| MCP10 | Context Injection & Over-Sharing | `v1.01-C5.3.1`, `v1.01-C10.2.2` | `src/misato.ts`, `src/mcp.ts` | `test/consultant.test.ts`, `test/mcp.test.ts` |
