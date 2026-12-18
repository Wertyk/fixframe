import asyncio
import hashlib
import json
import logging
from collections.abc import Iterator
from dataclasses import dataclass
from decimal import Decimal

import httpx
import pytest
from pydantic import SecretStr

from app.application.paid_calls import Endpoint, Run, ToolError
from app.infrastructure.monid.client import MonidClient

pytestmark = pytest.mark.asyncio

KEY = "test-only-private-token"
ORIGIN = "https://gateway.test"
ENDPOINT = Endpoint("catalog", "/lookup", 235, retry_unbilled=True)
QUERY = "private-bolt-query"
OUTPUT = "private-provider-output"
INPUTS: dict[str, object] = {"body": {"term": QUERY}}
STARTED = {"status": "RUNNING", "runId": "queued-2"}
COST = {"value": 93, "currency": "USD", "unit": "MICRO_DOLLAR"}
FREE = {"reportedCost": {**COST, "value": 0}}
UNAVAILABLE = {
    "status": "COMPLETED",
    "providerResponse": {
        "httpStatus": 503,
        "error": {"error_code": "service_unavailable", "billed": False},
    },
    "billing": FREE,
}
FAILED = {
    "status": "FAILED",
    "errorCode": "UPSTREAM_ERROR",
    "billing": FREE,
    "message": f"{KEY} {QUERY}",
    "output": {"detail": OUTPUT},
}
DONE = {
    "status": "COMPLETED",
    "providerResponse": {"httpStatus": 200},
    "billing": {"reportedCost": COST},
    "output": [{"score": 4}],
}


@pytest.fixture(autouse=True)
def safe_logs(caplog: pytest.LogCaptureFixture) -> Iterator[None]:
    caplog.set_level(logging.DEBUG)
    yield
    for record in caplog.get_records("call"):
        line = logging.Formatter().format(record)
        assert "queued-2" not in line
        assert KEY not in line
        assert QUERY not in line
        assert OUTPUT not in line
        assert "https://files.test/result" not in line


def run_hash(value: str) -> str:
    return "runId=" + hashlib.sha256(value.encode()).hexdigest()[:12]


def warnings_for_runs(caplog: pytest.LogCaptureFixture, *retried: bool) -> list[str]:
    records = [r for r in caplog.records if r.name == MonidClient.__module__]
    assert len(records) == len(retried)
    for record, retry in zip(records, retried, strict=True):
        assert record.levelno == logging.WARNING
        line = record.getMessage()
        assert "\n" not in line
        assert f"retried={retry}" in line
        for field in (
            "provider",
            "endpoint",
            "http_status",
            "status",
            "provider_http_status",
            "errorCode",
            "runId",
            "micro_dollars",
        ):
            assert f" {field}=" in line
    return [record.getMessage() for record in records]


@dataclass
class Clock:
    seconds: float = 0

    def now(self) -> float:
        return self.seconds

    async def advance(self, seconds: float) -> None:
        self.seconds += seconds


def client(transport: httpx.MockTransport, clock: Clock) -> MonidClient:
    result = MonidClient(SecretStr(KEY), ORIGIN, transport, clock.now, clock.advance)
    assert KEY not in repr(result)
    return result


@pytest.mark.parametrize("queued", [False, True])
async def test_run_and_reported_cost(queued: bool) -> None:
    requests: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if queued and request.method == "POST":
            return httpx.Response(202, json=STARTED)
        if queued and len(requests) == 2:
            return httpx.Response(200, json={"status": "PENDING"})
        return httpx.Response(200, json=DONE)

    result = await client(httpx.MockTransport(respond), Clock()).run(ENDPOINT, INPUTS)
    assert result == Run([{"score": 4}], 93)
    assert KEY not in repr(result)
    assert json.loads(requests[0].content, parse_float=Decimal) == {
        "provider": "catalog",
        "endpoint": "/lookup",
        "input": INPUTS,
        "maxCost": Decimal("0.000235"),
    }
    expected = [("POST", f"{ORIGIN}/v1/run")]
    if queued:
        expected += [("GET", f"{ORIGIN}/v1/runs/queued-2")] * 2
    assert [(req.method, str(req.url)) for req in requests] == expected
    for request in requests:
        assert request.headers["authorization"] == f"Bearer {KEY}"
        assert KEY not in repr(request.headers)
        assert KEY.encode() not in request.content


async def test_short_query_in_a_valid_run_id_does_not_prevent_polling() -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            return httpx.Response(202, json=STARTED)
        assert request.url.path == "/v1/runs/queued-2"
        return httpx.Response(200, json=DONE)

    result = await client(httpx.MockTransport(respond), Clock()).run(ENDPOINT, {"term": "2"})
    assert result == Run(DONE["output"], 93)


