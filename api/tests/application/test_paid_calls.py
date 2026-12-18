import asyncio
import sqlite3
from contextlib import closing
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta, timezone
from pathlib import Path

import pytest
from pydantic import TypeAdapter

from app.application.paid_calls import AttemptsExhausted, Endpoint, PaidCalls, Run, ToolError
from app.domain.spending import Receipt
from app.infrastructure.sqlite.store import SQLiteCache, SQLiteSpendLedger

pytestmark = pytest.mark.asyncio

ENDPOINT = Endpoint("catalog", "/lookup", 120)


@dataclass
class Clock:
    instant: datetime = datetime(2030, 3, 5, 23, 58, tzinfo=UTC)

    def now(self) -> datetime:
        return self.instant


@dataclass
class Provider:
    output: object = "hinge"
    cost: int = 70
    failure: ToolError | None = None
    blocked: bool = False
    started: asyncio.Event = field(default_factory=asyncio.Event)
    release: asyncio.Event = field(default_factory=asyncio.Event)
    requests: list[tuple[Endpoint, dict[str, object]]] = field(default_factory=list)

    async def run(self, endpoint: Endpoint, inputs: dict[str, object]) -> Run:
        self.requests.append((endpoint, inputs))
        self.started.set()
        if self.blocked:
            await self.release.wait()
        if self.failure:
            raise self.failure
        return Run(self.output, self.cost)


def parse(output: object) -> tuple[str, ...]:
    if not isinstance(output, str):
        raise ToolError("provider_failed")
    return (output,) if output else ()


def service(path: Path, provider: Provider, clock: Clock, limit: int = 500_000) -> PaidCalls[str]:
    return PaidCalls(
        provider,
        SQLiteCache[str](path, TypeAdapter(tuple[str, ...])),
        SQLiteSpendLedger(path),
        limit,
        now=clock.now,
    )


