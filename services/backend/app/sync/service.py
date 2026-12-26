"""Cloud-sync service stub.

When internet connectivity returns this service synchronizes locally stored
reports, prevents duplicate records, and updates delivery status. Wired to
PostgreSQL in a later phase; here it exposes the interface the backend can
call without depending on a live database.
"""

from __future__ import annotations

from typing import Any


class SyncService:
    def __init__(self) -> None:
        self.synced: list[dict[str, Any]] = []
        self.seen_ids: set[str] = set()

    def sync_report(self, report: dict[str, Any]) -> dict[str, Any]:
        """Sync a single report, deduplicating by message_id.

        Returns {"status": "synced"} or {"status": "duplicate"}.
        """
        message_id = report.get("message_id")
        if message_id in self.seen_ids:
            return {"status": "duplicate", "message_id": message_id}
        self.seen_ids.add(message_id)
        self.synced.append(dict(report))
        return {"status": "synced", "message_id": message_id}

    def sync_batch(self, reports: list[dict[str, Any]]) -> dict[str, Any]:
        results = [self.sync_report(r) for r in reports]
        synced = sum(1 for r in results if r["status"] == "synced")
        dupes = sum(1 for r in results if r["status"] == "duplicate")
        return {"synced": synced, "duplicates": dupes, "results": results}
