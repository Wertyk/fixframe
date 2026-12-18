from dataclasses import dataclass
from decimal import Decimal

from app.application.paid_calls import Endpoint, PaidCalls, ToolError
from app.domain.electrical import allowed_part
from app.domain.parts import Part, Store
from app.domain.spending import MICRO_DOLLARS_PER_DOLLAR, Receipt


def _text(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    return value.strip() or None


def _price(value: object) -> int | None:
    if not isinstance(value, dict) or value.get("currency") != "USD":
        return None
    amount = value.get("amount")
    if isinstance(amount, bool) or not isinstance(amount, int | Decimal):
        return None
    dollars = Decimal(amount)
    # Bound conversion to a signed 64-bit number of micro-dollars.
    if not dollars.is_finite() or not 0 < dollars <= Decimal(2**63 - 1) / MICRO_DOLLARS_PER_DOLLAR:
        return None
    micros = dollars * MICRO_DOLLARS_PER_DOLLAR
    whole = int(micros)
    return whole if Decimal(whole) / MICRO_DOLLARS_PER_DOLLAR == dollars else None


@dataclass(frozen=True)
class Storefront:
    name: Store
    path: str
    product_prefix: str
    image_prefix: str
    max_micro_dollars: int

    def products(self, output: object) -> tuple[Part, ...]:
        products = output.get("products") if isinstance(output, dict) else None
        if not isinstance(products, list):
            raise ToolError("provider_failed")
        items: dict[str, Part] = {}
        for product in products:
            if not isinstance(product, dict):
                continue
            title = _text(product.get("title"))
            if not title or not allowed_part(title):
                continue
            url = _text(product.get("url"))
            price = _price(product.get("price"))
            if not price or not url or not url.startswith(self.product_prefix):
                continue
            raw_id = product.get("product_id")
            item_id = str(raw_id) if type(raw_id) is int else _text(raw_id) or url
            if item_id in items:
                continue
            image = _text(product.get("image"))
            if image and not image.startswith(self.image_prefix):
                image = None
            items[item_id] = Part(
                id=item_id,
                title=title,
                brand=_text(product.get("brand")),
                price_micro_dollars=price,
                currency="USD",
                url=url,
                image=image,
                store=self.name,
            )
            if len(items) == 6:
                break
        if products and not items:
            raise ToolError("provider_failed")
        return tuple(items.values())


WALMART = Storefront(
    "Walmart", "/walmart/search", "https://www.walmart.com/", "https://i5.walmartimages.com/", 150
)
HOME_DEPOT = Storefront(
    "Home Depot",
    "/homedepot/search",
    "https://www.homedepot.com/",
    "https://images.thdstatic.com/",
    150,
)


@dataclass(frozen=True)
class LitescrapeCatalog:
    calls: PaidCalls[Part]
    store: Storefront
    timeout_seconds: float = 25

    def _endpoint(self, retry_unbilled: bool = False) -> Endpoint:
        return Endpoint(
            "litescrape",
            self.store.path,
            self.store.max_micro_dollars,
            self.timeout_seconds,
            retry_unbilled=retry_unbilled,
        )

    async def cached(self, query: str) -> tuple[tuple[Part, ...], Receipt] | None:
        return await self.calls.cached(self._endpoint(), {"queryParams": {"query": query}})

    async def search(self, query: str, *, retry_unbilled: bool) -> tuple[tuple[Part, ...], Receipt]:
        return await self.calls.run(
            self._endpoint(retry_unbilled), {"queryParams": {"query": query}}, self.store.products
        )
