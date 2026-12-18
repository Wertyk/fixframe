from dataclasses import dataclass

MICRO_DOLLARS_PER_DOLLAR = 1_000_000


@dataclass(frozen=True)
class Receipt:
    provider: str
    endpoint: str
    micro_dollars: int
    ms: int
    cached: bool
    shared: bool
    ok: bool
    estimated: bool


def can_reserve(spent: int, maximum: int, daily_limit: int) -> bool:
    """Spent includes outstanding reservations for the same UTC day."""
    return 0 <= maximum <= daily_limit - spent
