"""Output safety rules mirrored by web/src/domain/electrical.ts and safety.ts."""

import re
from collections.abc import Callable

from app.domain.structure import mounting

_ENCLOSURE = re.compile(
    r"\b(?:(?:cover|face|wall) ?plates?|dead ?fronts?|junction box(?:es)?|"
    r"panels?(?:'s)? (?:front |inner )?(?:covers?|interiors?|insides?)|"
    r"(?:inside|inner|interior) panels?)\b"
)
_COVER = re.compile(
    r"\b(?:covers?|inside|interior) (?:from|off|of|on) (?:\w+ )*"
    r"(?:panels?|outlets?|receptacles?|switch(?:es)?|fixtures?)\b"
)
_CONDUCTOR = re.compile(
    r"\b(?:wires?|wiring|cables?|terminals?|neutrals?|bus ?bars?|conductors?)\b"
)
_LOCATION = re.compile(r"\b(?:from|out of|(?<!plug )in|into|on|at|near|by|with|to|for)\b")
_DEVICE = re.compile(
    r"\b(?:outlets?|receptacles?|sockets?|switch(?:es)?|fixtures?)\b"
    r"(?!(?:'s)? (?:testers?|(?:light ?)?bulbs?)\b)"
)
_PROTECTION = re.compile(r"\b(?:breakers?|fuses?)\b(?! (?:panels?|box(?:es)?)\b)")


def _normalize(text: str) -> str:
    normalized = re.sub(r"[\s\u2010-\u2014-]+", " ", text.lower().replace("\u2019", "'"))
    # A shared noun may follow the safe utility, as in "gas and water lines".
    return re.sub(
        r"\b(gas|propane|butane|methane|lpg) (and|or) ((?:the )?water ((?:supply )?\w+))\b",
        r"\1 \4 \2 \3",
        normalized,
    )


def allowed_part(query: str) -> bool:
    # Remove only the accessory phrase so "GFCI tester and GFI" still fails.
    accessory = r"(?:(?:light ?)?bulbs?|testers?|night ?lights?)"
    fixed = r"(?:gfcis?|gfis?|afcis?|dimmers?|breakers?)"
    device = r"(?:fixtures?|outlets?|receptacles?|sockets?)"
    part = re.sub(r"\bfaucet cartridge switch(?:es)?\b", "faucet cartridge", _normalize(query))
    part = re.sub(
        rf"\b({accessory}) (?:for|in) (?:the |a |an )?"
        rf"(?:(?:light |ceiling |wall |gfci |gfi |afci )?{device}|{fixed})\b",
        r"\1",
        part,
    )
    part = re.sub(
        rf"\b(?:gfci |gfi |afci )?(?:plug in )?(?:{device} )?(?:testers?|night ?lights?)\b",
        "",
        part,
    )
    return not (
        re.search(rf"\b{fixed}\b", part)
        or _DEVICE.search(part)
        or _PROTECTION.search(part)
        or _CONDUCTOR.search(part)
    )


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
    if re.match(r" (?:the )?circuits?(?:$| (?:for|which|that|with|or)\b)", text):
        return True
    return bool(
        _CONDUCTOR.search(text)
        and (not text.startswith(" for ") or re.search(r"\b(?:voltage|current|continuity)\b", text))
    )


_GAS_SUPPLY = re.compile(
    r"\b(?:gaslines?|(?:gas|propane|butane|methane|lpg|"
    r"liquefied petroleum) (?:(?:supply|shut ?off|main|valve|pipe|"
    r"line) ){0,3}(?:lines?|pipes?|piping|valves?|fittings?|meters?|tanks?|hoses?|"
    r"connections?))\b"
)
_SUPPORT = re.compile(
    r"\b(?:(?:load ?bearing|bearing|structural|support(?:ing)?) "
    r"(?:(?:brick|concrete|masonry|interior|exterior) )?walls?|joists?|"
    r"beams?|studs?(?! finders?\b)|truss(?:es)?|girders?|columns?|support posts?)\b"
)
_PANEL = re.compile(
    r"\b(?:(?:breaker|electric(?:al)?|service|fuse|main) (?:panels?|box(?:es)?)|"
    r"sub ?panels?|fusebox(?:es)?)\b"
)


def _electrical_work(text: str) -> bool:
    return bool(_CONDUCTOR.search(text) or _PANEL.search(text) or _fixed_equipment(text))


