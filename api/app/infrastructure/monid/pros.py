import hashlib
import json
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import timedelta
from decimal import Decimal
from urllib.parse import urlsplit

from app.application.paid_calls import Endpoint, PaidCalls, ToolError
from app.domain.pros import Pro
from app.domain.spending import Receipt

_TTL = timedelta(hours=24)


def _text(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    return value.strip() or None


def _number(value: object, maximum: int) -> int | float | Decimal | None:
    if isinstance(value, bool) or not isinstance(value, int | float | Decimal):
        return None
    if isinstance(value, Decimal) and not value.is_finite():
        return None
    return value if 0 <= value <= maximum else None


def _website(value: object, *, domain: bool) -> str | None:
    url = _text(value)
    if not url or "\\" in url or any(c.isspace() or not c.isprintable() for c in url):
        return None
    if domain and not any(c in url for c in "/?#@:"):
        url = f"https://{url}"
    if not url.startswith("https://"):
        return None
    try:
        parts = urlsplit(url)
        if not parts.hostname or parts.username is not None or parts.port == 0:
            return None
    except ValueError:
        return None
    return url


def _businesses(rows: object, *, finder: bool) -> tuple[Pro, ...]:
    if not isinstance(rows, list):
        raise ToolError("provider_failed")
    items: dict[str, Pro] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        title = _text(row.get("title"))
        # Maps reports an explicit status. Local Finder generally only flags closures.
        status = row.get("business_status", "OPERATIONAL" if finder else None)
        if not title or status != "OPERATIONAL":
            continue
        if (
            row.get("is_closed_permanently")
            or row.get("is_closed_temporarily")
            or row.get("is_closed")
        ):
            continue

        rating = row.get("rating")
        reviews = row.get("reviews")
        if finder:
            details = rating if isinstance(rating, dict) else {}
            rating = details.get("value")
            reviews = details.get("votes_count")
        score = _number(rating, 5)
        count = _number(reviews, 2**53 - 1)
        phone = _text(row.get("phone"))
        address = _text(row.get("address"))
        url = _website(row.get("domain" if finder else "website"), domain=finder)
        identifier = _text(row.get("place_id")) or _text(row.get("cid"))
        if not identifier:
            identity = json.dumps([title, phone, address, url])
            identifier = hashlib.sha256(identity.encode()).hexdigest()
        if identifier in items:
            continue
        items[identifier] = Pro(
            id=identifier,
            title=title,
            rating=float(score) if score is not None else None,
            reviews=int(count) if count is not None and count == int(count) else None,
            phone=phone,
            url=url,
            address=address,
        )
        if len(items) == 5:
            break
    return tuple(items.values())


def _maps(output: object) -> tuple[Pro, ...]:
    rows = output.get("local_results") if isinstance(output, dict) else None
    return _businesses(rows, finder=False)


def _finder(output: object) -> tuple[Pro, ...]:
    if isinstance(output, list):
        if not output:
            return ()
        output = output[0]
    if not isinstance(output, dict) or "items" not in output:
        raise ToolError("provider_failed")
    rows = output["items"]
    return () if rows is None else _businesses(rows, finder=True)


def _maps_input(trade: str, location: str) -> dict[str, object]:
    return {
        "queryParams": {
            "type": "search",
            "q": trade,
            "location": location,
            "z": 12,
            "gl": "us",
            "hl": "en",
        }
    }


def _finder_input(trade: str, location: str) -> dict[str, object]:
    fields = [field.strip() for field in location.split(",")]
    if fields[-1].casefold() in ("united states", "usa", "us"):
        fields.pop()
    return {
        "body": {
            "keyword": trade,
            "location_name": ",".join([*fields, "United States"]),
            "language_code": "en",
            "depth": 10,
        }
    }


@dataclass(frozen=True)
class Directory:
    endpoint: Endpoint
    inputs: Callable[[str, str], dict[str, object]]
    parse: Callable[[object], tuple[Pro, ...]]


MAPS = Directory(Endpoint("litescrape", "/google/maps", 150, cache_ttl=_TTL), _maps_input, _maps)
LOCAL_FINDER = Directory(
    Endpoint("dataforseo", "/serp/google-local-finder", 2000, cache_ttl=_TTL),
    _finder_input,
    _finder,
)


@dataclass(frozen=True)
class MonidDirectory:
    calls: PaidCalls[Pro]
    source: Directory

    async def cached(self, trade: str, location: str) -> tuple[tuple[Pro, ...], Receipt] | None:
        return await self.calls.cached(self.source.endpoint, self.source.inputs(trade, location))

    async def search(
        self, trade: str, location: str, *, retry_unbilled: bool
    ) -> tuple[tuple[Pro, ...], Receipt]:
        endpoint = replace(self.source.endpoint, retry_unbilled=retry_unbilled)
        return await self.calls.run(
            endpoint, self.source.inputs(trade, location), self.source.parse
        )
