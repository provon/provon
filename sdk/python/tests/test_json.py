"""Tests for strict JSON normalization and canonical action hashing."""

import hashlib
import math
from datetime import datetime
from typing import Any

import pytest

from provon import ProvonError
from provon.action_hash import action_hash
from provon.json import normalize_json


def test_normalize_json_accepts_plain_json_and_copies_values() -> None:
    source = {
        "text": "hello",
        "flag": True,
        "count": 3,
        "ratio": 1.5,
        "nothing": None,
        "items": [1, "two", False],
    }
    normalized = normalize_json(source)
    assert normalized == source
    assert normalized is not source
    assert normalized["items"] is not source["items"]


def test_normalize_json_normalizes_negative_zero_and_tuples() -> None:
    normalized = normalize_json({"zero": -0.0, "items": (1, 2)})
    assert normalized == {"zero": 0, "items": [1, 2]}
    assert isinstance(normalized["zero"], int)


@pytest.mark.parametrize(
    "bad_value",
    [
        datetime(2026, 1, 1),
        {1, 2},
        b"bytes",
        float("nan"),
        float("inf"),
        {1: "non-string-key"},
        object(),
    ],
)
def test_normalize_json_rejects_non_json_values(bad_value: Any) -> None:
    with pytest.raises(ProvonError) as caught:
        normalize_json({"value": bad_value}, "request")
    assert caught.value.code == "invalid_request"


def test_normalize_json_rejects_cycles() -> None:
    payload: dict = {}
    payload["self"] = payload
    with pytest.raises(ProvonError) as caught:
        normalize_json(payload, "request")
    assert caught.value.code == "invalid_request"


def test_action_hash_matches_server_canonical_json() -> None:
    canonical = (
        '{"arguments":{"command":"npm test","list":[1e+21,1e-7],'
        '"nested":{"a":true,"b":1.5}},"kind":"shell","name":"Bash"}'
    )
    expected = "sha256:" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    arguments = {
        "command": "npm test",
        "nested": {"b": 1.5, "a": True},
        "list": [1e21, 1e-7],
    }
    assert action_hash("shell", "  Bash  ", arguments) == expected


def test_action_hash_treats_none_arguments_as_empty_object() -> None:
    assert action_hash("shell", "Bash", None) == action_hash("shell", "Bash", {})
    assert not math.isnan(1.0)
