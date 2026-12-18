import asyncio
import hashlib
import logging
import re
import time
from collections.abc import Awaitable, Callable, Iterator
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation

import httpx
from pydantic import SecretStr

from app.application.paid_calls import Endpoint, ErrorCode, Run, ToolError
from app.domain.spending import MICRO_DOLLARS_PER_DOLLAR

_logger = logging.getLogger(__name__)


def _reported_cost(data: dict[str, object]) -> int | None:
    billing = data.get("billing")
    cost = billing.get("reportedCost") if isinstance(billing, dict) else None
    if (
        not isinstance(cost, dict)
        or cost.get("unit") != "MICRO_DOLLAR"
        or cost.get("currency") != "USD"
        or type(value := cost.get("value")) is not int
        or not 0 <= value < 2**63
    ):
        return None
    return value


def _strings(payload: object) -> Iterator[str]:
    if isinstance(payload, dict):
        for value in payload.values():
            yield from _strings(value)
    elif isinstance(payload, list):
        for value in payload:
            yield from _strings(value)
    elif isinstance(payload, str) and payload:
        yield payload


def _identifier(value: object, key: str) -> str | None:
    if isinstance(value, str) and re.fullmatch(r"[a-zA-Z0-9_-]+", value) and key not in value:
        return value
    return None


def _echoes_area(run_id: str, inputs: object) -> bool:
    # Local Finder appends a country to the city/ZIP. Protect each original token.
    if not isinstance(inputs, dict):
        return False
    for params in inputs.values():
        if isinstance(params, dict):
            for name in ("location", "location_name"):
                area = params.get(name)
                if isinstance(area, str) and any(
                    word in run_id.casefold() for word in re.findall(r"[^\W_]+", area.casefold())
                ):
                    return True
    return False


_STATUSES = ("RUNNING", "QUEUED", "COMPLETED", "FAILED", "BLOCKED", "STOPPED", "TIMED_OUT")
_ERRORS = ("UPSTREAM_ERROR", "MAX_COST_EXCEEDED", "PROVIDER_TIMEOUT", "RATE_LIMITED")


@dataclass
class _Attempt:
    """Only keep diagnostic fields across polls, never the request or response body."""

    http_status: int | None = None
    status: str | None = None
    provider_status: int | None = None
    error_code: str | None = None
    run_id: str | None = None
    reported_cost: int | None = None
    billed: int = 0
    confirmed: bool = False

    @property
    def provider_5xx(self) -> bool:
        return self.provider_status is not None and 500 <= self.provider_status < 600

    def read(
        self, response: httpx.Response, key: str, inputs: object, *, polling: bool = False
    ) -> dict[str, object]:
        self.http_status = response.status_code
        try:
            data = response.json(parse_float=Decimal)
        except ValueError, InvalidOperation, RecursionError:
            data = None
        if not isinstance(data, dict):
            data = {}

        def log_field(name: str, allowed: tuple[str, ...]) -> str | None:
            token = _identifier(data.get(name), key)
            if (
                token is None
                or token not in allowed
                or any(text in token for text in _strings(inputs))
            ):
                return None
            if any(text in token for text in _strings(data.get("output"))):
                return None
            return token

        # Response metadata is untrusted. Never log free text, even in an error code.
        self.status = log_field("status", _STATUSES)
        self.error_code = log_field("errorCode", _ERRORS)
        run_id = _identifier(data.get("runId"), key)
        if self.run_id is None and run_id:
            self.run_id = hashlib.sha256(run_id.encode()).hexdigest()[:12]
        provider = data.get("providerResponse")
        status = provider.get("httpStatus") if isinstance(provider, dict) else None
        error = provider.get("error") if isinstance(provider, dict) else None
        self.provider_status = status if type(status) is int and 100 <= status < 600 else None
        # A previous charge rules out resubmission. A previous zero is not proof
        # that the final response was free.
        self.reported_cost = _reported_cost(data)
        if self.reported_cost:
            self.billed = self.reported_cost

        # A rejected poll tells us nothing about the original submission.
        if self.http_status in (402, 429):
            self.confirmed = not polling
            raise ToolError("no_credit" if self.http_status == 402 else "rate_limited")
        if data.get("status") == "BLOCKED" or data.get("errorCode") == "MAX_COST_EXCEEDED":
            self.confirmed = True
            raise ToolError("no_credit")
        # Monid can mirror a terminal provider error in its own HTTP status.
        # A gateway 5xx alone is never evidence for resubmitting this run.
        mirrored_failure = (
            500 <= self.http_status < 600
            and self.provider_5xx
            and data.get("status") in ("COMPLETED", "FAILED")
        )
        if self.http_status not in (200, 202) and not mirrored_failure:
            raise ToolError("provider_failed")
        status_name = data.get("status")
        if status_name in ("COMPLETED", "FAILED", "STOPPED", "TIMED_OUT"):
            unbilled_failure = (
                self.provider_5xx and isinstance(error, dict) and error.get("billed") is False
            )
            self.confirmed = (
                self.reported_cost is not None
                or (status_name == "COMPLETED" and self.provider_status in (404, 429))
                or (status_name in ("COMPLETED", "FAILED") and unbilled_failure)
            )
        if not data or status_name == "STOPPED":
            raise ToolError("provider_failed")
        if status_name == "TIMED_OUT":
            raise ToolError("timeout")
        return data

    def can_retry(self, data: dict[str, object]) -> bool:
        if (
            not self.confirmed
            or self.billed
            or self.reported_cost != 0
            or self.provider_status in (404, 408, 429, 504)
        ):
            return False
        code = data.get("errorCode")
        if isinstance(code, str) and code.endswith(("TIMEOUT", "TIMED_OUT")):
            return False
        return data.get("status") == "FAILED" or self.provider_5xx

    def warn(self, endpoint: Endpoint, code: ErrorCode, *, retried: bool) -> None:
        _logger.warning(
            "Monid run failed provider=%s endpoint=%s http_status=%s status=%s "
            "provider_http_status=%s errorCode=%s runId=%s micro_dollars=%s retried=%s code=%s",
            endpoint.provider,
            endpoint.path,
            self.http_status,
            self.status,
            self.provider_status,
            self.error_code,
            self.run_id,
            self.billed or self.reported_cost,
            retried,
            code,
        )

    def result(self, data: dict[str, object], key: str) -> Run:
        if data.get("status") in ("COMPLETED", "FAILED") and self.provider_status == 429:
            raise ToolError("rate_limited")
        if data.get("status") != "COMPLETED":
            raise ToolError("provider_failed")
        if self.provider_status == 404:
            return Run(None, self.billed)
        if self.provider_status is None or not 200 <= self.provider_status < 300:
            raise ToolError("provider_failed")
        if not self.confirmed:
            raise ToolError("provider_failed")
        output = data.get("output")
        nested = output.get("data") if isinstance(output, dict) else None
        if (
            not isinstance(output, dict | list)
            or (isinstance(nested, dict) and "download_link" in nested)
            or key in str(output)
        ):
            raise ToolError("provider_failed")
        return Run(output, self.billed)


