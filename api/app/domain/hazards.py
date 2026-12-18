# These deterministic warning signs cover English only.
import re
from collections.abc import Callable
from enum import StrEnum

from app.domain.structure import structural_report


class Hazard(StrEnum):
    GAS = "gas"
    CARBON_MONOXIDE = "carbon_monoxide"
    FIRE = "fire"
    ELECTRICITY = "electricity"
    STRUCTURE = "structure"


# Correct common misspellings of warning signs without fuzzy matching unrelated words.
_SPELLINGS = {
    "gass": "gas",
    "smel": "smell",
    "smels": "smells",
    "smeel": "smell",
    "leek": "leak",
    "leeking": "leaking",
    "hising": "hissing",
    "roten": "rotten",
    "rotton": "rotten",
    "sparkin": "sparking",
    "spaks": "sparks",
    "spraks": "sparks",
    "smke": "smoke",
    "burnig": "burning",
    "buring": "burning",
    "outlett": "outlet",
    "braker": "breaker",
    "pannel": "panel",
    "exposd": "exposed",
    "expsoed": "exposed",
    "eletric": "electric",
    "bareing": "bearing",
    "baring": "bearing",
    "barring": "bearing",
    "cieling": "ceiling",
    "saging": "sagging",
    "foundaton": "foundation",
}


def _normalize(value: str | None) -> str:
    words = re.findall(r"[a-z0-9]+", (value or "").casefold())
    return " ".join(_SPELLINGS.get(word, word) for word in words)


type _Match = Callable[[str], bool]
_FUEL = r"gas|natural gas|propane|butane|methane|gasline|lpg|liquefied petroleum"
_CO = r"co|carbon monoxide"
_LEAK = r"leak(?:s|ed|ing|age|y)?"
_PANEL_NAME = (
    r"(?:breaker|electric(?:al)?|service|fuse|distribution|circuit|main) (?:panels?|box(?:es)?)"
    r"|sub ?panels?|fusebox(?:es)?|switchboard|consumer unit"
    r"|(?:electric(?:al|ity)?|power|kwh) meters?|meter (?:box(?:es)?|bases?)"
)
_CONDUCTOR = (
    r"wir(?:es?|ing)|cables?|conductors?|leads?|copper(?! (?:pipes?|tub(?:es?|ing)|lines?)\b)"
)
_EQUIPMENT = (
    rf"{_PANEL_NAME}|breakers?|power strips?|ceiling lights?(?: fixtures?)?|"
    r"light(?:ing)? fixtures?|junction box(?:es)?|electrical equipment|wiring|"
    r"(?:(?:electrical|wall|power|light|gfci) )?"
    r"(?:outlets?|receptacles?|sockets?|switch(?:es)?)"
    r"|plugs?|(?:extension |power )?cords?"
)


def _matcher(report: str) -> _Match:
    # Join positive clues, but also check each field on its own. A choice
    # like "plug" must not suppress a reported "spark".
    fields = report.splitlines()
    joined = " ".join(fields)

    def has(pattern: str) -> bool:
        rule = re.compile(rf"\b(?:{pattern})\b")
        return bool(rule.search(joined)) or (
            len(fields) > 1 and any(rule.search(field) for field in fields)
        )

    return has


def detect_hazard(text: str | None, cause: str | None = None) -> Hazard | None:
    description = (_normalize(text) + "\n" + _normalize(cause)).strip()
    has = _matcher(description)
    smell = has(r"smell(?:s|ed|ing|y)?|smelt|odou?rs?|stench|stink(?:s|ing)?|reeks?|whiff|scent")
    gas = has(_FUEL)
    if _gas_release(has, gas, smell):
        return Hazard.GAS

    # A gas appliance can leak carbon monoxide without a fuel leak.
    co_leak = has(
        rf"(?:{_CO}) (?:is )?{_LEAK}|{_LEAK} (?:of )?(?:{_CO})"
        rf"|(?:{_CO}) (?:is )?(?:escaping|building up|in the air)|releasing (?:{_CO})"
    )
    if (
        gas
        and has(_LEAK)
        and (not co_leak or has(rf"(?:{_FUEL}) (?:is )?{_LEAK}|{_LEAK} (?:of )?(?:{_FUEL})"))
    ):
        return Hazard.GAS

    if co_leak:
        return Hazard.CARBON_MONOXIDE
    electrical = _electrical(has)
    # Never give switching instructions in the presence of gas.
    if gas and (electrical or has(rf"{_EQUIPMENT}|electric(?:al|ity)?|{_CONDUCTOR}")):
        return Hazard.GAS
    if _co_alarm(has):
        return Hazard.CARBON_MONOXIDE
    if _fire(has, smell, description):
        return Hazard.FIRE
    if electrical:
        return Hazard.ELECTRICITY
    if _structural(structural_report(description).replace("\n", " ")):
        return Hazard.STRUCTURE
    return None


