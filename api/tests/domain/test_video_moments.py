import json
from pathlib import Path

import pytest

from app.domain.video_moments import (
    Subtitle,
    Video,
    VideoMoment,
    candidates,
    eligible,
    fill_missing,
    moments,
    numbered,
)

VIDEO = Video("clip", "Door repair", 200)
STEPS = numbered(["Lift the latch", "Remove the pin"])
LINES = (
    Subtitle("First, lift", 0.6),
    Subtitle("the small latch", 2),
    Subtitle("above the pin.", 5),
    Subtitle("Pull it out!", 99.87),
)


@pytest.mark.parametrize("bad", [None, False, True, 0, -1, 1.0, 1.5, "1", [], {}, 999])
def test_bad_numbers_are_dropped_independently(bad: object) -> None:
    assert not moments(VIDEO, STEPS, LINES, [(bad, 2), (1, bad)])


def test_only_requested_steps_and_existing_lines_are_allowed() -> None:
    assert not moments(VIDEO, STEPS[1:], LINES, [(1, 1), (2, 5), (3, 1)])
    assert not moments(VIDEO, STEPS, (Subtitle("Outside the video", 201),), [(1, 1)])


def test_first_valid_step_and_line_win_and_quotes_are_verbatim() -> None:
    choices = [(1, None), (1, 1), (1, 2), (2, 1), (2, 4), (2, 4)]
    assert moments(VIDEO, STEPS, LINES, choices) == (
        VideoMoment(1, "clip", 0, "Door repair", "First, lift the small latch above the pin.", 30),
        VideoMoment(2, "clip", 97, "Door repair", "", 129),
    )
    (penultimate,) = moments(VIDEO, STEPS, LINES, [(2, 3)])
    assert penultimate.quote == ""
    assert penultimate.second == 3


def test_duration_order_and_embed_filter_include_every_cache_candidate() -> None:
    videos = tuple(Video(str(i), "", s) for i, s in enumerate([59, 60, 1201, 1200, 90, 75, 120]))
    valid = eligible((videos[1], *videos))
    assert valid == (videos[1], videos[3], *videos[4:])
    assert candidates(valid, [False, True, True, True, True]) == videos[3:]


def test_broadest_coverage_first_then_search_order() -> None:
    first = moments(VIDEO, STEPS, LINES, [(1, 1)])
    other = Video("other", "Other title", 200)
    both = moments(other, STEPS, LINES, [(1, 1), (2, 4)])
    assert fill_missing(STEPS, [first, both]) == both
    assert fill_missing(STEPS, [first, both[:1]]) == first


def test_clip_end_uses_next_match_line_end_and_duration_in_time_order() -> None:
    lines = (
        Subtitle("Here we lift up the very small latch", 20, 23.8),
        Subtitle("Leave this out.", 24, 25),
        Subtitle("Remove pin.", 40, 46.3),
        Subtitle("Replace latch.", 190, 195),
    )
    steps = numbered(["Remove pin", "Lift latch", "Replace latch"])
    clips = moments(VIDEO, steps, lines, [(1, 3), (2, 1), (3, 4)])
    by_step = {clip.step: clip for clip in clips}
    assert by_step[2].end == by_step[1].second
    assert by_step[2].quote == ""
    assert by_step[1].end == 76
    assert by_step[3].end == VIDEO.duration_seconds


def test_short_quote_cannot_include_a_following_instruction_or_another_match() -> None:
    for text in ["Remove the pin.", "Now pull it out."]:
        lines = (Subtitle("Lift latch", 40), Subtitle(text, 43))
        assert moments(VIDEO, STEPS, lines, [(1, 1)])[0].quote == ""
        assert moments(VIDEO, STEPS, lines, [(1, 1), (2, 2)])[0].quote == ""


def test_electrical_clip_checks_entire_window_including_lead_in() -> None:
    step = "Press RESET on the GFCI"
    match = Subtitle(step, 40.9)
    unsafe = (match, Subtitle("Remove the cover plate.", 43), Subtitle("Touch the wires.", 48))
    assert not moments(VIDEO, numbered([step]), unsafe, [(1, 1)])
    for when in [38, 40.9, 69.9]:
        assert not moments(
            VIDEO, numbered([step]), (match, Subtitle("Move the wires", when)), [(1, 1)]
        )
    (clip,) = moments(VIDEO, numbered([step]), (match, Subtitle("Touch wiring", 70)), [(1, 1)])
    assert clip.quote == "" and clip.end == 70


