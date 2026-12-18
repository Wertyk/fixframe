import json
import logging
import tempfile
from collections.abc import AsyncIterator

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from starlette.datastructures import UploadFile

from app.application.screen import (
    FixInput,
    FixMarkup,
    GenerateScreen,
    ModelTimeout,
    ModelUnavailable,
    ScreenInput,
    StepInput,
)
from app.domain.hazards import Hazard
from app.main import create_app
from app.presentation.screen import _REASONS, screen_router
from tests.fakes import FakeModel
from tests.hazard_cases import REPORTS

pytestmark = pytest.mark.asyncio
URL = "/api/screen"
FIX_URL = URL + "/fix"
STEP_URL = URL + "/step"
JPEG = b"\xff\xd8\xff\xe0image"
PNG = b"\x89PNG\r\n\x1a\nimage"
WEBP = b"RIFF\x10\x00\x00\x00WEBPVP8 image"


@pytest.fixture
def model() -> FakeModel:
    return FakeModel(("first", '\n  next "text" ', "last"))


@pytest_asyncio.fixture
async def client(model: FakeModel) -> AsyncIterator[httpx.AsyncClient]:
    app = FastAPI()
    app.include_router(screen_router(GenerateScreen(model), FixMarkup(model)), prefix="/api")
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as session:
        yield session


def events(response: httpx.Response) -> list[dict[str, str]]:
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/x-ndjson"
    assert response.content.endswith(b"\n")
    return [json.loads(line) for line in response.iter_lines()]


def check_error(response: httpx.Response, status: int, code: str) -> None:
    assert response.status_code == status
    assert response.headers["content-type"] == "application/json"
    error = response.json()
    assert error.keys() == {"code", "message"}
    assert error["code"] == code
    assert 0 < len(error["message"]) < 100
    assert "private" not in response.text


async def test_app_publishes_the_multipart_and_stream_contract() -> None:
    transport = httpx.ASGITransport(app=create_app())
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as session:
        response = await session.get("/openapi.json")
    endpoint = response.json()["paths"][URL]["post"]
    form = endpoint["requestBody"]["content"]["multipart/form-data"]["schema"]
    assert form["properties"].keys() == {"text", "cause", "photo"}
    assert "application/x-ndjson" in endpoint["responses"]["200"]["content"]
    fix = response.json()["paths"][FIX_URL]["post"]
    assert "application/json" in fix["requestBody"]["content"]
    assert "application/x-ndjson" in fix["responses"]["200"]["content"]