def _active_alarm(has: _Match, source: str) -> bool:
    return has(rf"(?:{source}) (?:alarms?|detectors?)") and has(
        r"going off|goes off|went off|gone off|set off|sound(?:s|ed|ing)|beep(?:s|ed|ing)?"
        r"|blaring|ringing|alarming|triggered|activated|active"
    )


def _gas_release(has: _Match, gas: bool, smell: bool) -> bool:
    pilot_out = has(r"pilot(?: light)? (?:is |has )?(?:went |gone |blown )?out")
    unlit = has(
        r"(?:not|isn t|wasn t) (?:lit|burning|igniting)|unlit|no flames?|without (?:a )?flame"
        r"|won t (?:light|ignite)|flame (?:is |went |has gone )?out"
    )
    return (
        has(r"gasleak|rotten ?eggs?|sul(?:ph|f)ur(?:ous)? (?:smell|odou?r)")
        or _active_alarm(has, _FUEL)
        or (
            has(rf"(?:{_FUEL}) (?:supply|lines?|pipes?|meters?|tanks?|hoses?)|gaslines?")
            and has(
                r"cut|broken|broke|hit|damaged|severed|drill(?:s|ed|ing)?"
                r"|(?:punctur|ruptur)(?:e[sd]?|ing)"
            )
        )
        or (smell and (gas or pilot_out))
        or (has(r"burners?|gas|stove|hob") and has(r"on|running|flowing") and unlit)
        or has(
            rf"releas(?:e[sd]?|ing) (?:of |some |the |a lot of )?(?:{_FUEL})"
            rf"|(?:{_FUEL}) (?:(?:is|was|has been|started|keeps|being|still) )*"
            r"(?:releas(?:e[sd]?|ing)|coming out|gushing|spewing)"
        )
        or (
            gas
            and has(
                r"hiss(?:es|ed|ing)?|escaping|fumes|accumulat(?:e[sd]?|ing|ion)"
                r"|bu(?:ild(?:ing)?|ilt) up|buildup|collecting"
                rf"|(?:full of|fill(?:ed|ing)? (?:up )?with) (?:natural )?(?:{_FUEL})"
                rf"|(?:{_FUEL}) (?:is )?"
                r"(?:in the (?:air|room|house)|filling|pouring|flowing freely)"
            )
        )
    )


def _co_alarm(has: _Match) -> bool:
    if has(r"[1-9][0-9]* ?ppm"):
        return True
    return has(_CO) and (
        _active_alarm(has, _CO)
        or has(
            r"going off|goes off|went off|gone off|sounding|alarming|blaring|triggered|ringing"
            r"|detected|detecting|(?:high|elevated|dangerous|unsafe) (?:co|carbon|levels?)"
            r"|(?:levels?|reading) (?:is |are )?(?:high|elevated|dangerous|unsafe)"
            r"|(?:reads?|reading|shows?|showing) [1-9][0-9]*"
        )
        or (has(r"beeping") and not has(r"batter(?:y|ies)"))
    )


def _visible_flame(description: str) -> bool:
    # Remove only the negated observation. Other flames can still indicate fire.
    observations = re.sub(
        r"\b(?:(?:without|no|not|(?:can t|cannot|don t)\s+(?:see|get)|won t\s+light)"
        r"\s+(?:(?:a|any|visible|open|blue|pilot)\s+)*flames?"
        r"|flames?\s+(?:won t|will not)\s+(?:light|ignite))\b",
        "",
        description,
    )
    return _matcher(observations)(
        r"flames|(?:see|visible|a) (?:\w+ )?flame(?! sensor\b)"
        r"|flame (?:is )?(?:coming|shooting|from|inside|in|out of)"
    )


def _fire(has: _Match, smell: bool, description: str) -> bool:
    smoke_device = r"(?:(?:and )?(?:co|carbon monoxide) )?(?:alarms?|detectors?)"
    return (
        _active_alarm(has, "smoke")
        or has(rf"smoke(?! (?:{smoke_device}|colou?r(?:ed)?|grey|gray)\b)|smokes|smoking|smoky")
        or _visible_flame(description)
        or has(
            r"on fire|smouldering|smoldering|caught fire|catching fire"
            r"|fire (?:has )?(?:started|broke out|(?:is )?coming|in|inside|from|under|behind)"
        )
        or (smell and has(r"burn(?:s|t|ed|ing)?|scorched|singed|melting"))
        or (
            has(r"melt(?:s|ed|ing)?|scorch(?:es|ed|ing)?|charred|blackened|burn(?:t|ed|ing)")
            and has(r"outlets?|receptacles?|sockets?|plugs?|wir(?:es?|ing)|cords?|cables?")
        )
    )


