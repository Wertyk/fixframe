import re
from collections.abc import Iterable
from dataclasses import dataclass

from app.domain.electrical import allowed_action, safe_caption_start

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


_BOUNDARY = re.compile(r"""[.!?]["'\u201d\u2019)]?(?=\s|$)""")


def _complete_quote(text: str) -> str:
    boundary = _BOUNDARY.search(text)
    if boundary:
        sentence = text[: boundary.end()].strip()
        if len(sentence) <= 200 and 5 <= len(sentence.split()) <= 30:
            return sentence
    return ""


def _quote(lines: tuple[Subtitle, ...], index: int, end: int, used: set[int]) -> str:
    text = lines[index].text.strip()
    # Do not borrow the next step or join a new instruction to a fragment.
    while not _BOUNDARY.search(text) and len(text) < 200 and len(text.split()) < 30:
        index += 1
        if index >= len(lines) or index in used:
            break
        following = lines[index]
        if not lines[index - 1].start <= following.start < end:
            break
        continuation = following.text.strip()
        if continuation[:1].isupper() and not text.endswith((" and", " or", ",")):
            break
        text = f"{text} {continuation}"
    return _complete_quote(text)


def cached_quote(clip: VideoMoment, lines: tuple[Subtitle, ...]) -> str:
    # Older matches can contain just the first row or a partial continuation.
    # Only extend a fragment that identifies its original caption and lead-in.
    text = clip.quote.strip()
    if not text or _BOUNDARY.search(text):
        return _complete_quote(text)
    for index, line in enumerate(lines):
        if line.start >= clip.end or max(0, int(line.start) - 2) != clip.second:
            continue
        if text.startswith(line.text.strip()):
            quote = _quote(lines, index, clip.end, set())
            if quote.startswith(text) and allowed_action(quote):
                return quote
    return ""


def _safe_window(lines: tuple[Subtitle, ...], second: int, end: int) -> bool:
    # A sentence may start on the preceding row even without an explicit end time.
    lead = max(
        (line for line in lines if line.start < second), key=lambda row: row.start, default=None
    )
    window = (
        line
        for line in lines
        if line.start < end
        and (line is lead or line.start >= second or (line.end is not None and line.end > second))
    )
    ordered = sorted(window, key=lambda row: row.start)
    context = "\n".join(line.text for line in ordered)
    if not allowed_action(context):
        return False
    if lead is None:
        return True
    audible = "\n".join(line.text for line in ordered if line.start >= second)
    return allowed_action(audible) and all(
        safe_caption_start(line.text, audible)
        for line in ordered
        if line.start < second and (line.end is None or line.end > second)
    )


def safe_moment(clip: VideoMoment, lines: tuple[Subtitle, ...]) -> bool:
    # Cached matches may predate the current safety rules and excerpt limits.
    return (
        allowed_action(clip.title)
        and allowed_action(clip.quote)
        and _safe_window(lines, clip.second, clip.end)
    )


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
    result: list[VideoMoment] = []
    for step, index, second in matches:
        line_end = subtitles[index].end or subtitles[index].start
        end = min(video.duration_seconds, int(line_end) + 30)
        for _, other, start in matches:
            if subtitles[other].start > subtitles[index].start:
                end = min(end, start)
        if end <= subtitles[index].start:
            continue
        quote = _quote(subtitles, index, end, used_lines)
        clip = VideoMoment(step, video.id, second, video.title, quote, end)
        if safe_moment(clip, subtitles):
            result.append(clip)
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
