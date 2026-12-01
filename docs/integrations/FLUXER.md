# Fluxer integration guide

## Verified installation

Recheck version-specific behavior after server upgrades. See the dated [REST, Gateway, Daily and Market](../verification/2026-11-30-fluxer.md) and [Chase](../verification/2026-12-01-chase.md) records for the verified installation.

## Gateway heartbeat and recovery

The Reporter takes the heartbeat interval from Hello and answers server heartbeat requests immediately. It allows up to 15 seconds for an ACK from the first outstanding heartbeat, independently of the periodic send schedule. If the deadline expires, it logs `heartbeat_ack_timeout`, closes with `4000`, and tries to resume from the last processed sequence. A server close with `4009` appears as `close_4009` and also allows a Resume attempt while the session is eligible. `resumed` confirms that the Gateway session recovered. Command reply delivery is tracked in the delivery journal. [Fluxer Gateway protocol](https://docs.fluxer.com/gateway/overview/#heartbeats) · [Fluxer close codes](https://docs.fluxer.com/gateway/opcodes-and-close-codes/#close-codes)

## Delivery and permissions

- The bot uses `VIEW_CHANNEL`, `SEND_MESSAGES`, `EMBED_LINKS`, `ATTACH_FILES` and `READ_MESSAGE_HISTORY`. Add `PIN_MESSAGES` where pinning is needed. The author can edit and delete its own messages. [Fluxer permissions](https://docs.fluxer.com/http-api/permissions/) · [Message routes](https://docs.fluxer.com/http-api/messages/)
- Grant `MANAGE_MESSAGES` in the Market channel for completed command cleanup. The bot checks the stored destination, the original command's author, and its current content before deletion. [Fluxer message deletion](https://docs.fluxer.com/http-api/messages/#delete-message)
- REST uses the configured public base and Bot authentication. Requests have an eight-second timeout. Reads retry transient failures and requests respect route, global and slowmode cooldowns. Mutations can retry a definitive rate-limit refusal within the request budget. A timed-out or failed write can be ambiguous. [Fluxer rate limits](https://docs.fluxer.com/topics/rate-limits/)
- The `fluxer_delivery` journal in `market.sqlite` scopes each intent by API base and bot ID. It stores the destination, payload hash, nonce, original eligibility deadline and eventual message ID and delivery time. A send is marked `unknown` immediately before network I/O. The first embed footer or final content line contains the stable marker also used after edits.
- Reconciliation checks up to 20 unresolved deliveries and up to three pages of 50 recent messages per pass. It requires a unique marker in a message from the authenticated bot. Missing or duplicated markers leave the outcome `unknown`. For a known message, only an explicit `UNKNOWN_MESSAGE` with verified effective history access and a repeated 404 can establish absence. A network failure, forbidden response or ambiguous history result preserves the journal entry.
- If the installed server's nonce behavior and window are verified, set `FLUXER_NONCE_VERIFIED_VERSION` to that build. A repeated eligible intent can retry the identical payload and nonce only when the configured build was observed for the first attempt and still matches. The retry deadline leaves a 10-second margin inside the documented five-minute window. Keep the setting unset when the installed build or window is unknown. Exactly-once delivery remains limited by server nonce behavior and the messages visible in bounded history. [Fluxer nonce contract](https://docs.fluxer.com/http-api/messages/#create-message)
- Every create and edit supplies an empty mention allowlist. The formatting helper escapes untrusted text before incorporating it into Markdown. Chase uploads the new ordinary PNG via multipart PATCH while retaining the old attachment by string ID. Authenticated readback confirms both IDs before the bot deletes the old attachment via the attachment DELETE route. Chase keeps the original message ID. [Fluxer message edits](https://docs.fluxer.com/http-api/messages/#modify-message)
- The [M9 attachment probe](FLUXER-ATTACHMENT-PROBE.md) records original object keys and lets the operator measure storage through replacement and deletion.
- Chase status-only edits retain the existing ordinary attachment by ID. The legacy inline status-only path preserves the returned image URL and omits the replacement attachment list. The refresh worker declines to replace a legacy inline chart in place on the affected build. [Chase verification](../verification/2026-12-01-chase.md)

## Repeat the disposable-channel check

Run the probe with a bot installed in a disposable channel and the required permissions:

```sh
npm run build
FLUXER_API_URL=https://fluxer.inferlo.xyz/api \
FLUXER_GUILD_ID=1573304726764650496 \
FLUXER_MARKET_CHANNEL_ID=1576970160328146944 \
FLUXER_TEST_CHANNEL_ID=1576970160328146944 \
node --env-file=.env.fluxer-test scripts/fluxer-smoke.mjs
```

When the script logs `awaiting_help`, send `!poe help` from a human account in the test channel. Inspect the response in the Fluxer client. The probe deletes its own attachment test message; the help response remains for visual inspection. Pinning can leave a Fluxer-generated system notice. The probe uses a temporary journal and reports its location if cleanup is unresolved. Use `--rest-only` to repeat REST checks without starting a Gateway session.

For the recorded results from this procedure, see the [verification record](../verification/2026-11-30-fluxer.md).

Run the Chase round-trip using a disposable text channel with pin and attachment permissions:

```sh
npm run build
FLUXER_API_URL=https://fluxer.inferlo.xyz/api \
FLUXER_GUILD_ID=1573304726764650496 \
FLUXER_MARKET_CHANNEL_ID=1576970160328146944 \
FLUXER_CHASE_CHANNEL_ID=1576970160328146944 \
FLUXER_TEST_CHANNEL_ID=1576970160328146944 \
node --env-file=.env.fluxer-test scripts/fluxer-chase-smoke.mjs
```

The Chase probe uses a temporary database and deletes its own messages by default. Pass `--keep` to preserve the index and active card for client inspection.
