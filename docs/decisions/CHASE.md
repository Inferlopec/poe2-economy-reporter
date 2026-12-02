# Chase projection lifecycle

At M6, SQLite schema v4 added the watchlist and active and retired projection state. The current schema is v7; this history explains when Chase persistence entered the database. The existing Fluxer journal holds the bot-owned message IDs for cards and the index. The watchlist is authoritative and writes are transactional, including the cap, duplicate checks, removal, and the Chase portion of a verified league rollover. Removing an entry retires its projection for cleanup and gives a subsequent add a new identity.

The Chase worker is independent of collection. It wakes after collection, on membership changes, and on a bounded retry timer while work remains unresolved. It has one reconciliation pass in flight. The collector can complete and proceed to the next hourly cycle during a Fluxer outage.

A projection stores the exact create payload before the first attempt so a permitted nonce retry can replay it. After creation, the journal supplies its message ID and the projection keeps the last applied comparison signature. A known message is replaced only after confirmed absence. An ambiguous create remains unknown while the worker checks bounded history or uses the existing verified nonce path. Projection ownership is bound to the instance, bot, community, and channel. Changing the destination of an existing projection requires an explicit migration.

A changed sample can have the same item price. Chase replaces the PNG when the accepted observation changes, while an unchanged source response does not refresh observation time or add a chart point. Status-only edits keep the prior chart and its displayed coverage. When recovering a deleted stale card, Chase can rebuild the 7d chart using the most recent valid observation. See the [Fluxer integration contract](../integrations/FLUXER.md) for the attachment edit profile.

The `chase/card/` and `chase/index/` ownership keys distinguish persistent messages from responses eligible for retention. Verified rollover retires old card projections in the database transaction that clears the list and reuses the active index slot. Cleanup only processes journaled messages for retired Chase projections. See [lifecycle and cleanup](LIFECYCLE.md) for coordination with the other publishers.


Chase uses the existing projection payload column to persist chart replacement intent before PATCH and persist cleanup readiness before DELETE. Each replacement uses a unique filename, so authenticated readback can recognize an accepted upload after a lost response. Readback after DELETE confirms cleanup or lets the next pass retry it. The existing Chase refresh single-flight and market writer lock serialize updates.