async def test_cache_write_failure_keeps_items_charge_and_receipt(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    db = tmp_path / "store.db"
    provider = Provider(cost=110)
    calls = service(db, provider, Clock(), limit=230)
    assert await calls.cached(ENDPOINT, {}) is None
    with closing(sqlite3.connect(db)) as conn:
        conn.execute(
            "CREATE TRIGGER broken BEFORE INSERT ON cache BEGIN SELECT RAISE(FAIL, 'private'); END"
        )
    items, receipt = await calls.run(ENDPOINT, {}, parse)
    assert items == ("hinge",)
    assert receipt.ok and receipt.micro_dollars == 110 and not receipt.estimated
    assert "cache" in caplog.text.lower() and "private" not in caplog.text
    assert await calls.cached(ENDPOINT, {}) is None
    with closing(sqlite3.connect(db)) as conn:
        assert conn.execute("SELECT micro_dollars FROM spending").fetchone() == (110,)
        conn.execute("DROP TRIGGER broken")
    _, second = await calls.run(ENDPOINT, {}, parse)
    assert not second.cached and second.micro_dollars == 110
    assert len(provider.requests) == 2
    with pytest.raises(ToolError, match="limit_reached"):
        await calls.run(ENDPOINT, {"another": True}, parse)


async def test_cancelled_provider_task_keeps_the_reservation(tmp_path: Path) -> None:
    provider = Provider(blocked=True)
    calls = service(tmp_path / "store.db", provider, Clock(), limit=120)
    waiter = asyncio.create_task(calls.run(ENDPOINT, {}, parse))
    await provider.started.wait()
    # Cancel the actual in-flight work, not just its shielded HTTP waiter.
    (task,) = calls._pending.values()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiter
    provider.release.set()
    with pytest.raises(ToolError, match="limit_reached"):
        await calls.run(ENDPOINT, {"another": True}, parse)
    assert len(provider.requests) == 1


async def test_timeout_without_billing_is_conservative_at_the_provider_boundary(
    tmp_path: Path,
) -> None:
    provider = Provider(failure=ToolError("timeout"))
    calls = service(tmp_path / "store.db", provider, Clock(), limit=120)
    with pytest.raises(ToolError, match="timeout") as caught:
        await calls.run(ENDPOINT, {}, parse)
    (receipt,) = caught.value.receipts
    assert receipt.estimated and receipt.micro_dollars == 120
    with pytest.raises(ToolError, match="limit_reached"):
        await calls.run(ENDPOINT, {}, parse)


@pytest.mark.parametrize(
    ("output", "ttl"),
    [("hinge", timedelta(hours=6)), ("", timedelta(minutes=5)), (None, timedelta(minutes=5))],
)
async def test_cache_survives_restart_and_expires_at_the_boundary(
    tmp_path: Path, output: str | None, ttl: timedelta
) -> None:
    db = tmp_path / "store.db"
    provider = Provider(output=output)
    clock = Clock()
    calls = service(db, provider, clock)
    items, receipt = await calls.run(ENDPOINT, {}, parse)
    assert items == ((output,) if output else ())
    assert receipt.ok and not receipt.cached and not receipt.shared and receipt.micro_dollars == 70
    clock.instant += ttl - timedelta(microseconds=1)
    # A hit must work even when no new spending is allowed.
    items_again, hit = await service(db, provider, clock, 0).run(ENDPOINT, {}, parse)
    assert items_again == items
    assert hit.ok and hit.cached and not hit.shared and hit.micro_dollars == 0
    assert len(provider.requests) == 1
    clock.instant += timedelta(microseconds=1)
    _, fresh = await calls.run(ENDPOINT, {}, parse)
    assert not fresh.cached and len(provider.requests) == 2


async def test_cache_key_includes_provider_endpoint_and_canonical_input(tmp_path: Path) -> None:
    provider = Provider()
    calls = service(tmp_path / "cache.db", provider, Clock())
    inputs: dict[str, object] = {"q": {"b": 1, "a": 2}, "x": [1, 2]}
    await calls.run(ENDPOINT, inputs, parse)
    _, hit = await calls.run(ENDPOINT, {"x": [1, 2], "q": {"a": 2, "b": 1}}, parse)
    assert hit.cached
    await calls.run(ENDPOINT, {**inputs, "x": [2, 1]}, parse)
    await calls.run(Endpoint("other", "/lookup", 120), inputs, parse)
    await calls.run(Endpoint("catalog", "/other", 120), inputs, parse)
    assert len(provider.requests) == 4


@pytest.mark.parametrize("outcome", ["success", "cancel_first", "failure"])
async def test_concurrent_waiters_share_one_task(tmp_path: Path, outcome: str) -> None:
    provider = Provider(blocked=True)
    calls = service(tmp_path / "cache.db", provider, Clock(), limit=120)
    if outcome == "failure":
        provider.failure = ToolError("rate_limited")

    first = asyncio.create_task(calls.run(ENDPOINT, {}, parse))
    await provider.started.wait()
    joined = asyncio.Event()
    count = 0

    async def follow() -> tuple[tuple[str, ...], Receipt]:
        nonlocal count
        count += 1
        if count == 9:
            joined.set()
        return await calls.run(ENDPOINT, {}, parse)

    waiters = [asyncio.create_task(follow()) for _ in range(9)]
    await joined.wait()
    if outcome == "cancel_first":
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
    else:
        waiters.append(first)
    provider.release.set()

    if outcome == "failure":
        results = await asyncio.gather(*waiters, return_exceptions=True)
        assert all(isinstance(exc, ToolError) and exc.code == "rate_limited" for exc in results)
        assert len(provider.requests) == 1
        provider.failure = None
        items, receipt = await calls.run(ENDPOINT, {}, parse)
        assert items == ("hinge",) and not receipt.cached
        assert len(provider.requests) == 2
    else:
        answers = await asyncio.gather(*waiters)
        ms = answers[0][1].ms
        shared = Receipt(
            "catalog", "/lookup", 0, ms, cached=False, shared=True, ok=True, estimated=False
        )
        assert answers[:9] == [(("hinge",), shared)] * 9
        if outcome == "success":
            paid = Receipt(
                "catalog", "/lookup", 70, ms, cached=False, shared=False, ok=True, estimated=False
            )
            assert answers[9] == (("hinge",), paid)
        else:
            assert len(answers) == 9
        assert sum(receipt.micro_dollars for _, receipt in answers) == (
            70 if outcome == "success" else 0
        )
        hits = await asyncio.gather(*(calls.run(ENDPOINT, {}, parse) for _ in range(2)))
        for items, hit in hits:
            assert items == ("hinge",)
            assert hit.cached and not hit.shared and hit.micro_dollars == 0
        assert len(provider.requests) == 1


async def test_atomic_limit_across_connections_and_distinct_inputs(tmp_path: Path) -> None:
    db = tmp_path / "budget.db"
    provider = Provider(blocked=True)
    clock = Clock()
    workers = [service(db, provider, clock, limit=239) for _ in range(2)]
    tasks = [
        asyncio.create_task(worker.run(ENDPOINT, {"id": index}, parse))
        for index, worker in enumerate(workers)
    ]
    try:
        async with asyncio.timeout(5):
            await provider.started.wait()
            done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            assert len(done) == len(pending) == 1
            with pytest.raises(ToolError, match="limit_reached"):
                await done.pop()
            assert len(provider.requests) == 1
    finally:
        provider.release.set()
        await asyncio.gather(*tasks, return_exceptions=True)


async def test_actual_cost_exact_limit_restart_and_new_utc_day(tmp_path: Path) -> None:
    db = tmp_path / "budget.db"
    provider = Provider()
    clock = Clock()
    clock.instant = clock.instant.astimezone(timezone(timedelta(hours=3)))
    calls = service(db, provider, clock, limit=190)
    await calls.run(ENDPOINT, {"id": 1}, parse)
    # 70 charged + 120 reserved fits exactly, but two reservations would not.
    provider.cost = 120
    await calls.run(ENDPOINT, {"id": 2}, parse)
    restarted = service(db, provider, clock, limit=190)
    with pytest.raises(ToolError, match="limit_reached"):
        await restarted.run(ENDPOINT, {"id": 3}, parse)
    assert len(provider.requests) == 2
    clock.instant += timedelta(minutes=2)
    await restarted.run(ENDPOINT, {"id": 3}, parse)
    assert len(provider.requests) == 3


async def test_settlement_uses_the_reservation_day_across_midnight(tmp_path: Path) -> None:
    provider = Provider(blocked=True)
    clock = Clock()
    db = tmp_path / "budget.db"
    calls = service(db, provider, clock, limit=120)
    original_day = clock.now().date()
    first = asyncio.create_task(calls.run(ENDPOINT, {"id": 1}, parse))
    await provider.started.wait()
    clock.instant += timedelta(minutes=2)
    provider.release.set()
    await first
    assert await calls.ledger.reserve(original_day, 50, 120)
    await calls.run(ENDPOINT, {"id": 2}, parse)
    with pytest.raises(ToolError, match="limit_reached"):
        await calls.run(ENDPOINT, {"id": 3}, parse)


@pytest.mark.parametrize("failure_stage", ["client", "parser"])
async def test_unusable_billed_result_counts_and_is_never_cached(
    tmp_path: Path, failure_stage: str
) -> None:
    provider = Provider(output=42)
    if failure_stage == "client":
        provider.failure = ToolError("provider_failed", micro_dollars=70)
    calls = service(tmp_path / "budget.db", provider, Clock(), limit=190)
    for _ in range(2):
        with pytest.raises(ToolError, match="provider_failed") as caught:
            await calls.run(ENDPOINT, {}, parse)
        (receipt,) = caught.value.receipts
        assert not receipt.ok and not receipt.cached and not receipt.shared
        assert receipt.micro_dollars == caught.value.micro_dollars == 70
    with pytest.raises(ToolError, match="limit_reached"):
        await calls.run(ENDPOINT, {}, parse)
    assert len(provider.requests) == 2


async def test_attempt_only_claimed_by_owner_after_cache_and_money_checks(tmp_path: Path) -> None:
    provider = Provider(cost=120)
    calls = service(tmp_path / "store.db", provider, Clock(), limit=120)
    claims = 0

    async def claim() -> bool:
        nonlocal claims
        claims += 1
        return True

    first, shared = await asyncio.gather(
        calls.run(ENDPOINT, {}, parse, claim), calls.run(ENDPOINT, {}, parse, claim)
    )
    assert first[1].micro_dollars == 120 and shared[1].shared
    assert (await calls.run(ENDPOINT, {}, parse, claim))[1].cached
    with pytest.raises(ToolError, match="limit_reached"):
        await calls.run(ENDPOINT, {"other": True}, parse, claim)
    assert claims == len(provider.requests) == 1


async def test_denied_attempt_releases_reservation_for_a_different_search(tmp_path: Path) -> None:
    provider = Provider(cost=120)
    calls = service(tmp_path / "store.db", provider, Clock(), limit=120)

    async def denied() -> bool:
        return False

    async def allowed() -> bool:
        return True

    exhausted = asyncio.create_task(calls.run(ENDPOINT, {}, parse, denied))
    eligible = asyncio.create_task(calls.run(ENDPOINT, {}, parse, allowed))
    with pytest.raises(AttemptsExhausted):
        await exhausted
    _, receipt = await eligible
    assert receipt.micro_dollars == 120 and not receipt.shared
    assert len(provider.requests) == 1


async def test_search_arriving_during_declined_attempt_cleanup_can_submit(tmp_path: Path) -> None:
    calls = service(tmp_path / "store.db", Provider(), Clock(), limit=120)
    ledger = calls.ledger
    arrivals: list[asyncio.Task[tuple[tuple[str, ...], Receipt]]] = []

    async def claim() -> bool:
        return bool(arrivals)

    class Ledger:
        async def reserve(self, day: date, maximum: int, daily_limit: int) -> bool:
            return await ledger.reserve(day, maximum, daily_limit)

        async def settle(self, day: date, maximum: int, actual: int) -> None:
            await ledger.settle(day, maximum, actual)
            if actual == 0:
                # The next caller runs before the first task's done callback.
                arrivals.append(asyncio.create_task(calls.run(ENDPOINT, {}, parse, claim)))

    calls.ledger = Ledger()
    with pytest.raises(AttemptsExhausted):
        await calls.run(ENDPOINT, {}, parse, claim)
    _, receipt = await arrivals[0]
    assert receipt.micro_dollars == 70 and not receipt.shared
