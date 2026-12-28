# How the phone learns each base's dashboard address and checks it is up (F-163-T05)

Status: **accepted** (owner, chat, 2026-12-21; F-163-T06): option A, and the switch is only offered, never automatic; see "Owner answers". Proposed 2026-12-06. Reviewed in a fresh context (design reviewer, 2026-12-06): no blocker; its fixes are written in (the existing `/api/bases`, first-hand heartbeat field, the existing address resolver, https only, `/api/alive` placement and headers, installed-PWA limits, accepted risks). Built by F-163-T01 (PWA base fallback and base switcher, #2247).

## Problem

The installed PWA lives on one origin (one base's `phone.url`, B-128, or its tailnet name over HTTPS). The Kaji registry knows each base's **Kaji line** address (a Tailscale IP and port), not the address its **dashboard** is served at. Another base is another origin, with its own sign-in and pairing. F-163-T01 needs, without guessing and without exposing a base: (1) the known bases' dashboard addresses, (2) a way to see whether one is up before switching, (3) a switch that never carries one base's credential to another.

## 1. Where the dashboard addresses come from

| Option | How | For | Against |
|---|---|---|---|
| **A. Announced over the Kaji line (recommended)** | Each base adds its dashboard origin to the heartbeat it already sends over a request signed with its key (`src/kaji-link.ts`); the address is the one `src/cli-commands.ts` already resolves (`phone.url`, else the tailnet name), no second lookup. The receiver validates it with `validatePhone` / `pairingBase` (`src/config.ts`) and keeps it first-hand in memory like the heard offers and pilots (not a Gehirn registry record). The existing authenticated `GET /api/bases` (`src/server.ts`, `store.bases()`) gains an optional `dashboard` field per entry, which a paired device reads | Signed first-hand by the sending base, follows a base that moves; nothing typed twice | An optional heartbeat field (older bases have none and are listed without an address); a test across both sides: sender, receiver, `/api/bases` |
| B. A list in each base's config | `bases: [{ id, url }]` typed on every base | No contract change | Typed N times, drifts, no signature |
| C. The phone remembers each origin it was paired on | Local storage per device | No server change | Knows only bases already paired on that device; nothing for a new one |

Recommendation: **A**, with C as the phone's cache (the last list it read, for when its own base is off). Only `https:` dashboard origins are offered as switchable: an HTTPS PWA cannot fetch an `http://` base (mixed content), so such a base is listed as not reachable from the phone.

## 2. Checking a base is up without a credential

Each base answers, before its authentication gate (`src/server.ts`), an **unauthenticated** `GET /api/alive` with `{ "ok": true, "base": "NERV-02" }` (its public id only, no name, version, load or anything else), `Cache-Control: no-store`, `Vary: Origin`, and `Access-Control-Allow-Origin` set only to the **known bases' dashboard origins** from the same `/api/bases` list (never `*`); no cookies or credentials accepted on it (`credentials: 'omit'` on the fetch, `Access-Control-Allow-Credentials` never sent). It is a simple GET, so there is no preflight and OPTIONS is not handled. The origin allowlist stops another page reading the reply, not the request itself; harmless, since the reply reveals only the base id, which the tailnet already reveals by answering on that address. Accepted risks: the reply is unsigned, so a server at a listed address could claim a base id and pass the up check (the address itself came from a signed heartbeat, and no credential moves on a switch); since B-287 the listener refuses a Host it does not serve (421 before routing: loopback, IP literals, `phone.url` and this machine's tailnet name pass), so a DNS-rebinding name cannot reach this endpoint either. The PWA fetches it with a 3-second timeout; a failure or another `base` id reads "off". The PWA's service worker never caches it (`ngsw-bypass`).

Alternative considered: an image or `no-cors` probe (no server change) — rejected because it cannot tell a NERV base from any other server at that address.

As built (#2247, after its security review of 2026-12-22):

- **Which addresses are accepted.** Only a plain https origin: lowercase host names, at most a plain port, no wildcard, separator, credential or path. A base may announce only its own address, in this base's tailnet: `tailscale status` must give that name the address the base is enrolled with. Anything else is refused, and logged at most once per hour for each base and reason. So a base whose `phone.url` is not its tailnet name cannot be switched to, and a base that cannot ask Tailscale accepts no new address.
- **Kept on disk.** The last accepted address of each enrolled base is in `base-dashboards.json` in the data home (mode 0600), and removed when the base is revoked or enrolled with another key. Whose it is, is checked again whenever the base announces an address, with Tailscale's answer of at most a minute ago: a kept address that is no longer the base's own, or not in this tailnet, is dropped at once; it stays when Tailscale cannot be asked. When the file is read, and where the header is written, only the form of the address is checked again. So the address of a base that is silent is not checked again until it speaks: if its tailnet name goes to another machine meanwhile, the page may still contact that name (no credential is sent, and an answer with another base id reads as off). Without it, a base restarted while the phone's own base is off would not know the page that asks it.
- **What the page may contact.** The Content-Security-Policy names the known bases only, never the whole tailnet; each address is checked again where the header is written.
- **Limit: a newly added base.** The phone keeps the page with the header it was cached with. The page puts the current header in that cache each time it is loaded and signed in while its base is on. So a base added since is offered only after the page has been loaded again with the phone's own base on. A revoke works the same way: this base stops naming the revoked base when it next reads the registry (within about 10 seconds of a page load or a heartbeat), but a phone keeps the old header, and its cached list, until its next signed-in load.
- **Never waiting.** Both answers without a credential use the last known list; the registry is read behind them, at most once in 10 seconds. When the registry fails, `/api/alive` still answers with the base's own id.

Accepted risks. A script injected into the page can send what the page can read, the owner's data and the session included, to any of the named bases, and read what they answer to that origin. The policy is no full barrier either: `connect-src` does not stop such a script from navigating the page to any address with data in it, so the protection against injection stays `script-src 'self'` and escaping. The header also shows the other bases' addresses to anyone who can load the page, before any sign-in: every device in the tailnet that reaches this base (or beyond it, if the owner publishes the dashboard further).

## 3. A switch is a navigation, never a credential hand-off

Choosing another base in the switcher navigates the page to that base's own origin. That origin has its own session; if the phone is not paired there, it shows that base's normal pairing (a login code from that base's own admin, F-039). No token, session or pairing ticket from the current base is sent to the other one, in the URL or otherwise. The remembered choice (per device) is only the chosen base id; the fallback on start ("my base is off, the first reachable one is X") offers the switch with the reason and never switches by itself (owner, 2026-12-21).

Limits of an installed PWA: on iOS and Android, opening another origin from an installed app usually shows it in an in-app browser, not in the app; each base the owner wants as an app is installed separately from its own origin. When the home base is off, the fallback screen can only come from the service worker's cached shell and the cached base list. F-163-T01's acceptance names both.

**Amended 2026-12-28 (F-163-T10).** The owner, after opening another base from the menu and meeting its sign-in: "but i
should be able to switch bases from menu".

- **The page is kept.** A switch opens the same page there: Coding opens Coding. Only the page's name goes along, from a
  fixed list. A job, a window or anything else of this base does not, and no credential does.
- **The sign-in is not passed on.** It was considered that one base asks another for a sign-in for the owner. It is
  refused: the other base would have only the asking base's word that the owner wants it, so each base would hold the
  owner's access to all the others. Today no base has that, and a fault on one stays there. So each base goes on checking
  the owner itself.
- **Open:** how the owner signs in less often on each base. It is his to choose; nothing is built.

## Answers for F-163-T01

- Addresses: `GET /api/bases` on the current base (option A), cached on the phone.
- Up check: unauthenticated `GET /api/alive` with CORS limited to known base origins, no credentials, the base id only.
- Switch: a navigation to the same page at the other base's origin, and its own sign-in.

## Owner answers (2026-12-21, chat; F-163-T06)

1. Approve option A (each base announces its dashboard address over the Kaji line)? **Yes.** Each base announces its dashboard origin in its signed Kaji heartbeat; `GET /api/bases` gains the optional `dashboard` field; the phone caches the list it last read (option C as the cache).
2. When the phone's base is off, switch to the first reachable base by itself, or only offer the switch? **Offer the switch** ("NERV-01 is off, NERV-02 is up" and a button); the PWA never switches by itself.
