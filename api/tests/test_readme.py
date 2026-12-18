import json
from decimal import Decimal
from pathlib import Path

from app.domain.spending import MICRO_DOLLARS_PER_DOLLAR
from app.infrastructure.monid.litescrape import HOME_DEPOT, WALMART
from app.infrastructure.monid.pros import LOCAL_FINDER, MAPS
from app.infrastructure.monid.videos import _FREE, _PAID, _SUBTITLES

ROOT = Path(__file__).resolve().parents[2]


def dollars(value: int) -> str:
    return f"${Decimal(value) / MICRO_DOLLARS_PER_DOLLAR}"


def test_readme_separates_configured_caps_from_the_cached_faucet_bill() -> None:
    section = (ROOT / "README.md").read_text().split("## How Monid is used")[1].split("## ")[0]
    endpoints = (_FREE, _PAID, _SUBTITLES, MAPS.endpoint, LOCAL_FINDER.endpoint)
    caps = [(e.provider, e.path, e.max_micro_dollars) for e in endpoints]
    caps.extend(
        ("litescrape", store.path, store.max_micro_dollars) for store in (WALMART, HOME_DEPOT)
    )
    for provider, path, maximum in caps:
        (row,) = [line for line in section.splitlines() if f"`{path}`" in line]
        assert f"`{provider}`" in row and row.split("|")[-2].strip() == dollars(maximum)
    recording = json.loads((ROOT / "web/src/demo/faucet.json").read_text())
    bill = sum(
        r["micro_dollars"] for call in recording["tools"] for r in call["result"]["receipts"]
    )
    assert dollars(bill) in section
    assert dollars(3 * _SUBTITLES.max_micro_dollars) in section
