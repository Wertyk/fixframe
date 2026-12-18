import asyncio
from dataclasses import dataclass, field
from datetime import datetime, timedelta

import pytest

from app.application.paid_calls import ErrorCode, ToolError
from app.application.video_moments import FindVideoMoments, Transcript
from app.domain.spending import Receipt
from app.domain.video_moments import NumberedText, Subtitle, Video, VideoMoment, numbered

pytestmark = pytest.mark.asyncio

TASK = "Fix a drawer"
STEPS = ("Release the clips", "Pull out the drawer")
LINES = (Subtitle("Push the two clips.", 1), Subtitle("Pull out the drawer.", 19.8))
BOTH = ((1, 1), (2, 2))
VIDEOS = tuple(Video(key, f"Guide {key}", 100) for key in "abcd")


def receipt(name: str, cost: int = 0, *, cached: bool = False, ok: bool = True) -> Receipt:
    return Receipt("test", name, cost, 10, cached=cached, shared=False, ok=ok, estimated=False)


@dataclass
class Search:
    error: ErrorCode | None = None
    cost: int = 0
    tasks: list[str] = field(default_factory=list)

    async def search(self, task: str) -> tuple[tuple[Video, ...], Receipt]:
        self.tasks.append(task)
        if self.error:
            raise ToolError(self.error, receipts=(receipt("search", ok=False),))
        return VIDEOS, receipt("search", self.cost)


@dataclass
class Source:
    unavailable: set[str] = field(default_factory=set)
    stored: dict[str, tuple[Subtitle, ...]] = field(default_factory=dict)
    budget: int = 3
    bought: list[str] = field(default_factory=list)
    attempts: list[str] = field(default_factory=list)

    async def available(self, video_id: str) -> bool:
        return video_id not in self.unavailable

    async def cached(self, video_id: str) -> Transcript | None:
        if video_id in self.stored:
            return self.stored[video_id], receipt(video_id, cached=True)
        return None

    async def get(self, video_id: str) -> Transcript:
        if hit := await self.cached(video_id):
            return hit
        self.attempts.append(video_id)
        if len(self.bought) >= self.budget:
            raise ToolError("limit_reached")
        self.bought.append(video_id)
        self.stored[video_id] = LINES
        return LINES, receipt(video_id, 6000)


@dataclass
class Picker:
    choices: dict[str, tuple[tuple[int, int], ...]] = field(default_factory=dict)
    requests: list[tuple[str, NumberedText]] = field(default_factory=list)
    together: asyncio.Event | None = None
    timeouts: set[str] = field(default_factory=set)

    async def pick(
        self, task: str, video: Video, steps: NumberedText, lines: NumberedText
    ) -> tuple[tuple[object, object], ...]:
        assert lines == ((1, LINES[0].text), (2, LINES[1].text))
        self.requests.append((video.id, steps))
        if video.id in self.timeouts:
            raise ToolError("timeout")
        if self.together:
            if len(self.requests) == 2:
                self.together.set()
            await self.together.wait()
        return self.choices.get(video.id, ())


@dataclass
class Matches:
    data: dict[str, tuple[VideoMoment, ...]] = field(default_factory=dict)

    async def get(self, key: str, now: datetime) -> tuple[VideoMoment, ...] | None:
        return self.data.get(key)

    async def put(
        self, key: str, items: tuple[VideoMoment, ...], now: datetime, ttl: timedelta
    ) -> None:
        self.data[key] = items


def service(source: Source, picker: Picker) -> FindVideoMoments:
    return FindVideoMoments(Search(), Search(), source, source, picker, Matches())


async def test_one_video_covers_everything_and_cache_is_per_task_steps_and_video() -> None:
    source = Source(unavailable={"a"})
    picker = Picker({"b": BOTH})
    find = service(source, picker)
    result = await find(TASK, STEPS)
    assert [(m.video, m.step) for m in result.items] == [("b", 1), ("b", 2)]
    assert result.receipts == (receipt("search"), receipt("b", 6000))
    again = await find(TASK, STEPS)
    assert again.items == result.items and again.receipts[-1].cached
    assert picker.requests == [("b", numbered(STEPS))]
    await find("Another drawer", STEPS)
    await find(TASK, STEPS[::-1])
    assert len(picker.requests) == 3
    assert source.bought == ["b"]


@pytest.mark.parametrize("missing", [1, 2])
async def test_broader_second_video_wins_even_on_a_cold_search(missing: int) -> None:
    source = Source()
    picker = Picker({"a": (BOTH[2 - missing],), "b": BOTH})
    find = service(source, picker)
    result = await find(TASK, STEPS)
    assert [m.step for m in result.items] == [1, 2]
    assert [m.video for m in result.items] == ["b", "b"]
    assert (await find(TASK, STEPS)).items == result.items
    assert picker.requests == [("a", numbered(STEPS)), ("b", numbered(STEPS))]
    assert source.bought == ["a", "b"]


async def test_no_matches_no_fourth_purchase_and_negative_matches_are_cached() -> None:
    source = Source()
    picker = Picker()
    find = service(source, picker)
    for _ in range(2):
        assert (await find(TASK, STEPS)).items == ()
    assert source.bought == ["a", "b", "c"]
    assert len(picker.requests) == 3


async def test_no_subtitles_skips_the_model_and_tries_the_next_video() -> None:
    source = Source(stored={"a": ()})
    picker = Picker({"b": BOTH})
    result = await service(source, picker)(TASK, STEPS)
    assert len(result.items) == 2
    assert picker.requests == [("b", numbered(STEPS))]
    assert source.bought == ["b"]


