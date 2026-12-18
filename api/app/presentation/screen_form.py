from typing import Annotated

from fastapi import UploadFile
from pydantic import BaseModel, Field
from starlette.formparsers import MultiPartException, MultiPartParser
from starlette.requests import Request

from app.application.screen import ScreenInput
from app.domain.hazards import detect_hazard

MAX_PHOTO_BYTES = 8 * 1024 * 1024
MAX_TEXT_LENGTH = 1000


class _Description(BaseModel):
    text: str | None = Field(None, max_length=MAX_TEXT_LENGTH)
    cause: str | None = Field(None, max_length=200)


class ScreenForm(_Description):
    """Provide a description, a photo, or both."""

    photo: UploadFile | None = Field(None, description="JPEG, PNG or WebP up to 8 MB.")


class FixForm(_Description, extra="forbid"):
    """The original description may be empty for a photo-only request."""

    program: str = Field(max_length=20_000)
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
    complete = False

    def on_part_data(self, data: bytes, start: int, end: int) -> None:
        if self._current_part.file is not None:
            self.photo_bytes += end - start
            if self.photo_bytes > MAX_PHOTO_BYTES:
                # Discard excess bytes. A warning field may follow the file.
                return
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
        max_part_size=4 * MAX_TEXT_LENGTH,  # UTF-8 bytes per character
    )
    try:
        form = await parser.parse()
    except MultiPartException:
        raise ValueError from None

    try:
        if not parser.complete or len(form) != len(form.multi_items()):
            raise ValueError
        if "photo" in form:
            description = _Description.model_validate(form)
            if detect_hazard(description.text, description.cause) is not None:
                return ScreenInput(text=description.text, cause=description.cause)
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
