from dataclasses import dataclass
from typing import Protocol

from app.application.search import SearchResult, first_match
from app.domain.parts import Part
from app.domain.spending import Receipt


class PartsCatalog(Protocol):
    async def search(
        self, query: str, *, retry_unbilled: bool
    ) -> tuple[tuple[Part, ...], Receipt]: ...


PartsResult = SearchResult[Part]


@dataclass
class FindParts:
    catalogs: tuple[PartsCatalog, ...]

    async def __call__(self, query: str) -> PartsResult:
        return await first_match(
            self.catalogs, lambda catalog, last: catalog.search(query, retry_unbilled=last)
        )
