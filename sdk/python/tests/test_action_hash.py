"""Tests for the stable action hash contract shared with the server."""

import pytest

from provon.action_hash import (
    action_hash,
    action_hash_for_tool_call,
    action_json,
    stable_json,
)


def test_known_action_hash_matches_server_reference() -> None:
    payload = {"command": "npm test"}
    assert (
        action_json("shell", "Bash", payload)
        == '{"arguments":{"command":"npm test"},"kind":"shell","name":"Bash"}'
    )
    assert (
        action_hash("shell", "Bash", payload)
        == "sha256:c74be1b51c0df9cfabebba86c5940a5b4258e11c9f27fa2d7a3cfe2d469f9777"
    )


def test_action_hash_trims_name_sorts_keys_and_preserves_unicode() -> None:
    arguments = {"b": 1, "a": [True, None, 1.5, "héllo"]}
    assert (
        action_json("mcp", "  github__search  ", arguments)
        == '{"arguments":{"a":[true,null,1.5,"héllo"],"b":1},"kind":"mcp","name":"github__search"}'
    )
    assert (
        action_hash("mcp", "  github__search  ", arguments)
        == "sha256:569b2a44a8eeffdf410f9a373185e3658077d3f4b772bd3313c3dc847b463a15"
    )


def test_action_hash_defaults_missing_arguments_to_empty_object() -> None:
    assert action_hash("network", "fetch", None) == action_hash("network", "fetch", {})
    assert (
        action_hash("network", "fetch", None)
        == "sha256:e0848f940f1cdb30999956cfd0915c9fecb82193a956b2a3cf576a594dc5aa5e"
    )
    assert action_hash_for_tool_call({"kind": "network", "name": "fetch"}) == action_hash(
        "network", "fetch", {}
    )


def test_integral_floats_serialize_like_js_json_stringify() -> None:
    assert action_json("file_write", "write", {"n": 1.0}) == (
        '{"arguments":{"n":1},"kind":"file_write","name":"write"}'
    )
    assert action_hash("file_write", "write", {"n": 1.0}) == action_hash(
        "file_write", "write", {"n": 1}
    )
    assert (
        action_hash("file_write", "write", {"n": 1.0})
        == "sha256:9da0639af7fc9bd484eefd43967d39710dd3c3b99aab4221b989946e87f2753f"
    )
    assert stable_json(
        {
            "big": 1e21,
            "small": 1e-5,
            "tiny": 1e-7,
            "inf": float("inf"),
            "nan": float("nan"),
            "huge": 1e20,
        }
    ) == '{"big":1e+21,"huge":100000000000000000000,"inf":null,"nan":null,"small":0.00001,"tiny":1e-7}'


def test_stable_json_escapes_strings_and_omits_unsupported_values() -> None:
    assert stable_json({"text": "line\n\thello \"quoted\" é"}) == (
        '{"text":"line\\n\\thello \\"quoted\\" é"}'
    )
    assert stable_json({"a": object(), "b": [object(), 1]}) == '{"b":[null,1]}'
    with pytest.raises(TypeError):
        stable_json(object())


def test_action_hash_for_tool_call_returns_none_for_malformed_input() -> None:
    assert action_hash_for_tool_call(None) is None
    assert action_hash_for_tool_call({"kind": "shell"}) is None
    assert action_hash_for_tool_call({"name": "Bash"}) is None
    assert action_hash_for_tool_call(
        {"kind": "shell", "name": " Bash ", "arguments": {"command": "ls"}}
    ) == action_hash("shell", "Bash", {"command": "ls"})


def test_large_integers_follow_js_double_serialization() -> None:
    assert (
        action_json("native_tool", "t", {"n": 9007199254740993})
        == '{"arguments":{"n":9007199254740992},"kind":"native_tool","name":"t"}'
    )
    assert (
        action_hash("native_tool", "t", {"n": 9007199254740993})
        == "sha256:2bacd53e85b95110586fbb6623fbccc7f093b4456e19d29ace4875ba740c7041"
    )
    assert (
        action_json("native_tool", "t", {"n": 10**400})
        == '{"arguments":{"n":null},"kind":"native_tool","name":"t"}'
    )
