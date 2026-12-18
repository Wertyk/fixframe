import asyncio
import json
from collections.abc import Callable
from pathlib import Path

import httpx
import pytest
from pydantic import SecretStr
from starlette.types import Message, Scope

from app.infrastructure.monid.client import MonidClient
from app.infrastructure.ollama.moments import OllamaMomentPicker
from app.infrastructure.settings import OllamaSettings
from app.infrastructure.youtube_oembed import YouTubeOEmbed
from app.main import create_app

pytestmark = pytest.mark.asyncio

PATH = "/api/tools/video_moments"
QUERY = {"task": " Fix a drawer ", "steps": [" Release the clips ", "Pull out the drawer"]}
KEY = "test-private-key"
VIDEO = {"id": "drawer_1-xy", "title": "Drawer guide", "durationSeconds": 165}


def unexpected(request: httpx.Request) -> httpx.Response:
    raise AssertionError(f"Unexpected request to {request.url}")


type Handler = Callable[[httpx.Request], httpx.Response]


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Callable[..., httpx.AsyncClient]:
    monkeypatch.setenv("MONID_API_KEY", KEY)
    monkeypatch.setenv("MONID_DB_PATH", str(tmp_path / "cache.db"))
    monkeypatch.setenv("OLLAMA_MODEL", "screen-model")

    def build(
        provider: Handler = unexpected,
        embed: Handler = unexpected,
        model: Handler = unexpected,
        limit: int = 6000,
    ) -> httpx.AsyncClient:
        def monid(key: SecretStr | None) -> MonidClient:
            return MonidClient(key, transport=httpx.MockTransport(provider))

        def picker(settings: OllamaSettings) -> OllamaMomentPicker:
            return OllamaMomentPicker(settings, httpx.MockTransport(model))

        monkeypatch.setattr("app.container.MonidClient", monid)
        monkeypatch.setattr("app.container.OllamaMomentPicker", picker)
        monkeypatch.setattr(
            "app.container.YouTubeOEmbed", lambda: YouTubeOEmbed(httpx.MockTransport(embed))
        )
        monkeypatch.setenv("MONID_DAILY_LIMIT_MICRO_DOLLARS", str(limit))
        return httpx.AsyncClient(
            transport=httpx.ASGITransport(app=create_app()), base_url="http://test"
        )

    return build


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


