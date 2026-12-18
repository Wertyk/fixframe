from decimal import Decimal

import pytest

from app.application.paid_calls import ToolError
from app.domain.parts import Part
from app.infrastructure.monid.litescrape import HOME_DEPOT, WALMART, Storefront

LINK = "https://www.homedepot.com/p/sample-handle/90035"
IMAGE = "https://images.thdstatic.com/catalog/handle.png"
PRODUCT = {
    "product_id": "sample-35",
    "title": "  Wooden drawer handle ",
    "brand": "Workshop",
    "price": {"amount": Decimal("12.34"), "currency": "USD"},
    "url": LINK,
    "image": IMAGE,
}


def test_fixed_equipment_is_excluded_before_the_product_cutoff() -> None:
    titles = [
        "15A GFCI outlet",
        "GFCI",
        "Grounded receptacle",
        "AFCI",
        "GFI",
        "Dimmer",
        "Circuit breaker",
        "Plug-in GFCI outlet tester",
        "Plug-in night light",
    ]
    products = [{**PRODUCT, "title": title, "product_id": title} for title in titles]
    assert [part.title for part in HOME_DEPOT.products({"products": products})] == titles[-2:]


def test_drop_invalid_products_before_the_six_item_cutoff() -> None:
    bad = [
        None,
        {},
        {**PRODUCT, "title": "  "},
        {**PRODUCT, "url": None},
        {**PRODUCT, "price": None},
        {**PRODUCT, "price": {"amount": 5, "currency": "EUR"}},
        *(
            {**PRODUCT, "price": {"amount": amount, "currency": "USD"}}
            for amount in (True, 0, -2, "unknown", Decimal("NaN"), Decimal("0.0000001"))
        ),
        *(
            {**PRODUCT, "url": url}
            for url in (
                "http://www.homedepot.com/p/product",
                "https://www.homedepot.com.other.test/p/product",
                "https://www.homedepot.com@other.test/p/product",
                "https://other.test/https://www.homedepot.com/",
                "https://www.walmart.com/ip/example/5",
            )
        ),
    ]
    good = [{**PRODUCT, "product_id": str(i)} for i in range(10, 0, -1)]
    parts = HOME_DEPOT.products({"products": bad + good})
    assert [part.id for part in parts] == ["10", "9", "8", "7", "6", "5"]
    assert parts[0] == Part(
        "10", "Wooden drawer handle", "Workshop", 12_340_000, "USD", LINK, IMAGE, "Home Depot"
    )
    with pytest.raises(ToolError, match="provider_failed"):
        HOME_DEPOT.products({"products": bad})
    assert HOME_DEPOT.products({"products": []}) == ()


@pytest.mark.parametrize(
    "image",
    [
        None,
        "",
        "http://images.thdstatic.com/a",
        "https://images.thdstatic.com.other.test/a",
        "https://i5.walmartimages.com/seo/handle.jpg",
    ],
)
def test_missing_or_untrusted_optional_fields_are_null(image: str | None) -> None:
    product = {**PRODUCT, "image": image, "brand": " ", "price": {"amount": 4, "currency": "USD"}}
    (item,) = HOME_DEPOT.products({"products": [product]})
    assert item.image is item.brand is None
    assert item.price_micro_dollars == 4_000_000


def test_walmart_products_use_only_walmart_links_and_images() -> None:
    url = "https://www.walmart.com/ip/Drawer-pull/812"
    image = "https://i5.walmartimages.com/seo/drawer-pull.jpeg?width=90"
    product = {
        "product_id": "812",
        "title": "Drawer pull",
        "url": url,
        "image": image,
        "price": {"amount": Decimal("4.05"), "currency": "USD"},
        "rating": 4,
        "seller": "Example",
    }
    bad_links = [
        LINK,
        "http://www.walmart.com/ip/812",
        "https://www.walmart.com.other.test/ip/812",
        "https://www.walmart.com@other.test/ip/812",
        "https://other.test/https://www.walmart.com/",
    ]
    bad_images = [
        IMAGE,
        "http://i5.walmartimages.com/seo/example.jpg",
        "https://i5.walmartimages.com.other.test/seo/example.jpg",
    ]
    products = [
        *({**product, "url": link} for link in bad_links),
        product,
        *({**product, "product_id": str(i), "image": pic} for i, pic in enumerate(bad_images)),
    ]
    first, *others = WALMART.products({"products": products, "billed": True})
    assert first == Part("812", "Drawer pull", None, 4_050_000, "USD", url, image, "Walmart")
    assert len(others) == len(bad_images)
    assert all(item.image is None for item in others)


@pytest.mark.parametrize("provider_id", ["P", 713])
def test_duplicate_ids_keep_the_first_usable_offer_before_the_cutoff(
    provider_id: str | int,
) -> None:
    first = {
        "product_id": provider_id,
        "title": "Handle",
        "url": "https://www.walmart.com/ip/1",
        "price": {"amount": 5, "currency": "USD"},
    }
    other = {
        **first,
        "url": "https://www.walmart.com/ip/2",
        "price": {"amount": 50, "currency": "USD"},
    }
    rows = [first, other, *({**other, "product_id": str(i)} for i in range(6))]
    items = WALMART.products({"products": rows})
    assert [item.id for item in items] == [str(provider_id), "0", "1", "2", "3", "4"]
    assert items[0].price_micro_dollars == 5_000_000 and items[0].url == first["url"]


@pytest.mark.parametrize("store", [HOME_DEPOT, WALMART])
@pytest.mark.parametrize("data", [{}, [], {"products": "unavailable"}])
def test_bad_envelope_is_not_an_empty_search(store: Storefront, data: object) -> None:
    with pytest.raises(ToolError, match="provider_failed"):
        store.products(data)
