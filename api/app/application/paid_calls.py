import asyncio
import hashlib
import json
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime, timedelta
from typing import Literal, Protocol

from app.domain.spending import Receipt

_logger = logging.getLogger(__name__)

type ErrorCode = Literal[
    "not_configured", "limit_reached", "no_credit", "rate_limited", "provider_failed", "timeout"
]


class ToolError(Exception):
    def __init__(
        self,
        code: ErrorCode,
        *,
        micro_dollars: int | None = None,
        estimated: bool = False,
        receipts: tuple[Receipt, ...] = (),
    ) -> None:
        super().__init__(code)
        self.code = code
        self.receipts = receipts
        if receipts:
            self.micro_dollars = sum(r.micro_dollars for r in receipts)
            self.estimated = any(r.estimated for r in receipts)
        else:
            # Providers must explicitly report zero to release an uncertain run.
            self.micro_dollars = micro_dollars or 0
            self.estimated = estimated or (
                micro_dollars is None and code in ("provider_failed", "timeout")
            )


@dataclass(frozen=True)
class Endpoint:
    provider: str
    path: str
    max_micro_dollars: int
    timeout_seconds: float = 25
    retry_unbilled: bool = False
    cache_ttl: timedelta | None = None
    unusable_ttl: timedelta | None = None


@dataclass(frozen=True)
class Run:
    output: object  # None means the provider found nothing.
    micro_dollars: int


class Provider(Protocol):
    async def run(self, endpoint: Endpoint, inputs: dict[str, object]) -> Run: ...


class Cache[T](Protocol):
    async def get(self, key: str, now: datetime) -> tuple[T, ...] | None: ...

    async def put(self, key: str, items: tuple[T, ...], now: datetime, ttl: timedelta) -> None: ...


class SpendLedger(Protocol):
    async def reserve(self, day: date, maximum: int, daily_limit: int) -> bool: ...

    async def settle(self, day: date, maximum: int, actual: int) -> None: ...


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _cache_key(endpoint: Endpoint, inputs: dict[str, object]) -> str:
    data = json.dumps([endpoint.provider, endpoint.path, inputs], sort_keys=True)
    return hashlib.sha256(data.encode()).hexdigest()


def _shared(receipt: Receipt) -> Receipt:
    if receipt.cached:
        return receipt
    return replace(receipt, micro_dollars=0, shared=True, estimated=False)


@dataclass
class PaidCalls[T]:
    provider: Provider
    cache: Cache[T]
    ledger: SpendLedger
    daily_limit: int
    now: Callable[[], datetime] = _utc_now
    clock_ns: Callable[[], int] = time.monotonic_ns
    _pending: dict[str, asyncio.Task[tuple[tuple[T, ...], Receipt]]] = field(
        default_factory=dict, init=False, repr=False
    )

    async def cached(
        self, endpoint: Endpoint, inputs: dict[str, object]
    ) -> tuple[tuple[T, ...], Receipt] | None:
        """Check availability without reserving funds or starting a provider call."""
        return await self._cached(_cache_key(endpoint, inputs), endpoint)

    async def _cached(self, key: str, endpoint: Endpoint) -> tuple[tuple[T, ...], Receipt] | None:
        started = self.clock_ns()
        items = await self.cache.get(key, self.now())
        if items is None:
            return None
        ms = (self.clock_ns() - started) // 1_000_000
        return items, Receipt(
            endpoint.provider,
            endpoint.path,
            0,
            ms,
            cached=True,
            shared=False,
            ok=True,
            estimated=False,
        )

    async def run(
        self,
        endpoint: Endpoint,
        inputs: dict[str, object],
        parse: Callable[[object], tuple[T, ...]],
    ) -> tuple[tuple[T, ...], Receipt]:
        key = _cache_key(endpoint, inputs)
        # Register before yielding, including the cache lookup in the shared task.
        task = self._pending.get(key)
        if task is not None:
            try:
                items, receipt = await asyncio.shield(task)
            except ToolError as error:
                # The original exception belongs to the caller that paid.
                receipts = tuple(_shared(receipt) for receipt in error.receipts)
                raise ToolError(error.code, receipts=receipts) from None
            return items, _shared(receipt)

        task = asyncio.create_task(self._run(key, endpoint, inputs, parse))
        self._pending[key] = task
        task.add_done_callback(lambda done: self._finished(key, done))
        return await asyncio.shield(task)

    def _finished(self, key: str, task: asyncio.Task[tuple[tuple[T, ...], Receipt]]) -> None:
        del self._pending[key]
        if not task.cancelled():
            task.exception()  # Observe failures even if every waiter disconnected.

    async def _run(
        self,
        key: str,
        endpoint: Endpoint,
        inputs: dict[str, object],
        parse: Callable[[object], tuple[T, ...]],
    ) -> tuple[tuple[T, ...], Receipt]:
        started = self.clock_ns()

        def receipt(cost: int, *, ok: bool = True, estimated: bool = False) -> Receipt:
            ms = (self.clock_ns() - started) // 1_000_000
            return Receipt(
                endpoint.provider,
                endpoint.path,
                cost,
                ms,
                cached=False,
                shared=False,
                ok=ok,
                estimated=estimated,
            )

        async def remember(items: tuple[T, ...], ttl: timedelta, *, unusable: bool = False) -> None:
            try:
                await self.cache.put("unusable:" + key if unusable else key, items, self.now(), ttl)
            except Exception:
                _logger.warning(
                    "Cache write failed provider=%s endpoint=%s", endpoint.provider, endpoint.path
                )

        hit = await self._cached(key, endpoint)
        if hit is not None:
            return hit

        # Failure markers are never returned by content-only cache probes.
        if (
            endpoint.unusable_ttl
            and await self.cache.get("unusable:" + key, self.now()) is not None
        ):
            return (), replace(receipt(0, ok=False), cached=True)

        day = self.now().astimezone(UTC).date()
        maximum = endpoint.max_micro_dollars
        if not await self.ledger.reserve(day, maximum, self.daily_limit):
            raise ToolError("limit_reached")
        # A cancelled or interrupted submission can still be billed.
        cost = maximum
        try:
            run = await self.provider.run(endpoint, inputs)
            cost = run.micro_dollars
        except ToolError as error:
            cost = error.micro_dollars
            if error.code == "not_configured":
                raise
            if error.estimated:
                cost = max(cost, maximum)
            elif cost and endpoint.unusable_ttl and error.code == "provider_failed":
                await remember((), endpoint.unusable_ttl, unusable=True)
            failed = receipt(cost, ok=False, estimated=error.estimated)
            raise ToolError(error.code, receipts=(failed,)) from None
        finally:
            await self.ledger.settle(day, maximum, cost)

        try:
            items = () if run.output is None else parse(run.output)
        except ToolError as error:
            if cost and endpoint.unusable_ttl:
                await remember((), endpoint.unusable_ttl, unusable=True)
            raise ToolError(error.code, receipts=(receipt(cost, ok=False),)) from None

        if cost and endpoint.unusable_ttl and not items:
            await remember((), endpoint.unusable_ttl, unusable=True)
            return (), receipt(cost, ok=False)
        confirmed = receipt(cost)
        ttl = endpoint.cache_ttl or (timedelta(hours=6) if items else timedelta(minutes=5))
        await remember(items, ttl)
        return items, confirmed