@pytest.mark.parametrize("lead_end", [9.5, 10.5, None])
def test_inaudible_negation_cannot_authorize_an_instruction(lead_end: float | None) -> None:
    lines = (
        Subtitle("Do not", 8, lead_end),
        Subtitle("touch the wires.", 10, 11.9),
        Subtitle("Press the reset button.", 12.2, 14),
    )
    assert not moments(VIDEO, STEPS, lines, [(1, 3)])
    # A complete warning within playback is safe.
    audible = (Subtitle("Do not", 10), Subtitle("touch the wires.", 11), lines[2])
    assert moments(VIDEO, STEPS, audible, [(1, 3)])


@pytest.mark.parametrize(
    "warning",
    [("Do not touch the wires.",), ("Do not touch", "the wires.")],
)
def test_clip_cannot_start_inside_a_caption_containing_a_warning(warning: tuple[str, ...]) -> None:
    lines = (
        Subtitle(warning[0], 9, 11),
        *(Subtitle(text, 11, 12) for text in warning[1:]),
        Subtitle("Press the reset button.", 12.2, 14),
    )
    assert not moments(VIDEO, STEPS, lines, [(1, len(lines))])


def test_clip_filter_matches_web_electrical_examples() -> None:
    path = Path(__file__).resolve().parents[3] / "evals/fixtures/electrical.json"
    cases = json.loads(path.read_text())
    for allowed in [False, True]:
        for text in cases["allowed" if allowed else "forbidden"]:
            steps = numbered(["Reset the breaker"])
            lines = (Subtitle("Reset the breaker", 40), Subtitle(text, 63))
            assert bool(moments(VIDEO, steps, lines, [(1, 1)])) is allowed, text


def test_continuation_does_not_introduce_a_new_instruction() -> None:
    lines = (Subtitle("Lift", 40), Subtitle("the small brass latch. Remove the pin.", 43))
    (clip,) = moments(VIDEO, STEPS, lines, [(1, 1)])
    assert clip.quote == "Lift the small brass latch."


@pytest.mark.parametrize(
    "captions",
    [
        (Subtitle("remove the", 14), Subtitle("outlet cover plate and get access", 16)),
        (Subtitle("remove the outlet cover plate", 30),),
        (Subtitle("Disconnect the", 39), Subtitle("gas line", 44)),
        (Subtitle("Cut the", 34), Subtitle("live", 35), Subtitle("wire", 36)),
        (Subtitle("notch the beam", 4, 11),),
        (Subtitle("remove the", 9), Subtitle("cover plate", 10)),
    ],
)
def test_entire_transcript_including_lead_in_is_checked_for_any_task(
    captions: tuple[Subtitle, ...],
) -> None:
    match = Subtitle("press the reset button here", 12, 15)
    lines = tuple(sorted((*captions, match), key=lambda row: row.start))
    for steps in (numbered(["Press RESET"]), STEPS):
        assert not moments(VIDEO, steps, lines, [(1, lines.index(match) + 1)], "door latch")


def test_unsafe_video_title_or_text_beyond_quote_limit_blocks_playback() -> None:
    assert not moments(Video("clip", "Open the junction box", 100), STEPS, LINES, [(1, 1)])
    lines = (Subtitle("word " * 500 + "Remove the gas meter.", 12),)
    assert not moments(VIDEO, STEPS, lines, [(1, 1)])


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("word " * 500, ""),
        ("word " * 30 + "last.", ""),
        ("word " * 29 + "last.", "word " * 29 + "last."),
        ("word " * 4 + "x" * 179 + ".", "word " * 4 + "x" * 179 + "."),
        ("word " * 4 + "x" * 180 + ".", ""),
        ("Lift the latch.", ""),
        ("Lift the latch and move it", ""),
        ("Lift the latch and move it! Next", "Lift the latch and move it!"),
    ],
)
def test_only_complete_bounded_quotes_are_shown(text: str, expected: str) -> None:
    (clip,) = moments(VIDEO, STEPS, (Subtitle(text, 12),), [(1, 1)])
    assert clip.quote == expected


def test_long_fragment_extends_across_rows_only_inside_playback() -> None:
    first = "Next, you're going to wiggle back and"
    lines = (Subtitle(first, 12), Subtitle("forth until", 14), Subtitle("it comes loose. Now", 17))
    (clip,) = moments(VIDEO, STEPS, lines, [(1, 1)])
    assert clip.quote == first + " forth until it comes loose."
    bounded = (*lines[:2], Subtitle("it comes loose.", 43))
    (clip,) = moments(VIDEO, STEPS, bounded, [(1, 1)])
    assert clip.quote == ""
