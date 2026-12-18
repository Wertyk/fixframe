import re

# The verb precedes this target in both the request detector and the
# instruction filter. A hole *through* a support never gets this exception.
_HOLE = r"(?:(?:a|the|small) )*(?:pilot|screw) holes?"
_TARGET = (
    rf" (?:{_HOLE} (?:in|into)|into) (?:a |the )?"
    r"(?:(?:wall|ceiling|wood|wooden|floor|roof) )*(?:studs?|joists?|beams?)\b"
)


def mounting(text: str) -> bool:
    return bool(re.match(_TARGET, text) and not re.search(r"\bthrough\b", text))


def structural_report(text: str) -> str:
    text = re.sub(r"\bstud finders?\b", "finder", text)
    if re.search(r"\bthrough\b", text):
        return text
    # Keep the support in scope for other actions, e.g. "cut the joist".
    return re.sub(rf"\bdrill(?:s|ed|ing)?(?={_TARGET})(?: {_HOLE})?", "mount", text)
