# Fluxer Transport, Delivery Journal & Retention

Canonical reference for `src/fluxer/`.

## Verified Server Baseline & Transport

Verified self-hosted Fluxer build for REST and Gateway: **`2026.1205.194543`**. Live checks covered message delivery, pinning and deletion, Gateway Resume, `!poe help` cleanup, Market and Chase PNGs, and Daily report delivery. Recheck after server upgrades.

- Single Bot REST + Gateway identity across all channels (no webhooks, no separate retention bot).
- **Verified payload limits:** `max_message_length = 4,000`, `≤10` embeds per message, **6,000 aggregate embed text characters** (including the visible journal marker; 6,001 → `400 INVALID_FORM_BODY`), 8 MiB total in-memory PNG budget per message.
- **REST (`rest.ts`):** public API base from `/.well-known/fluxer` (`endpoints.api_public`, no `/v1`), 8s timeout, transient read retries, central handling of route/global/slowmode cooldowns (`X-RateLimit-*`, `429 Retry-After`). Mutations retry only definitive rate-limit refusals within the caller's budget. Every create/edit supplies an empty mention allowlist and escapes untrusted Markdown (`message.ts`).
- **Gateway (`gateway.ts`):** V1 Bot Identify with raw token (no separate message-content intent); consumes `MESSAGE_CREATE` for configured guild and `#market` channel (ignores bot, webhook, and system messages).
  - Heartbeat & recovery: uses Hello `heartbeat_interval`, answers server heartbeat requests immediately, enforces a **15s ACK deadline** from the first outstanding heartbeat (`heartbeat_ack_timeout` closes `4000` and attempts Resume). Server close `4009` (`close_4009`) also attempts Resume. Reconnect backoff caps at 60s; auth failure logs degraded until fixed and restarted.

## Permissions (`permissions.ts`)

Least-privilege channel grants (never `ADMINISTRATOR`):

| Permission | Channels |
| --- | --- |
| `VIEW_CHANNEL`, `SEND_MESSAGES`, `EMBED_LINKS`, `READ_MESSAGE_HISTORY` | All configured channels |
| `ATTACH_FILES`, `PIN_MESSAGES` | `#market`, `#chase_items` |
| `MANAGE_MESSAGES` | `#market` only (for completed command cleanup) |

## Delivery Journal & Reconciliation (`journal.ts`, `delivery.ts`)

- `fluxer_delivery` in `market.sqlite` scopes intents by `(apiBase, botId)` and stores destination, payload hash, nonce, eligibility deadline, message ID, delivery time, expiry, and rollover markers.
- Handle every persisted state explicitly: `pending`, `unknown`, `sent`, `deleted`. Mark an intent `unknown` immediately before network I/O. Reconcile diagnostic projections with the authoritative journal regardless of writer.
- **Visible marker:** Fluxer does not return submitted nonces on message readback, so the first embed footer (or final content line) carries a durable journal marker.
- **Reconciliation:** checks ≤20 unresolved deliveries across ≤3 pages of 50 recent channel messages; matches require a unique marker on a bot-authored message (missing or duplicated stays `unknown`).
- **Nonce retry:** permitted only when `FLUXER_NONCE_VERIFIED_VERSION` matches the observed server build and elapsed time is within **290s**, 10s inside Fluxer's documented 5m window. On `2026.1205.194543`, a same-channel retry after 290.6s returned the original message ID without a duplicate. Leave unset when the server version or retry window is unverified.
- **Confirmed absence:** requires verified effective `READ_MESSAGE_HISTORY` plus repeated `404 UNKNOWN_MESSAGE` (403, network errors, and timeouts preserve the journal record).

## Market Pinned Welcome (`market-welcome.ts`)

Maintain 1 bot-owned pinned message in `#market` summarizing features and examples for all `!poe` commands (including Chase subcommands). Edit in place on content changes, restore pin if unpinned, recreate on confirmed deletion. Survives restarts, TTL retention, and league rollover.

## Retention, Command Cleanup & Rollover

- **TTL retention (`retention.ts`, `retention-config.ts`):** hourly pass using confirmed Fluxer creation time. Defaults (configurable, affect subsequent deliveries): Daily `24h`, Alerts `24h`, Market bot replies `24h`. Active Chase cards, Chase index, and Market welcome never expire. Retention never deletes SQLite market history or unrelated messages.
- **Command cleanup (`command-cleanup.ts`):** delete a user-authored exact `!poe` command in `#market` **only after** Fluxer confirms every reply part (including error replies for unknown commands/subcommands/invalid args). Persists expected parts + digest of parsed command/args; verifies destination, author, and current content before DELETE. Unresolved/incomplete replies leave the command in place; non-`!poe` messages and prose mentioning `!poe` mid-text are never deleted.
- **Physical attachment reclamation:** verified on the `2026.1130.3209` filesystem backend for ordinary attachment retain-then-delete (100/100 replaced PNGs and deleted messages reclaimed). Inline PATCH left detached originals on that build. On `2026.1205.194543`, Chase PNG replacement was verified through the message API. Recheck physical storage with the isolated probe in [probes.md](../probes.md). Never bypass Fluxer cleanup by deleting backing storage files directly.
- **League rollover:** marks old-generation Daily/Alerts and retired Chase cards for deletion (in-flight deliveries inherit cleanup markers when resolved). Market replies age out on normal TTL; user-authored messages are never deleted by rollover.
