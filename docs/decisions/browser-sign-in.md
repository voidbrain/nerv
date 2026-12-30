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
| Two | `localStorage` of NERV's own address, port included. Each renewal replaces it | Scripts of NERV's own pages |

It opens nothing by itself. `POST /api/session/resume` swaps it for the 12-hour dashboard session of before, which a tab still keeps in its `sessionStorage`.

Why two halves:

- **A cookie alone** goes to every port of the host. The owner's other apps run on `127.0.0.1` too, and each of them would be handed a working 30-day sign-in.
- **`localStorage` alone** keeps the ports apart, but one injected script could carry a 30-day sign-in away.
- **Both**: another app gets a cookie that is useless without the page's half, and a script gets a half that is useless without the cookie. An injected script could still act while its page is open, as today.
- A key pair that the browser never gives out would be as good, but works only on https and this machine's own address, and is more code.

Handing the session from tab to tab was planned first and is not built: it needs a tab that is still open, and this makes it unnecessary.

## The page's half is replaced at each renewal

- A part of it stays, and says which sign-in it is of. The rest is a count and random bits, and each renewal replaces it.
- **One that was replaced before and comes back ends the sign-in, with every session of it.** The page says so, and NERV's inbox tells the owner. This notices a second holder of a sign-in; it does not keep one out from the start. It is noticed at a renewal, not at once, and only once both have renewed.
- **Tabs that ask at the same moment** still hold the one that was just replaced. It is taken for one minute more, for a session only, and is not replaced from there.
- **An answer that never came** signs nobody out. The page keeps the next half before it asks for it, and asks the same again, however late. After such a gap the half is replaced once more.
- The count only goes up, so no request can bring an earlier half back into use.
- Where NERV cannot write the new half to its file, the one before goes on counting.
- **A crash signs nobody out.** A browser writes what a page keeps to disk a little later, so one that crashes just after a renewal starts again with the half of before. That one stays good until the new one is used, or until the page says that it keeps the new one, two minutes after the renewal. Taking it ends the other sessions of this sign-in, so each tab renews at once. The rule above holds here too: whoever renews second ends the sign-in.
- **It can still sign the owner out by mistake** when several tabs renewed in the moments before a crash, or when a browser profile is put back from a backup. He then signs in once more with `nerv open`; the message names the crash.

## Rules

- NERV keeps a hash only, in `browsers.json` beside `devices.json`, bound to the admin token as those are. The file is new: no released file or table changes its form in a way an older NERV cannot read. It lasts through restarts and updates.
- Only a login code or the admin token makes one. A dashboard session or a paired device cannot. A dashboard session can still pair a device, as before; that one shows in the list of paired devices and is revoked there.
- A tab where the admin token was pasted goes on with an ordinary session and lets the token go, so Sign out and Revoke end that tab too. Where the browser could not be signed in, the token stays in that tab's memory until it is closed or reloaded, and the page says so.
- A login code that was used before is said on the page, also where the browser is signed in anyway.
- Sign out ends the sign-in of the tab and the one the browser holds now, when they differ. A new sign-in of the same browser takes the place of the one before.
- The page asks for it; a program that swaps a login code without asking gets a session and nothing more.
- Another site or another port cannot use, renew or end it: JSON only, the `Origin` must be the very address asked, and `Sec-Fetch-Site`, where the browser sends it, must be `same-origin`.
- A refused try counts in the failures that limit pairing codes. A right credential is never held up by them, so nobody can lock the owner out.
- Every session it opens carries its mark. Revoking it ends those sessions at once.
- A new sign-in that finds another one of the same browser name says so in one line, with both addresses and Revoke for the older one. The same browser that comes back after Sign out, Revoke, 30 days or a lost half finds none, so nothing is said. This Mac's own address and its Tailscale address are two entries; the list shows the address of each.
- At most 20 browsers; a new one takes the place of the one unused the longest.
- Nothing of it is in an address, a log or an error.

## Not certain

Safari removes what scripts stored for a site after 7 days of Safari use without a visit to that site. If it does so for this address, Safari asks again after such a week. Not tried.