async def test_partial_answer_restart_cache_and_shared_parts_budget(
    client: Callable[..., httpx.AsyncClient],
) -> None:
    endpoints: list[str] = []

    def provider(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        endpoints.append(body["endpoint"])
        if body["provider"] == "sft":
            assert body["input"]["body"]["query"] == "Fix a drawer"
            return completed({"videos": [VIDEO, {**VIDEO, "id": "drawer_2-xy"}]}, 0)
        assert body["input"]["body"]["video_id"] == VIDEO["id"]
        return completed(
            [
                {
                    "video_id": VIDEO["id"],
                    "items": [
                        {"text": "Pull out", "start_time": 99.87, "end_time": 101.2},
                        {"text": "the drawer slowly.", "start_time": 101, "end_time": 104},
                    ],
                }
            ],
            6000,
        )

    def model(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        assert body["model"] == "screen-model"
        data = json.loads(body["messages"][1]["content"])
        assert data["steps"] == [[1, "Release the clips"], [2, "Pull out the drawer"]]
        text = '{"matches":[{"step":1,"line":42},{"step":2,"line":1}]}'
        return httpx.Response(
            200,
            json={
                "message": {"role": "assistant", "content": text},
                "done": True,
                "done_reason": "stop",
            },
        )

    def embed(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200)

    async with client(provider, embed, model) as api:
        first = await api.post(PATH, json=QUERY)
        limited = await api.post("/api/tools/find_parts", json={"query": "drawer clips"})
        assert limited.status_code == 429 and limited.json()["code"] == "limit_reached"
    async with client(unexpected, embed, unexpected) as api:
        again = await api.post(PATH, json=QUERY)
    assert endpoints == ["/free/youtube/search", "/serp/youtube-subtitles"]
    for response, cached in [(first, False), (again, True)]:
        assert response.status_code == 200 and KEY not in response.text
        assert response.json()["items"] == [
            {
                "step": 2,
                "video": VIDEO["id"],
                "second": 97,
                "end": 131,
                "title": VIDEO["title"],
                "quote": "Pull out the drawer slowly.",
            }
        ]
        search, subtitles = response.json()["receipts"]
        assert search["micro_dollars"] == 0 and search["cached"] is cached
        assert subtitles == {
            "provider": "dataforseo",
            "endpoint": "/serp/youtube-subtitles",
            "micro_dollars": 0 if cached else 6000,
            "estimated": False,
            "ms": subtitles["ms"],
            "ok": True,
            "shared": False,
            "cached": cached,
        }
        assert type(subtitles["ms"]) is int and subtitles["ms"] >= 0


@pytest.mark.parametrize(
    "data",
    [
        {},
        {"task": "a"},
        {"steps": ["ok"]},
        *({"task": task, "steps": ["ok"]} for task in [" ", 1, None, False]),
        *(
            {"task": "a", "steps": steps}
            for steps in [[], ["x"] * 7, [" "], ["x" * 161], [""], [3], [None], [False], "x", None]
        ),
    ],
)
async def test_invalid_queries_never_reach_search(
    client: Callable[..., httpx.AsyncClient], data: object
) -> None:
    async with client() as api:
        assert (await api.post(PATH, json=data)).status_code == 422


async def test_maximum_steps_and_paid_search_preserve_rate_limit_receipt(
    client: Callable[..., httpx.AsyncClient],
) -> None:
    requests: list[str] = []

    def provider(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        requests.append(body["provider"])
        if body["provider"] == "sft":
            return httpx.Response(429)
        return completed({"videos": []}, 150)

    async with client(provider) as api:
        result = await api.post(PATH, json={"task": "a", "steps": [" x" + "é" * 159 + " "] * 6})
    assert requests == ["sft", "litescrape"]
    assert result.status_code == 200 and result.json()["items"] == []
    free, paid = result.json()["receipts"]
    assert not free["ok"] and free["micro_dollars"] == 0
    assert paid["ok"] and paid["micro_dollars"] == 150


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
async def test_safe_error_response(
    client: Callable[..., httpx.AsyncClient],
    monkeypatch: pytest.MonkeyPatch,
    code: str,
    status: int,
) -> None:
    def provider(request: httpx.Request) -> httpx.Response:
        if code == "timeout":
            raise httpx.ReadTimeout(KEY)
        http_status = {"rate_limited": 429, "limit_reached": 429, "no_credit": 402}.get(code, 500)
        return httpx.Response(http_status, text=KEY)

    if code == "not_configured":
        monkeypatch.setenv("MONID_API_KEY", "")
    async with client(provider, limit=0 if code == "limit_reached" else 6000) as api:
        response = await api.post(PATH, json=QUERY)
    assert response.status_code == status and KEY not in response.text
    data = response.json()
    assert data["code"] == code and 0 < len(data["message"]) < 100
    if code == "not_configured":
        assert "receipts" not in data
    else:
        assert len(data["receipts"]) == (2 if code == "rate_limited" else 1)
        assert all(not receipt["ok"] for receipt in data["receipts"])


@pytest.mark.parametrize("status", ["FAILED", "COMPLETED"])
async def test_terminal_provider_429_runs_paid_search(
    client: Callable[..., httpx.AsyncClient], status: str
) -> None:
    providers = []

    def provider(request: httpx.Request) -> httpx.Response:
        providers.append(json.loads(request.content)["provider"])
        if providers[-1] == "sft":
            return httpx.Response(
                200,
                json={
                    **completed([], 0).json(),
                    "status": status,
                    "providerResponse": {"httpStatus": 429},
                },
            )
        return completed({"videos": []}, 150)

    async with client(provider) as api:
        result = await api.post(PATH, json=QUERY)
    assert providers == ["sft", "litescrape"]
    assert [r["micro_dollars"] for r in result.json()["receipts"]] == [0, 150]


@pytest.mark.parametrize("after_first", [False, True])
async def test_disconnect_stops_subtitle_purchases(
    client: Callable[..., httpx.AsyncClient], after_first: bool
) -> None:
    purchases = []

    def provider(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        if body["provider"] == "sft":
            return completed({"videos": [{**VIDEO, "id": f"drawer_{i}-xy"} for i in range(3)]}, 0)
        purchases.append(body["input"]["body"]["video_id"])
        return completed([{"items": [{"text": "Intro", "start_time": 1}]}], 6000)

    def model(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "message": {
                    "role": "assistant",
                    "content": '{"matches":[{"step":1,"line":null},{"step":2,"line":null}]}',
                },
                "done": True,
                "done_reason": "stop",
            },
        )

    body_sent = False

    async def receive() -> Message:
        nonlocal body_sent
        if not body_sent:
            body_sent = True
            return {"type": "http.request", "body": json.dumps(QUERY).encode()}
        if after_first and not purchases:
            await asyncio.Event().wait()
        return {"type": "http.disconnect"}

    messages = []

    async def send(message: Message) -> None:
        messages.append(message)

    scope: Scope = {
        "type": "http",
        "method": "POST",
        "path": PATH,
        "query_string": b"",
        "headers": [
            (b"content-type", b"application/json"),
            (b"x-video-lookup", b"123456781234456789ab123456789abc"),
        ],
    }
    async with (
        client(provider, lambda _: httpx.Response(200), model, limit=18000),
        asyncio.timeout(3),
    ):
        app = create_app()
        await app(scope, receive, send)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as api:
            missing = await api.post(
                f"{PATH}/receipts",
                headers={"X-Video-Lookup": "00000000-1234-4567-89ab-123456789abc"},
            )
            recovered = await api.post(
                f"{PATH}/receipts",
                headers={"X-Video-Lookup": "12345678-1234-4567-89ab-123456789abc"},
            )
        assert missing.json() == {"items": [], "receipts": []}
        assert recovered.json() == {
            "items": [],
            "receipts": json.loads(messages[-1]["body"])["receipts"],
        }
    assert len(purchases) == int(after_first)
    if after_first:
        assert sum(r["micro_dollars"] for r in json.loads(messages[-1]["body"])["receipts"]) == 6000


@pytest.mark.parametrize("cost", [0, 6000])
async def test_three_cached_empty_or_unusable_transcripts_leave_attempts_for_fourth(
    client: Callable[..., httpx.AsyncClient], cost: int
) -> None:
    ids = [f"drawer_{n}-xy" for n in range(1, 5)]
    purchases: list[str] = []

    def provider(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        if body["provider"] == "sft":
            return completed({"videos": [{**VIDEO, "id": key} for key in ids]}, 0)
        key = body["input"]["body"]["video_id"]
        purchases.append(key)
        if key != ids[-1]:
            return completed([], cost)
        return completed(
            [{"items": [{"text": "Release the two drawer clips.", "start_time": 9}]}], 6000
        )

    def match(request: httpx.Request) -> httpx.Response:
        text = '{"matches":[{"step":1,"line":1}]}'
        return httpx.Response(
            200,
            json={
                "message": {"role": "assistant", "content": text},
                "done": True,
                "done_reason": "stop",
            },
        )

    async with client(provider, lambda _: httpx.Response(200), match, limit=24000) as api:
        first = await api.post(PATH, json=QUERY)
        assert first.json()["items"] == [] and purchases == ids[:3]
        fresh = await api.post(PATH, json={"task": "Another drawer", "steps": ["Release clips"]})
    assert [item["video"] for item in fresh.json()["items"]] == [ids[-1]]
    assert purchases == ids
    assert sum(r["micro_dollars"] for r in fresh.json()["receipts"]) == 6000
