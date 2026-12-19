from importlib.resources import files

# short: quick listening checks. long: listening checks and voice reference design.
# homograph: record, present, read and wind each appear twice with different
# readings, to hear whether a voice tells them apart in context. Chinese has no
# homograph sample.
SAMPLES = ("short", "long", "homograph")
LANGUAGE_SUFFIXES = {"English": "en", "Chinese": "zh"}


def sample_text(sample: str, language: str = "English") -> str:
    if sample not in SAMPLES:
        raise ValueError("Unknown sample")
    path = files("tts_provider").joinpath(f"samples/{sample}_{LANGUAGE_SUFFIXES[language]}.txt")
    if not path.is_file():
        raise ValueError(f"No {sample} sample in {language}")
    return path.read_text(encoding="utf-8").strip()
