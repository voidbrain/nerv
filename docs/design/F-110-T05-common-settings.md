# F-110-T05: common settings contract

Fresh-context security design review, 2026-12-16 night run, read on origin/main only. It settles the contract before F-110-T05 is built. The four owner questions at the end are open; build after the owner answers them.

## Contract

1. **Who signs:** only the current main base (`registry.main()`), and only while `mainEpoch() >= 1`. With a legacy main that has no epoch, common settings stay off until `kaji adopt`. Any other sender gets 403.
2. **Record:** `{v:1, kind:'common-settings', root:keyIdentity(root), issuer, issuerKey, coordinatorEpoch, seq, issued, values}`, signed with the main's base key over `canonical(body)`. The record and its signature are stored. `values` is the full common set, not a difference.
3. **Checks on receipt, every time:**
   - the signature verifies against `issuerKey`;
   - `issuerKey` is the enrolled key of `issuer`;
   - `issuer === main()`;
   - `coordinatorEpoch === mainEpoch()`;
   - `root` is the pinned root;
   - every key is on the allow-list and passes the existing validators.

   Any unknown key refuses the whole record.
4. **Replay:** a record is accepted only when `(coordinatorEpoch, seq)` is strictly greater than the stored pair.
   - The same pair with the same body answers `known`. Anything lower answers 409 `stale_settings`.
   - Stored in SQLite as `common_settings(id=1, epoch, seq, issuer, issuer_key, body, signature, received)`, so the order outlives restarts. The in-memory `Nonces` cache does not.
5. **A newer epoch always wins:** a new main's seq 1 beats an old main's seq 99.
6. **Delivery:** main sends `POST /kaji/settings` to each peer when a setting changes. Heartbeats carry `{epoch, seq}`, and a base that is behind pulls with `GET /kaji/settings`. A pulled record goes through the same checks as item 3.
7. **Overrides:** stored as `settings_override(key PK, value, set_at)`, written only by this base's own dashboard or API.
   - The value in force is the override, then the common value, then the code default.
   - `PUT /api/settings/schedule` and `POST /api/update/policy` become override writes.
   - Common values are written by a separate route on main.
8. **The sender** builds `values` only from the common table plus the owner's edit, never from the values in force or from config.json. So an override is never sent as common.
9. **Revoked or unlinked bases:**
   - Item 3 runs again when a queued record is applied, so a queued record from a revoked issuer is refused.
   - Values it set earlier stay in force, marked "from revoked base X", until main sends new ones. Nothing is rolled back automatically.
10. **Allow-list:** anything not listed is refused.
    - Allowed: `updatePolicy.schedule.{mode,checkHour,applyHour,quietFrom,quietUntil}`, `brief.at`, `timeZone`, `channelFreshSeconds`.
    - Never common: tokens, keys and the key store; `updatePolicy.enabled`; `syncThreshold` and anything else in scrolls.json; tool grants, offers, seats and the EVA level; paths.
11. **What the owner sees:**
    - There is no approval card on the bases that receive a change.
    - Each applied record writes one line to the receiving base's log.
    - The dashboard marks each setting "common" or "this base", with its issuer and seq.
12. **Regression tests** (test/common-settings.test.ts, two linked bases in-process):
    - (a) a change on main reaches B, signed;
    - (b) an override wins on B only, and main's next record never carries it;
    - (c) a record that is unsigned, has a bad signature, or is signed by a linked non-main base is refused;
    - (d) an older seq, or the same seq with different values, is refused, also after a restart;
    - (e) the old main's record after a relocation is refused, and the new main's seq 1 is accepted;
    - (f) a revoked issuer's queued record is refused, and its earlier values stay marked;
    - (g) a key outside the allow-list refuses the whole record;
    - (h) an invalid value is refused;
    - (i) a lagging base catches up by pulling.

## Where existing Kaji code is weaker than this contract

- **Request replay:** protection is an in-memory nonce cache with 120 s of allowed clock difference, so it is open again for about 2 minutes after a restart. Item 4 closes this gap for settings.
- **The request signature does not name the receiving base**, so a request sent to one base can be replayed to another. This is harmless here only because the record is the same for every base and is applied once, in order.
- **Signatures on requests are not stored**, so they cannot be checked again later. That is why the settings record carries its own signature.
- **Two legacy `kaji main` records share epoch 0**, so their order is ambiguous. That is why common settings need an epoch of 1 or more.
- **config.json is written in place**, with no rename and no lock, so two writes at once can lose one of them. Keep the common and override state in SQLite.

## Open owner questions (recommendation first)

1. Only the main base may change settings for every base? Recommended: yes.
2. A revoked base's earlier settings stay, marked, until main sends new ones? Recommended: yes, they stay.
3. No approval card when a common change arrives, only a log line and the "common" mark? Recommended: yes, no card.
4. Sync Ratio threshold and the auto-update on/off switch stay set on each base, never common? Recommended: yes.

## Built (2026-12-16, Queue QA8)

The owner answered the four questions as recommended (2026-12-16, PR #1827). Built to the contract, with these refinements:

- **The update schedule is one value.** Its five fields (`mode`, `checkHour`, `applyHour`, `quietFrom`, `quietUntil`) travel as `updatePolicy.schedule`, because they are validated together: an apply hour inside the no-apply window is refused.
- **config.json is the layer below.** The value in force is this base's override, then the common value, then config.json or the code default. The state stays in SQLite; after every change the service writes the values in force to `settings-in-force.json` in the data home (replaced whole by rename), and `readConfig` applies that file in every process: the service, the model process (at its start and on Reload models, as for config.json) and the CLI. A base started without a Kaji root removes the file.
- **An override is written only for a changed value.** The Settings form sends every field on Apply; a field equal to the value in force pins nothing. Clearing an override is F-110-T09.
- **Who may push, who may be pulled from.** `POST /kaji/settings` also needs the sending base to be main. `GET /kaji/settings` answers any enrolled base, since the record carries the main base's signature and the puller checks it again.
- **Known limit after a relocation.** The new main's first record at the new epoch starts from the common values it holds. If it was behind the old main (it holds seq 3 while others hold seq 7), that first record carries the older values to every base, and a record of the old epoch can no longer be pulled (item 3 needs the current epoch). The owner sees the values and seq in Settings; a common edit on the new main sets them again. Found by the fresh-context review, 2026-12-16; accepted as a known limit for the owner's check rather than a pull of old-epoch records, which item 3 refuses on purpose.
- **Review fixes (2026-12-16).** One main check shared with the registry (`mainOf` in src/kaji.ts); a malformed push answers 400; pushes go to every base at once; the second SQLite connection waits at most 1 s; a genuine main record pushed by a non-main base is refused for its sender (tested).