async def test_single_deadline_includes_submission_and_every_poll(
    caplog: pytest.LogCaptureFixture,
) -> None:
    clock = Clock()
    methods: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        methods.append(request.method)
        if request.method == "POST":
            clock.seconds += 2
        return httpx.Response(202, json=STARTED)

    endpoint = Endpoint("slow", "/lookup", 250, timeout_seconds=4.5)
    with pytest.raises(ToolError, match="timeout") as caught:
        await client(httpx.MockTransport(respond), clock).run(endpoint, INPUTS)
    assert caught.value.micro_dollars == 250 and caught.value.estimated
    assert methods == ["POST", "GET", "GET"]
    assert clock.seconds == 4.5
    (line,) = warnings_for_runs(caplog, False)
    assert run_hash("queued-2") in line


@pytest.mark.parametrize(
    "poll", [httpx.ReadError("lost"), httpx.Response(429), httpx.Response(502)]
)
async def test_failed_poll_cannot_confirm_zero_billing(poll: httpx.Response | Exception) -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            return httpx.Response(202, json={**STARTED, "billing": FREE})
        if isinstance(poll, Exception):
            raise poll
        return poll

    with pytest.raises(ToolError) as caught:
        await client(httpx.MockTransport(respond), Clock()).run(ENDPOINT, INPUTS)
    assert caught.value.micro_dollars == ENDPOINT.max_micro_dollars and caught.value.estimated


async def test_a_terminal_explicitly_unbilled_failure_releases_the_reservation() -> None:
    body = {key: value for key, value in UNAVAILABLE.items() if key != "billing"}
    transport = httpx.MockTransport(lambda _: httpx.Response(503, json=body))
    with pytest.raises(ToolError, match="provider_failed") as caught:
        await client(transport, Clock()).run(ENDPOINT, INPUTS)
    assert not caught.value.estimated and caught.value.micro_dollars == 0


async def test_deadline_interrupts_a_stalled_transport(caplog: pytest.LogCaptureFixture) -> None:
    async def stalled(request: httpx.Request) -> httpx.Response:
        await asyncio.Event().wait()
        pytest.fail("A stalled request should be cancelled")

    endpoint = Endpoint("slow", "/lookup", 250, timeout_seconds=0)
    with pytest.raises(ToolError, match="timeout"):
        await client(httpx.MockTransport(stalled), Clock()).run(endpoint, INPUTS)
    warnings_for_runs(caplog, False)


@pytest.mark.parametrize("billing", [{}, {"billing": FREE}])
async def test_provider_not_found_is_an_empty_free_result(
    billing: dict[str, object], caplog: pytest.LogCaptureFixture
) -> None:
    data = {"status": "COMPLETED", "providerResponse": {"httpStatus": 404}, **billing}
    responses = iter([httpx.Response(200, json=data)])
    transport = httpx.MockTransport(lambda _: next(responses))
    assert await client(transport, Clock()).run(ENDPOINT, INPUTS) == Run(None, 0)
    warnings_for_runs(caplog)


