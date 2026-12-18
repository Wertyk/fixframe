import asyncio
import json
from collections.abc import AsyncIterator

import httpx
import pytest
from fastapi import FastAPI
from starlette.types import Message, Scope

from app.application.screen import FixMarkup, GenerateScreen
from app.infrastructure.ollama.screen import OllamaScreenModel
from app.infrastructure.settings import OllamaSettings
from app.presentation.screen import screen_router


class GatedBody(httpx.AsyncByteStream):
    def __init__(self) -> None:
        self.waiting = asyncio.Event()
        self.start = asyncio.Event()
        self.finish = asyncio.Event()
        self.cancelled = asyncio.Event()
        self.closed = asyncio.Event()

    async def __aiter__(self) -> AsyncIterator[bytes]:
        try:
            self.waiting.set()
            await self.start.wait()
            yield b'{"message":{"role":"assistant","content":"first"},"done":false}\n'
            await self.finish.wait()
            yield (
                b'{"message":{"role":"assistant","content":"last"},'
                b'"done":true,"done_reason":"stop"}\n'
            )
        except asyncio.CancelledError:
            self.cancelled.set()
            raise

    async def aclose(self) -> None:
        self.closed.set()


@pytest.mark.asyncio
@pytest.mark.parametrize("disconnect", ["before", "during", "write", None])
async def test_incremental_delivery_and_disconnect(disconnect: str | None) -> None:
    body = GatedBody()
    transport = httpx.MockTransport(lambda _: httpx.Response(200, stream=body))
    model = OllamaScreenModel(OllamaSettings(_env_file=None), "system", transport)
    app = FastAPI()
    app.include_router(screen_router(GenerateScreen(model), FixMarkup(model)), prefix="/api")

    # Observe ASGI frames directly. An HTTP test client's buffered response would
    # deadlock here because the last model record depends on receipt of the first.
    request = httpx.Request("POST", "http://test/api/screen", files={"text": (None, "tap")})
    scope: Scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "method": "POST",
        "path": "/api/screen",
        "query_string": b"",
        "headers": [(k.lower(), v) for k, v in request.headers.raw],
    }
    incoming: asyncio.Queue[Message] = asyncio.Queue()
    outgoing: asyncio.Queue[Message] = asyncio.Queue()
    await incoming.put({"type": "http.request", "body": request.read()})

    async def send(frame: Message) -> None:
        if disconnect == "write" and frame["type"] == "http.response.body":
            raise BrokenPipeError
        await outgoing.put(frame)

    async with asyncio.timeout(2), asyncio.TaskGroup() as group:
        serving = group.create_task(app(scope, incoming.get, send))
        await body.waiting.wait()
        assert outgoing.empty()
        if disconnect != "before":
            body.start.set()
            headers = await outgoing.get()
            assert headers["type"] == "http.response.start"
            assert headers["status"] == 200
        if disconnect in ("during", None):
            first = await outgoing.get()
            assert first["type"] == "http.response.body"
            assert first["more_body"]
            assert json.loads(first["body"]) == {"type": "text", "value": "first"}
            assert not body.closed.is_set()

        if disconnect == "write":
            await serving
        elif disconnect:
            await incoming.put({"type": "http.disconnect"})
            await serving
            assert body.cancelled.is_set()
        else:
            body.finish.set()
            await serving
            assert json.loads((await outgoing.get())["body"]) == {"type": "text", "value": "last"}
            assert json.loads((await outgoing.get())["body"]) == {"type": "done"}
            assert not (await outgoing.get())["more_body"]
        assert outgoing.empty()
        assert body.closed.is_set()
