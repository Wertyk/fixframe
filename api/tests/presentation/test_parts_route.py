import asyncio
import json
import logging
from dataclasses import dataclass, field
from decimal import Decimal
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from pydantic import SecretStr

from app.application.paid_calls import ErrorCode, ToolError
from app.application.parts import FindParts
from app.domain.parts import Part
from app.domain.spending import Receipt
from app.infrastructure.monid.client import MonidClient
from app.main import create_app
from app.presentation.parts import parts_router

pytestmark = pytest.mark.asyncio

PATH = "/api/tools/find_parts"
LINK = "https://www.homedepot.com/p/example-clip/507"
IMAGE = "https://images.thdstatic.com/catalog/example-clip.jpg"
KEY = "test-only-private-key"


@dataclass
class Catalog:
    error: ErrorCode | None = None
    queries: list[str] = field(default_factory=list)

    async def cached(self, query: str) -> tuple[tuple[Part, ...], Receipt] | None:
        return None

    async def search(self, query: str, *, retry_unbilled: bool) -> tuple[tuple[Part, ...], Receipt]:
        self.queries.append(query)
        if self.error:
            raise ToolError(self.error)
        item = Part("p507", 'Clip, 2"', "Toolbox", 16_850_000, "USD", LINK, IMAGE, "Home Depot")
        return (item,), Receipt(
            "litescrape",
            "/homedepot/search",
            150,
            8012,
            cached=False,
            shared=False,
            ok=True,
            estimated=False,
        )


async def post(catalog: Catalog, data: object) -> httpx.Response:
    app = FastAPI()
    app.include_router(parts_router(FindParts((catalog,))), prefix="/api")
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        return await client.post(PATH, json=data)


async def test_response_and_trim_before_validation() -> None:
    catalog = Catalog()
    response = await post(catalog, {"query": " \t" + "é" * 120 + "  "})
    assert catalog.queries == ["é" * 120]
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/json"
    assert response.json(parse_float=Decimal) == {
        "items": [
            {
                "id": "p507",
                "title": 'Clip, 2"',
                "brand": "Toolbox",
                "price": Decimal("16.85"),
                "currency": "USD",
                "url": LINK,
                "image": IMAGE,
                "store": "Home Depot",
            }
        ],
        "receipts": [
            {
                "provider": "litescrape",
                "endpoint": "/homedepot/search",
                "micro_dollars": 150,
                "estimated": False,
                "ms": 8012,
                "cached": False,
                "shared": False,
                "ok": True,
            }
        ],
    }


async def test_schema_requires_store_shared_and_ok() -> None:
    app = FastAPI()
    app.include_router(parts_router(FindParts((Catalog(),))), prefix="/api")
    schemas = app.openapi()["components"]["schemas"]
    assert "store" in schemas["PartView"]["required"]
    receipt = schemas["Receipt"]
    for name in ("shared", "ok", "estimated"):
        assert receipt["properties"][name]["type"] == "boolean"
        assert name in receipt["required"]


@pytest.mark.parametrize("query", [None, "", " \t ", "X" * 121, 3, False, {}, []])
async def test_bad_queries_never_reach_the_catalog(query: object) -> None:
    catalog = Catalog()
    assert (await post(catalog, {"query": query})).status_code == 422
    assert not catalog.queries


@pytest.mark.parametrize(
    ("code", "status"),
    [
        ("not_configured", 503),
        ("limit_reached", 429),
        ("no_credit", 503),
        ("rate_limited", 429),
        ("provider_failed", 502),
        ("timeout", 504),
    ],
)
async def test_safe_error_response(code: ErrorCode, status: int) -> None:
    response = await post(Catalog(code), {"query": "a"})
    assert response.status_code == status
    assert response.headers["content-type"] == "application/json"
    error = response.json()
    assert error.keys() == {"code", "message"}
    assert error["code"] == code
    assert 0 < len(error["message"]) < 100