@pytest.mark.parametrize(
    ("response", "code"),
    [
        (httpx.Response(402, text=KEY), "no_credit"),
        (httpx.Response(429, text=KEY), "rate_limited"),
        (httpx.Response(402, json=FAILED), "no_credit"),
        (httpx.Response(429, json=FAILED), "rate_limited"),
        (httpx.Response(500, json=FAILED), "provider_failed"),
        (httpx.Response(500, text=KEY), "provider_failed"),
        (httpx.Response(503, json={**UNAVAILABLE, "billing": None}), "provider_failed"),
        (httpx.Response(503, json={**UNAVAILABLE, "billing": DONE["billing"]}), "provider_failed"),
        (httpx.Response(503, json={**DONE, "billing": FREE}), "provider_failed"),
        (httpx.Response(404, text=KEY), "provider_failed"),
        (httpx.Response(200, text="{" + KEY), "provider_failed"),
        (httpx.Response(200, json=[KEY]), "provider_failed"),
        (httpx.Response(200, json={"status": "BLOCKED", "message": KEY}), "no_credit"),
        (httpx.Response(400, json={"errorCode": "MAX_COST_EXCEEDED"}), "no_credit"),
        (httpx.Response(200, json={**FAILED, "errorCode": "MAX_COST_EXCEEDED"}), "no_credit"),
        (httpx.Response(200, json={**FAILED, "status": "TIMED_OUT"}), "timeout"),
        (httpx.Response(200, json={**FAILED, "errorCode": "PROVIDER_TIMEOUT"}), "provider_failed"),
        (httpx.Response(200, json={**FAILED, "billing": None}), "provider_failed"),
        (
            httpx.Response(
                200, json={**FAILED, "billing": {"reportedCost": {**COST, "value": False}}}
            ),
            "provider_failed",
        ),
        (
            httpx.Response(
                200, json={**DONE, "billing": FREE, "providerResponse": {"httpStatus": 429}}
            ),
            "rate_limited",
        ),
        *(
            (
                httpx.Response(200, json={**FAILED, "providerResponse": {"httpStatus": status}}),
                "rate_limited" if status == 429 else "provider_failed",
            )
            for status in (404, 408, 429, 504)
        ),
        (
            httpx.Response(200, json={**DONE, "providerResponse": {"httpStatus": 429}}),
            "rate_limited",
        ),
        (
            httpx.Response(200, json={**DONE, "providerResponse": {"httpStatus": 503}}),
            "provider_failed",
        ),
        (httpx.Response(200, json={**DONE, "providerResponse": None}), "provider_failed"),
        (httpx.Response(200, json={**DONE, "billing": None}), "provider_failed"),
        (httpx.Response(200, json={**DONE, "billing": {"reportedCost": {}}}), "provider_failed"),
        (httpx.Response(200, json={**DONE, "output": {"secret": KEY}}), "provider_failed"),
        (httpx.Response(307, headers={"Location": "https://other.test/"}), "provider_failed"),
        (httpx.Response(202, json={"runId": "//other.test/"}), "provider_failed"),
        (httpx.Response(202, json={"runId": KEY}), "provider_failed"),
        (httpx.Response(202, json={"runId": QUERY}), "provider_failed"),
        (
            httpx.Response(
                200,
                json={
                    "status": QUERY,
                    "errorCode": f"ERROR{OUTPUT}",
                    "runId": f"run-{KEY}",
                    "output": {"values": [OUTPUT]},
                },
            ),
            "provider_failed",
        ),
        (
            httpx.Response(200, json={"status": KEY, "errorCode": KEY, "runId": KEY}),
            "provider_failed",
        ),
        (httpx.ConnectError(KEY), "provider_failed"),
        (httpx.ReadTimeout(KEY), "timeout"),
    ],
)
async def test_errors_are_safe_and_never_resubmitted(
    response: httpx.Response | Exception, code: str, caplog: pytest.LogCaptureFixture
) -> None:
    seen: list[httpx.URL] = []

    def respond(request: httpx.Request) -> httpx.Response:
        seen.append(request.url)
        if isinstance(response, Exception):
            raise response
        return response

    with pytest.raises(ToolError) as caught:
        await client(httpx.MockTransport(respond), Clock()).run(ENDPOINT, INPUTS)
    assert caught.value.code == code
    assert KEY not in str(caught.value)
    assert KEY not in repr(caught.value)
    assert seen == [httpx.URL(f"{ORIGIN}/v1/run")]
    (line,) = warnings_for_runs(caplog, False)
    assert f"code={code}" in line


@pytest.mark.parametrize(
    "change",
    [{"value": -1}, {"value": True}, {"value": "93"}, {"unit": "DOLLAR"}, {"currency": "EUR"}],
)
async def test_invalid_billing_is_not_a_free_result(
    change: dict[str, object], caplog: pytest.LogCaptureFixture
) -> None:
    data = {**DONE, "billing": {"reportedCost": {**COST, **change}}}
    transport = httpx.MockTransport(lambda _: httpx.Response(200, json=data))
    with pytest.raises(ToolError, match="provider_failed") as caught:
        await client(transport, Clock()).run(ENDPOINT, INPUTS)
    assert caught.value.micro_dollars == ENDPOINT.max_micro_dollars
    warnings_for_runs(caplog, False)


async def test_success_without_billing_cannot_be_assumed_free(
    caplog: pytest.LogCaptureFixture,
) -> None:
    data = {field: value for field, value in DONE.items() if field != "billing"}
    transport = httpx.MockTransport(lambda _: httpx.Response(200, json=data))
    with pytest.raises(ToolError, match="provider_failed") as caught:
        await client(transport, Clock()).run(ENDPOINT, INPUTS)
    assert caught.value.micro_dollars == ENDPOINT.max_micro_dollars
    assert caught.value.estimated
    warnings_for_runs(caplog, False)


