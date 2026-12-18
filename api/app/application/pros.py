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
        return await first_match(
            self.directories,
            lambda directory: directory.cached(trade, location),
            lambda directory, last: directory.search(trade, location, retry_unbilled=last),
        )