def app_client(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    provider: httpx.MockTransport,
    limit: int = 150,
    timeout: float = 17,
) -> httpx.AsyncClient:
    def fake_client(key: SecretStr | None) -> MonidClient:
        return MonidClient(key, transport=provider)

    monkeypatch.setattr("app.container.MonidClient", fake_client)
    monkeypatch.setenv("MONID_API_KEY", KEY)
    monkeypatch.setenv("MONID_DB_PATH", str(tmp_path / "subdir" / "parts.db"))
    monkeypatch.setenv("MONID_DAILY_LIMIT_MICRO_DOLLARS", str(limit))
    monkeypatch.setenv("MONID_PARTS_TIMEOUT_SECONDS", str(timeout))
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=create_app()), base_url="http://test"
    )


async def test_app_from_provider_to_receipt_and_cache(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    requests: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(
            200,
            content=b"""{
                "status": "COMPLETED",
                "providerResponse": {"httpStatus": 200},
                "billing": {"reportedCost": {
                    "value": 112, "unit": "MICRO_DOLLAR", "currency": "USD"
                }},
                "output": {"products": [{
                    "product_id": "p25",
                    "title": "Shelf bracket",
                    "url": "https://www.walmart.com/ip/test/25",
                    "price": {"amount": 9.123456, "currency": "USD"}
                }]}
            }""",
        )

    async with app_client(tmp_path, monkeypatch, httpx.MockTransport(respond)) as client:
        first = await client.post(PATH, json={"query": " bracket "})
        second = await client.post(PATH, json={"query": "bracket"})
        limited = await client.post(PATH, json={"query": "another"})
    (sent,) = requests
    assert str(sent.url) == "https://api.monid.ai/v1/run"
    assert sent.method == "POST"
    assert sent.headers["authorization"] == f"Bearer {KEY}"
    assert sent.extensions["timeout"]["read"] == 17
    assert json.loads(sent.content, parse_float=Decimal) == {
        "provider": "litescrape",
        "endpoint": "/walmart/search",
        "input": {"queryParams": {"query": "bracket"}},
        "maxCost": Decimal("0.00015"),
    }
    for response, cached, cost in [(first, False, 112), (second, True, 0)]:
        assert response.status_code == 200
        assert KEY not in response.text
        result = response.json(parse_float=Decimal)
        assert result["items"] == [
            {
                "id": "p25",
                "title": "Shelf bracket",
                "brand": None,
                "price": Decimal("9.123456"),
                "currency": "USD",
                "url": "https://www.walmart.com/ip/test/25",
                "image": None,
                "store": "Walmart",
            }
        ]
        (receipt,) = result["receipts"]
        assert receipt["endpoint"] == "/walmart/search"
        assert receipt["ok"] is True
        assert receipt["micro_dollars"] == cost
        assert receipt["estimated"] is False
        assert receipt["cached"] is cached
        assert receipt["shared"] is False
        assert type(receipt["ms"]) is int and receipt["ms"] >= 0
    assert limited.status_code == 429
    assert limited.json()["code"] == "limit_reached"
    assert KEY not in caplog.text
    assert KEY not in limited.text


def completed(output: object, cost: int, status: int = 200) -> httpx.Response:
    return httpx.Response(
        status,
        json={
            "status": "COMPLETED",
            "providerResponse": {"httpStatus": status},
            "billing": {"reportedCost": {"value": cost, "unit": "MICRO_DOLLAR", "currency": "USD"}},
            "output": output,
        },
    )


async def test_empty_walmart_and_home_depot_match_survive_restart_independently(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    product = {"title": "Bracket", "url": LINK, "price": {"amount": 5, "currency": "USD"}}
    endpoints: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        endpoint = json.loads(request.content)["endpoint"]
        endpoints.append(endpoint)
        if endpoint == "/walmart/search":
            return completed({"products": []}, 45)
        return completed({"products": [product]}, 150)

    for cached in (False, True):
        async with app_client(
            tmp_path, monkeypatch, httpx.MockTransport(respond), limit=195
        ) as client:
            response = await client.post(PATH, json={"query": "bracket"})
        assert response.status_code == 200
        (item,) = response.json()["items"]
        assert item["store"] == "Home Depot" and item["url"] == LINK
        first, second = response.json()["receipts"]
        assert first["endpoint"] == "/walmart/search" and first["ok"] is True
        assert second["endpoint"] == "/homedepot/search" and second["ok"] is True
        assert first["cached"] is second["cached"] is cached
        assert first["micro_dollars"] == (0 if cached else 45)
        assert second["micro_dollars"] == (0 if cached else 150)
    assert endpoints == ["/walmart/search", "/homedepot/search"]


async def test_accepted_run_poll_timeout_exhausts_budget_before_fallback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    endpoints: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        endpoint = json.loads(request.content)["endpoint"]
        endpoints.append(endpoint)
        if endpoint == "/walmart/search":
            return httpx.Response(202, json={"status": "RUNNING", "runId": "pending"})
        return completed({"products": []}, 150)

    async with app_client(
        tmp_path, monkeypatch, httpx.MockTransport(respond), limit=150, timeout=0.02
    ) as client:
        response = await client.post(PATH, json={"query": "bracket"})
        assert response.status_code == 429 and response.json()["code"] == "limit_reached"
        (receipt,) = response.json()["receipts"]
        assert receipt["micro_dollars"] == 150 and receipt["estimated"] and not receipt["ok"]
        assert (await client.post(PATH, json={"query": "other"})).status_code == 429
    assert endpoints == ["/walmart/search"]


async def test_estimated_walmart_and_confirmed_home_depot_are_distinct(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    product = {"title": "Bracket", "url": LINK, "price": {"amount": 5, "currency": "USD"}}

    def respond(request: httpx.Request) -> httpx.Response:
        if json.loads(request.content)["endpoint"] == "/walmart/search":
            row = {**product, "url": "https://www.walmart.com/ip/1"}
            data = completed({"products": [row]}, 0).json()
            del data["billing"]
            return httpx.Response(200, json=data)
        return completed({"products": [product]}, 95)

    async with app_client(tmp_path, monkeypatch, httpx.MockTransport(respond), limit=300) as api:
        response = await api.post(PATH, json={"query": "bracket"})
        assert response.status_code == 200
        first, second = response.json()["receipts"]
        assert first["estimated"] is True and not first["ok"] and first["micro_dollars"] == 150
        assert second["estimated"] is False and second["ok"] and second["micro_dollars"] == 95
        assert (await api.post(PATH, json={"query": "other"})).status_code == 429


async def test_malformed_products_fail_both_stores_without_caching_and_keep_costs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    endpoints: list[str] = []
    product = {"title": "Bracket", "url": LINK, "price": {"amount": 5, "currency": "USD"}}

    def respond(request: httpx.Request) -> httpx.Response:
        endpoints.append(json.loads(request.content)["endpoint"])
        row = product if len(endpoints) == 4 else {"error": "unavailable"}
        return completed({"products": [row]}, 75)

    async with app_client(tmp_path, monkeypatch, httpx.MockTransport(respond), limit=375) as api:
        failed = await api.post(PATH, json={"query": "bracket"})
        assert failed.status_code == 502 and failed.json()["code"] == "provider_failed"
        first, second = failed.json()["receipts"]
        for receipt in (first, second):
            assert not receipt["ok"] and not receipt["cached"]
            assert receipt["micro_dollars"] == 75 and not receipt["estimated"]
        recovered = await api.post(PATH, json={"query": "bracket"})
        assert recovered.status_code == 200 and recovered.json()["items"][0]["url"] == LINK
        assert (await api.post(PATH, json={"query": "other"})).status_code == 429
    assert endpoints == ["/walmart/search", "/homedepot/search"] * 2


@pytest.mark.parametrize("first_cost", [0, 75])
async def test_five_equal_searches_share_fallback_retry_and_charges(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, first_cost: int
) -> None:
    product = {"title": "Bracket", "url": LINK, "price": {"amount": 5, "currency": "USD"}}
    runs = [
        completed({"products": "broken"}, first_cost) if first_cost else completed(None, 0, 503),
        completed(None, 0, 503),
        completed({"products": [product]}, 150),
    ]
    endpoints: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        body = json.loads(request.content, parse_float=Decimal)
        assert body["provider"] == "litescrape"
        assert body["maxCost"] == Decimal("0.00015")
        assert body["input"] == {"queryParams": {"query": "bracket"}}
        endpoints.append(body["endpoint"])
        return runs.pop(0)

    async with app_client(
        tmp_path, monkeypatch, httpx.MockTransport(respond), limit=first_cost + 150
    ) as client:
        responses = await asyncio.gather(
            *(client.post(PATH, json={"query": "bracket"}) for _ in range(5))
        )
        assert all(response.status_code == 200 for response in responses)
        for index, response in enumerate(responses):
            result = response.json()
            (item,) = result["items"]
            assert item["store"] == "Home Depot"
            first, second = result["receipts"]
            assert first["endpoint"] == "/walmart/search" and first["ok"] is False
            assert second["endpoint"] == "/homedepot/search" and second["ok"] is True
            for receipt, charge in ((first, first_cost), (second, 150)):
                assert receipt["shared"] is (index != 0)
                assert receipt["micro_dollars"] == (charge if index == 0 else 0)
                assert receipt["cached"] is False
                assert type(receipt["ms"]) is int and receipt["ms"] >= 0
        limited = await client.post(PATH, json={"query": "another"})
        assert limited.status_code == 429
        assert limited.json()["code"] == "limit_reached"
    assert endpoints == ["/walmart/search", "/homedepot/search", "/homedepot/search"]
    assert not runs


@pytest.mark.parametrize("times_out", [False, True])
async def test_gateway_failure_or_timeout_then_provider_outage(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, times_out: bool
) -> None:
    endpoints: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        endpoint = json.loads(request.content)["endpoint"]
        endpoints.append(endpoint)
        if endpoint == "/walmart/search":
            if times_out:
                raise httpx.ReadTimeout("unavailable")
            return httpx.Response(502)
        return completed(None, 0, 503)

    async with app_client(tmp_path, monkeypatch, httpx.MockTransport(respond), limit=450) as client:
        for _ in range(2):
            response = await client.post(PATH, json={"query": "bracket"})
            assert response.status_code == 502
            assert response.json()["code"] == "provider_failed"
            first, second = response.json()["receipts"]
            assert first["endpoint"] == "/walmart/search"
            assert second["endpoint"] == "/homedepot/search"
            assert first["micro_dollars"] == 150 and first["estimated"] is True
            assert second["micro_dollars"] == 0 and second["estimated"] is False
            for receipt in (first, second):
                assert receipt["ok"] is False
                assert receipt["cached"] is receipt["shared"] is False
        # A third Walmart attempt consumes the last 150. No fallback fits.
        last = await client.post(PATH, json={"query": "bracket"})
        assert last.status_code == 429 and last.json()["code"] == "limit_reached"
        (receipt,) = last.json()["receipts"]
        assert receipt["estimated"] and receipt["micro_dollars"] == 150
        exhausted = await client.post(PATH, json={"query": "bracket"})
        assert exhausted.status_code == 429 and "receipts" not in exhausted.json()
    assert endpoints == ["/walmart/search", "/homedepot/search", "/homedepot/search"] * 2 + [
        "/walmart/search"
    ]


async def test_billed_unusable_output_counts_toward_the_fallback_limit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        assert json.loads(request.content)["endpoint"] == "/walmart/search"
        return completed({"data": {"download_link": "https://files.test/results"}}, 75)

    async with app_client(tmp_path, monkeypatch, httpx.MockTransport(respond), limit=224) as client:
        response = await client.post(PATH, json={"query": "bracket"})
        assert response.status_code == 429
        assert response.json()["code"] == "limit_reached"
        (receipt,) = response.json()["receipts"]
        assert receipt["endpoint"] == "/walmart/search" and receipt["ok"] is False
        assert receipt["micro_dollars"] == 75


async def test_rate_limit_releases_the_budget_and_not_found_is_cached(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    statuses = [429, 404, 404]

    def respond(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={"status": "COMPLETED", "providerResponse": {"httpStatus": statuses.pop(0)}},
        )

    query = {"query": "rare part"}
    async with app_client(tmp_path, monkeypatch, httpx.MockTransport(respond)) as client:
        limited = await client.post(PATH, json=query)
        assert limited.status_code == 429
        assert limited.json()["code"] == "rate_limited"
        for cached in (False, True):
            response = await client.post(PATH, json=query)
            assert response.status_code == 200
            assert response.json()["items"] == []
            first, second = response.json()["receipts"]
            assert first["endpoint"] == "/walmart/search"
            assert second["endpoint"] == "/homedepot/search"
            for receipt in (first, second):
                assert receipt["ok"] is True
                assert receipt["cached"] is cached
                assert receipt["shared"] is False
                assert receipt["micro_dollars"] == 0
    assert statuses == []


_CASES = json.loads(
    (Path(__file__).resolve().parents[3] / "evals/fixtures/electrical.json").read_text()
)


@pytest.mark.parametrize("query", _CASES["forbiddenParts"])
async def test_fixed_electrical_parts_never_reach_catalog(query: str) -> None:
    catalog = Catalog()
    assert (await post(catalog, {"query": query})).status_code == 422
    assert not catalog.queries


@pytest.mark.parametrize("query", _CASES["allowedParts"])
async def test_bulbs_and_plug_in_devices_still_reach_catalog(query: str) -> None:
    catalog = Catalog()
    assert (await post(catalog, {"query": query})).status_code == 200
    assert catalog.queries == [query]


async def test_configured_daily_limit_survives_app_restart(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    queries: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        queries.append(json.loads(request.content)["input"]["queryParams"]["query"])
        product = {
            "title": "Bracket",
            "url": "https://www.walmart.com/ip/1",
            "price": {"amount": 5, "currency": "USD"},
        }
        return completed({"products": [product]}, 150)

    for query, status in [("bracket", 200), ("another bracket", 429)]:
        async with app_client(
            tmp_path, monkeypatch, httpx.MockTransport(respond), limit=150
        ) as api:
            response = await api.post(PATH, json={"query": query})
            assert response.status_code == status
    assert response.json()["code"] == "limit_reached"
    assert queries == ["bracket"]


@pytest.mark.parametrize("limit", [300, 600])
async def test_billed_walmart_failure_does_not_hide_cached_home_depot_result(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, limit: int
) -> None:
    endpoints: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        endpoint = json.loads(request.content)["endpoint"]
        endpoints.append(endpoint)
        if endpoint == "/walmart/search":
            return completed({"products": "broken"}, 150)
        product = {"title": "Bracket", "url": LINK, "price": {"amount": 5, "currency": "USD"}}
        return completed({"products": [product]}, 150)

    async with app_client(tmp_path, monkeypatch, httpx.MockTransport(respond), limit) as api:
        first = await api.post(PATH, json={"query": "bracket"})
        assert [r["micro_dollars"] for r in first.json()["receipts"]] == [150, 150]
        again = await api.post(PATH, json={"query": "bracket"})
    assert again.status_code == 200
    assert again.json()["items"] == first.json()["items"]
    (hit,) = again.json()["receipts"]
    assert hit["cached"] and hit["micro_dollars"] == 0
    assert endpoints == ["/walmart/search", "/homedepot/search"]
