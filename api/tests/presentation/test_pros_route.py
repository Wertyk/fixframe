import json
from pathlib import Path

import httpx
import pytest
from pydantic import SecretStr

from app.infrastructure.monid.client import MonidClient
from app.main import create_app

pytestmark = pytest.mark.asyncio
PATH = "/api/tools/find_pros"
QUERY = {"trade": " plumber ", "location": " Austin, Texas "}


def completed(output: object, cost: int) -> httpx.Response:
    return httpx.Response(
        200,
        json={
            "status": "COMPLETED",
            "providerResponse": {"httpStatus": 200},
            "billing": {"reportedCost": {"value": cost, "unit": "MICRO_DOLLAR", "currency": "USD"}},
            "output": output,
        },
    )


@pytest.fixture
def requests() -> list[dict[str, object]]:
    return []


@pytest.fixture
def responses() -> list[httpx.Response]:
    return []


@pytest.fixture
def client(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    requests: list[dict[str, object]],
    responses: list[httpx.Response],
) -> httpx.AsyncClient:
    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        return responses.pop(0)

    def fake_client(key: SecretStr | None) -> MonidClient:
        return MonidClient(key, transport=httpx.MockTransport(respond))

    monkeypatch.setattr("app.container.MonidClient", fake_client)
    monkeypatch.setenv("MONID_API_KEY", "fake-only")
    monkeypatch.setenv("MONID_DB_PATH", str(tmp_path / "test.db"))
    monkeypatch.setenv("MONID_DAILY_LIMIT_MICRO_DOLLARS", "2150")
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=create_app()), base_url="http://test"
    )


async def test_maps_receipt_and_response(
    client: httpx.AsyncClient, requests: list[dict[str, object]], responses: list[httpx.Response]
) -> None:
    row = {
        "title": " Plumbing Services, LLC ",
        "rating": 4.6,
        "reviews": 623,
        "phone": "(512) 555-0101",
        "place_id": "abc",
        "address": "Austin, TX 78702",
        "website": "https://example.test/?source=maps",
        "type": "Plumber",
        "business_status": "OPERATIONAL",
        "position": 1,
    }
    responses.append(completed({"local_results": [row]}, 112))
    async with client:
        response = await client.post(PATH, json=QUERY)
    assert requests == [
        {
            "provider": "litescrape",
            "endpoint": "/google/maps",
            "maxCost": 0.00015,
            "input": {
                "queryParams": {
                    "type": "search",
                    "q": "plumber",
                    "location": "Austin, Texas",
                    "z": 12,
                    "gl": "us",
                    "hl": "en",
                }
            },
        }
    ]
    assert response.status_code == 200
    assert response.json()["items"] == [
        {
            "id": "abc",
            "title": "Plumbing Services, LLC",
            "rating": 4.6,
            "reviews": 623,
            "phone": row["phone"],
            "url": row["website"],
            "address": row["address"],
        }
    ]
    (receipt,) = response.json()["receipts"]
    assert receipt["micro_dollars"] == 112 and receipt["ok"] and not receipt["cached"]


@pytest.mark.parametrize("empty", [True, False])
async def test_finder_fallback_and_shared_budget(
    client: httpx.AsyncClient,
    requests: list[dict[str, object]],
    responses: list[httpx.Response],
    empty: bool,
) -> None:
    row = {
        "title": "Pipe Repair",
        "rating": {"value": 4.7, "votes_count": 723},
        "phone": "+1 512 555 0102",
        "domain": "example.test",
        "cid": "123",
    }
    rows = [
        {**row, "title": "Closed", "is_closed_permanently": True},
        {**row, "title": ""},
        row,
        {"title": "Drain Repair", "domain": "http://example.test"},
    ]
    responses.extend(
        [
            completed({"local_results": []} if empty else {"invalid": []}, 150),
            completed([{"items": rows}], 2000),
        ]
    )
    async with client:
        response = await client.post(PATH, json=QUERY)
        limited = await client.post("/api/tools/find_parts", json={"query": "pipe"})
        cached = await client.post(PATH, json=QUERY)
    assert len(requests) == 2
    assert requests[1] == {
        "provider": "dataforseo",
        "endpoint": "/serp/google-local-finder",
        "maxCost": 0.002,
        "input": {
            "body": {
                "keyword": "plumber",
                "location_name": "Austin,Texas,United States",
                "language_code": "en",
                "depth": 10,
            }
        },
    }
    assert response.status_code == 200
    first, second = response.json()["items"]
    assert first == {
        "id": "123",
        "title": row["title"],
        "rating": 4.7,
        "reviews": 723,
        "phone": row["phone"],
        "url": "https://example.test",
        "address": None,
    }
    assert second == {
        "id": second["id"],
        "title": "Drain Repair",
        "rating": None,
        "reviews": None,
        "phone": None,
        "url": None,
        "address": None,
    }
    assert second["id"]
    maps, finder = response.json()["receipts"]
    assert maps["micro_dollars"] == 150 and maps["ok"] is empty
    assert finder["micro_dollars"] == 2000 and finder["ok"]
    assert limited.status_code == 429 and limited.json()["code"] == "limit_reached"
    assert cached.status_code == 200 and cached.json()["items"] == [first, second]
    cached_receipts = cached.json()["receipts"]
    assert cached_receipts[-1]["provider"] == "dataforseo"
    assert all(r["cached"] and r["micro_dollars"] == 0 for r in cached_receipts)


@pytest.mark.parametrize(
    "data",
    [
        {},
        {"trade": "plumber"},
        {"location": "78701"},
        *({**QUERY, "trade": value} for value in (" ", 0, False, "x" * 61)),
        *({**QUERY, "location": value} for value in ("  ", " x ", None, 12345, "y" * 81)),
    ],
)
async def test_invalid_input_never_reaches_a_provider(
    client: httpx.AsyncClient, data: object
) -> None:
    async with client:
        assert (await client.post(PATH, json=data)).status_code == 422


@pytest.mark.parametrize(("status", "code"), [(402, "no_credit"), (429, "rate_limited")])
async def test_global_failure_stops_the_chain(
    client: httpx.AsyncClient, responses: list[httpx.Response], status: int, code: str
) -> None:
    responses.append(httpx.Response(status))
    async with client:
        response = await client.post(PATH, json={"trade": "x" * 60, "location": "y" * 80})
    assert response.status_code == (503 if status == 402 else 429)
    assert response.json()["code"] == code
    (receipt,) = response.json()["receipts"]
    assert receipt["endpoint"] == "/google/maps" and not receipt["ok"]
