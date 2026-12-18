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
        VideoMoment(1, "clip", 0, "Door repair", "First, lift the small latch", 30),
        VideoMoment(2, "clip", 97, "Door repair", "Pull it out!", 129),
    )
    (penultimate,) = moments(VIDEO, STEPS, LINES, [(2, 3)])
    assert penultimate.quote == "above the pin."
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
    assert by_step[2].quote == lines[0].text
    assert by_step[1].end == 76
    assert by_step[3].end == VIDEO.duration_seconds


def test_short_quote_cannot_include_a_following_instruction_or_another_match() -> None:
    for text in ["Remove the pin.", "Now pull it out."]:
        lines = (Subtitle("Lift latch", 40), Subtitle(text, 43))
        assert moments(VIDEO, STEPS, lines, [(1, 1)])[0].quote == "Lift latch"
        assert moments(VIDEO, STEPS, lines, [(1, 1), (2, 2)])[0].quote == "Lift latch"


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
    assert clip.quote == step and clip.end == 70


def test_clip_filter_matches_web_electrical_examples() -> None:
    path = Path(__file__).resolve().parents[3] / "evals/fixtures/electrical.json"
    cases = json.loads(path.read_text())
    for allowed in [False, True]:
        for text in cases["allowed" if allowed else "forbidden"]:
            steps = numbered(["Reset the breaker"])
            lines = (Subtitle("Reset the breaker", 40), Subtitle(text, 63))
            assert bool(moments(VIDEO, steps, lines, [(1, 1)])) is allowed, text


def test_continuation_does_not_introduce_a_new_instruction() -> None:
    lines = (Subtitle("Lift", 40), Subtitle("the latch. Remove the pin.", 43))
    (clip,) = moments(VIDEO, STEPS, lines, [(1, 1)])
    assert clip.quote == "Lift the latch."
