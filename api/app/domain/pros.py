from dataclasses import dataclass


@dataclass(frozen=True)
class Pro:
    id: str
    title: str
    rating: float | None
    reviews: int | None
    phone: str | None
    url: str | None
    address: str | None
