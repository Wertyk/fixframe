from dataclasses import dataclass
from typing import Protocol

from app.application.search import SearchResult, first_match
from app.domain.pros import Pro
from app.domain.spending import Receipt


class ProsDirectory(Protocol):
    async def cached(self, trade: str, location: str) -> tuple[tuple[Pro, ...], Receipt] | None: ...

    async def search(
        self, trade: str, location: str, *, retry_unbilled: bool
    ) -> tuple[tuple[Pro, ...], Receipt]: ...


ProsResult = SearchResult[Pro]


@dataclass
class FindPros:
    directories: tuple[ProsDirectory, ...]

    async def __call__(self, trade: str, location: str) -> ProsResult:
        # A failed primary run isn't cached, but its fallback may have a complete answer.
        # Check both before reserving any new funds.
        receipts: list[Receipt] = []
        for index, directory in enumerate(self.directories, start=1):
            hit = await directory.cached(trade, location)
            if hit is None:
                continue
            items, receipt = hit
            receipts.append(receipt)
            if items or index == len(self.directories):
                return ProsResult(items, tuple(receipts))

        return await first_match(
            self.directories,
            lambda directory, last: directory.search(trade, location, retry_unbilled=last),
        )
