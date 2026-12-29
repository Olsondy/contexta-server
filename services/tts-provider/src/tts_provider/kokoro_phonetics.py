"""Convert and compare word-card IPA using Kokoro's English phoneme conventions."""

import re

VOWELS = "AIOQWYaeiouæɑɒɔəɛɜɪʊʌᵊᵻ"
DIPHTHONGS = (
    ("dʒ", "ʤ"),
    ("tʃ", "ʧ"),
    ("eɪ", "A"),
    ("aɪ", "I"),
    ("aʊ", "W"),
    ("ɔɪ", "Y"),
    ("əʊ", "Q"),
)
AMERICAN = (
    ("ː", ""),
    ("ɝ", "ɜɹ"),
    ("ɚ", "əɹ"),
    ("r", "ɹ"),
    ("ɜɹɹ", "ɜɹ"),
    ("əɹɹ", "əɹ"),
    ("ɒ", "ɑ"),
)
BRITISH = (("r", "ɹ"), ("æ", "a"), ("eə", "ɛː"), ("ɛə", "ɛː"))
EQUIVALENT_SOUNDS = (
    ("T", "t"),
    ("nʧ", "nʃ"),
    ("əw", "ʊ"),
    ("ju", "jʊ"),
    ("ɔ", "ɑ"),
    ("ɒ", "ɑ"),
    ("ɜ", "ə"),
    ("u", "ʊ"),
    ("ɛɹ", "æɹ"),
)


class InvalidPhoneticError(ValueError):
    """The supplied word-card phonetic cannot be synthesized."""


def from_ipa(ipa: str, *, american: bool, vocabulary: dict[str, int]) -> str:
    phonemes = re.sub(r"\([^)]*\)", "", ipa)
    phonemes = re.sub(r"[/.\s‿]", "", phonemes)
    phonemes = phonemes.replace("g", "ɡ").replace("ɐ", "ə").replace("ɫ", "l")
    flap = "T" if american else "t"
    phonemes = phonemes.replace("t̬", flap).replace("ɾ", flap)
    for source, target in DIPHTHONGS:
        phonemes = phonemes.replace(source, target)
    phonemes = phonemes.replace("oʊ", "O" if american else "Q")
    for source, target in AMERICAN if american else BRITISH:
        phonemes = phonemes.replace(source, target)
    phonemes = phonemes.replace("e", "ɛ")
    if american:
        phonemes = phonemes.replace("a", "æ")

    # Kokoro places stress just before the vowel instead of before the syllable.
    phonemes = re.sub(f"([ˈˌ])([^{VOWELS}ˈˌ]+)", r"\2\1", phonemes)
    vowel = re.search(f"[{VOWELS}]", phonemes)
    if not vowel or any(phone not in vocabulary or phone in ' ;:,.!?—…"()“”' for phone in phonemes):
        raise InvalidPhoneticError
    if "ˈ" not in phonemes:
        index = vowel.start()
        phonemes = phonemes[:index] + "ˈ" + phonemes[index:]
    return phonemes


def pronunciation_key(phonemes: str) -> tuple[int, str]:
    primary = phonemes.find("ˈ")
    before_stress = re.sub("əw|ᵊw", "ʊ", phonemes[:primary]) if primary > 0 else ""
    stressed_syllable = len(re.findall(f"[{VOWELS}]+", before_stress))
    simplified = re.sub("[ˈˌː]", "", phonemes)
    for source, target in EQUIVALENT_SOUNDS:
        simplified = simplified.replace(source, target)
    simplified = re.sub("[əᵊᵻɪi]+", "ə", simplified)
    return stressed_syllable, re.sub("ə(?=[lnm])", "", simplified)
