import re
from collections.abc import Iterable
from dataclasses import dataclass

from app.domain.electrical import allowed_action, electrical

type NumberedText = tuple[tuple[int, str], ...]


@dataclass(frozen=True)
class Video:
    id: str
    title: str
    duration_seconds: int


@dataclass(frozen=True)
class Subtitle:
    text: str
    start: float
    end: float | None = None


@dataclass(frozen=True)
class VideoMoment:
    step: int
    video: str
    second: int
    title: str
    quote: str
    end: int


def numbered(texts: Iterable[str]) -> NumberedText:
    return tuple(enumerate(texts, start=1))


def eligible(videos: tuple[Video, ...]) -> tuple[Video, ...]:
    unique: dict[str, Video] = {}
    for video in videos:
        if 60 <= video.duration_seconds <= 1200:
            unique.setdefault(video.id, video)
    return tuple(unique.values())


def candidates(videos: tuple[Video, ...], embeddable: Iterable[bool]) -> tuple[Video, ...]:
    return tuple(video for video, ok in zip(videos, embeddable, strict=True) if ok)


def _quote(lines: tuple[Subtitle, ...], index: int, end: int, used: set[int]) -> str:
    text = lines[index].text.strip()
    if (
        len(text.split()) >= 8
        or text.endswith((".", "!", "?"))
        or index + 1 >= len(lines)
        or index + 1 in used
    ):
        return text
    following = lines[index + 1]
    # Only finish a short fragment. A new instruction is not part of this quote.
    continuation = re.split(
        r"(?<=[.!?])\s+|[,;:]|\b(?:and|then|next|now)\b", following.text.strip(), maxsplit=1
    )[0].rstrip()
    if (
        lines[index].start <= following.start < end
        and re.match(
            r"^(?:the|a|an|it|this|that|your|its|both|each|to|on|in|into|from|with|of|at|until|out|off|up|down)\b",
            continuation,
        )
        and allowed_action(continuation)
    ):
        return f"{text} {continuation}"
    return text


def moments(
    video: Video,
    steps: NumberedText,
    subtitles: tuple[Subtitle, ...],
    choices: Iterable[tuple[object, object]],
    task: str = "",
) -> tuple[VideoMoment, ...]:
    remaining = {number for number, _ in steps}
    used_lines: set[int] = set()
    matches: list[tuple[int, int, int]] = []
    for step, line in choices:
        # JSON booleans and integral-looking floats are not line or step numbers.
        if type(step) is not int or step not in remaining:
            continue
        if type(line) is not int or not 1 <= line <= len(subtitles) or line - 1 in used_lines:
            continue
        index = line - 1
        start = subtitles[index].start
        if not 0 <= start < video.duration_seconds:
            continue
        matches.append((step, index, max(0, int(start) - 2)))
        remaining.remove(step)
        used_lines.add(index)

    # Bound clips in playback order, independent of the order of the requested steps.
    # Include the lead-in and any captions overlapping it in the safety check.
    check = electrical(task) or any(electrical(text) for _, text in steps)
    result: list[VideoMoment] = []
    for step, index, second in matches:
        line_end = subtitles[index].end or subtitles[index].start
        end = min(video.duration_seconds, int(line_end) + 30)
        for _, other, start in matches:
            if subtitles[other].start > subtitles[index].start:
                end = min(end, start)
        if end <= subtitles[index].start:
            continue
        if check and any(
            line.start < end
            and (line.start >= second or (line.end is not None and line.end > second))
            and not allowed_action(line.text)
            for line in subtitles
        ):
            continue
        quote = _quote(subtitles, index, end, used_lines)
        if check and not allowed_action(quote):
            continue
        result.append(VideoMoment(step, video.id, second, video.title, quote, end))
    return tuple(result)


def fill_missing(
    steps: NumberedText, groups: Iterable[tuple[VideoMoment, ...]]
) -> tuple[VideoMoment, ...]:
    # When several transcripts are available together, prefer the broadest coverage.
    # A stable sort breaks ties in search order.
    missing = {number for number, _ in steps}
    selected: list[VideoMoment] = []
    for group in sorted(groups, key=len, reverse=True):
        for item in group:
            if item.step in missing:
                selected.append(item)
                missing.remove(item.step)
    return tuple(selected)
