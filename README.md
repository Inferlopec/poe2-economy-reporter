# PoE2 Economy Reporter

PoE2 Economy Reporter 0.4.0 is planned as a self-hosted TypeScript service for tracking the current Path of Exile 2 trade league in Fluxer. It uses hourly poe.ninja observations, a single bot and a persistent SQLite database.

| Channel | Purpose |
| --- | --- |
| `#daily` | Scheduled currency rates and market movements |
| `#alerts` | Confirmed currency and item price alerts |
| `#market` | Item lookup, price history and watchlist commands |
| `#chase_items` | One updated card per tracked item variant and a pinned index |

See the [specification](SPECIFICATION.md) for product behavior and the [roadmap](ROADMAP.md) for implementation milestones and verification gates. Repository development instructions are in [AGENTS.md](AGENTS.md).

Fluxer installation and configuration instructions will be added with the release candidate.