@dataclass(frozen=True)
class MonidClient:
    api_key: SecretStr | None = field(repr=False)
    base_url: str = "https://api.monid.ai"
    transport: httpx.AsyncBaseTransport | None = field(default=None, repr=False)
    clock: Callable[[], float] = time.monotonic
    wait: Callable[[float], Awaitable[None]] = asyncio.sleep

    async def run(self, endpoint: Endpoint, inputs: dict[str, object]) -> Run:
        key = self.api_key.get_secret_value().strip() if self.api_key else ""
        attempt = _Attempt()
        try:
            if not key or not key.isascii() or not key.isprintable():
                raise ToolError("not_configured")
            transport = self.transport or httpx.AsyncHTTPTransport(trust_env=False)
            async with (
                asyncio.timeout(endpoint.timeout_seconds),
                httpx.AsyncClient(
                    base_url=self.base_url,
                    headers={"Authorization": f"Bearer {key}"},
                    transport=transport,
                    follow_redirects=False,
                    trust_env=False,
                    timeout=endpoint.timeout_seconds,
                ) as client,
            ):
                deadline = self.clock() + endpoint.timeout_seconds
                body = {
                    "provider": endpoint.provider,
                    "endpoint": endpoint.path,
                    "input": inputs,
                    "maxCost": endpoint.max_micro_dollars / MICRO_DOLLARS_PER_DOLLAR,
                }
                data = await self._submit(client, transport, body, key, attempt, deadline)
                if endpoint.retry_unbilled and attempt.can_retry(data):
                    attempt.warn(endpoint, "provider_failed", retried=True)
                    attempt = _Attempt()
                    data = await self._submit(client, transport, body, key, attempt, deadline)
                return attempt.result(data, key)
        except TimeoutError, httpx.TimeoutException:
            failure = ToolError("timeout")
        except (
            httpx.HTTPError,
            httpx.InvalidURL,
            OSError,
            ValueError,
            InvalidOperation,
            RecursionError,
        ):
            failure = ToolError("provider_failed")
        except ToolError as error:
            failure = error
        attempt.warn(endpoint, failure.code, retried=False)
        estimated = not attempt.confirmed and failure.code != "not_configured"
        charge = max(attempt.billed, endpoint.max_micro_dollars if estimated else 0)
        raise ToolError(failure.code, micro_dollars=charge, estimated=estimated) from None

    async def _submit(
        self,
        client: httpx.AsyncClient,
        transport: httpx.AsyncBaseTransport,
        body: dict[str, object],
        key: str,
        attempt: _Attempt,
        deadline: float,
    ) -> dict[str, object]:
        response = await client.post("/v1/run", json=body)
        data = attempt.read(response, key, body["input"])
        if response.status_code == 202:
            # HTTPX logs request URLs. Reject echoed input and unsafe path segments,
            # but a short query can legitimately be a substring of an opaque ID.
            run_id = _identifier(data.get("runId"), key)
            if (
                run_id is None
                or run_id in _strings(body["input"])
                or _echoes_area(run_id, body["input"])
            ):
                raise ToolError("provider_failed")
            while data.get("status") not in ("COMPLETED", "FAILED"):
                remaining = deadline - self.clock()
                if remaining <= 0:
                    raise ToolError("timeout")
                await self.wait(min(1, remaining))
                if self.clock() >= deadline:
                    raise ToolError("timeout")
                # AsyncClient.send logs the full URL at INFO. Use its configured
                # transport for this GET so the opaque identifier never reaches logs.
                poll = client.build_request("GET", f"/v1/runs/{run_id}")
                response = await transport.handle_async_request(poll)
                try:
                    await response.aread()
                finally:
                    await response.aclose()
                data = attempt.read(response, key, body["input"], polling=True)
        if self.clock() >= deadline:
            raise ToolError("timeout")
        return data