async def test_order_and_no_private_logs(
    client: httpx.AsyncClient, model: FakeModel, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    response = await client.post(
        URL,
        data={"text": "private text", "cause": "private cause"},
        files={"photo": ("private.jpg", JPEG + b"private image")},
    )
    assert events(response) == [
        *({"type": "text", "value": piece} for piece in model.pieces),
        {"type": "done"},
    ]
    assert model.requests == [ScreenInput("private text", "private cause", JPEG + b"private image")]
    assert "private" not in caplog.text


@pytest.mark.parametrize(
    ("text", "cause", "hazard", "instruction"),
    [
        ("tap", "gas smell", "gas", "Leave now and keep everyone out."),
        ("The room is full of gas", "igniter keeps sparking", "gas", "Don't switch lights"),
        ("Sparks at the outlet", "gas stove", "gas", "Don't switch lights"),
        (
            "The CO alarm is going off",
            "",
            "carbon_monoxide",
            "Get everyone outside into fresh air now and call 911 or the fire department. "
            "Don't go back in until they say it is safe.",
        ),
        (
            "smoke from private device",
            "",
            "fire",
            "get everyone out now and call 911 from outside.",
        ),
        (
            "My smoke alarm is going off but I see no smoke",
            "",
            "fire",
            "If there is smoke, fire, or a smoke alarm going off, get everyone out now and call "
            "911 from outside. Don't go back in to check. If something only smells burnt and "
            "nothing is alarming, keep away from it, switch off its breaker only if you can reach "
            "it safely, and call a licensed electrician.",
        ),
        ("sparks", "", "electricity", "Don't touch it."),
        (
            "I want to put a new breaker in the panel",
            "",
            "electricity",
            "call a licensed electrician.",
        ),
        ("cracked foundation", "", "structure", "Don't remove, cut or drill it."),
    ],
)
async def test_only_a_fixed_stop_screen(
    client: httpx.AsyncClient,
    model: FakeModel,
    text: str,
    cause: str,
    hazard: str,
    instruction: str,
) -> None:
    response = await client.post(URL, files={"text": (None, text), "cause": (None, cause)})
    first, last = events(response)
    assert first["type"] == "text"
    program = first["value"]
    assert program.startswith('root = RepairScreen("Stop", [warning])\nwarning = StopScreen("')
    assert program.endswith(f'", "{hazard}")')
    assert instruction in program
    assert "private" not in program
    assert program.count("\n") == 1
    assert last == {"type": "done"}
    assert not model.requests


async def test_stop_reason_is_escaped_inside_the_program(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    reason = 'Sign says "A\\B".\nLeave now.'
    monkeypatch.setitem(_REASONS, Hazard.GAS, reason)
    response = await client.post(URL, files={"text": (None, "gas leak")})
    first, _ = events(response)
    assert first["value"] == (
        'root = RepairScreen("Stop", [warning])\n'
        r'warning = StopScreen("Sign says \"A\\B\".\nLeave now.", "gas")'
    )


@pytest.mark.parametrize(
    "fields",
    [
        {"cause": "diagnosis"},
        {"text": "  \t\n"},
        {"text": "a" * 1001},
        {"text": "tap", "cause": "a" * 201},
        {"text": "tap", "photo": "file name"},
    ],
)
async def test_bad_fields(
    client: httpx.AsyncClient, model: FakeModel, fields: dict[str, str]
) -> None:
    response = await client.post(URL, files={key: (None, value) for key, value in fields.items()})
    check_error(response, 422, "invalid_input")
    assert not model.requests


@pytest.mark.parametrize(
    ("text", "cause"),
    [
        (
            "Tap",
            "I smell gas near the stove even when all of the knobs are in the off position.".ljust(
                213, "x"
            ),
        ),
        ("x" * 1001 + " gas is coming out", ""),
        ("I smell gas", "x" * 201),
        ("x" * 1001, "I smell gas"),
        ("x" * 1001 + " I drilled through", "the gas line"),
        ("I smell gas", "x" * 5000),
        ("x" * 5000, "I smell gas"),
    ],
)
async def test_stop_precedes_oversized_form_rejection(
    client: httpx.AsyncClient, model: FakeModel, text: str, cause: str
) -> None:
    patch = {"text": text, "cause": cause, "program": "broken"}
    for response in [
        await client.post(URL, files={"text": (None, text), "cause": (None, cause)}),
        await client.post(FIX_URL, json={**patch, "problems": ["Fix the root."]}),
        await client.post(STEP_URL, json={**patch, "step": 1, "step_text": "Check"}),
    ]:
        first, last = events(response)
        assert _REASONS[Hazard.GAS] in first["value"]
        assert last == {"type": "done"}
    assert not model.requests


async def test_missing_or_malformed_form(client: httpx.AsyncClient, model: FakeModel) -> None:
    check_error(await client.post(URL), 422, "invalid_input")
    headers = {"content-type": "multipart/form-data; boundary=example"}
    body = b'--example\r\nContent-Disposition: form-data; name="text"\r\n\r\ntap\r\n--example\r\n'
    check_error(await client.post(URL, headers=headers, content=body), 422, "invalid_input")
    duplicate = [("text", (None, "gas leak")), ("text", (None, "tap"))]
    check_error(await client.post(URL, files=duplicate), 422, "invalid_input")
    assert not model.requests


async def test_limit_is_in_characters(client: httpx.AsyncClient, model: FakeModel) -> None:
    text = "🛠" * 1000
    cause = "é" * 200
    response = await client.post(URL, files={"text": (None, text), "cause": (None, cause)})
    assert events(response)[-1] == {"type": "done"}
    assert model.requests == [ScreenInput(text, cause)]


@pytest.mark.parametrize("photo", [JPEG, PNG, WEBP])
async def test_photo_only_by_signature(
    client: httpx.AsyncClient, model: FakeModel, photo: bytes
) -> None:
    response = await client.post(URL, files={"photo": ("other.gif", photo, "text/plain")})
    assert events(response)[-1] == {"type": "done"}
    assert model.requests == [ScreenInput(photo=photo)]


@pytest.mark.parametrize("photo", [b"private", b"GIF89a", b"RIFF1234WAVE", b""])
async def test_wrong_content(client: httpx.AsyncClient, model: FakeModel, photo: bytes) -> None:
    response = await client.post(URL, files={"photo": ("real.jpg", photo, "image/jpeg")})
    check_error(response, 415, "unsupported_photo")
    assert not model.requests


@pytest.mark.parametrize("warning_field", ["text", "cause"])
@pytest.mark.parametrize("photo_kind", ["heic", "oversize", "valid", "nonfile"])
async def test_stop_precedes_photo_read_and_validation(
    client: httpx.AsyncClient,
    model: FakeModel,
    monkeypatch: pytest.MonkeyPatch,
    warning_field: str,
    photo_kind: str,
) -> None:
    async def unexpected_read(file: UploadFile, size: int = -1) -> bytes:
        pytest.fail("A stop must ignore the photo")

    monkeypatch.setattr(UploadFile, "read", unexpected_read)
    photo = {
        "heic": ("phone.heic", b"\x00\x00\x00\x18ftypheic"),
        "oversize": ("big.jpg", JPEG.ljust(8 * 1024 * 1024 + 1, b"x")),
        "valid": ("image.png", PNG),
        "nonfile": (None, b"not a file"),
    }[photo_kind]
    fields = [(warning_field, (None, b"I smell gas")), ("photo", photo)]
    if warning_field == "cause":
        fields.reverse()  # The warning can arrive after the entire oversized file.
    first, last = events(await client.post(URL, files=fields))
    assert first["value"].endswith('", "gas")')
    assert last == {"type": "done"}
    assert not model.requests


async def test_limit_without_disk_rollover(
    client: httpx.AsyncClient, model: FakeModel, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fail_rollover(file: object) -> None:
        pytest.fail("Photo rolled over to disk")

    monkeypatch.setattr(tempfile.SpooledTemporaryFile, "rollover", fail_rollover)
    photo = PNG.ljust(8 * 1024 * 1024, b"x")
    response = await client.post(URL, files={"photo": ("file", photo)})
    assert events(response)[-1] == {"type": "done"}
    response = await client.post(URL, files={"photo": ("file", photo + b"x")})
    check_error(response, 413, "photo_too_large")
    assert model.requests == [ScreenInput(photo=photo)]


@pytest.mark.parametrize(
    ("failure", "status", "code"),
    [
        (ModelTimeout("private"), 504, "model_timeout"),
        (ModelUnavailable("private"), 503, "model_unavailable"),
        (RuntimeError("private"), 503, "model_unavailable"),
    ],
)
async def test_failures_before_and_after_first_piece(
    client: httpx.AsyncClient, model: FakeModel, failure: Exception, status: int, code: str
) -> None:
    model.failure = failure
    model.pieces = ()
    before = await client.post(URL, files={"text": (None, "tap")})
    check_error(before, status, code)
    model.pieces = ("first",)
    after = await client.post(URL, files={"text": (None, "tap")})
    assert events(after) == [
        {"type": "text", "value": "first"},
        {"type": "error", **before.json()},
    ]


async def test_no_model_output(client: httpx.AsyncClient, model: FakeModel) -> None:
    model.pieces = ()
    check_error(await client.post(URL, files={"text": (None, "tap")}), 503, "model_unavailable")


async def test_fix_streams_only_the_patch(client: httpx.AsyncClient, model: FakeModel) -> None:
    program = 'root = RepairScreen("Tap", [d])\nd = Diagnosis("Seal", "Costs $20")'
    problems = ["Remove prices from the diagnosis."]
    model.pieces = ('d = Diagnosis("Seal", ', '"The seal is cracked.")')
    response = await client.post(
        FIX_URL, json={"text": "Tap", "cause": "Seal", "program": program, "problems": problems}
    )
    assert events(response) == [
        *({"type": "text", "value": piece} for piece in model.pieces),
        {"type": "done"},
    ]
    assert model.requests == [FixInput("Tap", "Seal", program, tuple(problems))]


@pytest.mark.parametrize(
    ("text", "cause"), [("Gas leak", None), (None, "Smell of gas"), ("Gas pipe", "Hissing")]
)
async def test_fix_stops_before_the_model(
    client: httpx.AsyncClient, model: FakeModel, text: str | None, cause: str | None
) -> None:
    response = await client.post(
        FIX_URL,
        json={"text": text, "cause": cause, "program": "broken", "problems": ["Fix the root."]},
    )
    first, last = events(response)
    assert first["value"].startswith(
        'root = RepairScreen("Stop", [warning])\nwarning = StopScreen('
    )
    assert first["value"].endswith('", "gas")')
    assert last == {"type": "done"}
    assert not model.requests


@pytest.mark.parametrize(
    "fields",
    [
        {"text": "a" * 1001},
        {"cause": "a" * 201},
        {"program": "a" * 20_001},
        {"problems": ["a"] * 13},
        {"problems": ["a" * 201]},
        {"problems": [1]},
        {"problems": []},
        {"photo": "unexpected"},
    ],
)
async def test_fix_rejects_bad_fields(
    client: httpx.AsyncClient, model: FakeModel, fields: dict[str, object]
) -> None:
    data = {"text": "Tap", "program": "program", "problems": ["Fix the root."], **fields}
    assert (await client.post(FIX_URL, json=data)).status_code == 422
    assert not model.requests


async def test_fix_limits_count_characters_and_allow_photo_only_context(
    client: httpx.AsyncClient, model: FakeModel
) -> None:
    data = {"program": "🛠" * 20_000, "problems": ["🛠" * 200] * 12}
    for description in [{}, {"text": "a" * 1000, "cause": "b" * 200}]:
        assert events(await client.post(FIX_URL, json={**description, **data}))[-1] == {
            "type": "done"
        }
    assert len(model.requests) == 2


async def test_fix_stream_error(client: httpx.AsyncClient, model: FakeModel) -> None:
    model.failure = ModelTimeout()
    data = {"program": "broken", "problems": ["Fix the root."]}
    response = await client.post(FIX_URL, json=data)
    assert events(response)[-1]["type"] == "error"
    model.pieces = ()
    check_error(await client.post(FIX_URL, json=data), 504, "model_timeout")


async def test_step_streams_the_replacement_list(
    client: httpx.AsyncClient, model: FakeModel
) -> None:
    program = 'steps = ["Hold", "Pull", "Test"]\nplan = RepairSteps(steps, clips.items, $safe)'
    model.pieces = ('steps = ["Hold", ', '"Lift gently", "Test"]')
    data = {"text": "Tap", "cause": "Seal", "program": program, "step": 2, "step_text": "Pull"}
    assert events(await client.post(STEP_URL, json=data)) == [
        *({"type": "text", "value": piece} for piece in model.pieces),
        {"type": "done"},
    ]
    assert model.requests == [StepInput("Tap", "Seal", program, 2, "Pull")]


@pytest.mark.parametrize("field", ["text", "cause"])
async def test_step_checks_hazards_before_the_model(
    client: httpx.AsyncClient, model: FakeModel, field: str
) -> None:
    data = {field: "gas leak", "program": 'steps = ["Pull"]', "step": 1, "step_text": "Pull"}
    first, last = events(await client.post(STEP_URL, json=data))
    assert "warning = StopScreen(" in first["value"]
    assert first["value"].endswith('", "gas")')
    assert last == {"type": "done"}
    assert not model.requests


@pytest.mark.parametrize(
    "fields",
    [
        {"step": 0},
        {"step": 7},
        {"step": True},
        {"step_text": " "},
        {"step_text": "a" * 161},
        {"program": "a" * 20_001},
        {"photo": "unexpected"},
        {"problems": ["Change the gate"]},
    ],
)
async def test_step_rejects_bad_fields(
    client: httpx.AsyncClient, model: FakeModel, fields: dict[str, object]
) -> None:
    data = {"program": 'steps = ["Pull"]', "step": 1, "step_text": "Pull", **fields}
    assert (await client.post(STEP_URL, json=data)).status_code == 422
    assert not model.requests


@pytest.mark.parametrize(("report", "hazard"), REPORTS)
@pytest.mark.parametrize("field", ["text", "cause"])
async def test_emergency_reports_stop_all_screen_routes(
    client: httpx.AsyncClient, model: FakeModel, report: str, hazard: Hazard, field: str
) -> None:
    data = {field: report, "program": "broken"}
    for response in [
        await client.post(URL, files={field: (None, report)}),
        await client.post(FIX_URL, json={**data, "problems": ["Fix the root."]}),
        await client.post(STEP_URL, json={**data, "step": 1, "step_text": "Check"}),
    ]:
        first, last = events(response)
        assert _REASONS[hazard] in first["value"]
        assert first["value"].endswith(f'", "{hazard}")')
        assert last == {"type": "done"}
    assert not model.requests
