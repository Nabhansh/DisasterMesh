# Phase 2 Plan: Offline Messaging Infrastructure

## Order of execution (incremental, tests after each component)

### Backend (Python 3.13) — durable messaging
1. `app/persistence/database.py` — SQLite connection management
2. `app/persistence/models.py` — persisted entity dataclasses
3. `app/persistence/message_store.py` — message CRUD
4. `app/persistence/queue_store.py` — outgoing/incoming queue ops
5. `app/persistence/ack_store.py` — ACK persistence
6. `app/persistence/device_store.py` — device info
7. `app/persistence/seen_store.py` — seen message IDs (dedup across restarts)
8. `app/durability/queue_processor.py` — process outgoing queue + retry scheduling
9. `app/durability/recovery.py` — recovery after restart
10. `app/durability/ttl_manager.py` — TTL expiration
11. `app/transport/interface.py` — Transport ABC (send/receive)
12. `app/transport/simulated.py` — simulated transport adapter
13. Wire persistence into `app/api/routes.py` (originate/receive persist to SQLite)
14. Wire durability into `app/main.py`

### Mobile (React Native + TypeScript)
15. Initialize RN app (`apps/mobile/`)
16. Modular structure + SQLite persistence (expo-sqlite)
17. Navigation + home screen + messaging interface

### Testing
18. Backend tests: SQLite persistence, restart recovery, queue recovery, dedup after restart, TTL expiration, ACK persistence, retry behavior, interrupted processing
19. Mobile tests where feasible

### Verification
20. Re-run Phase 1 tests (24 backend + 4 sim) — must still pass
21. Commit + report

## Constraints
- Preserve Phase 1 RouterEngine (do not modify core routing)
- Shared JSON Schema unchanged
- Python 3.13 for backend
- No secrets in Git
- No dashboard
- No fake BLE (placeholder only)
