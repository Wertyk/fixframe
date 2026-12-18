import os
import subprocess
from pathlib import Path


def test_dev_api_pins_one_worker_even_when_environment_requests_more() -> None:
    project = Path(__file__).resolve().parents[2]
    command = subprocess.check_output(
        ["make", "-n", "dev-api"],
        cwd=project,
        env={**os.environ, "WEB_CONCURRENCY": "4"},
        text=True,
    )
    assert "uvicorn app.main:app --workers 1" in command
