from collections.abc import AsyncGenerator
from dataclasses import dataclass, field

from app.application.screen import ModelInput


@dataclass
class FakeModel:
    pieces: tuple[str, ...] = ()
    failure: Exception | None = None
    requests: list[ModelInput] = field(default_factory=list)

    def stream(self, request: ModelInput) -> AsyncGenerator[str]:
        self.requests.append(request)
        return self._stream()

    async def _stream(self) -> AsyncGenerator[str]:
        for piece in self.pieces:
            yield piece
        if self.failure:
            raise self.failure
