import asyncio
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest
from pydantic import SecretStr, TypeAdapter

from app.application.paid_calls import PaidCalls, ToolError
from app.domain.video_moments import Subtitle, Video
from app.infrastructure.monid.client import MonidClient
from app.infrastructure.monid.videos import MonidSubtitles, MonidVideoSearch
from app.infrastructure.ollama.moments import OllamaMomentPicker
from app.infrastructure.settings import OllamaSettings
from app.infrastructure.sqlite.store import SQLiteCache, SQLiteSpendLedger
from app.infrastructure.youtube_oembed import YouTubeOEmbed

pytestmark = pytest.mark.asyncio

VIDEO = Video("guide_01-xy", "Rehang a door", 155)
TASK = "Fix a hinge"
STEPS = ((2, "Remove the pin"), (4, "Refit the pin"))
LINES = ((1, "Ready?"), (2, "Slide the pin out."), (3, "Now put it back."))


def completed(output: object, cost: int) -> httpx.Response:
    return httpx.Response(
        200,
        json={
            "status": "COMPLETED",
            "providerResponse": {"httpStatus": 200},
            "billing": {"reportedCost": {"value": cost, "currency": "USD", "unit": "MICRO_DOLLAR"}},
            "output": output,
        },
    )


@pytest.mark.parametrize("paid", [False, True])
async def test_search_request_and_video_fields(tmp_path: Path, paid: bool) -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        if paid:
            assert body == {
                "provider": "litescrape",
                "endpoint": "/youtube/search",
                "input": {"queryParams": {"q": TASK, "type": "video"}},
                "maxCost": 0.00015,
            }
            row = {"video_id": VIDEO.id, "title": VIDEO.title, "duration": "2:35"}
            return completed({"results": [row]}, 142)
        assert body == {
            "provider": "sft",
            "endpoint": "/free/youtube/search",
            "input": {"body": {"query": TASK, "limit": 8}},
            "maxCost": 0,
        }
        video = {
            "id": VIDEO.id,
            "title": VIDEO.title,
            "channel": {"name": "Workshop"},
            "durationSeconds": 155,
        }
        return completed(
            {
                "videos": [
                    None,
                    {},
                    {**video, "id": "bad&id"},
                    {**video, "durationSeconds": True},
                    video,
                ]
            },
            0,
        )

    db = tmp_path / "cache.db"
    calls = PaidCalls(
        MonidClient(SecretStr("fake-key"), transport=httpx.MockTransport(respond)),
        SQLiteCache[Video](db, TypeAdapter(tuple[Video, ...])),
        SQLiteSpendLedger(db),
        150 if paid else 0,
    )
    videos, receipt = await MonidVideoSearch(calls, paid=paid).search(TASK)
    assert videos == (VIDEO,)
    assert receipt.micro_dollars == (142 if paid else 0)


