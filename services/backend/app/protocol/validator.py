"""Message envelope validation against the shared JSON Schema.

protocol/schema.json is the single source of truth for the message protocol.
Both the Python (backend) and TypeScript (mobile/dashboard) implementations
validate against this same schema. This module loads the schema at runtime
rather than hardcoding it, so the schema remains authoritative.
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

import jsonschema

# Resolve the shared schema relative to this file:
#   services/backend/app/protocol/validator.py
#   ../../../../protocol/schema.json
_SCHEMA_PATH = Path(__file__).resolve().parents[4] / "protocol" / "schema.json"


class ProtocolError(ValueError):
    """Raised when a message envelope fails protocol validation."""


@lru_cache(maxsize=1)
def load_schema() -> dict[str, Any]:
    """Load and cache the shared message schema from protocol/schema.json."""
    with _SCHEMA_PATH.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def validate_envelope(envelope: dict[str, Any]) -> dict[str, Any]:
    """Validate a message envelope against the shared schema.

    Returns the validated envelope (a copy) when valid.
    Raises ProtocolError with a human-readable message when invalid.
    """
    schema = load_schema()
    try:
        jsonschema.validate(instance=envelope, schema=schema)
    except jsonschema.ValidationError as exc:
        path = " -> ".join(str(p) for p in exc.path) if exc.path else "<root>"
        raise ProtocolError(
            f"Invalid message envelope at '{path}': {exc.message}"
        ) from exc
    return dict(envelope)


def new_message_id() -> str:
    """Generate a new unique message_id (UUID v4)."""
    import uuid

    return str(uuid.uuid4())
