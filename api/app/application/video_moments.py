import asyncio
import hashlib
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Protocol

from app.application.paid_calls import Cache, ToolError
from app.domain.spending import Receipt
from app.domain.video_moments import (
    NumberedText,
    Subtitle,
    Video,
    VideoMoment,
    candidates,
    eligible,
    fill_missing,
    moments,
    numbered,
)

type Transcript = tuple[tuple[Subtitle, ...], Receipt]


class VideoSearch(Protocol):
    async def search(self, task: str) -> tuple[tuple[Video, ...], Receipt]: ...


class EmbedCheck(Protocol):
    async def available(self, video_id: str) -> bool: ...


class TranscriptSource(Protocol):
    async def get(self, video_id: str) -> Transcript: ...

    async def cached(self, video_id: str) -> Transcript | None: ...


class MomentPicker(Protocol):
    async def pick(
        self, task: str, video: Video, steps: NumberedText, lines: NumberedText
    ) -> tuple[tuple[object, object], ...]: ...


@dataclass(frozen=True)
class VideoMomentsResult:
    items: tuple[VideoMoment, ...]
    receipts: tuple[Receipt, ...]


@dataclass(frozen=True)
class _MatchRequest:
    video: Video
    lines: tuple[Subtitle, ...]
    key: str
    cached: tuple[VideoMoment, ...] | None


@dataclass
class FindVideoMoments:
    search: VideoSearch
    fallback: VideoSearch
    embed: EmbedCheck
    subtitles: TranscriptSource
    picker: MomentPicker
    matches: Cache[VideoMoment]

    async def __call__(
        self,
        task: str,
        steps: tuple[str, ...],
        disconnected: Callable[[], Awaitable[bool]] | None = None,
    ) -> VideoMomentsResult:
        receipts: list[Receipt] = []
        requested = numbered(steps)
        videos: list[Video] = []
        groups: dict[str, tuple[VideoMoment, ...]] = {}

        def selected() -> tuple[VideoMoment, ...]:
            # Rank in search order even when cache hits were examined first.
            return fill_missing(requested, (groups.get(v.id, ()) for v in videos))

        try:
            videos = await self._search(task, receipts)
            cold: list[Video] = []
            pending: list[_MatchRequest] = []
            for video in videos:
                hit = await self.subtitles.cached(video.id)
                if hit is None:
                    cold.append(video)
                    continue
                lines, receipt = hit
                receipts.append(receipt)
                if lines:
                    request = await self._request(task, requested, video, lines)
                    if request.cached is None:
                        pending.append(request)
                    else:
                        groups[video.id] = request.cached

            # Keep cached lookups parallel, but stop scheduling as soon as one
            # tutorial wins. Several partial hits can still lose to one tutorial.
            slots = asyncio.Semaphore(2)

            async def match_cached(req: _MatchRequest) -> None:
                async with slots:
                    if any(len(group) == len(requested) for group in groups.values()):
                        return
                    groups[req.video.id] = await self._pick(task, requested, req)

            if pending:
                results = await asyncio.gather(
                    *(match_cached(req) for req in pending), return_exceptions=True
                )
                # Keep successful siblings even if another model request timed out.
                for result in results:
                    if isinstance(result, BaseException):
                        raise result

            # Never prepay for another transcript. Only cold calls use the purchase cap.
            for video in cold[:3]:
                if len(selected()) == len(requested) or (disconnected and await disconnected()):
                    break
                try:
                    lines, receipt = await self.subtitles.get(video.id)
                except ToolError as error:
                    if error.code != "limit_reached":
                        raise
                    receipts.extend(error.receipts)
                    break
                receipts.append(receipt)
                if lines:
                    request = await self._request(task, requested, video, lines)
                    groups[video.id] = await self._pick(task, requested, request)
        except ToolError as error:
            receipts.extend(error.receipts)
            if not selected():
                raise ToolError(error.code, receipts=tuple(receipts)) from None
        return VideoMomentsResult(
            tuple(sorted(selected(), key=lambda item: item.step)), tuple(receipts)
        )

    async def _search(self, task: str, receipts: list[Receipt]) -> list[Video]:
        try:
            videos, receipt = await self.search.search(task)
        except ToolError as error:
            if error.code != "rate_limited":
                raise
            receipts.extend(error.receipts)
            videos, receipt = await self.fallback.search(task)
        receipts.append(receipt)
        valid = eligible(videos)
        checks = await asyncio.gather(*(self.embed.available(video.id) for video in valid))
        return list(candidates(valid, checks))

    async def _request(
        self,
        task: str,
        steps: NumberedText,
        video: Video,
        lines: tuple[Subtitle, ...],
    ) -> _MatchRequest:
        # A refreshed transcript can change line numbers even for the same video.
        data = [
            task,
            steps,
            video.id,
            video.title,
            video.duration_seconds,
            [(s.text, s.start, s.end) for s in lines],
        ]
        key = "moments:" + hashlib.sha256(json.dumps(data).encode()).hexdigest()
        cached = await self.matches.get(key, datetime.now(UTC))
        if cached is not None:
            cached = tuple(
                item
                for item in cached
                if item.video == video.id and 0 <= item.second < item.end <= video.duration_seconds
            )
        return _MatchRequest(video, lines, key, cached)

    async def _pick(
        self, task: str, steps: NumberedText, request: _MatchRequest
    ) -> tuple[VideoMoment, ...]:
        if request.cached is not None:
            return request.cached
        lines = numbered(line.text for line in request.lines)
        choices = await self.picker.pick(task, request.video, steps, lines)
        result = moments(request.video, steps, request.lines, choices, task)
        await self.matches.put(request.key, result, datetime.now(UTC), timedelta(days=7))
        return result
