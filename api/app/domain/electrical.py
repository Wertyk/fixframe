"""Electrical action rules mirrored by web/src/domain/electrical.ts."""

import re
from collections.abc import Callable

_ENCLOSURE = re.compile(
    r"\b(?:(?:cover|face|wall) ?plates?|dead ?fronts?|junction box(?:es)?|"
    r"panels?(?:'s)? (?:front |inner )?(?:covers?|interiors?|insides?)|"
    r"(?:inside|inner|interior) panels?)\b"
)
_COVER = re.compile(
    r"\b(?:covers?|inside|interior) (?:from|off|of|on) (?:\w+ )*"
    r"(?:panels?|outlets?|receptacles?|switch(?:es)?|fixtures?)\b"
)
_CONDUCTOR = re.compile(r"\b(?:wires?|wiring|terminals?|neutrals?|bus ?bars?|conductors?)\b")
_LOCATION = re.compile(r"\b(?:from|out of|(?<!plug )in|into|on|at|near|by|with|to|for)\b")
_DEVICE = re.compile(
    r"\b(?:outlets?|receptacles?|sockets?|switch(?:es)?|fixtures?)\b"
    r"(?!(?:'s)? (?:testers?|(?:light ?)?bulbs?)\b)"
)
_PROTECTION = re.compile(r"\b(?:breakers?|fuses?)\b(?! (?:panels?|box(?:es)?)\b)")


def _normalize(text: str) -> str:
    return re.sub(r"[\s-]+", " ", text.lower().replace("\u2019", "'"))


def allowed_part(query: str) -> bool:
    part = re.sub(
        r"\b((?:light ?)?bulbs?|testers?) (?:for|in) (?:the |a |an )?"
        r"(?:light |ceiling |wall |gfci )?(?:fixtures?|outlets?|receptacles?|sockets?)\b",
        r"\1",
        _normalize(query),
    )
    return not (_DEVICE.search(part) or _PROTECTION.search(part) or _CONDUCTOR.search(part))


_POWER = re.compile(
    r"\b(?:electric\w*|[ag]fcis?|reset|power|voltage|plug\w*|unplug\w*|"
    r"(?:light ?)?bulbs?|lamps?|chargers?|circuit\w*|breakers?|fuses?)\b"
)


def electrical(text: str) -> bool:
    normalized = _normalize(text)
    return any(pattern.search(normalized) for pattern in (_DEVICE, _ENCLOSURE, _CONDUCTOR, _POWER))


def _fixed_equipment(text: str) -> bool:
    target = _LOCATION.split(text, 1)[0]
    return bool(_DEVICE.search(target) or _PROTECTION.search(target))


def _opening(text: str) -> bool:
    return bool(
        _ENCLOSURE.search(text)
        or _COVER.search(text)
        or (re.search(r"\bpanel to (?:access|expose)\b", text) and _CONDUCTOR.search(text))
        or _fixed_equipment(text)
    )


def _checking(text: str) -> bool:
    return bool(
        _CONDUCTOR.search(text)
        and (not text.startswith(" for ") or re.search(r"\b(?:voltage|current|continuity)\b", text))
    )


_RULES: tuple[tuple[re.Pattern[str], Callable[[str], bool]], ...] = (
    (
        re.compile(
            r"\b(?:(?:open|unscrew|pull)(?:s|ed|ing)?|remov(?:e[sd]?|ing)|"
            r"(?:lift|pry)(?:s|ed|ing)? off|tak(?:e[sn]?|ing)(?=.*\boff\b))\b"
        ),
        _opening,
    ),
    (
        re.compile(
            r"\b(?:touch(?:es|ed|ing)?|(?:connect|disconnect|reconnect|test|tighten|loosen)"
            r"(?:s|ed|ing)?|mov(?:e[sd]?|ing)|strip(?:s|ped|ping)?|splic(?:e[sd]?|ing))\b"
        ),
        lambda text: bool(_CONDUCTOR.search(text)),
    ),
    (re.compile(r"\bcheck(?:s|ed|ing)?\b"), _checking),
    (
        re.compile(
            r"\b(?:(?:install|add|bypass)(?:s|ed|ing)?|replac(?:e[sd]?|ing)|"
            r"swap(?:s|ped|ping)?|refit(?:s|ted|ting)?)\b"
        ),
        _fixed_equipment,
    ),
)