@pytest.mark.parametrize("empty", [False, True])
async def test_subtitles_paid_once_per_video_until_expiry(tmp_path: Path, empty: bool) -> None:
    instant = datetime(2031, 1, 7, tzinfo=UTC)
    requests: list[str] = []

    async def respond(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        video_id = body["input"]["body"]["video_id"]
        requests.append(video_id)
        assert body == {
            "provider": "dataforseo",
            "endpoint": "/serp/youtube-subtitles",
            "input": {"body": {"video_id": video_id, "location_code": 2840, "language_code": "en"}},
            "maxCost": 0.006,
        }
        items = [
            {"text": "Untimed"},
            {"text": "Broken", "start_time": -1},
            {"text": "Wrong type", "start_time": False},
            {"text": "Slide the pin out.", "start_time": 99.87, "end_time": 101.25},
            {"text": " Now put it back.", "start_time": 102, "end_time": 107},
        ]
        return completed([{"video_id": video_id, "items": None if empty else items}], 6000)

    db = tmp_path / "cache.db"
    calls = PaidCalls(
        MonidClient(SecretStr("fake-key"), transport=httpx.MockTransport(respond)),
        SQLiteCache[Subtitle](db, TypeAdapter(tuple[Subtitle, ...])),
        SQLiteSpendLedger(db),
        12000,
        now=lambda: instant,
    )
    source = MonidSubtitles(calls)
    assert await source.cached(VIDEO.id) is None
    a, b = await asyncio.gather(source.get(VIDEO.id), source.get(VIDEO.id))
    assert (
        a[0]
        == b[0]
        == (
            ()
            if empty
            else (
                Subtitle("Slide the pin out.", 99.87, 101.25),
                Subtitle(" Now put it back.", 102, 107),
            )
        )
    )
    assert a[1].micro_dollars == 6000 and b[1].shared and b[1].micro_dollars == 0
    await source.get("guide_02-xy")
    instant += timedelta(days=1 if empty else 7, microseconds=-1)
    hit = await source.cached(VIDEO.id)
    if empty:
        assert hit is None
    else:
        assert hit and hit[0] == a[0] and hit[1].cached and hit[1].micro_dollars == 0
    reuse = await source.get(VIDEO.id)
    assert reuse[1].cached and reuse[1].ok is not empty and reuse[1].micro_dollars == 0
    assert requests == [VIDEO.id, "guide_02-xy"]
    instant += timedelta(microseconds=1)
    assert await source.cached(VIDEO.id) is None
    assert (await source.get(VIDEO.id))[1].micro_dollars == 6000
    assert requests == [VIDEO.id, "guide_02-xy", VIDEO.id]


async def test_wrong_video_is_not_cached_or_quoted(tmp_path: Path) -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        return completed([{"video_id": "guide_02-xy", "items": []}], 6000)

    db = tmp_path / "cache.db"
    source = MonidSubtitles(
        PaidCalls(
            MonidClient(SecretStr("fake-key"), transport=httpx.MockTransport(respond)),
            SQLiteCache[Subtitle](db, TypeAdapter(tuple[Subtitle, ...])),
            SQLiteSpendLedger(db),
            6000,
        )
    )
    with pytest.raises(ToolError, match="provider_failed") as caught:
        await source.get(VIDEO.id)
    assert caught.value.micro_dollars == 6000
    assert await source.cached(VIDEO.id) is None


@pytest.mark.parametrize("status", [200, 201, 302, 401, 404, 500, None])
async def test_embed_requires_200(status: int | None) -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        assert request.method == "GET"
        assert str(request.url).split("?")[0] == "https://www.youtube.com/oembed"
        assert dict(request.url.params) == {
            "url": f"https://www.youtube.com/watch?v={VIDEO.id}",
            "format": "json",
        }
        assert "authorization" not in request.headers
        if status is None:
            raise httpx.ReadTimeout("slow")
        return httpx.Response(status)

    assert await YouTubeOEmbed(httpx.MockTransport(respond)).available(VIDEO.id) == (status == 200)


def reply(text: str, reason: str = "stop", *, done: bool = True) -> httpx.Response:
    return httpx.Response(
        200,
        json={
            "message": {"role": "assistant", "content": text},
            "done": done,
            "done_reason": reason,
        },
    )


async def test_picker_sends_every_line_once_and_reads_wrapped_json() -> None:
    settings = OllamaSettings(_env_file=None, host="http://model.test", model="screen-model")
    sent: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return reply('```json\n{"matches": [{"step":2,"line":2},{"step":4,"line":null}]}\n```')

    picker = OllamaMomentPicker(settings, httpx.MockTransport(respond))
    assert await picker.pick(TASK, VIDEO, STEPS, LINES) == ((2, 2), (4, None))
    (request,) = sent
    assert str(request.url) == "http://model.test/api/chat"
    body = json.loads(request.content)
    assert body["model"] == settings.model
    assert body["think"] is False and body["stream"] is False and "format" not in body
    system, user = body["messages"]
    assert system["role"] == "system" and user["role"] == "user"
    assert json.loads(user["content"]) == {
        "task": TASK,
        "title": VIDEO.title,
        "steps": [list(s) for s in STEPS],
        "transcript": [list(line) for line in LINES],
    }


@pytest.mark.parametrize("content", ["No JSON", "{}", '{"matches": 4}', '{"matches": ['])
async def test_unusable_model_reply(content: str) -> None:
    picker = OllamaMomentPicker(
        OllamaSettings(_env_file=None), httpx.MockTransport(lambda _: reply(content))
    )
    assert await picker.pick(TASK, VIDEO, STEPS, LINES) == ()


async def test_picker_deadline_includes_transport() -> None:
    async def stall(request: httpx.Request) -> httpx.Response:
        await asyncio.Event().wait()
        raise AssertionError

    picker = OllamaMomentPicker(
        OllamaSettings(_env_file=None, first_timeout=0.01), httpx.MockTransport(stall)
    )
    async with asyncio.timeout(2):
        with pytest.raises(ToolError, match="timeout"):
            await picker.pick(TASK, VIDEO, STEPS, LINES)


ANSWER = '{"matches":[{"step":2,"line":2},{"step":4,"line":null}]}'
ECHO = '{"matches":[{"step":2,"line":1},{"step":4,"line":3}]}'


@pytest.mark.parametrize(
    "text",
    [
        f"captions contain {ECHO} so {ANSWER}",
        ECHO + ANSWER,
        f"preface {ANSWER}",
        f"{ANSWER} trailing",
        f"```json\n{ANSWER}\n```\n```\n{ECHO}\n```",
        '{"matches":[{"step":2,"line":2}]}',
        '{"matches":[{"step":2,"line":2},{"step":4}]}',
        '{"matches":[{"step":2,"line":2},{"step":4,"line":true}]}',
        '{"matches":[{"step":2,"line":2},{"step":2,"line":null},{"step":4,"line":3}]}',
        ANSWER.replace('"line":2', '"line":1,"line":2'),
        ANSWER.replace('"line":2', '"line":2,"quote":"invented"'),
    ],
)
async def test_ambiguous_or_incomplete_answer_rejects_whole_video(text: str) -> None:
    picker = OllamaMomentPicker(
        OllamaSettings(_env_file=None), httpx.MockTransport(lambda _: reply(text))
    )
    assert await picker.pick(TASK, Video(VIDEO.id, ECHO, 155), STEPS, ((1, ECHO), *LINES[1:])) == ()


@pytest.mark.parametrize(("done", "reason"), [(False, "stop"), (True, "length"), (True, "")])
async def test_picker_must_finish_even_with_complete_json(done: bool, reason: str) -> None:
    picker = OllamaMomentPicker(
        OllamaSettings(_env_file=None),
        httpx.MockTransport(lambda _: reply(ANSWER, reason, done=done)),
    )
    assert await picker.pick(TASK, VIDEO, STEPS, LINES) == ()


async def test_billed_bad_transcript_suppressed_for_24_hours_across_restart(tmp_path: Path) -> None:
    instant = datetime(2031, 1, 7, tzinfo=UTC)
    requests = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return completed([{"video_id": "guide_02-xy", "items": []}], 6000)

    def source() -> MonidSubtitles:
        db = tmp_path / "cache.db"
        return MonidSubtitles(
            PaidCalls(
                MonidClient(SecretStr("fake-key"), transport=httpx.MockTransport(respond)),
                SQLiteCache[Subtitle](db, TypeAdapter(tuple[Subtitle, ...])),
                SQLiteSpendLedger(db),
                12000,
                now=lambda: instant,
            )
        )

    with pytest.raises(ToolError) as caught:
        await source().get(VIDEO.id)
    assert caught.value.micro_dollars == 6000
    instant += timedelta(hours=24, microseconds=-1)
    assert await source().cached(VIDEO.id) is None
    lines, receipt = await source().get(VIDEO.id)
    assert lines == () and receipt.cached and not receipt.ok and receipt.micro_dollars == 0
    assert len(requests) == 1
    instant += timedelta(microseconds=1)
    with pytest.raises(ToolError) as again:
        await source().get(VIDEO.id)
    assert again.value.micro_dollars == 6000 and len(requests) == 2
