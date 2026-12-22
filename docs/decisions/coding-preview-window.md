# A preview window on the Coding page (F-174-T36)

Status: **proposed**, 2026-12-22. Nothing here is built or tried. The owner said yes to having it designed (F-174-T35, his
words there); he sees a picture and this page before anything is built. A security review in a fresh context comes first.

Picture: [a job beside its page](../design/F-174-T36/README.md).

## In plain words

- A Preview window shows the page a coding job is working on, next to its code. You change nothing: it is there when the
  job, or a terminal in NERV, runs a page on this Mac.
- You pick from a list. There is no address to type, and it is not a browser: for the web you use your own.
- The page in it is code nobody has read yet, so NERV keeps it in a box. It cannot see NERV, your sign-in, your other
  apps or the internet. A page that needs the internet shows with holes, and the window says so.
- It works on the Mac only. On the phone the window says so.
- When the job or the terminal ends, the preview closes with it.
- Your own apps (Clay, Hobo and the others) keep opening in their own tab, as on the Apps page. They can come into this
  window later, one by one.

## 1. What it shows, and what it does not

| Shown | How NERV knows it | When |
|---|---|---|
| The page of a running coding job | A port on which a process of that job listens | First version |
| The page of a dev server in a NERV terminal, for a worktree or a project | A port on which a process of that terminal listens (F-174-T02) | First version, once terminals exist |
| An app of the Apps page | Its registration (F-265-T03) and the state Running | Later, section 6 |
| A website, or an address someone types, a page, a message or an agent names | Never | Not in this design |

Which jobs can have one follows from the [app contract](app-contract.md)'s measurements of 2026-12-22 (it lands with
#2435): a Claude job's own server can be reached. A Codex job cannot start one, an Antigravity job's cannot be reached,
and EVA's classes take no incoming connection. Those jobs show no Preview button.

A dev server that the owner started outside NERV is not in the list. He opens it in his browser, or starts it in a NERV
terminal.

## 2. How NERV learns the address

- When the window opens, and only then, NERV asks the system which local ports have a listener (`lsof`), and keeps those
  whose process descends from the job or terminal. A process is known by its id and its start time, since ids are reused.
- Nothing the job writes counts: not its output, not a file, not a port it names. A process that has cut itself loose from
  the job is not found, and is not shown.
- Never offered: NERV's own ports as configured, the fixed ports of the app contract, the port of a registered app, and a
  port below 1024.
- With several ports the owner picks: "Port 5173, node, in the job F-900-T02".
- The check is made again for each new connection. If another process has the port, the connection is refused and the
  preview closes.

## 3. The box

Two things together: a frame that may do little, and a door in front of the dev server that the browser cannot go around.

**Why a door.** The dev server decides its own headers, so it cannot be trusted to limit its page. Without limits the page
would gain what the job's sandbox denies: the owner's browser, with the internet and every local port behind it.

**The door** is a small process of its own, started by NERV when the first preview opens and ended with the last.

- It listens on one fixed port of 127.0.0.1 and connects only to the ports NERV gave it. It has its own sandbox: no files,
  no outside network. It holds no NERV token and never asks NERV anything.
- Each opening gets a random name, 128 bits, under `nerv-preview.localhost`. The name is the page's origin, so it shares
  no storage with NERV (another host and another port), with an app or with an earlier preview. It ends with the window.
- It answers only a request with a living name as `Host`, and only for a frame: a request for a whole tab
  (`Sec-Fetch-Dest: document`) is refused, so that the page never runs outside the frame.
- It adds this policy to every answer, beside the server's own, so both apply: everything from `'self'` only (scripts,
  styles and pictures also inline, `data:` or `blob:`), `connect-src 'self'`, `form-action 'self'`, `frame-src 'self'`,
  `object-src 'none'`, `webrtc 'block'`, and `frame-ancestors` with NERV's local address alone.
- It passes web sockets to the same port (the page reloads itself after a change), follows no redirect itself, and
  rewrites one only when it points to that same server. It refuses service workers and turns DNS prefetch off.

**The frame** in NERV's page has `sandbox="allow-scripts allow-same-origin allow-forms"`, an `allow` list that denies
camera, microphone, position, clipboard, full screen and the rest, and no referrer. So: no pop-ups, no downloads, no
dialogs, no change of the NERV page around it. `allow-same-origin` is safe only because the origin is never NERV's own; dev
servers need it for their script modules and storage. A test fails if the two are ever equal.

**NERV's page** gets one new line in its policy: `frame-src` with the door's names and nothing else. The browser applies it
also when the page in the frame tries to go elsewhere, or is redirected. `frame-ancestors 'none'` stays, so NERV itself is
never in a frame. NERV sends the frame no message and listens to none.

**So that it cannot pass for NERV**: the window's title bar says "Preview", the job and the port, in NERV's own text,
outside the frame. Sign-in, approvals and questions never show in a window like this, and the page says so on first use.

