"""DisasterMesh backend — FastAPI application.

Exposes REST endpoints for message submission/inbox/ack and a WebSocket for
live report/device status updates to the rescue dashboard. The routing engine
lives in ``app.router`` and is transport-agnostic.
"""

from __future__ import annotations

from __future__ import annotations

import uvicorn

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api import routes as api_routes
from app.ws import manager as ws_manager

app = FastAPI(title="DisasterMesh Backend", version="1.0.0")


@app.on_event("startup")
async def _startup() -> None:
    """Re-hydrate durable state on startup so pending messages survive restarts."""
    from app.durability.recovery import recover

    recover(api_routes.engine, db_path=api_routes.DB_PATH)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # tighten in production (Phase 7 security)
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(api_routes.router, prefix="/api")
app.include_router(ws_manager.router)


@app.get("/health", tags=["system"])
async def health() -> dict[str, str]:
    return {"status": "ok", "service": "disastermesh-backend"}


if __name__ == "__main__":  # pragma: no cover - allows `python -m app.main`
    uvicorn.run(app, host="0.0.0.0", port=8000)
