"""Tests for best-effort project memory context retrieval."""

from typing import Any, Dict, List, Optional, Tuple

import httpx
import pytest

from provon import MemoryContext, Provon, ProvonError

API_KEY = "pvk_test_secret_key"


def make_client(
    handler: Any, **kwargs: Any
) -> Tuple[Provon, List[httpx.Request]]:
    requests: List[httpx.Request] = []

    def recording(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return handler(request)

    options: Dict[str, Any] = {
        "api_key": API_KEY,
        "base_url": "https://api.example.test/",
        "transport": httpx.MockTransport(recording),
    }
    options.update(kwargs)
    return Provon(**options), requests


def test_memory_context_recall_url_headers_and_projection() -> None:
    payload = {
        "context": "Relevant memory block",
        "memories": [{"id": "mmem_1", "content": "Deploy via pnpm release."}, "ignored"],
        "extra": "kept-in-raw",
    }
    client, requests = make_client(
        lambda request: httpx.Response(200, json=payload),
        headers={"x-static": "base", "x-override": "base"},
    )
    assert client.project_id is None

    result = client.memory_context(
        query="  deploy now  ",
        headers={"x-override": "call", "x-call": "yes"},
    )

    request = requests[0]
    assert request.method == "GET"
    assert (
        str(request.url)
        == "https://api.example.test/v1/memories/context"
        "?layer=recall&q=deploy+now&limit=8"
    )
    assert request.headers["authorization"] == f"Bearer {API_KEY}"
    assert request.headers["x-static"] == "base"
    assert request.headers["x-override"] == "call"
    assert request.headers["x-call"] == "yes"
    assert "content-type" not in request.headers
    assert request.extensions["timeout"]["read"] == 4.0

    assert isinstance(result, MemoryContext)
    assert result.context == "Relevant memory block"
    assert result.memories == [{"id": "mmem_1", "content": "Deploy via pnpm release."}]
    assert result.raw == payload


def test_memory_context_baseline_omits_default_limit_and_honors_overrides() -> None:
    client, requests = make_client(
        lambda request: httpx.Response(200, json={"context": "", "memories": []}),
        project_id="proj_1",
    )

    baseline = client.memory_context(layer="baseline")
    assert baseline is not None
    assert baseline.context is None
    assert baseline.memories == []
    assert (
        str(requests[0].url)
        == "https://api.example.test/v1/projects/proj_1/memories/context?layer=baseline"
    )

    client.memory_context(layer="baseline", limit=12, project_id="proj 2")
    assert (
        str(requests[1].url)
        == "https://api.example.test/v1/projects/proj%202/memories/context?layer=baseline&limit=12"
    )

    client.memory_context(layer="recall", limit=3, query="   ")
    assert (
        str(requests[2].url)
        == "https://api.example.test/v1/projects/proj_1/memories/context?layer=recall&limit=3"
    )
    assert requests[2].extensions["timeout"]["read"] == 4.0


def test_memory_context_query_is_trimmed_and_capped() -> None:
    client, requests = make_client(
        lambda request: httpx.Response(200, json={"context": "ok", "memories": []}),
        project_id="proj_1",
    )
    long_query = "q" * 300
    client.memory_context(query=long_query, timeout=1.5)
    request = requests[0]
    assert request.url.params["q"] == "q" * 200
    assert request.extensions["timeout"]["read"] == 1.5


def test_memory_context_uses_key_derived_route_without_project_id() -> None:
    client, requests = make_client(
        lambda request: httpx.Response(200, json={"context": "ok", "memories": []})
    )
    result = client.memory_context()
    assert result is not None
    assert result.context == "ok"
    assert str(requests[0].url) == (
        "https://api.example.test/v1/memories/context?layer=recall&limit=8"
    )


def test_memory_context_invalid_layer_raises() -> None:
    client, requests = make_client(
        lambda request: httpx.Response(200, json={"context": "ok", "memories": []}),
        project_id="proj_1",
    )
    with pytest.raises(ProvonError):
        client.memory_context(layer="recent")
    assert requests == []


def test_memory_context_is_best_effort_on_failures() -> None:
    def raise_network(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused")

    network_client, _ = make_client(raise_network, project_id="proj_1")
    assert network_client.memory_context() is None

    def raise_timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out")

    timeout_client, _ = make_client(raise_timeout, project_id="proj_1")
    assert timeout_client.memory_context(timeout=0.01) is None

    error_client, _ = make_client(
        lambda request: httpx.Response(503, text="unavailable"),
        project_id="proj_1",
    )
    assert error_client.memory_context() is None

    invalid_json_client, _ = make_client(
        lambda request: httpx.Response(200, text="not json"),
        project_id="proj_1",
    )
    assert invalid_json_client.memory_context() is None

    list_payload_client, _ = make_client(
        lambda request: httpx.Response(200, json=[1, 2]),
        project_id="proj_1",
    )
    assert list_payload_client.memory_context() is None


def test_memory_context_projection_edge_cases() -> None:
    payload = {"context": "   ", "memories": "not-a-list"}
    client, _ = make_client(
        lambda request: httpx.Response(200, json=payload),
        project_id="proj_1",
    )
    result = client.memory_context()
    assert result is not None
    assert result.context is None
    assert result.memories == []
    assert result.raw == payload
