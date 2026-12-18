from pathlib import Path

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

_ROOT = Path(__file__).resolve().parents[3]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=_ROOT / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    monid_api_key: SecretStr | None = None
    monid_db_path: Path = _ROOT / "api/.data/monid.sqlite3"
    monid_daily_limit_micro_dollars: int = Field(default=500_000, ge=0)
    monid_parts_timeout_seconds: float = Field(default=25, gt=0, allow_inf_nan=False)


class OllamaSettings(BaseSettings):
    model_config = SettingsConfigDict(env_file=_ROOT / ".env", extra="ignore", env_prefix="OLLAMA_")

    host: str = "http://localhost:11434"
    model: str = "deepseek-v4.1-flash:cloud"
    first_timeout: float = 30
    next_timeout: float = 60
    total_timeout: float = Field(default=90, gt=0, allow_inf_nan=False)
