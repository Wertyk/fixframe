from typing import Annotated

from fastapi import APIRouter
from pydantic import BaseModel, StringConstraints
from starlette.responses import JSONResponse

from app.application.paid_calls import ToolError
from app.application.pros import FindPros, ProsResult
from app.presentation.tool_errors import tool_error_response


class ProsQuery(BaseModel):
    trade: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
    location: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=80)]


def pros_router(find_pros: FindPros) -> APIRouter:
    router = APIRouter()

    @router.post("/tools/find_pros", response_model=ProsResult)
    async def find(request: ProsQuery) -> ProsResult | JSONResponse:
        try:
            return await find_pros(request.trade, request.location)
        except ToolError as error:
            return tool_error_response(error)

    return router
