# An image for a recipe or a Hobo place: from chat or from Openverse (F-143-T01)

Status: **proposed** (2026-12-09). The owner's idea, 2026-11-26 in chat: "in future I will be able to recover a recipe
or a hobo place, say it was without image, I will be able to put it in chat and tell to use that, or to find some on
the web, propose (using genUI?) and save the accepted." **Owner decision, 2026-11-26 in chat** (relayed by the
coordinator): "start with Openverse, stay free". Nothing here is built yet.

## The flow

1. **Find the item** (F-143-T03). "la ricetta del ragù non ha foto" / "the ragù recipe has no photo": a recipe from
   NERV's cooking pack, or a Hobo place through Hobo's read tools (hobo:F-011). Several matches ask which one; none
   says so. Nothing is guessed.
2. **Choose the source.**
   - **"usa questa"** / "use this" (F-143-T04): the image the owner sends in the same message, or the last one they
     sent in this conversation (within an hour). No image: one question.
   - **"trovane qualcuna"** / "find some" (F-143-T05): up to 6 candidates from Openverse (below), searched with the
     item's name in the owner's language and then in English when Italian finds fewer than 3.
3. **Propose** (F-143-T06): the candidates appear in an image-choice surface (🧱 bricks:F-013, the genUI catalogue).
   Each shows its thumbnail, author and licence. The owner picks one or none.
4. **Save after approval** (F-143-T07). The pick is an owner action through the gate (`Ledger.propose` and
   `Ledger.authorize`), with the item, the source and the licence on the card. Only then is the full image downloaded
   and saved. **Never auto-saved**: no image is attached without the owner's pick and approval, also when exactly one
   candidate is found.

Every model-facing part (finding the item, reading "usa questa" and "trovane qualcuna", the replies) works in
Italian and English, with Gauntlet cases in both (F-143-T08).

## Who stores what

| Item | Where the image goes |
|---|---|
| Recipe | NERV's photos (`src/photos.ts`, `ownerKind: 'recipe'`), under the existing limits: 5 MiB, JPEG, PNG or WebP, checked by its bytes (`validatePhotoBuffer`) |
| Hobo place | Hobo, through its set-image tool (hobo:F-018). NERV sends the bytes and the attribution and keeps no copy. Until that tool exists, a place cannot get an image and NERV says so |

For a web image NERV records with the photo: the source page URL, the licence and its URL, the author and the
attribution line Openverse gives. `saved_photos` gains these as nullable columns (a migration in F-143-T07); a photo
the owner sent has none. Wherever the photo is shown, its attribution is shown with it.

## The Openverse source (F-143-T02)

NERV had no web search before: `src/egress-proxy.ts` only filters outbound requests. The new client:

- Calls the Openverse images API (`api.openverse.org`) with the query, a page size of 6 and a licence filter, through
  the egress proxy. It starts without credentials; Openverse's free registered client credentials, if the owner adds
  them, raise its rate limit. A 429 says "Openverse is busy, try again later", never a retry loop.
- **Licences:** all Creative Commons licences and the public-domain marks are allowed; the result's licence is
  recorded as given and shown on the card. "No derivatives" licences are allowed because NERV stores the image
  unchanged (a resize for a thumbnail is not published).
- **Taint:** search results, titles and captions are outside data (tainted). They never become instructions, and a
  sortie that read them is tainted like any other outside read.
- **Thumbnails:** fetched once through the egress proxy and served from NERV's own origin for the surface, kept in
  memory for at most 30 minutes; the surface never carries a third-party URL (no tracking, works behind the
  dashboard's content policy).
- **Full image:** downloaded only after the owner's approval, through the egress proxy, refused over 5 MiB or when
  its bytes are not JPEG, PNG or WebP.

No paid provider: Brave and others are out of scope unless the owner revisits; Google Custom Search shuts down on
2027-01-01 and Bing image search is retired, so neither is an option.

## Open questions for the owner

1. Allow "no derivatives" Creative Commons images (stored unchanged)? Recommended: yes.
2. Stay without Openverse credentials, accepting its lower anonymous rate limit? Recommended: yes, for now.

## Reconsider when

Openverse's API terms or limits change, the owner wants a paid provider, or Hobo stores images another way.
