import asyncio
import hashlib
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime, timedelta
from typing import Protocol
from weakref import WeakValueDictionary

from app.application.paid_calls import AttemptsExhausted, Cache, ClaimAttempt, ToolError
from app.domain.spending import Receipt
from app.domain.video_moments import (
    NumberedText,
    Subtitle,
    Video,
    VideoMoment,
    cached_quote,
    candidates,
    eligible,
    fill_missing,
    moments,
    numbered,
    safe_moment,
)

type Transcript = tuple[tuple[Subtitle, ...], Receipt]
_DAILY_TRANSCRIPTS = 3


class TranscriptBudget(Protocol):
    async def claim(self, day: date, scope: str, limit: int) -> bool: ...


class VideoSearch(Protocol):
    async def search(self, task: str) -> tuple[tuple[Video, ...], Receipt]: ...


class EmbedCheck(Protocol):
    async def available(self, video_id: str) -> bool: ...


class TranscriptSource(Protocol):
    async def get(self, video_id: str, claim: ClaimAttempt) -> Transcript: ...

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
    budget: TranscriptBudget
    now: Callable[[], datetime] = lambda: datetime.now(UTC)
    _searches: WeakValueDictionary[str, asyncio.Lock] = field(
        default_factory=WeakValueDictionary, init=False, repr=False
    )

    async def __call__(
        self,
        task: str,
        steps: tuple[str, ...],
        disconnected: Callable[[], Awaitable[bool]] | None = None,
    ) -> VideoMomentsResult:
        scope = hashlib.sha256(json.dumps([task, steps]).encode()).hexdigest()
        # A concurrent retry must see the first lookup's final matches before
        # deciding the search is exhausted. Different step lists run independently.
        async with self._searches.setdefault(scope, asyncio.Lock()):
            return await self._find(scope, task, steps, disconnected)

    async def _find(
        self,
        scope: str,
        task: str,
        steps: tuple[str, ...],
        disconnected: Callable[[], Awaitable[bool]] | None,
    ) -> VideoMomentsResult:
        now = self.now().astimezone(UTC)
        negative = f"no-moments:{now.date()}:{scope}"
        if await self.matches.get(negative, now) == ():
            return VideoMomentsResult((), ())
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

            async def claim() -> bool:
                return await self.budget.claim(
                    self.now().astimezone(UTC).date(), scope, _DAILY_TRANSCRIPTS
                )

            # Only a completed search can suppress a later retry altogether.
            interrupted = False
            for video in cold:
                if len(selected()) == len(requested):
                    break
                if disconnected and await disconnected():
                    interrupted = True
                    break
                try:
                    lines, receipt = await self.subtitles.get(video.id, claim)
                except AttemptsExhausted:
                    break
                except ToolError as error:
                    if error.code != "limit_reached":
                        raise
                    receipts.extend(error.receipts)
                    interrupted = True
                    break
                receipts.append(receipt)
                if lines:
                    request = await self._request(task, requested, video, lines)
                    groups[video.id] = await self._pick(task, requested, request)
            if not interrupted and not selected():
                await self.matches.put(negative, (), now, timedelta(days=1))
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
        cached = await self.matches.get(key, self.now())
        if cached is not None:
            cached = tuple(
                replace(item, quote=cached_quote(item, lines))
                for item in cached
                if item.video == video.id
                and 0 <= item.second < item.end <= video.duration_seconds
                and safe_moment(item, lines)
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
        await self.matches.put(request.key, result, self.now(), timedelta(days=7))
        return result
