import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from pydantic import TypeAdapter

from app.application.paid_calls import PaidCalls, Provider, Run
from app.domain.pros import Pro
from app.infrastructure.monid.pros import LOCAL_FINDER, MAPS, MonidDirectory
from app.infrastructure.sqlite.store import SQLiteCache, SQLiteSpendLedger

OPEN = {"business_status": "OPERATIONAL", "title": "Drain Service"}


def calls(path: Path, output: object) -> PaidCalls[Pro]:
    provider = AsyncMock(spec=Provider)
    provider.run.return_value = Run(output, 150)
    return PaidCalls(
        provider,
        SQLiteCache[Pro](path, TypeAdapter(tuple[Pro, ...])),
        SQLiteSpendLedger(path),
        50_000,
    )


@pytest.mark.asyncio
async def test_maps_filters_before_limiting_and_keeps_provider_order(tmp_path: Path) -> None:
    rows = [
        None,
        {},
        {"title": "Unknown status"},
        {**OPEN, "business_status": "CLOSED_TEMPORARILY"},
        {**OPEN, "business_status": "CLOSED_PERMANENTLY"},
        {**OPEN, "title": "  "},
        {**OPEN, "place_id": "first", "rating": 0, "reviews": 0},
        {**OPEN, "place_id": "first", "title": "Duplicate"},
        *({**OPEN, "title": str(i), "rating": 5, "reviews": Decimal("2.0")} for i in range(7)),
    ]
    directory = MonidDirectory(calls(tmp_path / "test.db", {"local_results": rows}), MAPS)
    items, _ = await directory.search("plumber", "78702", retry_unbilled=False)
    assert [item.title for item in items] == ["Drain Service", "0", "1", "2", "3"]
    assert items[0] == Pro("first", "Drain Service", 0, 0, None, None, None)
    assert items[1].rating == 5 and items[1].reviews == 2
    assert len({item.id for item in items if item.id}) == 5


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("score", "count", "url"),
    [
        (True, False, "http://example.test"),
        (-1, -3, "javascript:alert(1)"),
        (Decimal("5.001"), 1.1, "https:///path"),
        ("4.5", "15", "https://[invalid"),
        (Decimal("NaN"), Decimal("Infinity"), "https://bad host"),
    ],
)
async def test_invalid_optional_fields_are_null(
    tmp_path: Path, score: object, count: object, url: str
) -> None:
    row = {
        **OPEN,
        "place_id": "id",
        "rating": score,
        "reviews": count,
        "website": url,
        "address": "  ",
        "phone": 123,
    }
    directory = MonidDirectory(calls(tmp_path / "test.db", {"local_results": [row]}), MAPS)
    items, _ = await directory.search("plumber", "Austin", retry_unbilled=False)
    assert items == (Pro("id", "Drain Service", None, None, None, None, None),)


@pytest.mark.asyncio
@pytest.mark.parametrize("finder", [False, True])
@pytest.mark.parametrize("empty", [False, True])
async def test_paid_once_per_trade_and_area_for_24_hours(
    tmp_path: Path, finder: bool, empty: bool
) -> None:
    instant = datetime(2031, 1, 7, tzinfo=UTC)
    rows = [] if empty else [OPEN]
    output = [{"items": rows}] if finder else {"local_results": rows}
    service = calls(tmp_path / "test.db", output)
    service.now = lambda: instant
    directory = MonidDirectory(service, LOCAL_FINDER if finder else MAPS)

    async def lookup(trade: str = "plumber", location: str = "Austin") -> bool:
        items, receipt = await directory.search(trade, location, retry_unbilled=finder)
        assert bool(items) is not empty
        assert receipt.micro_dollars == (0 if receipt.cached or receipt.shared else 150)
        return receipt.cached

    first, second = await asyncio.gather(
        *(directory.search("plumber", "Austin", retry_unbilled=finder) for _ in range(2))
    )
    assert first[1].micro_dollars == 150
    assert second[1].shared and second[1].micro_dollars == 0
    instant += timedelta(hours=24, seconds=-1)
    assert await lookup()
    assert not await lookup(location="78701")
    assert not await lookup(trade="electrician")
    instant += timedelta(seconds=1)
    assert not await lookup()
