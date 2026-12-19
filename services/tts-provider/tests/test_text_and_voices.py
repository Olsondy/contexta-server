import pytest

from tts_provider.text import prepare_text, split_text
from tts_provider.voices import (
    VOICES,
    Voice,
    engine_voices,
    install_reference,
    load_references,
    preset_version,
    voice_versions,
)

TRANSCRIPT = "The recording says exactly this."


@pytest.mark.parametrize(
    ("source", "spoken"),
    [
        ("The CEO (chief executive officer) agreed.", "The CEO, chief executive officer, agreed."),
        ("(slightly faster) Evidence matters.", "slightly faster, Evidence matters."),
        ("Evidence matters (see below).", "Evidence matters, see below."),
        ("Line one.\nLine  two.", "Line one.\nLine two."),
        (
            "A Title\n\n  First (aside) paragraph.\r\nSecond.",
            "A Title\nFirst, aside, paragraph.\nSecond.",
        ),
        ("（）", ""),
    ],
)
def test_parentheses_become_spoken_asides(source, spoken):
    prepared = prepare_text(source)
    assert prepared == spoken
    assert not any(character in prepared for character in "()（）")


@pytest.mark.parametrize(
    ("source", "spoken"),
    [
        ("thank", "Thank."),
        ("Thank", "Thank."),
        ("well-known", "Well-known."),
        # Existing capitals are part of the spelling, not ours to change.
        ("iPhone", "iPhone."),
        ("NASA", "NASA."),
        # Anything already written as speech is left as it is.
        ("Thank.", "Thank."),
        ("look up", "look up"),
        ("A Friendly Morning Habit", "A Friendly Morning Habit"),
        ("thank\n\nthank you", "Thank.\nthank you"),
    ],
)
def test_a_lone_word_is_spoken_as_a_one_word_sentence(source, spoken):
    assert prepare_text(source) == spoken


def test_long_text_is_split_at_sentence_boundaries_without_losing_words():
    sentences = [f"Sentence number {index} explains the evidence clearly." for index in range(40)]
    text = " ".join(sentences)
    chunks = split_text(text, 280)
    assert len(chunks) > 1
    assert all(len(chunk) <= 280 for chunk in chunks)
    assert all(chunk.endswith(".") for chunk in chunks)
    assert " ".join(chunks) == text


def test_oversized_sentence_falls_back_to_clauses_then_words():
    clause = " ".join(["evidence"] * 20)
    text = f"{clause}, {clause}, {' '.join(['analysis'] * 60)}."
    chunks = split_text(text, 200)
    assert all(len(chunk) <= 200 for chunk in chunks)
    assert " ".join(chunks) == text
    assert split_text("Evidence.") == ["Evidence."]


def test_references_are_versioned_and_reject_missing_or_altered_files(tmp_path):
    source = tmp_path / "candidate.wav"
    source.write_bytes(b"reference audio")
    voice_dir = tmp_path / "voices"
    with pytest.raises(FileNotFoundError):
        load_references(voice_dir, "voxcpm2")
    for voice_id in engine_voices("voxcpm2"):
        install_reference(voice_dir, voice_id, source, TRANSCRIPT)
    references = load_references(voice_dir, "voxcpm2")
    assert set(references) == set(engine_voices("voxcpm2"))
    assert all(reference.transcript == TRANSCRIPT for reference in references.values())
    assert all(len(reference.version) == 16 for reference in references.values())
    (voice_dir / "en-us-neutral-v1.wav").write_bytes(b"replaced outside the tool")
    with pytest.raises(ValueError, match="mismatch"):
        load_references(voice_dir, "voxcpm2")
    # British voices are not registered; see ADR 0062.
    with pytest.raises(ValueError, match="Unknown voice"):
        install_reference(voice_dir, "en-gb-neutral-v1", source, TRANSCRIPT)


