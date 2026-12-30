# A database panel on the Coding page (F-174-T17)

Status: **approved** (owner 2026-12-19, "ok" to every recommended answer: [F-174-T17](../design/F-174-T17.md)). Built:
SQLite, read-only until "Allow writes" (F-174-T18 and F-174-T82, 2026-12-27; "As built" below). Owner in chat,
2026-12-15, on the Coding page: "db connect, query, view tables, visual (tables, lines)". "Visual" is the schema diagram:
tables as boxes, foreign keys as lines.
Query results are a table; no charts.

**As built** (F-174-T18: `src/database.ts`, `web/src/database-window.ts`): one Database window; two pickers name a place
(NERV's own data, a repository or a worktree) and one of the SQLite files found there, and the window keeps them for each
device, in the place of a saved list of connections. Tables, rows and queries as in sections 1 and 3, with 1,000 rows, 5 MB
and 10 seconds for a query. Reading cannot write:

- the file is opened read-only, and SQLite asks NERV about each step of a statement (its authorizer): only reading passes.
  Tried 2026-12-27: with read-only alone `VACUUM INTO` wrote a new file and `ATTACH` opened another database;
- a database in WAL mode that no program has open is opened with `immutable`: else SQLite leaves two files beside it;
- a file reached through a link, or outside the place, does not open.

The field "Open a database" (F-174-T86) needs no place first. A part of a name searches all places: the repositories' own
checkouts first, then NERV's own data, worktrees, and coding jobs' worktrees last. It runs when the field is used, one
search at a time beside the two questions, for 6 seconds and 300 databases at most, and names the projects it did not
search to the end. A path opens where the Files window shows the file (F-174-T13: repositories, Desktop, Downloads,
Documents and the home folder, without what is hidden there). In the Files window a SQLite file offers "Open as database".

Of NERV's own data only `nerv.sqlite` and a standby base's `coordinator-standby.sqlite` are shown, named in
`src/database.ts`; any other file there, such as `native-auth.sqlite` with its sign-ins, is not listed, found or opened. A
database with a second name (a hard link) opens nowhere, since the other name may be there or in a closed folder.

In those two, and in a copy of one or of the sign-ins' file anywhere, a column with a key or a sign-in is listed and never read (`CLOSED_COLUMNS`, such as
`push_vapid.private_key`): SQLite's authorizer refuses the statement, also through a view, `SELECT *` or a subquery. It says
nothing of a join by equal names, and a `FULL JOIN … USING` showed the value (tried 2026-12-27), so `USING` and `NATURAL`
are refused there. A test repeats this against SQLite itself, so another version is looked at again. A copy is known by its
tables (`OWN_TABLES`); one of NERV's own names is enough.

What the list does not cover: a test finds only new columns whose names sound like a key, so one with an ordinary name, as
`kaji_outbox_approvals.approval`, needs a decision by hand; and free text (`events.payload`, `actions.args`, the logs of
runs) is shown as it is.

A question runs in a process of its own, which is ended at the limit or when the window closes. The other rows are shown as
they are, NERV's own too, on every signed-in device that may open a terminal, a paired phone included. The ledger has
`db.connect` and `db.query`, one sortie for each database and device. Not built:
PostgreSQL and MySQL (F-174-T80), SSH (F-174-T81)
and the diagram (F-174-T19).