def _electrical(has: _Match) -> bool:
    panel = has(_PANEL_NAME) or (has(r"panels?") and has(r"breakers?|fuses?|circuits?|neutral"))
    breaker_action = (
        r"add(?:ing)?|put(?:ting)?|fit(?:ting)?|wir(?:e|ing)|hook(?:ing)?|connect(?:ing)?"
        r"|swap(?:ping)?|replac(?:e|ing)|remov(?:e|ing)|install(?:ing)?|chang(?:e|ing)"
    )
    # Allow qualifiers of the object, without skipping over unrelated work like a bulb change.
    action = (
        rf"(?:{breaker_action}) "
        r"(?:(?:in|up|out) )?(?:(?:a|an|the|my|this|that|our|another) )?"
        r"(?:(?:bad|old|new|faulty|broken|damaged|tripped|main|second|extra|double|single|pole|"
        r"kitchen|bathroom|garage|bedroom|gfci|afci|[0-9]+a?|amp|circuit) ){0,6}"
    )
    panel_work = has(
        rf"{action}(?:{_PANEL_NAME}|panels?|circuits?|fuses?|wires?)"
        r"|inside|within|behind|into|cover|access|work(?:ing)?|repair(?:ing)?"
        # Opening the door for a reset is routine. Other signs of panel work still count.
        r"|open(?:ing|ed)?(?! (?:\w+ ){0,3}panel door to (?:reset|flip)\b)"
        r"|fix(?:ing)?|disconnect(?:ing)?|rewir(?:e|ing)|wires|touch(?:ing)?"
        r"|tighten(?:ing)?|loosen(?:ing)?|clean(?:ing)?|terminals?|neutral|upgrad(?:e|ing)"
    )
    danger = r"live|exposed|bare|energized|energised|uninsulated|hot"
    wet = has(
        rf"(?:wet|flooded|submerged|soaked) (?:{_EQUIPMENT})"
        rf"|(?:{_EQUIPMENT}) (?:is |are |got |has been )?(?:wet|flooded|submerged|soaked|"
        r"full of water|under ?water|has water|covered in water)"
        r"|water (?:\w+ ){0,4}(?:in|into|inside|on|onto|through|from|out of) "
        rf"(?:(?:the|my|a|an) )?(?:{_EQUIPMENT})"
    )
    return (
        has(r"spark(?! ?plugs?\b)|sparks|sparked|sparking|arcing")
        or wet
        or (panel and panel_work)
        or has(r"bus ?bars?|(?:neutral|ground|grounding|main) (?:bars?|lugs?|terminals?)")
        or has(rf"{action}breakers?")
        or has(
            rf"(?:{danger})\s+(?:(?:[0-9]+ ?v(?:olts?)?|live|electrical|power|"
            r"copper|red|black|white|green|metal) ){0,5}"
            rf"(?:{_CONDUCTOR})"
            rf"|(?:{_CONDUCTOR})\s+(?:(?:under|behind|in|from) (?:the |my )?\w+ )?"
            r"(?:(?:might|may|could|still|is|are|be|looks?|feels?|very) ){0,4}"
            rf"(?:{danger})"
        )
        or has(r"shock(?:s|ed|ing)?|electrocut(?:e|ed|ion)|tingl(?:e|es|ing|y)|zapped")
    )


def _structural(description: str) -> bool:
    def has(pattern: str) -> bool:
        return re.search(rf"\b(?:{pattern})\b", description) is not None

    support = has(
        r"load ?bearing|bearing walls?|structural walls?|support(?:ing)? walls?"
        r"|beams?|joists?|studs?|truss(?:es)?|columns?|girders?|support posts?"
    )
    alteration = has(
        r"remov(?:e|al|ing|ed)|cut(?:s|ting)?|drill(?:s|ed|ing)?|demolish|demolition"
        r"|(?:knock(?:ing)?|tak(?:e|ing)|tear(?:ing)?) (?:\w+ ){0,6}(?:down|out|through)"
        r"|notch(?:ing)?|bor(?:e|ing)|holes?|openings?|saw(?:ing)?"
    )
    return (
        (support and alteration)
        or (has(r"ceilings?") and has(r"sag(?:s|ging|ged)?|droop(?:s|ing)?|bow(?:s|ed|ing)?"))
        or (has(r"foundations?") and has(r"crack(?:s|ed|ing)?|fissures?|split(?:ting)?"))
    )
