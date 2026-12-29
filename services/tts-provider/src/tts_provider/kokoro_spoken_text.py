"""Spoken forms for Kokoro readings before grapheme-to-phoneme conversion."""

import re

WHOLE_HOUR = re.compile(
    r"(?<![\w:])(?P<hour>0?[1-9]|1[0-2]):00"
    r"(?:\s*(?P<meridiem>[ap])\.?\s*m(?!\w)\.?)?"
    r"(?![\w:]|\.\d)",
    re.IGNORECASE,
)
NUMBER_RANGE = re.compile(r"(?<=[0-9])–(?=[0-9])")
WORD_APOSTROPHE = re.compile(r"(?<=[^\W\d_])’(?=[^\W\d_])")
SPELLED_INITIALISMS = ("LED",)
INITIALISM = re.compile(rf"\b({'|'.join(map(re.escape, SPELLED_INITIALISMS))})(s?)\b")


def _speak_hour(match: re.Match[str]) -> str:
    hour = int(match["hour"])
    if meridiem := match["meridiem"]:
        return f"{hour} {meridiem.lower()}.m."
    return f"{hour} o'clock"


def _spell_initialism(match: re.Match[str]) -> str:
    letters = " ".join(match[1])
    return letters + ("'s" if match[2] else "")


def normalize_reading(text: str) -> str:
    text = WHOLE_HOUR.sub(_speak_hour, text)
    text = NUMBER_RANGE.sub(" to ", text)
    text = INITIALISM.sub(_spell_initialism, text)
    return WORD_APOSTROPHE.sub("'", text)