**Writes** (F-174-T82: `src/database-write.ts`, `web/src/database-write-card.ts`), for any database but NERV's own and
copies of them, where a rename or a DROP would open what is closed (`isOwn`, asked again inside the write's transaction),
and but those of a main checkout or of the folder NERV runs from, decided by the innermost project around the file's
real path. Only the dashboard on this Mac writes; a paired phone reads. The window says which of these it is:

- "Allow writes" is off in each new window. The base gives the switch to one sign-in for one database, keeps it in memory,
  and ends it when the window closes or shows another database, when the sign-in ends, after 30 minutes without use, and
  with a restart;
- a statement that writes then gets a card: the statement, the database, what SQLite says it does (triggers and foreign
  keys included) and how many rows would change. For that the statement is tried on a copy in memory, so the file is not
  touched; above 64 MB, or when that takes over 10 seconds, the card says that the rows are not known. It also says that
  REPLACE can delete rows that are there, which no count has, and how many acts beyond twenty it leaves out;
- the click runs the statement that the base kept with the card, once. A newer card, another statement, another file under
  the same name, another number of rows or other acts, as from a trigger that came since, ends the card, and nothing is
  written. The same count with other content is not seen: the statement runs on the rows that are there at the click. In the page a card is gone for good once
  the text changes;
- PRAGMA, ATTACH, VACUUM, transactions, temporary and new virtual tables never run here. SQLite has no TRUNCATE; DROP and
  ALTER are named on the card in red;
- a write has 30 seconds and goes on when the window closes. One that is ended is undone at once. The ledger has
  `db.write` with the database, the device, the time and the number of rows, once before the write and once after it; what
  the ledger does not take before is not written. A statement has at most 20,000 characters.

**Saved connections** (F-174-T79): a name and an address, pasted whole or with the password on its own. NERV's table
`database_connections` keeps the parts without the password; a new main does not copy it. A SQLite file opens from the
list by its path; servers are saved and open with F-174-T80. The password goes to the Keychain through the input of
`security -i`, never as an argument. Tried 2026-12-27 on macOS 27.2, without a Keychain:

- the program reads `add-generic-password … -w "…"` from its input, and the list of processes shows `-i` alone. It cuts a
  line at 4 KB and repeats the rest in its error, so a password has at most 1,024 bytes and its errors are dropped;
- its end code is cut to a byte, so what was saved is read back and compared. It is kept as Base64, since the program
  prints a password that is not plain ASCII as hexadecimal digits without saying so;
- an entry made by `security` opens to any program of the same user that starts `security`: the Keychain keeps the
  password out of files, copies and logs, not from a program already running as the owner;
- the entry holds with the password a digest of the server, port, database, user and SSH host it was typed for. When the
  name comes to mean another one, `password()` gives nothing and the owner types it again: the old password never goes to
  a new address;
- all NERVs of a Mac share the Keychain, and the account is the label alone. An entry of another server is not overwritten:
  the save is refused with a word on how to go on, also for one left by a NERV that ended halfway. A removal deletes only
  the entry of its own server and user. Two NERVs that save the same server and user under one name share one entry;
- a base without a Keychain says so, saves servers without a password, and keeps a password nowhere else.

An address where `@`, `/`, `#`, `?` or `%` in the password may have moved a piece of it into another part is refused, and so is one with `:` or an option such as
`;password=` in its user or database, or a path that looks like an address without its `postgres:`.

## 1. What the panel does

A panel (a window like the terminals, [web terminals](web-terminals.md) section 4) with four parts:

1. **Connections**: a list of saved connections and "Add".
2. **Tables**: the tables and views of the open connection, with columns, types, keys and row counts; clicking a table
   shows its first 100 rows (paged, 100 per page).
3. **Query**: an editor (the code editor of F-174-T07 and F-006-T10 to T12) and Run; the result is a table with the row
   count and the time taken, capped at 1,000 rows and 5 MB, with "truncated" said when it is.
4. **Diagram**: the schema as boxes (table name, columns, key marks) and lines (foreign keys, one end per column), drawn
   from the schema alone, laid out automatically, panned and zoomed; clicking a box opens its rows.

## 2. Connections

| Kind | How | Order |
|---|---|---|
| SQLite file | A path under an allowlisted repository or a place the owner saved ([coding remote hosts](coding-remote-hosts.md) section 1), including NERV's own databases | First |
| PostgreSQL | host, port, database, user; password from the Keychain | Second |
| MySQL | the same | Second |
| Remote PostgreSQL or MySQL | The same, through an F-174-T14 saved host: a local port forward (`ssh -N -L 127.0.0.1:<free port>:<db host>:<port> <alias>`) run by the terminal host for the life of the panel, then an ordinary local connection | Third |

- **Passwords** live in the macOS Keychain (`security add-generic-password` and `find-generic-password`, service
  `nerv-db`, account the connection's label), read when a connection opens and held in memory only. NERV's SQLite keeps
  `{label, kind, host, port, database, user, path, host alias}`: never a password, a connection string with one, or a
  key. Logs, the ledger and errors show the label only; driver errors are passed through the redactor
  (`redactOutput`, `src/coding-job-output.ts`) before they reach the page. A connection URL pasted by the owner is
  split: its password goes to the Keychain and the rest is saved.
- **TLS.** PostgreSQL and MySQL connect with TLS required except to `127.0.0.1` through an SSH forward, where SSH
  protects the link; a server that offers no TLS on a non-loopback address is refused with the reason.
- **Local only.** The panel runs on the base serving the page, behind the same sign-in and the same gate; nothing is
  opened over the Kaji line or from another base.

## 3. Read-only by default, and writes

- **NERV's own databases** open read-only (`SQLITE_OPEN_READONLY`; `?mode=ro`, also `PRAGMA query_only=ON`), always:
  the panel has no write path to them, because NERV's writes go through NERV's own operations and ledger. This cannot
  be switched off in the panel.
- **Other SQLite files, PostgreSQL and MySQL** open read-only too: for the servers, a read-only transaction
  (`SET TRANSACTION READ ONLY`, `START TRANSACTION READ ONLY`) around every statement, plus the owner's advice to give
  the panel a read-only database user.
- **Writes** need the owner to turn on "Allow writes" for that connection and session; then each statement that is not a
  plain `SELECT`, `EXPLAIN` or `SHOW` asks before it runs: a card shows the statement, the connection and the rows it
  would touch where the engine can say (an `EXPLAIN` first), and runs only on the owner's click. Statements are
  classified by the engine's own parser result (the first keyword is not enough: `WITH … DELETE`); one that cannot be
  classified is treated as a write. DDL (`DROP`, `ALTER`, `TRUNCATE`) names itself on the card.
- **Limits.** One statement per Run (no multi-statement text); a 30 s statement timeout; at most 2 open connections per
  base; a query is cancelled when its window closes.
- **Ledger.** `db.open`, `db.query` and `db.write` with the connection label, the device, the statement kind (read or
  write), the time taken and the row count. Never the statement text or the rows. (Statement text may hold secrets.)

## 4. The diagram

- **Source.** SQLite: `PRAGMA table_info` and `PRAGMA foreign_key_list`. PostgreSQL and MySQL: `information_schema`
  (`tables`, `columns`, `key_column_usage`, `referential_constraints`). Only the schema is read, never rows.
- **Drawing.** SVG, boxes in the style guide's card tokens, lines by the foreign keys; a layered automatic layout, the
  owner can drag boxes and the positions are saved per connection and device. Above 60 tables the diagram starts with
  the neighbours of one chosen table and expands on click. A line to a table in another schema is shown as a stub.
- **Bricks first.** The result table is the existing table part where it fits (its need: paging and sticky header). The
  diagram (`bx-schema-diagram`: boxes, lines, pan and zoom) and the connection list row are new Bricks parts, recorded
  in bricks when the design is approved and built there before NERV's page; no local copy.

## 5. Drivers: cost and risk

| Engine | Driver | Note |
|---|---|---|
| SQLite | `node:sqlite`, already used by NERV | No new dependency |
| PostgreSQL | `pg` | A new npm package |
| MySQL | `mysql2` | A new npm package |

A new package goes through the owner's npm gate: the first step needs none (SQLite only); the two drivers are a later
step, each with its exact version, and live in the terminal host process, never in the service ([runtime
boundaries](runtime-boundaries.md): third-party code that talks to the network is isolated).

## 6. Risks and what stops them

| Risk | Stop |
|---|---|
| A password in NERV's database or a log | Keychain only; redactor on every error; ledger holds no statements |
| A write to NERV's own database | Opened read-only with `query_only`; no write path in the panel |
| `DELETE` hidden in a `WITH` or a comment | Engine-side read-only transactions, so the engine refuses it; parser classification on top |
| A huge result freezes the page | 1,000 rows and 5 MB, paged, a 30 s timeout |
| A remote database reachable by anyone | SSH forward on loopback only; TLS otherwise |

## 7. Steps after approval

Estimates at agent speed, not measurements: (1) SQLite connections, the table list and row browser, 3 h; (2) the query
editor and result table with the read-only guard, 2.5 h; (3) the schema diagram, after its Bricks part, 3 h; (4)
Keychain-backed PostgreSQL and MySQL with the two drivers (npm gate), 4 h; (5) writes with the approval cards, 2.5 h; (6)
connections through an SSH host, after F-174-T14's tunnel, 2 h; (7) the owner's check on a real database, 0.25 h owner.

## Open questions for the owner

1. Approve the design as the order above (SQLite first, then the two servers, then SSH)?
2. Writes: the panel can write to non-NERV databases after "Allow writes" and a card per statement (recommended), or
   stay read-only for good?
3. The diagram starts from the whole schema up to 60 tables, then from one table's neighbours (recommended), or always
   the whole schema?
4. May the two drivers (`pg`, `mysql2`) be added when their step comes (the npm gate asks you then)?

Asked 2026-12-28, answered 2026-12-30: (a), as built (F-174-T98). Owner in chat: "groups 1 and 2 ok". Then, asked once more by name because the page had not said that it loosens a protection: "ok", the same day. The question was:

5. A pasted address shows its password until Save, since that field is plain text. May it stay so, as built (a), or is an
   address with a password in it refused, so that a password is typed only in its own hidden field (b)?
