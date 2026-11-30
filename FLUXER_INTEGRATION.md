# M3 Fluxer integration

## Installed instance evidence

On 2026-11-30, the self-hosted instance answered both public HTTP requests with the response header `X-Fluxer-Version: 2026.1130.3209`, matching the client version.

| Probe | Sanitized result |
| --- | --- |
| `GET /.well-known/fluxer` | 200, `api_code_version: 1`. Public API base `https://fluxer.inferlo.xyz/api`, web origin `https://fluxer.inferlo.xyz`, Gateway `wss://fluxer.inferlo.xyz/gateway`. |
| `GET /api/v1/openapi.json` | 200, OpenAPI 3.1.0. Declares JSON and multipart POST and PATCH for messages, GET for individual messages and history, DELETE for messages, and PUT/DELETE at `/channels/{channel_id}/pins/{message_id}`. |
| `GET /api/v1/gateway/bot` without credentials | 401, `MISSING_AUTHORIZATION`. |
| `wss://fluxer.inferlo.xyz/gateway?v=1&encoding=json` | Hello opcode 10 with `heartbeat_interval: 41250`. |

The installed public discovery response reports the default `max_message_length` override of 4,000 and a general attachment override of 524,288,000 bytes. The app uses the documented per-field limits and default cap of 10 embeds. The authenticated test confirmed the aggregate cap of 6,000 embed text characters on this build. The app includes its journal marker in that budget and applies a separate total in-memory PNG budget of 8 MiB per message. The client determines native inline layout. [Installed instance discovery](https://fluxer.inferlo.xyz/.well-known/fluxer) · [Installed OpenAPI](https://fluxer.inferlo.xyz/api/v1/openapi.json) · [Fluxer messages](https://docs.fluxer.com/http-api/messages/) · [Fluxer embed limits](https://fluxerapp-fluxer.mintlify.app/features/media-and-embeds)

Gateway V1 documents Bot Identify with the raw token and client properties. The documented payload has no separate message-content intent. Reporter consumes `MESSAGE_CREATE` for its configured community and channel. It filters bot, webhook and system messages and tracks processed sequence numbers for Resume. Reconnect delays grow to 60 seconds, with a longer wait if the server requests one. Explicit authentication failures are logged as degraded until configuration is corrected and the process restarts. [Gateway overview](https://docs.fluxer.com/gateway/overview/) · [Gateway commands](https://docs.fluxer.com/gateway/commands/) · [Gateway events](https://docs.fluxer.com/gateway/events/) · [Gateway close codes](https://docs.fluxer.com/gateway/opcodes-and-close-codes/)

## Delivery and permissions

- The bot uses `VIEW_CHANNEL`, `SEND_MESSAGES`, `EMBED_LINKS`, `ATTACH_FILES` and `READ_MESSAGE_HISTORY`. Add `PIN_MESSAGES` where pinning is needed. The author can edit and delete its own messages. [Fluxer permissions](https://docs.fluxer.com/http-api/permissions/) · [Message routes](https://docs.fluxer.com/http-api/messages/)
- REST uses the configured public base and Bot authentication. Requests have an eight-second timeout. Reads retry transient failures and requests respect route, global and slowmode cooldowns. Mutations can retry a definitive rate-limit refusal within the request budget. A timed-out or failed write can be ambiguous. [Fluxer rate limits](https://docs.fluxer.com/topics/rate-limits/)
- Schema v2 adds `fluxer_delivery` to `market.sqlite`. A v1 market database upgrades transactionally on writer startup. The journal scopes each intent by API base and bot ID. It stores the destination, payload hash, nonce, original eligibility deadline and eventual message ID and delivery time. A send is marked `unknown` immediately before network I/O. The first embed footer or final content line contains the stable marker also used after edits.
- Reconciliation checks up to 20 unresolved deliveries and up to three pages of 50 recent messages per pass. It requires a unique marker in a message from the authenticated bot. Missing or duplicated markers leave the outcome `unknown`. For a known message, only an explicit `UNKNOWN_MESSAGE` with verified effective history access and a repeated 404 can establish absence. A network failure, forbidden response or ambiguous history result preserves the journal entry.
- If the installed server's nonce behavior and window are verified, set `FLUXER_NONCE_VERIFIED_VERSION` to that build. A repeated eligible intent can retry the identical payload and nonce only when the configured build was observed for the first attempt and still matches. The retry deadline leaves a 10-second margin inside the documented five-minute window. Keep the setting unset when the installed build or window is unknown. Exactly-once delivery remains limited by server nonce behavior and the messages visible in bounded history. [Fluxer nonce contract](https://docs.fluxer.com/http-api/messages/#create-message)
- Every create and edit supplies an empty mention allowlist. The formatting helper escapes untrusted text before incorporating it into Markdown. A chart edit submits only the new PNG in the replacement attachment list and keeps the original message ID. Physical attachment reclamation is the M9 storage gate. [Fluxer message edits](https://docs.fluxer.com/http-api/messages/#modify-message)

## Authenticated test results

The dedicated Reporter bot operated in community `1573304726764650496`, channel `1576970160328146944`. Effective channel history rights were confirmed against the installed server.

| Check | Sanitized result |
| --- | --- |
| Gateway Identify and Resume | Authenticated Ready, test connection closed with code 4000, then Resumed. The server reported build `2026.1130.3209`. |
| Human command | `MESSAGE_CREATE` for `!poe help` (`1576982048504020992`) produced one bot reply. A separate REST history read confirmed [the help embed](https://fluxer.inferlo.xyz/channels/1573304726764650496/1576970160328146944/1576982049103806464). |
| Native embed, PNG and mentions | POST and subsequent GET returned 200 with a native rich embed. The served PNG matched the uploaded bytes. The probe content included everyone, here and a bot mention. The message returned no parsed mentions. |
| Inline PNG replacement | Multipart PATCH and subsequent GET returned 200. Message `1576981628473835520` kept its ID. The embedded PNG's ID changed from `1576981628482224128` to `1576981628482224129`. The replacement URL served the exact new PNG bytes. |
| Standalone attachment | A separate disposable probe showed inline PNGs in `embeds[].image` with an empty `attachments` array. Editing that same message to a standalone PNG moved the attachment representation to `attachments[]`. |
| Visual confirmation | The operator opened [the sample message](https://fluxer.inferlo.xyz/channels/1573304726764650496/1576970160328146944/1576982414679343104) and confirmed the green replacement PNG displayed in Fluxer. |
| Pin, unpin and delete | Pin PUT and unpin DELETE returned 204. Subsequent GETs reported `pinned: true` and `pinned: false`. Message DELETE returned 204 and a subsequent GET returned 404 `UNKNOWN_MESSAGE`. The probe messages were removed. |
| Embed budget | PATCH with 6,000 aggregate text characters across two embeds returned 200 and preserved both embeds. At 6,001, Fluxer returned 400 `INVALID_FORM_BODY`. |
| Rate limits | Authenticated REST responses included `X-RateLimit-Limit`, `X-RateLimit-Remaining` and fractional `X-RateLimit-Reset-After`. Initial observed values for create, edit and delete were `20`, `19` and `0.5` seconds. Local protocol tests exercise 429, retry-after and global cooldown behavior. |
| Same-channel nonce | An immediate repeat of the multipart create returned 200 and the original message ID. A separate POST repeated the same payload and nonce after 290,508 ms on build `2026.1130.3209`. It returned HTTP 200 and the original message ID `1577038603614158848`. The test message was deleted. This covers the Reporter's 290-second retry cutoff. |

## Repeat the disposable-channel check

From the repository, with the bot installed and channel permissions assigned:

```sh
npm run build
FLUXER_API_URL=https://fluxer.inferlo.xyz/api \
FLUXER_GUILD_ID=1573304726764650496 \
FLUXER_MARKET_CHANNEL_ID=1576970160328146944 \
FLUXER_TEST_CHANNEL_ID=1576970160328146944 \
node --env-file=.env.fluxer-test scripts/fluxer-smoke.mjs
```

When the script logs `awaiting_help`, send `!poe help` from a human account in the [test channel](https://fluxer.inferlo.xyz/channels/1573304726764650496/1576970160328146944). Inspect the help embed and follow the returned message link in the Fluxer client. The probe records version, status, IDs and result codes. It deletes its own attachment test message after inspecting it. The help response remains available for visual inspection. Pinning can also leave a Fluxer-generated system notice. The probe uses a temporary journal and reports its location if cleanup is unresolved. Use `--rest-only` to repeat the REST checks without starting a Gateway session. The timed nonce probe supports opting in with `FLUXER_NONCE_VERIFIED_VERSION=2026.1130.3209` on this installation. Repeat the timed check after upgrading Fluxer before opting in for another build.

## M4 Daily delivery and rendering

SQLite schema v3 saves the latest scheduled local date, delivery window, destination and complete report before contacting Fluxer. The bot identity is bound before the first send. The existing journal tracks each part by local date and part number, with its own nonce, state, message ID and delivery timestamp. A restart can retry a part that was definitively refused, resume a permitted same-nonce attempt, or recover an accepted post by its journal marker. Successful parts are skipped. A change of bot, instance or Daily channel during the delivery window does not redirect an existing run. A verified league rollover cancels unsent parts and preserves the ownership of messages already sent. A request already in flight can still be accepted during rollover and is journaled for later cleanup.

The default report has seven native embeds across three thematic messages. Higher configured limits may split a theme into sequential parts to stay within the verified 6,000-character aggregate embed limit and per-embed limits. The delivery marker is included in validation. No report rows are dropped to meet the aggregate budget.

On 2026-11-30, build `2026.1130.3209` accepted all three messages with 57 synthetic rows and returned the expected native embed text, colors, fields, and footers on authenticated GET. Client screenshots of the first layout showed wrapping in the exchange fields and Boss Fragments list. The updated samples put each exchange change and boss turnover on its own line, separate gainers from losers, and show league, timestamps and Warmup once per message. The operator reviewed the test samples in the Fluxer desktop client and chose this layout for M4 at the client's current font size.

Neither the individual-message response nor the channel history returned the submitted nonce for the three updated messages. The first embed therefore keeps the visible journal marker used to recover an accepted post after an ambiguous response.

| Sample | Embeds | Aggregate embed characters including marker |
| --- | ---: | ---: |
| [Currency Overview](https://fluxer.inferlo.xyz/channels/1573304726764650496/1576970160328146944/1577045386730668032) | 2 | 739 |
| [Crafting & Upgrades](https://fluxer.inferlo.xyz/channels/1573304726764650496/1576970160328146944/1577045387502419968) | 3 | 1,671 |
| [Equipment & Bossing](https://fluxer.inferlo.xyz/channels/1573304726764650496/1576970160328146944/1577045388269977600) | 2 | 993 |

The trial layout used single-column exchange rates and item-first movement rows in regular Markdown. The three messages contained seven embeds and 57 synthetic rows. Fluxer returned the expected descriptions, colors, and journal markers. Review in the desktop client favored the clearer separation of the preceding layout. The working renderer again uses inline exchange fields and separate monospaced blocks for gainers and losers.

| Trial sample | Embeds | Aggregate embed characters including marker |
| --- | ---: | ---: |
| [Currency Overview](https://fluxer.inferlo.xyz/channels/1573304726764650496/1576970160328146944/1577046625375748096) | 2 | 714 |
| [Crafting & Upgrades](https://fluxer.inferlo.xyz/channels/1573304726764650496/1576970160328146944/1577046625841315840) | 3 | 1,784 |
| [Equipment & Bossing](https://fluxer.inferlo.xyz/channels/1573304726764650496/1576970160328146944/1577046626373992448) | 2 | 935 |

A separate [Socketables trial](https://fluxer.inferlo.xyz/channels/1573304726764650496/1576970160328146944/1577048593892638720) displayed two full-width fields with aligned rows in the desktop client. Daily keeps both monospaced blocks in the embed description, which gives long lists a larger text budget.

To send the full 57-row synthetic report and verify every native embed via REST, use the same disposable channel as the M3 probe. The script uses a temporary database and deletes its own sample messages by default. Pass `--keep` to leave the samples in that channel for visual inspection.

```sh
npm run build
FLUXER_API_URL=https://fluxer.inferlo.xyz/api \
FLUXER_GUILD_ID=1573304726764650496 \
FLUXER_MARKET_CHANNEL_ID=1576970160328146944 \
FLUXER_TEST_CHANNEL_ID=1576970160328146944 \
node --env-file=.env.fluxer-test scripts/fluxer-daily-smoke.mjs --keep
```

## M5 Market command card and PNG

On 2026-11-30, build `2026.1130.3209` accepted a Market history response generated from a synthetic SQLite catalog through the normal command renderer. The disposable test channel returned a native Rich Embed with the expected title, description and fields on authenticated GET. The inline attachment advertised `image/png` and served the exact uploaded 4,582 bytes. Visual inspection of those bytes confirmed an 800×300 image with Div labels, local coverage, a marked data gap and the latest observation. The [sample message](https://fluxer.inferlo.xyz/channels/1573304726764650496/1576970160328146944/1577054700312723456) remains available for desktop layout inspection. The automated Gateway test exercises human-message routing, channel isolation, multipart send, replay suppression and the durable delivery receipt.

The Market worker identifies response parts by command message ID in the existing journal. Accepted ambiguous sends can be recovered by their marker. If delivery stops partway through a paginated command, a new command is required to regenerate the output. The journal tracks message IDs and delivery times for M9 retention.

```sh
npm run build
FLUXER_API_URL=https://fluxer.inferlo.xyz/api \
FLUXER_GUILD_ID=1573304726764650496 \
FLUXER_MARKET_CHANNEL_ID=1576970160328146944 \
FLUXER_TEST_CHANNEL_ID=1576970160328146944 \
node --env-file=.env.fluxer-test scripts/fluxer-market-smoke.mjs
```

The probe uses a temporary database and removes its own message after verification. Use `--keep` to leave the message and print the local PNG path, or `--render-only` to produce the fixture PNG offline.
