import pytest

from app.application.screen import GenerateScreen, ModelUnavailable, ScreenInput
from app.domain.hazards import Hazard
from tests.fakes import FakeModel

pytestmark = pytest.mark.asyncio


async def test_passes_data_and_preserves_every_piece() -> None:
    model = FakeModel(("  first", "\n", "last "))
    request = ScreenInput("tap", "At the handle", b"image")
    result = GenerateScreen(model)(request)
    assert [piece async for piece in result] == list(model.pieces)
    assert model.requests == [request]


@pytest.mark.parametrize(
    ("request_data", "hazard"),
    [
        (ScreenInput("I smell gas"), Hazard.GAS),
        (ScreenInput("Dead outlet", "I see sparks"), Hazard.ELECTRICITY),
        (ScreenInput("Gas pipe", "Hissing"), Hazard.GAS),
        (ScreenInput("I saw a spark", "Plug is loose"), Hazard.ELECTRICITY),
        (ScreenInput("There's smoke", "Detector battery"), Hazard.FIRE),
        (ScreenInput(photo=b"photo", cause="Smoke from the socket"), Hazard.FIRE),
    ],
)
async def test_stops_before_calling_model(request_data: ScreenInput, hazard: Hazard) -> None:
    model = FakeModel()
    result = GenerateScreen(model)(request_data)
    assert [piece async for piece in result] == [hazard]
    assert not model.requests


@pytest.mark.parametrize("pieces", [(), ("first",)])
async def test_propagates_model_failure_after_available_pieces(pieces: tuple[str, ...]) -> None:
    model = FakeModel(pieces, ModelUnavailable())
    result = GenerateScreen(model)(ScreenInput("tap"))
    for piece in pieces:
        assert await anext(result) == piece
    with pytest.raises(ModelUnavailable):
        await anext(result)
