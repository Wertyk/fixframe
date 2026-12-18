from dataclasses import dataclass, field, replace

import pytest

from app.application.paid_calls import ErrorCode, ToolError
from app.application.parts import FindParts, PartsResult
from app.domain.parts import Part
from app.domain.spending import Receipt

pytestmark = pytest.mark.asyncio

FIRST = Part("7", "Bolt", None, 2_000_000, "USD", "https://www.walmart.com/ip/7", None, "Walmart")
SECOND = Part(
    "8", "Nut", None, 1_000_000, "USD", "https://www.homedepot.com/p/8", None, "Home Depot"
)


@dataclass
class Catalog:
    endpoint: str
    items: tuple[Part, ...] = ()
    error: ErrorCode | None = None
    cost: int = 0
    calls: list[tuple[str, bool]] = field(default_factory=list)

    @property
    def receipt(self) -> Receipt:
        return Receipt(
            "test",
            self.endpoint,
            self.cost,
            73,
            cached=False,
            shared=False,
            ok=self.error is None,
            estimated=False,
        )

    async def cached(self, query: str) -> tuple[tuple[Part, ...], Receipt] | None:
        return None

    async def search(self, query: str, *, retry_unbilled: bool) -> tuple[tuple[Part, ...], Receipt]:
        self.calls.append((query, retry_unbilled))
        if self.error:
            raise ToolError(self.error, receipts=(self.receipt,))
        return self.items, self.receipt


async def test_already_parsed_results_cannot_reintroduce_fixed_devices() -> None:
    store = Catalog("/first", (replace(FIRST, title="15A GFCI outlet"), SECOND))
    result = await FindParts((store,))("night light")
    assert result == PartsResult((SECOND,), (store.receipt,))


async def test_first_match_stops_the_search() -> None:
    first = Catalog("/first", (FIRST,), cost=80)
    second = Catalog("/second", (SECOND,))
    result = await FindParts((first, second))("fastener")
    assert result == PartsResult((FIRST,), (first.receipt,))
    assert first.calls == [("fastener", False)]
    assert not second.calls


@pytest.mark.parametrize(
    ("error", "cost"),
    [("provider_failed", 0), ("timeout", 0), (None, 35), ("provider_failed", 87)],
)
async def test_fallback_keeps_the_first_receipt(error: ErrorCode | None, cost: int) -> None:
    first = Catalog("/first", error=error, cost=cost)
    second = Catalog("/second", (SECOND,), cost=125)
    result = await FindParts((first, second))("fastener")
    assert first.calls == [("fastener", False)]
    assert second.calls == [("fastener", True)]
    assert result == PartsResult((SECOND,), (first.receipt, second.receipt))
    assert sum(r.micro_dollars for r in result.receipts) == cost + 125


async def test_both_down_preserves_the_error_and_both_receipts() -> None:
    first = Catalog("/first", error="timeout")
    second = Catalog("/second", error="provider_failed")
    with pytest.raises(ToolError, match="provider_failed") as caught:
        await FindParts((first, second))("fastener")
    assert caught.value.receipts == (first.receipt, second.receipt)
    assert not any(r.ok for r in caught.value.receipts)


@pytest.mark.parametrize("down_first", [False, True])
async def test_one_empty_search_and_one_outage_is_an_empty_answer(down_first: bool) -> None:
    empty = Catalog("/empty")
    down = Catalog("/down", error="provider_failed")
    stores = (down, empty) if down_first else (empty, down)
    result = await FindParts(stores)("fastener")
    assert result == PartsResult((), tuple(store.receipt for store in stores))


@pytest.mark.parametrize("code", ["no_credit", "rate_limited", "not_configured", "limit_reached"])
async def test_global_failures_stop_the_search(code: ErrorCode) -> None:
    first = Catalog("/first", error=code)
    second = Catalog("/second", (SECOND,))
    with pytest.raises(ToolError, match=code):
        await FindParts((first, second))("fastener")
    assert not second.calls
