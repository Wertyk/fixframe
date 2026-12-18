from typing import Annotated

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field, StringConstraints
from starlette.responses import JSONResponse

from app.application.paid_calls import ToolError
from app.application.video_moments import FindVideoMoments, VideoMomentsResult
from app.presentation.tool_errors import tool_error_response

type Step = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]


class VideoQuery(BaseModel):
    task: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
    steps: Annotated[tuple[Step, ...], Field(min_length=1, max_length=6)]


def video_moments_router(find_moments: FindVideoMoments) -> APIRouter:
    router = APIRouter()

    @router.post("/tools/video_moments", response_model=VideoMomentsResult)
    async def find(request: VideoQuery, client: Request) -> VideoMomentsResult | JSONResponse:
        try:
            return await find_moments(request.task, request.steps, client.is_disconnected)
        except ToolError as error:
            return tool_error_response(error)

    return router
