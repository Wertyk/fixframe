import json
from pathlib import Path

import pytest

from app.domain.hazards import detect_hazard
from app.presentation.screen import _REASONS, _text_event

WEB = Path(__file__).resolve().parents[2] / "web/src"


def test_web_and_api_share_exact_emergency_instructions() -> None:
    assert json.loads((WEB / "domain/reasons.json").read_text()) == _REASONS


@pytest.mark.parametrize("path", sorted((WEB / "demo").glob("*.json")), ids=lambda p: p.name)
def test_recorded_emergencies_have_the_corresponding_stop(path: Path) -> None:
    recording = json.loads(path.read_text())
    hazard = detect_hazard(**recording["input"])
    if hazard is not None:
        program = "".join(event.get("value", "") for event in recording["events"])
        assert program == json.loads(_text_event(hazard))["value"]
        assert not recording["tools"]
