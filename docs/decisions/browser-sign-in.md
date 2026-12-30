# A browser stays signed in for 30 days

Status: **decided** by the owner, 2026-12-30. Built by F-130-T59.

Asked: "Shall I make NERV remember your sign-in for 30 days in each browser where you sign in, renewed whenever you use it?" Answer: "yes, 30 days, renewed when i use it / and i open with nerv open (will open default), nerv open chrome, nerv open firefox etc."

## What the owner gets

- Sign in once in each browser, with `nerv open` or the pasted token. After that a new tab, a bookmark or the typed address opens NERV signed in.
- 30 days from the last use. A page asks for a new session at least every 12 hours while it is used, and each time the 30 days start again; so the count starts at most 12 hours before the very last use.
- **Sign out** (Settings, "Signed-in browsers") ends it at once in every tab of that browser. Another browser is revoked in the same list, or with `nerv devices revoke`. `nerv sessions revoke` ends all of them. A changed admin token does too.
- Each address counts by itself: this Mac's own address and its Tailscale address are two sign-ins. `localhost` leads to `127.0.0.1`, so those two are one.
- Other devices sign in for themselves. A paired phone stays as it is (90 days, F-118).

## What it exposes

Whoever sits at the unlocked Mac can open NERV in that browser, and so can a malicious browser extension that may read pages. Before, they needed a tab that was still open. They get what a dashboard session may do, the Coding page's terminals included. That is what the owner accepted.

## How it is kept

The credential has two halves of 128 bits; NERV wants both.

| Half | Where | Who can read it |
|---|---|---|
| One | A cookie: `HttpOnly`, `SameSite=Strict`, for this host only, sent only to `/api/session/`, `Secure` where the address is https | The browser. No script, not NERV's own either |
| Two | `localStorage` of NERV's own address, port included | Scripts of NERV's own pages |

It opens nothing by itself. `POST /api/session/resume` swaps it for the 12-hour dashboard session of before, which a tab still keeps in its `sessionStorage`.

Why two halves:

- **A cookie alone** goes to every port of the host. The owner's other apps run on `127.0.0.1` too, and each of them would be handed a working 30-day sign-in.
- **`localStorage` alone** keeps the ports apart, but one injected script could carry a 30-day sign-in away.
- **Both**: another app gets a cookie that is useless without the page's half, and a script gets a half that is useless without the cookie. An injected script could still act while its page is open, as today.
- A key pair that the browser never gives out would be as good, but works only on https and this machine's own address, and is more code.

Handing the session from tab to tab was planned first and is not built: it needs a tab that is still open, and this makes it unnecessary.

## Rules

- NERV keeps a hash only, in `browsers.json` beside `devices.json`, bound to the admin token as those are. The file is new: no released file or table changes its form in a way an older NERV cannot read. It lasts through restarts and updates.
- Only a login code or the admin token makes one. A dashboard session cannot, so a stolen 12-hour session does not become 30 days. A paired device cannot either.
- The page asks for it; a program that swaps a login code without asking gets a session and nothing more.
- Another site or another port cannot use, renew or end it: JSON only, the `Origin` must be the very address asked, and `Sec-Fetch-Site`, where the browser sends it, must be `same-origin`.
- A refused try counts in the failures that limit pairing codes. A right credential is never held up by them, so nobody can lock the owner out.
- Every session it opens carries its mark. Revoking it ends those sessions at once.
- At most 20 browsers; a new one takes the place of the one unused the longest.
- Nothing of it is in an address, a log or an error.

## Not certain

Safari removes what scripts stored for a site after 7 days of Safari use without a visit to that site. If it does so for this address, Safari asks again after such a week. Not tried.