async def test_only_rate_limit_uses_paid_fallback_once_and_keeps_both_receipts() -> None:
    free, paid = Search("rate_limited"), Search(cost=150)
    find = service(Source(), Picker({"a": BOTH}))
    find.search, find.fallback = free, paid
    result = await find(TASK, STEPS)
    assert free.tasks == paid.tasks == [TASK]
    assert result.receipts == (
        receipt("search", ok=False),
        receipt("search", 150),
        receipt("a", 6000),
    )
    free.error = "timeout"
    with pytest.raises(ToolError, match="timeout"):
        await find(TASK, STEPS)
    assert paid.tasks == [TASK]
    free.error = paid.error = "rate_limited"
    with pytest.raises(ToolError, match="rate_limited") as caught:
        await find(TASK, STEPS)
    assert len(caught.value.receipts) == len(paid.tasks) == 2


@pytest.mark.parametrize("budget", [0, 1])
async def test_limit_returns_what_is_known_and_stops_purchases(budget: int) -> None:
    source = Source(budget=budget)
    result = await service(source, Picker({"a": BOTH[:1]}))(TASK, STEPS)
    assert len(result.items) == budget
    assert sum(r.micro_dollars for r in result.receipts) == 6000 * budget
    assert len(source.attempts) == budget + 1


async def test_limit_does_not_hide_a_later_cached_transcript() -> None:
    source = Source(stored={"c": LINES}, budget=0)
    result = await service(source, Picker({"c": BOTH}))(TASK, STEPS)
    assert len(result.items) == 2 and result.receipts[-1].cached
    assert source.attempts == []


async def test_parallel_cached_transcripts_prefer_one_complete_video() -> None:
    source = Source(stored={"a": LINES, "b": LINES})
    picker = Picker({"a": BOTH[:1], "b": BOTH}, together=asyncio.Event())
    find = service(source, picker)
    async with asyncio.timeout(2):
        result = await find(TASK, STEPS)
    assert [m.video for m in result.items] == ["b", "b"]
    assert (await find(TASK, STEPS)).items == result.items
    assert len(picker.requests) == 2
    assert not source.attempts


async def test_parallel_timeout_keeps_the_other_video_without_buying_more() -> None:
    source = Source(stored={"a": LINES, "b": LINES})
    picker = Picker({"b": BOTH[:1]}, timeouts={"a"})
    result = await service(source, picker)(TASK, STEPS)
    assert [(m.step, m.video) for m in result.items] == [(1, "b")]
    assert not source.attempts


async def test_model_failure_keeps_charge_and_allows_retry_from_cached_subtitles() -> None:
    source = Source()
    picker = Picker({"a": BOTH}, timeouts={"a"})
    find = service(source, picker)
    with pytest.raises(ToolError, match="timeout") as caught:
        await find(TASK, STEPS)
    assert caught.value.receipts == (receipt("search"), receipt("a", 6000))
    picker.timeouts.clear()
    assert len((await find(TASK, STEPS)).items) == 2
    assert source.bought == ["a"]


@pytest.mark.parametrize("cached", ["b", "c", "d"])
async def test_cached_coverage_before_any_purchase(cached: str) -> None:
    source = Source(stored={cached: LINES})
    picker = Picker({cached: BOTH})
    result = await service(source, picker)(TASK, STEPS)
    assert [item.video for item in result.items] == [cached, cached]
    assert not source.attempts
    assert sum(r.micro_dollars for r in result.receipts) == 0


async def test_all_steps_reranked_across_partial_videos() -> None:
    steps = (*STEPS, "Close the drawer")
    source = Source()
    picker = Picker({"a": BOTH[:1], "b": BOTH, "c": ((3, 2),)})
    result = await service(source, picker)(TASK, steps)
    assert picker.requests == [(key, numbered(steps)) for key in "abc"]
    assert [item.video for item in result.items] == ["b", "b", "c"]


async def test_duration_refresh_and_out_of_bounds_cache_hit() -> None:
    duration = 300

    class Refresh:
        async def search(self, task: str) -> tuple[tuple[Video, ...], Receipt]:
            return (Video("a", "Guide", duration),), receipt("search")

    source = Source(stored={"a": (Subtitle(LINES[0].text, 102), Subtitle(LINES[1].text, 144))})
    picker = Picker({"a": BOTH})
    find = service(source, picker)
    find.search = Refresh()
    cache = Matches()
    find.matches = cache
    original = await find(TASK, STEPS)
    assert [item.second for item in original.items] == [100, 142]
    duration = 90
    assert not (await find(TASK, STEPS)).items
    assert len(picker.requests) == 2
    for key in cache.data:
        cache.data[key] = original.items
    assert not (await find(TASK, STEPS)).items


async def test_two_partial_match_hits_do_not_hide_a_complete_cached_tutorial() -> None:
    source = Source()
    picker = Picker({"a": BOTH[:1], "b": BOTH[1:], "c": BOTH})
    find = service(source, picker)
    partial = await find(TASK, STEPS)
    assert source.bought == ["a", "b"]
    assert [item.video for item in partial.items] == ["a", "b"]
    source.stored["c"] = LINES
    complete = await find(TASK, STEPS)
    assert [item.video for item in complete.items] == ["c", "c"]
    assert source.bought == ["a", "b"]


async def test_stop_scheduling_cached_matches_after_a_complete_answer() -> None:
    source = Source(stored={key: LINES for key in "abc"})
    picker = Picker({"a": BOTH})
    result = await service(source, picker)(TASK, STEPS)
    assert [item.video for item in result.items] == ["a", "a"]
    assert picker.requests == [("a", numbered(STEPS))]
    assert not source.attempts
