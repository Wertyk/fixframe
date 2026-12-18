from typing import Annotated, Self

from fastapi import UploadFile
from pydantic import BaseModel, Field, StringConstraints, model_validator
from starlette.formparsers import MultiPartException, MultiPartParser
from starlette.requests import Request

from app.application.screen import ScreenInput
from app.domain.hazards import detect_hazard

MAX_PHOTO_BYTES = 8 * 1024 * 1024
MAX_TEXT_LENGTH = 1000
MAX_CAUSE_LENGTH = 200
MAX_FIELD_BYTES = 4 * MAX_TEXT_LENGTH


class _Description(BaseModel):
    text: str | None = Field(None, json_schema_extra={"maxLength": MAX_TEXT_LENGTH})
    cause: str | None = Field(None, json_schema_extra={"maxLength": MAX_CAUSE_LENGTH})

    @model_validator(mode="after")
    def check_lengths(self) -> Self:
        if len(self.text or "") <= MAX_TEXT_LENGTH and len(self.cause or "") <= MAX_CAUSE_LENGTH:
            return self
        # JSON fix and step requests also pass through this boundary. Only
        # a deterministic stop can bypass the ordinary model input limits.
        self.text = self.text and self.text[:MAX_FIELD_BYTES]
        self.cause = self.cause and self.cause[:MAX_FIELD_BYTES]
        if detect_hazard(self.text, self.cause) is None:
            raise ValueError("Description or cause too long.")
        return self


class ScreenForm(_Description):
    """Provide a description, a photo, or both."""

    photo: UploadFile | None = Field(None, description="JPEG, PNG or WebP up to 8 MB.")


class _PatchForm(_Description, extra="forbid"):
    """The original description may be empty for a photo-only request."""

    program: str = Field(max_length=20_000)


class StepForm(_PatchForm):
    step: int = Field(strict=True, ge=1, le=6)
    step_text: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)
    ]


class FixForm(_PatchForm):
    problems: tuple[Annotated[str, Field(min_length=1, max_length=200)], ...] = Field(
        min_length=1, max_length=12
    )


class PhotoTooLarge(Exception):
    pass


class UnsupportedPhoto(Exception):
    pass


class _ScreenFormParser(MultiPartParser):
    # Disable automatic disk rollover and enforce the limit before each write.
    spool_max_size = 0
    photo_bytes = 0
    oversized_field = False
    complete = False

    def on_part_data(self, data: bytes, start: int, end: int) -> None:
        if self._current_part.file is not None:
            self.photo_bytes += end - start
            if self.photo_bytes > MAX_PHOTO_BYTES:
                # Discard excess bytes. A warning field may follow the file.
                return
        else:
            # Keep a bounded prefix and continue to the other warning field.
            remaining = self.max_part_size - len(self._current_part.data)
            if end - start > remaining:
                self.oversized_field = True
                end = start + remaining
        super().on_part_data(data, start, end)

    def on_end(self) -> None:
        self.complete = True


def _supported(photo: bytes) -> bool:
    return photo.startswith((b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n")) or (
        photo.startswith(b"RIFF") and photo[8:12] == b"WEBP"
    )


async def read_screen_input(request: Request) -> ScreenInput:
    media_type = request.headers.get("content-type", "").partition(";")[0].strip().lower()
    if media_type != "multipart/form-data":
        raise ValueError
    parser = _ScreenFormParser(
        request.headers,
        request.stream(),
        max_files=1,
        max_fields=2,
        max_part_size=MAX_FIELD_BYTES,
    )
    try:
        form = await parser.parse()
    except MultiPartException:
        raise ValueError from None

    try:
        if not parser.complete or len(form) != len(form.multi_items()):
            raise ValueError
        raw_text, raw_cause = form.get("text"), form.get("cause")
        text = raw_text if isinstance(raw_text, str) else None
        cause = raw_cause if isinstance(raw_cause, str) else None
        if detect_hazard(text, cause) is not None:
            return ScreenInput(text=text, cause=cause)
        if parser.oversized_field:
            raise ValueError
        if parser.photo_bytes > MAX_PHOTO_BYTES:
            raise PhotoTooLarge
        fields = ScreenForm.model_validate(form)
        if not (fields.text and fields.text.strip()) and fields.photo is None:
            raise ValueError
        image = await fields.photo.read() if fields.photo is not None else None
        if image is not None and not _supported(image):
            raise UnsupportedPhoto
        return ScreenInput(text=fields.text, cause=fields.cause, photo=image)
    finally:
        await form.close()
