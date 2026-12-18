from dataclasses import dataclass
from typing import Protocol

from app.application.search import SearchResult, first_match
from app.domain.electrical import allowed_part
from app.domain.parts import Part
from app.domain.spending import Receipt


class PartsCatalog(Protocol):
    async def cached(self, query: str) -> tuple[tuple[Part, ...], Receipt] | None: ...

    async def search(
        self, query: str, *, retry_unbilled: bool
    ) -> tuple[tuple[Part, ...], Receipt]: ...


PartsResult = SearchResult[Part]


@dataclass
class FindParts:
    catalogs: tuple[PartsCatalog, ...]

    async def __call__(self, query: str) -> PartsResult:
        def safe(items: tuple[Part, ...], receipt: Receipt) -> tuple[tuple[Part, ...], Receipt]:
            # Cached offers can predate the catalog's current exclusions.
            return tuple(item for item in items if allowed_part(item.title)), receipt

        async def cached(catalog: PartsCatalog) -> tuple[tuple[Part, ...], Receipt] | None:
            hit = await catalog.cached(query)
            return safe(*hit) if hit else None

        async def search(catalog: PartsCatalog, last: bool) -> tuple[tuple[Part, ...], Receipt]:
            return safe(*await catalog.search(query, retry_unbilled=last))

        return await first_match(self.catalogs, cached, search)