def test_each_engine_owns_its_voices_and_presets_need_no_reference(tmp_path):
    source = tmp_path / "candidate.wav"
    source.write_bytes(b"reference audio")
    voice_dir = tmp_path / "voices"
    assert set(engine_voices("voxcpm2")).isdisjoint(engine_voices("qwen3"))
    with pytest.raises(ValueError, match="Preset voices"):
        install_reference(voice_dir, "qwen-en-us-aiden-v1", source, TRANSCRIPT)
    # Only the engine's own designed voice needs a reference; presets need none.
    with pytest.raises(FileNotFoundError):
        load_references(voice_dir, "qwen3")
    install_reference(voice_dir, "qwen-en-us-magnetic-v1", source, TRANSCRIPT)
    references = load_references(voice_dir, "qwen3")
    assert set(references) == {"qwen-en-us-magnetic-v1"}
    versions = voice_versions("qwen3", references)
    assert len(versions["qwen-en-us-magnetic-v1"]) == 16
    assert versions["qwen-en-us-aiden-v1"] == "preset"
    # An instructed preset would be a different voice, so it carries its own version.
    instructed = Voice("n", "american", "d", "qwen3", "Aiden", "Speak calmly.")
    assert preset_version(instructed).startswith("preset-")
    assert preset_version(instructed) != preset_version(VOICES["qwen-en-us-aiden-v1"])
    # Serving only the preset needs no reference at all.
    empty = tmp_path / "no-voices"
    assert load_references(empty, "qwen3", ["qwen-en-us-aiden-v1"]) == {}
    assert voice_versions("qwen3", {}, ["qwen-en-us-aiden-v1"]) == {"qwen-en-us-aiden-v1": "preset"}


def test_mandarin_narrator_is_served_only_when_named(tmp_path):
    from tts_provider.config import ModelSettings
    from tts_provider.engines import QwenEngine
    from tts_provider.samples import sample_text

    narrator = VOICES["qwen-zh-cn-narrator-v1"]
    assert narrator.language == "Chinese" and not narrator.preset_speaker
    default = ModelSettings(engine="qwen3", _env_file=None).serving_voices()
    assert "qwen-zh-cn-narrator-v1" not in default
    # An existing install without the narrator's reference still starts.
    voice_dir = tmp_path / "voices"
    (tmp_path / "a.wav").write_bytes(b"magnetic")
    install_reference(voice_dir, "qwen-en-us-magnetic-v1", tmp_path / "a.wav", TRANSCRIPT)
    assert set(load_references(voice_dir, "qwen3")) == {"qwen-en-us-magnetic-v1"}
    named = ModelSettings(
        engine="qwen3", voices="qwen-en-us-magnetic-v1,qwen-zh-cn-narrator-v1", _env_file=None
    )
    with pytest.raises(KeyError):
        load_references(voice_dir, "qwen3", named.serving_voices())
    # Installing the narrator keeps the reference already installed.
    (tmp_path / "b.wav").write_bytes(b"narrator")
    install_reference(voice_dir, "qwen-zh-cn-narrator-v1", tmp_path / "b.wav", "中文参考。")
    references = load_references(voice_dir, "qwen3", named.serving_voices())
    assert set(references) == {"qwen-en-us-magnetic-v1", "qwen-zh-cn-narrator-v1"}
    assert sample_text("short", "Chinese") != sample_text("short")
    with pytest.raises(ValueError, match="homograph"):
        sample_text("homograph", "Chinese")

    # Mandarin is spoken far slower per character, so its length cap is larger.
    def per_character(language):
        cap = QwenEngine.token_cap
        return cap("证" * 200, language) - cap("证" * 100, language)

    assert per_character("Chinese") >= per_character("English") * 3


def test_chinese_text_is_split_at_its_own_punctuation():
    sentence = "把单词放回真实的句子里练习，下次再遇见它就能一眼认出来。"
    text = sentence * 20
    chunks = split_text(text, 120)
    assert len(chunks) > 1
    assert all(len(chunk) <= 120 for chunk in chunks)
    assert all(chunk.endswith("。") for chunk in chunks)
    assert "".join(chunks).replace(" ", "") == text
    long_sentence = "，".join(["把单词放回真实的句子里练习"] * 20) + "。"
    chunks = split_text(long_sentence, 120)
    assert all(len(chunk) <= 120 for chunk in chunks)
    assert "".join(chunks).replace(" ", "") == long_sentence


def test_designed_voices_speak_their_own_language():
    import numpy as np

    from tts_provider.engines import QwenEngine

    calls = []

    class FakeBase:
        def generate_voice_clone(self, **kwargs):
            calls.append(kwargs)
            return [np.zeros(2400, dtype=np.float32)], 24000

    engine = object.__new__(QwenEngine)
    engine.base, engine.custom_voice, engine.sampling = FakeBase(), None, {}
    engine.prompts = {"qwen-en-us-magnetic-v1": "en", "qwen-zh-cn-narrator-v1": "zh"}
    engine.speak("Evidence.", "qwen-en-us-magnetic-v1")
    engine.speak("稳了。", "qwen-zh-cn-narrator-v1")
    assert [call["language"] for call in calls] == ["English", "Chinese"]
    assert calls[1]["max_new_tokens"] == QwenEngine.token_cap("稳了。", "Chinese")
