import json
from dataclasses import asdict
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter
from pydantic import BaseModel, StringConstraints, WithJsonSchema, field_validator
from starlette.responses import Response

from app.application.paid_calls import ToolError
from app.application.parts import FindParts, PartsResult
from app.domain.electrical import allowed_part
from app.domain.parts import Part, Store
from app.domain.spending import MICRO_DOLLARS_PER_DOLLAR, Receipt
from app.presentation.tool_errors import tool_error_response


class PartsQuery(BaseModel):
    query: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]

    @field_validator("query")
    @classmethod
    def safe_part(cls, value: str) -> str:
        if not allowed_part(value):
            raise ValueError("Fixed electrical work requires an electrician.")
        return value


class PartView(BaseModel):
    id: str
    title: str
    brand: str | None
    price: Annotated[Decimal, WithJsonSchema({"type": "number"})]
    currency: str
    url: str
    image: str | None
    store: Store


class PartsResponse(BaseModel):
    items: list[PartView]
    receipts: list[Receipt]


def _part_json(item: Part) -> str:
    # Decimal is normally encoded as a string. Emit just the integer-derived number
    # ourselves and let the JSON encoder escape all provider-controlled fields.
    fields = asdict(item)
    dollars, fraction = divmod(fields.pop("price_micro_dollars"), MICRO_DOLLARS_PER_DOLLAR)
    price = f"{dollars}.{fraction:06d}".rstrip("0").rstrip(".")
    return f'{{"price":{price},' + json.dumps(fields)[1:]


def _response(result: PartsResult) -> Response:
    items = ",".join(_part_json(item) for item in result.items)
    receipts = json.dumps([asdict(receipt) for receipt in result.receipts])
    return Response(f'{{"items":[{items}],"receipts":{receipts}}}', media_type="application/json")


def parts_router(find_parts: FindParts) -> APIRouter:
    router = APIRouter()

    @router.post("/tools/find_parts", response_model=PartsResponse)
    async def find(request: PartsQuery) -> Response:
        try:
            return _response(await find_parts(request.query))
        except ToolError as error:
            return tool_error_response(error)

    return router
