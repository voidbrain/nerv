# Suggestions and errors in the editor: language servers, TypeScript first (F-174-T09)

Status: **proposed, the owner decides** (2026-12-27). Nothing here is built and nothing was run for it: every memory and
speed figure is an expectation to measure in step 1, not a measurement. One thing was tried in its review: how a
project's plugin loads (section 5). Owner 2026-12-04 in chat: "future coding page:
can have code styles, suggestions, etc? can work on folders? can have tree view?"; he chose the full editor ("2 but we
can start with 1": tree and viewer first). Owner 2026-12-19: "ok" to [text suggestions](../design/F-174-T20.md), whose
editor answer is language servers only, no model for now.

## 1. What exists

The editor is Monaco (`monaco-editor` 0.58.0, loaded lazily by `tools/lazy-editor.mjs`), the terminals reach the
browser over a signed-in socket (`ws`) from a terminal host process ([web terminals](web-terminals.md) section 2), and
the base runs a TypeScript 6 toolchain. Monaco brings its own TypeScript service in a web worker: it completes and marks
errors inside one file with no server at all, but it cannot see the project's `tsconfig.json`, its `node_modules` types
or its other files, so imports show as errors and go-to-definition stops at the file.

## 2. How the editor gets completion, errors and go-to-definition

| | A. Monaco's own worker only | B. One `tsserver` per project on the base, bridged to the browser (recommended) |
|---|---|---|
| Completion, hover, errors | one file, no project types | the whole project, as in VS Code |
| Go-to-definition, references, rename | inside the file | across files and `node_modules` |
| Cost on the base | none | CPU while typing, memory below |
| Network | none | one socket, already signed in |
| Source of truth | a copy of the file in the browser | the file on disk on the base; the editor sends edits as overlays |

**Recommendation: B.** A stays as the fallback when the server is off or has not started, so the editor never shows
nothing.

How B works:

- **Server.** TypeScript's own `tsserver`, the copy NERV ships, whatever version the project has (section 5 and question
  4). One server per open project (a repository or a job worktree), started on the first TypeScript file
  the owner opens there. It speaks its JSON protocol over stdio, which NERV does not expose.
- **Bridge.** A new route, `/api/language/<project>`, upgrades to a socket on the same signed-in channel the terminals
  use. The browser sends only a small, fixed set of requests (open, change and close a file; completion, hover,
  diagnostics, definition, references, formatting). The service validates each request against a schema, maps it to
  `tsserver`, and returns the answer. A request outside that set, a path outside the project or a message over 1 MB is
  refused and counted in the attack signal like any other refused request. The browser never talks to `tsserver`
  directly and never sends a command line.
- **Monaco side.** Providers registered for `typescript` and `javascript` call the bridge. Edits go out debounced
  (about 150 ms) as the file's new text; the answer carries a version, and an answer for an older version is dropped.
- **Unsaved edits.** The server sees the buffer as an overlay, never a file written to disk; only the editor's Save
  (F-174-T15) writes. Closing the file or the socket drops the overlay.

## 3. Memory and CPU on the base

Expected, to measure in step 1 on this Mac (Apple M3 Pro, 36 GB, about 24 GB practical for model weights, so the budget
for a server competes with Misato and Casper, [text suggestions](../design/F-174-T20.md) section 3):

- `tsserver` on a project of NERV's size: about 0.5 to 1.5 GB resident while the project is loaded, one core busy for a
  few seconds on opening and while a long edit settles, near idle between.
- **Limits that keep it from growing:** at most 2 servers at once (a third open project stops the least recently used);
  a server idle 10 minutes is stopped and starts again on the next open; a server above 2 GB resident is restarted; the
  server runs with a heap limit (`--max-old-space-size=2048`) and at low scheduling priority (`nice`), so a build or a
  model run is not starved. The page shows "Language server: off, starting, on (n MB)" so the owner sees the cost.
- A setting turns language servers off for all projects (default **on** only for a project the owner opened in the
  editor, never at start-up), and a project over 20,000 files or without a `tsconfig.json` gets the Monaco-only
  fallback with a note.

## 4. Languages after TypeScript

TypeScript and JavaScript are the same server. After them, in this order, each a step of its own and each only when the
owner asks, because each is another program to install and update on the base:

1. **JSON, CSS, HTML**: Monaco already ships these services in the browser, so no server and no step.
2. **Markdown**: no language server needed; Monaco's highlighting is enough.
3. **Python** (`pyright` or `pylsp`), **Rust** (`rust-analyzer`), **Go** (`gopls`): each a standard LSP server. Step 4
   below builds the bridge for LSP in general (a fixed list of servers NERV knows, found on the machine; NERV installs
   none of them), and the first of these is one adapter, not a new design.

Nothing here picks a second language for the owner: question 3 asks.

## 5. Security of running project code

A language server reads project files and, for TypeScript, runs **no project code**: `tsserver` parses and type-checks.
Three things can still reach code, and the design closes each:

- **Plugins.** `tsconfig.json` can name `compilerOptions.plugins`, which `tsserver` loads from the project's
  `node_modules` and runs as JavaScript on the base. `tsserver` also looks for them beside its own package. So leaving
  out `--allowLocalPluginLoads` is not enough: tried on 2026-12-27 with TypeScript 6.0.3 and an invented project, its
  plugin ran when `tsserver` came from the project's `node_modules`, and did not when it came from NERV's. NERV therefore
  starts its own copy, without `--globalPlugins` and `--allowLocalPluginLoads`. A requirement with a test, not a default
  to trust.
- **A project's own TypeScript.** Using a project's `node_modules/typescript` runs that package, and its plugins with it.
  The recommendation is not to; the price is that a project on another version of TypeScript can see other errors here
  than in its own build.
- **Types from the network.** `tsserver` can run `npm` to fetch missing types: it is started with
  `--disableAutomaticTypingAcquisition`.
- **The process itself.** It starts inside the terminal guard of [web terminals](web-terminals.md) section 2 (the same
  macOS sandbox profile: no writes to `~/.nerv-app` or the primary checkouts, no access to NERV's data folder), with
  no network, and with the environment emptied of NERV's tokens. It is a child of the terminal host, so a crash ends the
  server, never the service.

Other limits: the bridge is behind the dashboard's sign-in like any owner action; a paired phone gets the same rule it
has for terminals ("4 type", 2026-12-22: it may use what the editor offers); diagnostics and hover text are shown but
not written to the ledger; and file contents that go over the socket stay on the base and the signed-in browser, never to
a model or a log.

## 6. Steps if the owner approves (stage 2 of the editor)

Estimates are rough, at agent speed, to re-estimate at the start of each. They come after F-174-T07 (tree and viewer,
built) and F-174-T15 (editing).

| Step | What | Estimate |
|---|---|---|
| 1 | Measure: start `tsserver` on NERV's own repository, record resident memory, CPU and the time to the first completion and first diagnostic; settle the limits of section 3 from the numbers. No UI. | 1 to 2 h |
| 2 | Language server host in `src/`: start, stop, LRU of 2, idle stop, heap and `nice`, the sandbox profile, plugin loading refused (tested), status. Plain TypeScript, no framework imports. | 1 day |
| 3 | The bridge: route, schema for the fixed request set, path and size checks, versions, the attack-signal counting, a test across the socket and a stand-in server (a test across both parts, [AGENTS.md](../../AGENTS.md) "Testing the joins"). | 1 day |
| 4 | Monaco providers (completion, hover, diagnostics, definition, references, format) through the bridge, the fallback to Monaco's worker, the "Language server" status line, setting on/off. UI per the style guide; the status uses an existing Bricks part, searched first. | 1 to 2 days |
| 5 | A second language through the same bridge, only after the owner names it (question 3). | 1 day each |

About 4 to 5 days for TypeScript; no step is over 2 days.

## Open questions for the owner

1. Is one `tsserver` per project on the base, through the signed-in socket, right for TypeScript (recommended), or is
   Monaco's own worker enough?
2. Is a limit of 2 servers at once, stopped after 10 idle minutes and over 2 GB, right for this Mac, or should it be
   tighter beside the models?
3. Which language after TypeScript, if any: Python, Rust, Go, or none until you ask?
4. Only the copy of TypeScript NERV ships (recommended), or also a registered project's own? With its own, the errors are
   those of its build, but its plugins run as code on the base.

The owner approves before any step starts. No step is queued from this note until he answers.
