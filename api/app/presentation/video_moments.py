import asyncio
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Header, Request
from pydantic import BaseModel, Field, StringConstraints
from starlette.responses import JSONResponse

from app.application.paid_calls import ToolError
from app.application.video_moments import FindVideoMoments, VideoMomentsResult
from app.domain.spending import Receipt
from app.presentation.tool_errors import tool_error_response

type Step = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]


class VideoQuery(BaseModel):
    task: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
    steps: Annotated[tuple[Step, ...], Field(min_length=1, max_length=6)]


def video_moments_router(find_moments: FindVideoMoments) -> APIRouter:
    router = APIRouter()
    # An aborted HTTP response cannot deliver its bill. Keep just the receipts
    # on this worker while the old picker finishes and briefly after settlement.
    bills: dict[UUID, asyncio.Future[tuple[Receipt, ...]]] = {}

    @router.post("/tools/video_moments/receipts")
    async def receipts(x_video_lookup: Annotated[UUID, Header()]) -> VideoMomentsResult:
        bill = bills.get(x_video_lookup)
        return VideoMomentsResult((), await asyncio.shield(bill) if bill else ())

    @router.post("/tools/video_moments", response_model=VideoMomentsResult)
    async def find(
        request: VideoQuery,
        client: Request,
        x_video_lookup: Annotated[UUID | None, Header()] = None,
    ) -> VideoMomentsResult | JSONResponse:
        if x_video_lookup in bills:
            return JSONResponse({"code": "duplicate_lookup"}, 409)
        if x_video_lookup is not None:
            bills[x_video_lookup] = asyncio.get_running_loop().create_future()
        charges: tuple[Receipt, ...] = ()
        try:
            result = await find_moments(request.task, request.steps, client.is_disconnected)
            charges = result.receipts
            return result
        except ToolError as error:
            charges = error.receipts
            return tool_error_response(error)
        finally:
            if x_video_lookup is not None:
                bills[x_video_lookup].set_result(charges)
                asyncio.get_running_loop().call_later(60, bills.pop, x_video_lookup)

    return router
