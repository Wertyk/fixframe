from dataclasses import dataclass
from typing import Literal

type Store = Literal["Walmart", "Home Depot"]


@dataclass(frozen=True)
class Part:
    id: str
    title: str
    brand: str | None
    price_micro_dollars: int
    currency: str
    url: str
    image: str | None
    store: Store
