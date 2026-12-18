from collections.abc import AsyncGenerator
from dataclasses import dataclass, field

from app.application.screen import FixInput, ScreenInput


@dataclass
class FakeModel:
    pieces: tuple[str, ...] = ()
    failure: Exception | None = None
    requests: list[ScreenInput | FixInput] = field(default_factory=list)

    def stream(self, request: ScreenInput | FixInput) -> AsyncGenerator[str]:
        self.requests.append(request)
        return self._stream()

    async def _stream(self) -> AsyncGenerator[str]:
        for piece in self.pieces:
            yield piece
        if self.failure:
            raise self.failure
