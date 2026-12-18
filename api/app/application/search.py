from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from app.application.paid_calls import ToolError
from app.domain.spending import Receipt


@dataclass(frozen=True)
class SearchResult[T]:
    items: tuple[T, ...]
    receipts: tuple[Receipt, ...]


async def first_match[S, T](
    sources: tuple[S, ...],
    cached: Callable[[S], Awaitable[tuple[tuple[T, ...], Receipt] | None]],
    search: Callable[[S, bool], Awaitable[tuple[tuple[T, ...], Receipt]]],
) -> SearchResult[T]:
    """Try sources in order. Only the last may retry an explicitly unbilled run."""
    # A billed primary failure can leave just the fallback cached.
    receipts: list[Receipt] = []
    for index, source in enumerate(sources, start=1):
        hit = await cached(source)
        if hit is None:
            continue
        items, receipt = hit
        receipts.append(receipt)
        if items or index == len(sources):
            return SearchResult(items, tuple(receipts))

    # PaidCalls rechecks the cache inside the shared request.
    receipts.clear()
    for index, source in enumerate(sources, start=1):
        last = index == len(sources)
        try:
            items, receipt = await search(source, last)
        except ToolError as error:
            receipts.extend(error.receipts)
            # Only a provider attempt can be recovered by switching sources.
            # A valid empty search still counts as a successful answer.
            if (
                not error.receipts
                or error.code not in ("provider_failed", "timeout")
                or (last and not any(r.ok for r in receipts))
            ):
                raise ToolError(error.code, receipts=tuple(receipts)) from None
            continue
        receipts.append(receipt)
        if items:
            return SearchResult(items, tuple(receipts))
    return SearchResult((), tuple(receipts))
