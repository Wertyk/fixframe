from dataclasses import asdict

from starlette.responses import JSONResponse

from app.application.paid_calls import ErrorCode, ToolError

_ERRORS: dict[ErrorCode, tuple[int, str]] = {
    "not_configured": (503, "Search is not configured."),
    "limit_reached": (429, "The daily spending limit has been reached."),
    "no_credit": (503, "Search credit is unavailable."),
    "rate_limited": (429, "Too many requests. Try again later."),
    "provider_failed": (502, "The provider could not return a usable answer."),
    "timeout": (504, "The provider took too long to answer."),
}


def tool_error_response(error: ToolError) -> JSONResponse:
    status, message = _ERRORS[error.code]
    body: dict[str, object] = {"code": error.code, "message": message}
    if error.receipts:
        body["receipts"] = [asdict(receipt) for receipt in error.receipts]
    return JSONResponse(body, status)
