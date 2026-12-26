"""Tests for message validation against the shared JSON Schema (single source of truth)."""

from __future__ import annotations

import json
from pathlib import Path

import jsonschema
import pytest

from app.protocol.validator import ProtocolError, validate_envelope, load_schema

SCHEMA_PATH = Path(__file__).resolve().parents[3] / "protocol" / "schema.json"


def test_schema_is_valid_json_schema() -> None:
    schema = json.loads(SCHEMA_PATH.read_text())
    # The schema itself must be a valid draft-07 schema.
    jsonschema.Draft7Validator.check_schema(schema)


def test_valid_envelope_passes(sample_dict: dict) -> None:
    validated = validate_envelope(sample_dict)
    assert validated["message_id"] == sample_dict["message_id"]
    assert validated["protocol_version"] == "1.0.0"


def test_validator_loads_shared_schema() -> None:
    """The validator must read protocol/schema.json (single source of truth)."""
    schema = load_schema()
    assert schema["$id"].endswith("/protocol/message/v1")
    assert "message_id" in schema["required"]


def test_missing_required_field_rejected(sample_dict: dict) -> None:
    bad = dict(sample_dict)
    del bad["ttl"]
    with pytest.raises(ProtocolError):
        validate_envelope(bad)


def test_unknown_field_rejected(sample_dict: dict) -> None:
    bad = dict(sample_dict)
    bad["extra_field"] = "nope"
    with pytest.raises(ProtocolError):
        validate_envelope(bad)


def test_ttl_out_of_range_rejected(sample_dict: dict) -> None:
    bad = dict(sample_dict, ttl=300)
    with pytest.raises(ProtocolError):
        validate_envelope(bad)

    bad = dict(sample_dict, ttl=-1)
    with pytest.raises(ProtocolError):
        validate_envelope(bad)


def test_invalid_message_type_rejected(sample_dict: dict) -> None:
    bad = dict(sample_dict, message_type="not_a_real_type")
    with pytest.raises(ProtocolError):
        validate_envelope(bad)


def test_broadcast_destination_allowed(sample_dict: dict) -> None:
    bad = dict(sample_dict, destination_id="broadcast")
    # broadcast is a valid destination_id
    assert validate_envelope(bad)["destination_id"] == "broadcast"


def test_protocol_version_must_be_1_0_0(sample_dict: dict) -> None:
    bad = dict(sample_dict, protocol_version="9.9.9")
    with pytest.raises(ProtocolError):
        validate_envelope(bad)


def test_all_required_fields_present() -> None:
    schema = load_schema()
    required = {
        "message_id", "sender_id", "destination_id", "message_type",
        "timestamp", "ttl", "hop_count", "payload", "protocol_version",
    }
    assert required.issubset(set(schema["required"]))
