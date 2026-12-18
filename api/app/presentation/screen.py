import asyncio
import json
from collections.abc import AsyncGenerator, AsyncIterator
from contextlib import aclosing

from fastapi import APIRouter, Request
from starlette.responses import JSONResponse, Response, StreamingResponse
from starlette.types import Receive, Scope, Send

from app.application.screen import FixInput, FixMarkup, GenerateScreen, ModelTimeout, StepInput
from app.domain.hazards import Hazard
from app.presentation.screen_form import (
    FixForm,
    PhotoTooLarge,
    ScreenForm,
    StepForm,
    UnsupportedPhoto,
    read_screen_input,
)

_REASONS = {
    Hazard.GAS: (
        "Leave now and keep everyone out. Don't switch lights or appliances on or off and "
        "don't use a flame. Call your gas company's emergency line or 911 from outside."
    ),
    Hazard.CARBON_MONOXIDE: (
        "Get everyone outside into fresh air now and call 911 or the fire department. "
        "Don't go back in until they say it is safe."
    ),
    Hazard.FIRE: (
        "If there is smoke, fire, or a smoke alarm going off, get everyone out now and call "
        "911 from outside. Don't go back in to check. If something only smells burnt and "
        "nothing is alarming, keep away from it, switch off its breaker only if you can reach "
        "it safely, and call a licensed electrician."
    ),
    Hazard.ELECTRICITY: (
        "Don't touch it. Switch off the breaker for that circuit only if you can do it safely, "
        "then call a licensed electrician. If someone got a shock and feels unwell, call 911."
    ),
    Hazard.STRUCTURE: (
        "Don't remove, cut or drill it. Have a structural engineer or a licensed contractor "
        "check it first. If a ceiling is sagging, keep everyone out of the room below it."
    ),
}


def _text_event(piece: str | Hazard) -> str:
    if isinstance(piece, Hazard):
        arguments = json.dumps(_REASONS[piece]) + ", " + json.dumps(piece.value)
        piece = 'root = RepairScreen("Stop", [warning])\nwarning = StopScreen(' + arguments + ")"
    return json.dumps({"type": "text", "value": piece}) + "\n"


def _model_error(error: Exception) -> tuple[int, dict[str, str]]:
    if isinstance(error, ModelTimeout):
        return 504, {"code": "model_timeout", "message": "The model took too long to answer."}
    return 503, {"code": "model_unavailable", "message": "The model is unavailable. Try again."}


async def _events(first: str | Hazard, pieces: AsyncIterator[str | Hazard]) -> AsyncIterator[str]:
    yield _text_event(first)
    try:
        async for piece in pieces:
            yield _text_event(piece)
    except Exception as exc:
        _, error = _model_error(exc)
        yield json.dumps({"type": "error", **error}) + "\n"
    else:
        yield '{"type":"done"}\n'


async def _disconnect(receive: Receive) -> None:
    while (await receive())["type"] != "http.disconnect":
        pass


class ScreenResponse(Response):
    media_type = "application/x-ndjson"

    def __init__(self, pieces: AsyncGenerator[str | Hazard]) -> None:
        super().__init__()
        self.pieces = pieces

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        # Watch even before headers and while the model is idle between pieces.
        try:
            async with asyncio.TaskGroup() as group:
                sending = group.create_task(self._respond(scope, receive, send))
                listening = group.create_task(_disconnect(receive))
                _, pending = await asyncio.wait(
                    (sending, listening), return_when=asyncio.FIRST_COMPLETED
                )
                for task in pending:
                    task.cancel()
        except* OSError:
            # ASGI can report a failed send before delivering http.disconnect.
            pass

    async def _respond(self, scope: Scope, receive: Receive, send: Send) -> None:
        async with aclosing(self.pieces):
            try:
                first = await anext(self.pieces)
            except Exception as exc:
                status, error = _model_error(exc)
                await JSONResponse(error, status_code=status)(scope, receive, send)
                return
            response = StreamingResponse(_events(first, self.pieces), media_type=self.media_type)
            await response.stream_response(send)


def screen_router(generate: GenerateScreen, fix: FixMarkup) -> APIRouter:
    router = APIRouter()

    @router.post(
        "/screen",
        status_code=200,
        response_class=ScreenResponse,
        openapi_extra={
            "requestBody": {
                "required": True,
                "content": {"multipart/form-data": {"schema": ScreenForm.model_json_schema()}},
            }
        },
    )
    async def screen(request: Request) -> Response:
        try:
            description = await read_screen_input(request)
        except PhotoTooLarge:
            return JSONResponse(
                {"code": "photo_too_large", "message": "Choose a photo up to 8 MB."}, 413
            )
        except UnsupportedPhoto:
            return JSONResponse(
                {"code": "unsupported_photo", "message": "Choose a JPEG, PNG or WebP photo."}, 415
            )
        except ValueError:
            return JSONResponse(
                {
                    "code": "invalid_input",
                    "message": "Check the form and add a description or photo.",
                },
                422,
            )
        return ScreenResponse(generate(description))

    @router.post("/screen/fix", status_code=200, response_class=ScreenResponse)
    async def fix_screen(request: FixForm) -> Response:
        data = FixInput(request.text, request.cause, request.program, request.problems)
        return ScreenResponse(fix(data))

    @router.post("/screen/step", status_code=200, response_class=ScreenResponse)
    async def replace_step(request: StepForm) -> Response:
        data = StepInput(
            request.text, request.cause, request.program, request.step, request.step_text
        )
        return ScreenResponse(fix(data))

    return router