## 4. What the shown page cannot reach

| Thing | What stops it |
|---|---|
| NERV's API | `connect-src 'self'`. Without it: NERV's token travels in a header the page does not have, NERV gives other origins no right to read, and refuses form posts to its sign-in |
| NERV's sign-in and storage | Another origin. NERV uses no cookie, which matters: browsers send cookies to every port of a host |
| The owner's apps and other local ports | The door's policy for the page, `frame-src` for the frame, and the door's own list |
| The internet | The same policy. This is also what keeps the job from sending out, through the owner's browser, what its sandbox keeps in |
| Files, camera, clipboard, notifications | The frame's rights |
| The owner's other devices | Local only; the door is never served on Tailscale |

The dev server itself is not in this table. It is a process of the job or terminal and reaches what that already can; the
app contract names those limits (a Claude job can reach local ports). The preview adds nothing to them.

## 5. Phone, other bases, and the end

- **Paired phone.** 127.0.0.1 on the phone is the phone. The window says "The preview works on the Mac". A way over
  Tailscale would publish unread code to the network; that would be a design of its own.
- **NERV opened on the Mac by its Tailscale address**: the same words, with the local address to open.
- **Another base.** A preview belongs to the base that runs the job. NERV-01 never shows a page of NERV-02.
- **The end.** When the job or terminal ends, is stopped, or the window closes, the name dies first, then its open
  connections. The window keeps its place and says "The job has ended". A NERV restart or update ends every preview.
- **Limits.** Two previews at once. A page that freezes can be ended from the title bar, which is NERV's.
- **Ledger.** Opened and closed, with job and port. No address inside the page and no content.

## 6. The owner's own apps, later

An installed app is code the owner chose, and its server refuses changes from another origin, so it cannot stand behind the
door. It would be framed from its own address. The app contract today forbids any frame (`frame-ancestors 'none'`) and says
what to do if that changes: each app names NERV's one local address there. So it needs a change of the contract, a review,
and a step in each app's project. Until then, Open keeps using a tab.

## 7. Attacks it is tested against

Each is a test with an invented hostile dev server, in a real browser. It has to fail with the protection taken away.

1. The page asks NERV's API, reads its answer, or posts a form to it.
2. The page reads NERV's storage, or `window.parent`.
3. The page asks a second local server, by fetch, picture, form, web socket and frame.
4. The page sends data to an outside address: fetch, picture, beacon, form, style, prefetch, DNS prefetch, WebRTC.
5. The page moves its own frame to NERV, to an app or to a website, by script, link, `<meta>` and a server redirect.
6. The page moves or closes the NERV page around it, opens a window, or starts a download.
7. The page takes the keyboard while the owner types in a terminal next to it. The browser may allow that, so NERV's page
   takes the focus back unless the owner pressed in the frame.
8. A website in another tab, and a name that points to 127.0.0.1 (DNS rebinding), ask the door.
9. The page's address is opened as a whole tab, during the preview and after it.
10. The job's server ends and another process takes its port, also between the check and the connection.
11. The job prints or writes "preview at 127.0.0.1:4317", or listens as a process that is not the job's.
12. The server sends its own weaker policy, removes the door's, or sets a cookie for `localhost`.
13. The page registers a service worker, and a new preview opens after it.
14. The page draws a NERV sign-in or approval. No test proves this one; the title bar and the rule in section 3 answer it.
15. A server that answers without end, or opens thousands of connections: the door has limits, and NERV stays quick.

## 8. What is not known yet

To try first, with a throwaway page, before the rest is built:

- Safari with names under `localhost`, and with `connect-src 'self'` for web sockets. If the names do not work there, the
  preview is for Chrome only, and says so.
- `webrtc 'block'`: known in Chrome's engine only. Where it is missing, WebRTC is a way out, and the review decides whether
  that browser gets a preview.
- Whether taking the focus back is quick enough that no key reaches the frame.
- Angular's and Vite's dev servers behind the door: `Host` check, reload after a change, addresses written out in full.

## 9. Building it, after the owner's yes

| Part | Hours |
|---|---|
| The trial of section 8, answers written here | 1 |
| The door, how it learns the port, its sandbox, attacks 3 to 5 and 8 to 15 | 4.5 |
| The window: list, title bar, words, phone, the end; attacks 1, 2, 6, 7 | 2.5 |
| Security review of the code, and its fixes | 1 |

About 9 hours of agent work. The steps get their numbers after the yes. The window needs F-174-T03; terminals as a source
need F-174-T02. F-234-T01 (MCP App pages in chat) meets the same questions: one frame part and one policy for both.

## Questions for the owner

1. After the picture: build it as described?
2. A page that loads fonts, maps or data from the internet shows with holes in the first version. Is that good enough to be
   useful? The other choice is a list of allowed addresses per project, which you would keep. Recommended: start without.
