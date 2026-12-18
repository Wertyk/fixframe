import re
from dataclasses import dataclass
from datetime import timedelta
from decimal import Decimal

from app.application.paid_calls import ClaimAttempt, Endpoint, PaidCalls, ToolError
from app.application.video_moments import Transcript
from app.domain.spending import Receipt
from app.domain.video_moments import Subtitle, Video

_FREE = Endpoint("sft", "/free/youtube/search", 0)
_PAID = Endpoint("litescrape", "/youtube/search", 150)
_SUBTITLES = Endpoint(
    "dataforseo",
    "/serp/youtube-subtitles",
    6000,
    cache_ttl=timedelta(days=7),
    unusable_ttl=timedelta(hours=24),
)


def _duration(value: object) -> int | None:
    if type(value) is int:
        return value
    if isinstance(value, str) and re.fullmatch(r"[0-9]{1,5}(:[0-5][0-9]){0,2}", value):
        seconds = 0
        for part in value.split(":"):
            seconds = seconds * 60 + int(part)
        return seconds
    return None


def _videos(output: object) -> tuple[Video, ...]:
    rows = output.get("videos", output.get("results")) if isinstance(output, dict) else output
    if not isinstance(rows, list):
        raise ToolError("provider_failed")
    videos: list[Video] = []
    for row in rows[:8]:
        if not isinstance(row, dict):
            continue
        video_id = row.get("id") or row.get("video_id") or row.get("videoId")
        title = row.get("title")
        duration = _duration(
            row.get("durationSeconds", row.get("duration_seconds", row.get("duration")))
        )
        if (
            isinstance(video_id, str)
            and re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id)
            and isinstance(title, str)
            and title.strip()
            and duration is not None
        ):
            videos.append(Video(video_id, title, duration))
    return tuple(videos)


@dataclass(frozen=True)
class MonidVideoSearch:
    calls: PaidCalls[Video]
    paid: bool = False

    async def search(self, task: str) -> tuple[tuple[Video, ...], Receipt]:
        if self.paid:
            return await self.calls.run(
                _PAID, {"queryParams": {"q": task, "type": "video"}}, _videos
            )
        return await self.calls.run(_FREE, {"body": {"query": task, "limit": 8}}, _videos)


def _inputs(video_id: str) -> dict[str, object]:
    return {"body": {"video_id": video_id, "location_code": 2840, "language_code": "en"}}


def _subtitles(output: object, video_id: str) -> tuple[Subtitle, ...]:
    if output == []:
        return ()
    if not isinstance(output, list) or not isinstance(output[0], dict):
        raise ToolError("provider_failed")
    data = output[0]
    if data.get("video_id", video_id) != video_id:
        raise ToolError("provider_failed")
    rows = data.get("items")
    if rows is None and ("items" in data or data.get("subtitles_count") == 0):
        return ()
    if not isinstance(rows, list):
        raise ToolError("provider_failed")
    lines: list[Subtitle] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        text = row.get("text")
        start = row.get("start_time")
        if (
            isinstance(text, str)
            and text.strip()
            and isinstance(start, int | Decimal)
            and not isinstance(start, bool)
            and 0 <= start < 1200
        ):
            end = row.get("end_time")
            end_seconds = None
            if isinstance(end, int | Decimal) and not isinstance(end, bool) and start < end <= 1200:
                end_seconds = float(end)
            lines.append(Subtitle(text, float(start), end_seconds))
    return tuple(lines)


@dataclass(frozen=True)
class MonidSubtitles:
    calls: PaidCalls[Subtitle]

    async def get(self, video_id: str, claim: ClaimAttempt | None = None) -> Transcript:
        return await self.calls.run(
            _SUBTITLES, _inputs(video_id), lambda output: _subtitles(output, video_id), claim
        )

    async def cached(self, video_id: str) -> Transcript | None:
        return await self.calls.cached(_SUBTITLES, _inputs(video_id))