_PRO = r"(?:(?:an?|the|your) )?(?:licensed )?(?:electrician|pro|professional)"
_CALL = rf"(?:call|ask|contact|hire|get) {_PRO}"
_STOP = r"(?:stop|leave it alone)"
_CAUTION = rf"(?:{_STOP}|{_CALL})"
_WARNING = re.compile(
    r"\b(?:not|never|don't|won't|rather than|instead of|avoid|without) (?:ever )?"
    r"(?:(?:be|to|going to|plan to) )?(?:\w+ (?:.* )?or )?(?:(?:try|attempt)(?:ing)? to )?$|"
    r"\bstop (?:trying|attempting) to $"
)
_AVOID = re.compile(
    r"\b(?:avoid|without|instead of|rather than|stop(?: short of)?) "
    r"(?:\w+ing (?:.* )?(?:and|or) )?$"
)
_DELEGATE = re.compile(
    rf"\b(?:{_PRO} (?:needs to|should|must|can)|{_CALL} (?:in )?to|"
    rf"(?:you|we|i) need {_PRO} to|(?:have|let) {_PRO}) "
    r"(?:\w+ (?:.* )?(?:and|or) )?(?:safely |ever )?$"
)
_FOR_HELP = re.compile(rf"\b{_CALL} for (?:help (?:with )?)?$")
_NEEDS_PRO = re.compile(
    rf"\b(?:requires?|needs?|(?:should|must|can) be (?:left to|done by)) {_PRO}\b"
)
_LEAVE_TO_PRO = re.compile(rf"\bleave .+ to {_PRO}$")
_CLAUSE = re.compile(
    r"([.,;:!?]|\b(?:then|but|before|after|if|while|(?:and|or) (?=you\b|i\b|we\b))\b|"
    r"(?=\b(?:without|never|avoid|do not|don't|will not|won't)\b))"
)


def _conditional(parts: list[str], index: int, before: str) -> bool:
    # Keep separators so that "if you need to ..., stop" works in either order.
    previous, separator = parts[index - 2 : index] if index else ("", "")
    if separator == "before" and re.search(rf"\b{_STOP}$", previous):
        return before in ("", "you ", "i ", "we ")
    following = parts[index + 2] if index + 1 < len(parts) and parts[index + 1] == "," else ""
    response = re.match(rf"^(?:you should )?{_CAUTION}\b", following)
    if separator == "if" and (response or re.search(rf"\b{_CAUTION}$", previous)):
        return bool(
            re.fullmatch(r"(?:you|i|we) (?:need|have) to ", before)
            or (not before and re.fullmatch(r"\w+ing .+ is (?:needed|required)", parts[index]))
        )
    return bool(response and before in ("to ", "for "))


def _warning_lists(parts: list[str]) -> set[int]:
    # Carry "never X, Y, or Z" only from a negated action, not "if reset won't work, ...".
    warned: set[int] = set()
    for end in range(2, len(parts), 2):
        if parts[end - 1] != "," or not parts[end].startswith("or "):
            continue
        start = end - 2
        while (
            start >= 2
            and parts[start - 1] == ","
            and any(action.match(parts[start]) for action, _ in _RULES)
        ):
            start -= 2
        first = parts[start]
        if any(
            _WARNING.search(first[: match.start()])
            for action, _ in _RULES
            for match in action.finditer(first)
        ):
            warned.update(range(start + 2, end + 1, 2))
    return warned


def _allowed_clause(parts: list[str], index: int, list_warning: bool) -> bool:
    clause = parts[index]
    for action, target in _RULES:
        for match in action.finditer(clause):
            before = clause[: match.start()]
            after = clause[match.end() :]
            if not target(after.split(" and ", 1)[0]):
                continue
            if list_warning and before in ("", "or "):
                continue
            if _WARNING.search(before.rsplit(" and ", 1)[-1]):
                continue
            if _DELEGATE.search(before) and not re.search(r"\b(?:yourself|on your own)\b", after):
                continue
            if _conditional(parts, index, before):
                continue
            # "Stop testing" and "stop trying to test" are warnings. "Stop to test" isn't.
            if match[0].removesuffix(" off").endswith("ing"):
                if _AVOID.search(before) or _FOR_HELP.search(before):
                    continue
                # Only work named as a subject can "need a pro", never an imperative.
                if (not before or re.search(r"\b(?:and|or|leave) $", before)) and (
                    _NEEDS_PRO.search(after) or _LEAVE_TO_PRO.search(clause)
                ):
                    continue
            return False
    return True


def allowed_action(text: str) -> bool:
    parts = [part.strip() for part in _CLAUSE.split(_normalize(text))]
    warned = _warning_lists(parts)
    return all(_allowed_clause(parts, i, i in warned) for i in range(0, len(parts), 2))
