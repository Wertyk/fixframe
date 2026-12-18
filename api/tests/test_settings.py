from pathlib import Path

import pytest

from app.infrastructure.ollama.screen import OllamaScreenModel
from app.infrastructure.settings import OllamaSettings, Settings


def test_key_from_environment_is_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MONID_API_KEY", "example-secret")

    settings = Settings(_env_file=None)

    assert settings.monid_api_key is not None
    assert settings.monid_api_key.get_secret_value() == "example-secret"
    assert "example-secret" not in repr(settings)


def test_missing_key_is_allowed(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("MONID_API_KEY", raising=False)

    assert Settings(_env_file=None).monid_api_key is None


def test_loads_generated_prompt_and_config(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("OLLAMA_TOTAL_TIMEOUT", raising=False)
    for name in ("OLLAMA_HOST", "OLLAMA_MODEL", "OLLAMA_FIRST_TIMEOUT", "OLLAMA_NEXT_TIMEOUT"):
        monkeypatch.delenv(name, raising=False)
    defaults = OllamaSettings(_env_file=None)
    assert defaults.host == "http://localhost:11434"
    assert defaults.model == "deepseek-v4.1-flash:cloud"
    assert defaults.first_timeout == 30
    assert defaults.next_timeout == 60
    assert defaults.total_timeout == 90
    prompt = Path(__file__).resolve().parents[2] / "web/src/generated/prompt.txt"
    assert OllamaScreenModel.from_settings(defaults).prompt == prompt.read_text(encoding="utf-8")
    monkeypatch.setenv("OLLAMA_FIRST_TIMEOUT", "1.5")
    monkeypatch.setenv("OLLAMA_NEXT_TIMEOUT", "4")
    monkeypatch.setenv("OLLAMA_TOTAL_TIMEOUT", "12.5")
    custom = OllamaSettings(_env_file=None)
    assert (custom.first_timeout, custom.next_timeout) == (1.5, 4)
    assert custom.total_timeout == 12.5


def test_settings_ignore_parent_env_and_prefer_process(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("MONID_API_KEY", raising=False)
    root = Path(__file__).resolve().parents[2]
    assert Settings.model_config["env_file"] == root / ".env"
    assert OllamaSettings.model_config["env_file"] == root / ".env"
    project = tmp_path / "fixframe"
    project.mkdir()
    (tmp_path / ".env").write_text("MONID_API_KEY=parent")
    local = project / ".env"
    monkeypatch.setitem(Settings.model_config, "env_file", local)
    assert Settings().monid_api_key is None
    local.write_text("MONID_API_KEY=local")
    key = Settings().monid_api_key
    assert key and key.get_secret_value() == "local"
    monkeypatch.setenv("MONID_API_KEY", "process")
    key = Settings().monid_api_key
    assert key and key.get_secret_value() == "process"


@pytest.mark.parametrize(
    "value",
    [
        "",
        "  ",
        ":memory:",
        "file::memory:",
        "file::memory:?cache=shared",
        "file:ledger?mode=memory&cache=shared",
    ],
)
def test_spending_limit_requires_a_persistent_database(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    monkeypatch.setenv("MONID_DB_PATH", value)
    with pytest.raises(ValueError, match="daily spending limit"):
        Settings(_env_file=None)