_CUT = r"cut(?:s|ting)?|snip(?:s|ped|ping)?|saw(?:s|ed|ing)?"
_WORK = (
    rf"{_CUT}|(?:disconnect|reconnect|connect|repair|fix|tighten|loosen|detach|install|pull|"
    r"unscrew)(?:s|ed|ing)?|(?:remov|mov|replac|chang|relocat)(?:e[sd]?|ing)"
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
        re.compile(r"\b(?:prob(?:e[sd]?|ing)|measur(?:e[sd]?|ing)|meter(?:s|ed|ing)?)\b"),
        lambda text: bool(_CONDUCTOR.search(text) or re.search(r"\bvolt(?:age)?s?\b", text)),
    ),
    (
        re.compile(r"(?<!the )\bwir(?:e|ing)(?: in)?\b"),
        lambda text: (
            _fixed_equipment(text) or bool(re.search(r"\b(?:gfcis?|gfis?|afcis?|dimmers?)\b", text))
        ),
    ),
    (
        re.compile(
            r"\b(?:(?:install|add|bypass)(?:s|ed|ing)?|replac(?:e[sd]?|ing)|"
            r"swap(?:s|ped|ping)?|refit(?:s|ted|ting)?)\b"
        ),
        _fixed_equipment,
    ),
    (
        re.compile(rf"\b(?:{_WORK}|(?:bypass|adjust)(?:s|ed|ing)?)\b"),
        lambda text: bool(_GAS_SUPPLY.search(text)),
    ),
    (
        re.compile(
            rf"\b(?:{_CUT}|remov(?:e[sd]?|ing)|(?:notch|knock|demolish)(?:es|s|ed|ing)?|"
            r"tak(?:e[sn]?|ing) (?:down|out)|(?:tear(?:s|ing)?|tore)(?=.*\bdown\b))\b"
        ),
        lambda text: bool(_SUPPORT.search(text)),
    ),
    (
        re.compile(r"\bdrill(?:s|ed|ing)?\b"),
        lambda text: bool(_SUPPORT.search(text)) and not mounting(text),
    ),
    (re.compile(rf"\b(?:{_WORK}|rewir(?:e[sd]?|ing))\b"), _electrical_work),
    (
        re.compile(
            r"\b(?:handl(?:e[sd]?|ing)|grip(?:s|ped|ping)?|(?:join|sever)(?:s|ed|ing)?|"
            r"bend(?:s|ing)?)\b"
        ),
        lambda text: bool(_CONDUCTOR.search(text)),
    ),
)


_PRO = (
    r"(?:(?:an?|the|your) )?(?:licensed )?(?:electrician|pro|professional|plumber|"
    r"gas fitter|gas technician|contractor|structural engineer)"
)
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
_REFERRAL = re.compile(rf"\b(?:which|that) (?:needs?|requires?) {_PRO}\b")
_REFERRAL_SUBJECT = re.compile(r"(?:^|\b(?:means|involves) )(?:\w+ing .+ (?:and|or) )?$")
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


_VERB = re.compile("|".join(action.pattern for action, _ in _RULES))
_NEXT_ACTION = re.compile(
    r"^(?:reset|press|push|turn|flip|dry|inspect|look|try|use|call|ask|stop|leave|"
    r"switch (?:on|off)|plug (?:in|the|a)|check|verify|confirm|make sure|drive)\b"
)


def _has_target(parts: list[str], index: int, after: str, target: Callable[[str], bool]) -> bool:
    # Each object has its own qualifiers and location. A new action is checked
    # by its own rule, without inheriting the verb of the previous action.
    # "Check for pipes or wires" shares "for" across the objects. A new
    # verb still ends the list, and electrical measurements stay prohibited.
    presence = (
        target is _checking
        and after.startswith(" for ")
        and not re.search(r"\b(?:voltage|current|continuity)\b", after)
    )
    first = True
    while True:
        for item in re.split(r" (?:and|or) ", after):
            if not first:
                verb = _VERB.match(item)
                if _NEXT_ACTION.match(item) or (
                    verb and verb[0] not in ("wire", "wiring", "meter")
                ):
                    return False
                item = (" for " if presence else " ") + item
            first = False
            if target(item):
                return True
        if index + 2 >= len(parts) or parts[index + 1] != ",":
            return False
        index += 2
        after = re.sub(r"^(?:and|or) ", "", parts[index])


