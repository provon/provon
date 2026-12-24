"""Shared test helpers for the Provon Python SDK tests."""

import json
from typing import Any, Callable, Dict, List

import httpx

from provon import AsyncProvon, Provon
from provon.action_hash import action_hash

API_KEY = "pvk_test"
BASE_URL = "https://api.provon.dev"


def json_response(payload: Any, status_code: int = 200) -> httpx.Response:
    return httpx.Response(status_code, json=payload)


class RecordingTransport:
    """Builds clients whose requests are recorded by an httpx.MockTransport."""

    def __init__(self, handler: Callable[[httpx.Request], httpx.Response]) -> None:
        self.handler = handler
        self.requests: List[httpx.Request] = []

        def recording_handler(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return handler(request)

        self.transport = httpx.MockTransport(recording_handler)

    def client(self, **kwargs: Any) -> Provon:
        options: Dict[str, Any] = {
            "api_key": API_KEY,
            "base_url": BASE_URL,
            "transport": self.transport,
        }
        options.update(kwargs)
        return Provon(**options)

    def async_client(self, **kwargs: Any) -> AsyncProvon:
        options: Dict[str, Any] = {
            "api_key": API_KEY,
            "base_url": BASE_URL,
            "transport": self.transport,
        }
        options.update(kwargs)
        return AsyncProvon(**options)

    def body(self, index: int = -1) -> Dict[str, Any]:
        return json.loads(self.requests[index].content.decode("utf-8"))

    def query(self, index: int = -1) -> Dict[str, str]:
        return dict(self.requests[index].url.params)


def action_hash_for_request(request: httpx.Request) -> str:
    body = json.loads(request.content.decode("utf-8"))
    tool_call = body["toolCall"]
    return action_hash(tool_call["kind"], tool_call["name"], tool_call.get("arguments"))


def evaluation_fixture(action_hash_value: str, **overrides: Any) -> Dict[str, Any]:
    payload: Dict[str, Any] = {
        "evaluationId": "ev_1",
        "status": "completed",
        "cursor": "cur_1",
        "decision": "allow",
        "mode": "enforce",
        "callId": "call_1",
        "actionHash": action_hash_value,
        "matched": False,
        "wouldBlock": False,
        "wouldAsk": False,
        "decisionSource": "none",
        "assessment": None,
        "rule": None,
        "reason": None,
        "failure": None,
        "durationMs": 12,
    }
    payload.update(overrides)
    return payload


def signed_guard_handler(**overrides: Any) -> Callable[[httpx.Request], httpx.Response]:
    def handler(request: httpx.Request) -> httpx.Response:
        return json_response(
            evaluation_fixture(action_hash_for_request(request), **overrides)
        )

    return handler