@pytest.mark.parametrize(
    ("status", "code"),
    [
        ("TIMED_OUT", "timeout"),
        ("FAILED", "provider_failed"),
        ("BLOCKED", "no_credit"),
        ("STOPPED", "provider_failed"),
    ],
)
async def test_terminal_poll_errors(
    status: str, code: str, caplog: pytest.LogCaptureFixture
) -> None:
    methods: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        methods.append(request.method)
        if request.method == "POST":
            return httpx.Response(202, json=STARTED)
        return httpx.Response(200, json={"status": status, "message": KEY})

    with pytest.raises(ToolError, match=code):
        await client(httpx.MockTransport(respond), Clock()).run(ENDPOINT, INPUTS)
    assert methods == ["POST", "GET"]
    (line,) = warnings_for_runs(caplog, False)
    assert f"status={status}" in line
    assert run_hash("queued-2") in line


async def test_download_link_is_never_followed_but_the_charge_is_known(
    caplog: pytest.LogCaptureFixture,
) -> None:
    data = {**DONE, "output": {"data": {"download_link": "https://files.test/result"}}}

    def respond(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == f"{ORIGIN}/v1/run"
        return httpx.Response(200, json=data)

    with pytest.raises(ToolError, match="provider_failed") as caught:
        await client(httpx.MockTransport(respond), Clock()).run(ENDPOINT, INPUTS)
    assert caught.value.micro_dollars == 93
    warnings_for_runs(caplog, False)


@pytest.mark.parametrize("queued", [False, True])
@pytest.mark.parametrize(
    "failure",
    [FAILED, {**FAILED, "status": "COMPLETED", "providerResponse": {"httpStatus": 503}}],
)
async def test_one_free_retry_recovers_and_logs_the_failed_run(
    queued: bool, failure: dict[str, object], caplog: pytest.LogCaptureFixture
) -> None:
    requests: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if queued and len(requests) == 1:
            return httpx.Response(202, json=STARTED)
        if len(requests) == (2 if queued else 1):
            return httpx.Response(200, json=failure if queued else {**failure, "runId": "direct"})
        return httpx.Response(200, json=DONE)

    result = await client(httpx.MockTransport(respond), Clock()).run(ENDPOINT, INPUTS)
    assert result == Run(DONE["output"], 93)
    assert [r.method for r in requests] == (["POST", "GET", "POST"] if queued else ["POST", "POST"])
    assert requests[0].content == requests[-1].content
    (line,) = warnings_for_runs(caplog, True)
    assert "provider=catalog endpoint=/lookup http_status=200" in line
    assert f"status={failure['status']}" in line
    assert f"provider_http_status={503 if 'providerResponse' in failure else None}" in line
    assert "errorCode=UPSTREAM_ERROR" in line
    assert run_hash("queued-2" if queued else "direct") in line
    assert "micro_dollars=0" in line


@pytest.mark.parametrize("queued", [False, True])
@pytest.mark.parametrize("retry", [False, True])
@pytest.mark.parametrize("http_status", [200, 503])
async def test_unbilled_provider_outage_with_either_http_status(
    queued: bool, retry: bool, http_status: int, caplog: pytest.LogCaptureFixture
) -> None:
    methods: list[str] = []
    responses = [httpx.Response(http_status, json=UNAVAILABLE)]
    if queued:
        responses.insert(0, httpx.Response(202, json=STARTED))
    if retry:
        responses.append(httpx.Response(200, json=DONE))

    def respond(request: httpx.Request) -> httpx.Response:
        methods.append(request.method)
        return responses.pop(0)

    endpoint = Endpoint("catalog", "/lookup", 235, retry_unbilled=retry)
    run = client(httpx.MockTransport(respond), Clock()).run(endpoint, INPUTS)
    if retry:
        assert await run == Run(DONE["output"], 93)
    else:
        with pytest.raises(ToolError, match="provider_failed") as caught:
            await run
        assert caught.value.micro_dollars == 0
    expected = ["POST", "GET"] if queued else ["POST"]
    assert methods == expected + (["POST"] if retry else [])
    (line,) = warnings_for_runs(caplog, retry)
    assert f" http_status={http_status} status=COMPLETED provider_http_status=503" in line
    assert "micro_dollars=0" in line


async def test_two_free_failures_stop_after_one_retry(caplog: pytest.LogCaptureFixture) -> None:
    responses = iter(
        [
            httpx.Response(200, json={**FAILED, "runId": "attempt-1"}),
            httpx.Response(200, json={**FAILED, "runId": "attempt-2"}),
        ]
    )
    transport = httpx.MockTransport(lambda _: next(responses))
    with pytest.raises(ToolError, match="provider_failed") as caught:
        await client(transport, Clock()).run(ENDPOINT, INPUTS)
    assert caught.value.micro_dollars == 0
    first, second = warnings_for_runs(caplog, True, False)
    assert run_hash("attempt-1") in first
    assert run_hash("attempt-2") in second


@pytest.mark.parametrize("status", ["FAILED", "COMPLETED"])
async def test_billed_failure_carries_charge_and_is_never_retried(
    status: str, caplog: pytest.LogCaptureFixture
) -> None:
    data = {**DONE, "status": status, "providerResponse": {"httpStatus": 502}}
    responses = iter([httpx.Response(200, json=data)])
    transport = httpx.MockTransport(lambda _: next(responses))
    with pytest.raises(ToolError, match="provider_failed") as caught:
        await client(transport, Clock()).run(ENDPOINT, INPUTS)
    assert caught.value.micro_dollars == 93
    (line,) = warnings_for_runs(caplog, False)
    assert "micro_dollars=93" in line


@pytest.mark.parametrize("charged", [True, False])
async def test_poll_cannot_erase_a_charge_or_reuse_an_earlier_zero(
    charged: bool, caplog: pytest.LogCaptureFixture
) -> None:
    initial = {**STARTED, "billing": DONE["billing"] if charged else FREE}
    terminal = FAILED if charged else {"status": "FAILED"}
    responses = iter([httpx.Response(202, json=initial), httpx.Response(200, json=terminal)])
    transport = httpx.MockTransport(lambda _: next(responses))
    with pytest.raises(ToolError, match="provider_failed") as caught:
        await client(transport, Clock()).run(ENDPOINT, INPUTS)
    assert caught.value.micro_dollars == (93 if charged else ENDPOINT.max_micro_dollars)
    assert caught.value.estimated is not charged
    (line,) = warnings_for_runs(caplog, False)
    assert f"micro_dollars={93 if charged else None}" in line


async def test_terminal_charge_replaces_a_higher_provisional_amount() -> None:
    initial = {**STARTED, "billing": {"reportedCost": {**COST, "value": 150}}}
    responses = iter([httpx.Response(202, json=initial), httpx.Response(200, json=DONE)])
    transport = httpx.MockTransport(lambda _: next(responses))
    result = await client(transport, Clock()).run(ENDPOINT, INPUTS)
    assert result.micro_dollars == 93


@pytest.mark.parametrize("first_seconds", [2, 4])
async def test_retry_uses_only_the_time_left_on_the_original_deadline(
    first_seconds: int, caplog: pytest.LogCaptureFixture
) -> None:
    clock = Clock()
    methods: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        methods.append(request.method)
        if len(methods) == 1:
            clock.seconds += first_seconds
            return httpx.Response(200, json=FAILED)
        return httpx.Response(202, json=STARTED)

    endpoint = Endpoint("slow", "/lookup", 250, timeout_seconds=4, retry_unbilled=True)
    with pytest.raises(ToolError, match="timeout"):
        await client(httpx.MockTransport(respond), clock).run(endpoint, INPUTS)
    assert clock.seconds == 4
    if first_seconds == 4:
        assert methods == ["POST"]
        warnings_for_runs(caplog, False)
    else:
        assert methods == ["POST", "POST", "GET"]
        warnings_for_runs(caplog, True, False)


@pytest.mark.parametrize("key", [None, SecretStr("  ")])
async def test_missing_key(key: SecretStr | None, caplog: pytest.LogCaptureFixture) -> None:
    def unexpected(request: httpx.Request) -> httpx.Response:
        pytest.fail("No request expected")

    with pytest.raises(ToolError, match="not_configured"):
        await MonidClient(key, transport=httpx.MockTransport(unexpected)).run(ENDPOINT, INPUTS)
    warnings_for_runs(caplog, False)


@pytest.mark.parametrize("queued", [False, True])
async def test_location_echo_never_enters_logs_or_poll_url(
    queued: bool, caplog: pytest.LogCaptureFixture
) -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        assert "78701" not in str(request.url)
        return httpx.Response(
            202 if queued else 200,
            json={
                "status": "RUNNING" if queued else "BAD_78701",
                "errorCode": "INVALID_ZIP_78701",
                "runId": "zip-78701",
                "providerResponse": {"httpStatus": 78701},
            },
        )

    gateway = client(httpx.MockTransport(respond), Clock())
    with pytest.raises(ToolError):
        await gateway.run(ENDPOINT, {"body": {"location_name": "78701,United States"}})
    assert "78701" not in caplog.text
    assert run_hash("zip-78701") in caplog.text