_LIST_WARNING_START = re.compile(
    r"(?:^not|\b(?:never|don't|(?:do|should|must) not|(?:you|i|we) (?:will not|won't))) (.+)$"
)


def _negated_verb_list(parts: list[str], index: int, before: str) -> bool:
    # In "never cut, splice or strip the wires" only bare verbs share the object.
    if not index or parts[index - 1] != ",":
        return False
    prefix = before.split(" or ")
    if prefix.pop() or not all(_VERB.fullmatch(word) for word in prefix):
        return False
    start = index - 2
    while start >= 2 and parts[start - 1] == "," and _VERB.fullmatch(parts[start]):
        start -= 2
    # The split before "won't" separates the subject. Keep "I won't open"
    # distinct from "the window won't open" and "if you won't open".
    first = parts[start]
    if start and parts[start - 1] == "":
        start -= 2
        first = f"{parts[start]} {first}".lstrip()
    if start and parts[start - 1] == "if":
        return False
    action = _LIST_WARNING_START.search(first)
    return bool(action and _VERB.fullmatch(action[1]))


def _list_needs_pro(parts: list[str], index: int, before: str, after: str) -> bool:
    # Look across commas only for a gerund subject and a coordinated list.
    if not re.fullmatch(r"(?:\w+ing (?:and|or) )?", before):
        return False
    subject = after
    while index + 2 < len(parts) and parts[index + 1] == ",":
        index += 2
        tail = parts[index]
        predicate = _NEEDS_PRO.search(tail)
        if predicate:
            last = tail[: predicate.start()]
            return bool(re.search(r"\b(?:and|or) ", last)) and not re.search(
                r"\b(?:which|that|yourself|on your own|you)\b", subject + " " + last
            )
        subject += " " + tail
    return False


def _allowed_clause(parts: list[str], index: int, list_warning: bool) -> bool:
    clause = parts[index]
    for action, target in _RULES:
        for match in action.finditer(clause):
            before = clause[: match.start()]
            after = clause[match.end() :]
            if not _has_target(parts, index, after, target):
                continue
            if list_warning and before in ("", "or "):
                continue
            if _negated_verb_list(parts, index, before):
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
                if _REFERRAL.search(after) or (
                    index + 2 < len(parts)
                    and parts[index + 1] == ","
                    and _REFERRAL.match(parts[index + 2])
                ):
                    if not _REFERRAL_SUBJECT.search(before) or re.search(
                        r"\b(?:yourself|on your own)\b", after
                    ):
                        return False
                    continue
                # Only work named as a subject can "need a pro", never an imperative.
                if _list_needs_pro(parts, index, before, after):
                    continue
                if (not before or re.search(r"\b(?:and|or|leave) $", before)) and (
                    _NEEDS_PRO.search(after) or _LEAVE_TO_PRO.search(clause)
                ):
                    continue
            return False
    return True


def allowed_action(text: str) -> bool:
    # Preserve the subject of a self-contained referral at a caption boundary.
    # Otherwise adjacent rows form a single clause, even across a verb and object.
    lines = [_normalize(line).strip() for line in text.splitlines()]
    for i, line in enumerate(lines):
        if i and (
            (
                re.match(r"\w+ing ", line)
                and not re.search(r"\b(?:the|a|an|any|your|my)$", lines[i - 1])
                and (
                    any(action.match(line) for action, _ in _RULES)
                    or re.match(r"\w+ing (?:and|or) \w+ing ", line)
                )
                and _NEEDS_PRO.search(line)
            )
            or re.match(rf"(?:to|for) .+, (?:you should )?{_CAUTION}\b", line)
        ):
            lines[i] = ". " + line
    parts = [part.strip() for part in _CLAUSE.split(_normalize(" ".join(lines)))]
    warned = _warning_lists(parts)
    return all(_allowed_clause(parts, i, i in warned) for i in range(0, len(parts), 2))


def safe_caption_start(caption: str, following: str) -> bool:
    # There are no word timestamps inside a subtitle. Playback could start
    # at any verb in the overlapping row, after a warning or referral.
    row = _normalize(caption)
    return all(
        allowed_action(row[action.start() :] + "\n" + following) for action in _VERB.finditer(row)
    )
