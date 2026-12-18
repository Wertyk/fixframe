from collections.abc import AsyncGenerator
from contextlib import aclosing
from dataclasses import dataclass
from typing import Protocol

from app.domain.hazards import Hazard, detect_hazard


@dataclass(frozen=True, repr=False)
class ScreenInput:
    text: str | None = None
    cause: str | None = None
    photo: bytes | None = None


@dataclass(frozen=True, repr=False)
class FixInput:
    text: str | None
    cause: str | None
    program: str
    problems: tuple[str, ...]


@dataclass(frozen=True, repr=False)
class StepInput:
    text: str | None
    cause: str | None
    program: str
    step: int
    step_text: str


type ModelInput = ScreenInput | FixInput | StepInput


class ModelUnavailable(Exception):
    pass


class ModelTimeout(Exception):
    pass


class ScreenModel(Protocol):
    def stream(self, request: ModelInput) -> AsyncGenerator[str]: ...


async def _stream(model: ScreenModel, request: ModelInput) -> AsyncGenerator[Hazard | str]:
    hazard = detect_hazard(request.text, request.cause)
    if hazard is not None:
        yield hazard
        return

    async with aclosing(model.stream(request)) as pieces:
        async for piece in pieces:
            yield piece


@dataclass
class GenerateScreen:
    model: ScreenModel

    def __call__(self, request: ScreenInput) -> AsyncGenerator[Hazard | str]:
        return _stream(self.model, request)


@dataclass
class FixMarkup:
    model: ScreenModel

    def __call__(self, request: FixInput | StepInput) -> AsyncGenerator[Hazard | str]:
        return _stream(self.model, request)
