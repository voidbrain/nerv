# F-234-T01 design review (fresh context)

Date: 2026-12-28. Reviewer: a read-only helper started with no context but the files named in its brief (the note, the F-234 and F-131 records, the Coding preview and tainted-reads decisions). It was not told the author's conclusions.

Verdict on the first draft: not ready. Three blocking findings, five to tighten. The note [docs/design/F-234-T01.md](../design/F-234-T01.md) was changed for each; what changed:

| Finding | Severity | Change |
|---|---|---|
| A `srcdoc` frame inherits the parent's policy; a `<meta>` policy is fragile | Blocking | The page is served from a one-time NERV route with a real `Content-Security-Policy` header including `sandbox`; no `srcdoc` (section 2) |
| `frame-src about:` is not a real source | Blocking | The parent gains `frame-src 'self'` only, pinned by a test and a real-browser check (section 2) |
| WebRTC hole accepted on an unmeasured "smaller" claim; contradicts "every browser that follows CSP" | Blocking | The claim is withdrawn, F-174-T52 named as a dependency, the per-server switch and the first-use warning made part of T02's acceptance (section 5, 7) |
| `event.origin` is `"null"` for every sandboxed frame | Should fix | Sender checked by `event.source` against a map of card to window; `targetOrigin "*"` stated; data sent only after `ready` (section 3) |
| The tool gate takes page-chosen arguments, unlike F-131 | Should fix | Server and tool bound to the card, arguments checked against the tool's schema and 8 KiB, result goes back to the page only (section 3) |
| Taint by showing a page | Should fix | Stated: the result that opened the page taints, a page's calls do not add chat text (section 3) |
| genUI rule gaps (MIME type, several resources, malformed surface) | Should fix | `text/html;profile=mcp-app` only, the resource the metadata names, Bricks error never replaced by a page (section 2) |
| Size, CPU, missing tags, phone | Should fix | Bytes defined, result limit 256 KiB, Stop button, more hostile tags, `object-src`, `base-uri`, `worker-src` in the policy, phone needs nothing more |
| Wording: `window.parent`, "second unknown message ends it" vs "dropped", untestable byte-order sentence | Nit | Reworded; the byte-order rule is gone with `srcdoc` |

Not done by this review: no browser was run; the Chrome and Safari behaviour of the policy and `frame-src 'self'` is a check T02 must make.
