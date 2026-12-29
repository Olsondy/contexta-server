import json
import re
import string
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

from tts_provider import kokoro, preview
from tts_provider.config import InferenceSettings
from tts_provider.download import write_manifest
from tts_provider.engines import GenerationLimitError, load_engine
from tts_provider.synthesis import AudioDurationError, synthesize

ADAM = "kokoro-en-us-adam-v1"
EMMA = "kokoro-en-gb-emma-v1"


class FakeG2P:
    def __init__(self, *, british, fallback):
        self.british = british

    def __call__(self, text, *, preprocess):
        assert not preprocess
        phones = text.lower().replace("consist", "wronggb" if self.british else "wrongus")
        if "omitted" in phones:
            return phones.replace("omitted", "").strip(), [
                SimpleNamespace(text="omitted", phonemes="")
            ]
        return phones, []


class FakeModel:
    vocab = dict.fromkeys(string.ascii_letters + string.digits + " .,?!—:;\"'()" + "ˈˌːɡɛəɪɹɑɔʌʤɒʃ")

    def __init__(self, *, repo_id, config, model):
        assert config.endswith("config.json") and model.endswith("kokoro-v1_0.pth")
        self.calls = []

    def eval(self):
        return self

    def to(self, device):
        assert device == "cuda:0"
        return self

    def __call__(self, phonemes, style, speed, *, return_output):
        assert style == len(phonemes) - 1
        self.calls.append((phonemes, speed, return_output))
        if not return_output:
            audio = np.full(2400, speed / 2, np.float32)
            return SimpleNamespace(numpy=lambda: audio)
        # A negative lead-in, a silent stop, then a word with quiet consonants.
        # Includes the model's two boundary tokens and 600 samples per frame.
        lead, core = phonemes.rsplit(" ", 1)
        dur = np.full(len(phonemes) + 2, 4)
        audio = np.zeros(dur.sum() * 600, np.float32)
        start = (len(lead) + 2) * 2400
        end = (len(lead) + len(core) + 1) * 2400
        audio[: len(lead) * 2400] = -0.7
        audio[start:end] = (sum(map(ord, lead)) % 10 + 5) / 25
        audio[start : start + 1600] = 0.003
        audio[end - 1600 : end + 200] = 0.003
        return SimpleNamespace(audio=SimpleNamespace(numpy=lambda: audio), pred_dur=dur)


@pytest.fixture
def model_config(tmp_path, monkeypatch, fake_torch):
    root = tmp_path / "model"
    (root / "voices").mkdir(parents=True)
    (root / "config.json").write_text(json.dumps({"vocab": FakeModel.vocab}), encoding="utf-8")
    (root / "kokoro-v1_0.pth").write_bytes(b"model")
    for speaker in ("am_adam", "bf_emma"):
        (root / "voices" / f"{speaker}.pt").write_bytes(speaker.encode())
    write_manifest(root, "kokoro", "test")

    table = tmp_path / "pronunciations.tsv"
    table.write_text(
        "accent\tword\tphonemes\tsource\n"
        "american\tconsist\tkənsˈɪst\thttps://example.org/us\n"
        "british\tconsist\tkənsˈɪst\thttps://example.org/uk\n"
        "british\tschedule\tʃɛdjul\thttps://example.org/uk\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(kokoro, "PRONUNCIATIONS", table)
    monkeypatch.setattr(kokoro, "require_spacy_model", lambda: None)
    monkeypatch.setattr(
        fake_torch, "load", lambda *args, **kwargs: tuple(range(510)), raising=False
    )
    monkeypatch.setattr(
        fake_torch, "use_deterministic_algorithms", lambda mode: None, raising=False
    )
    monkeypatch.setenv("CUBLAS_WORKSPACE_CONFIG", ":4096:8")

    def module(name, **exports):
        entry = ModuleType(name)
        entry.__dict__.update(exports)
        monkeypatch.setitem(sys.modules, name, entry)

    module("kokoro", KModel=FakeModel)
    module("misaki")
    module("misaki.en", G2P=FakeG2P)
    module("misaki.espeak", EspeakFallback=lambda **kwargs: object())
    return {"engine": "kokoro", "kokoro_model_dir": str(root), "voices": [ADAM, EMMA]}


def render(engine, text, voice=ADAM, *, take=0, seed=42, max_seconds=200):
    return synthesize(
        engine,
        text,
        voice,
        seed=seed,
        take=take,
        chunk_characters=80,
        max_audio_seconds=max_seconds,
    )


def test_word_clip_excludes_lead_and_preserves_quiet_consonants(model_config):
    engine = load_engine(model_config, {})
    result = render(engine, "Consist")
    clip = result.waveform
    assert result.sample_rate == 24_000
    assert engine.model.calls == [("now, please repeat after me: kənsˈɪst.", 1.0, True)]
    assert np.all(clip >= 0)
    assert np.all(clip[:1200] == 0) and np.all(clip[-2400:] == 0)
    first, last = np.flatnonzero(clip > 0)[[0, -1]]
    assert 0 < clip[first + 400] < 0.01
    assert 0 < clip[last - 400] < 0.01
    assert np.count_nonzero((clip > 0) & (clip < 0.01)) >= 3000
    assert np.count_nonzero(clip > 0.1) > 10_000


def test_table_is_accent_specific_case_insensitive_and_used_only_on_words(model_config):
    engine = load_engine(model_config, {})
    render(engine, "SCHEDULE", ADAM)
    render(engine, "SCHEDULE", EMMA)
    render(engine, "Schedule is a noun.", EMMA)
    render(engine, "Consist.", ADAM)
    assert [call[0].split(": ")[-1] for call in engine.model.calls] == [
        "schedule.",
        "ʃɛdjul.",
        "schedule is a noun.",
        "wrongus.",
    ]


def test_word_and_reading_takes_repeat_independently_of_the_seed(model_config):
    engine = load_engine(model_config, {})
    for text in ("Consist", "This is a reading."):
        a = render(engine, text)
        b = render(engine, text, take=1)
        assert not np.array_equal(a.waveform, b.waveform)
        assert np.array_equal(b.waveform, render(engine, text, take=1, seed=99).waveform)
        assert np.array_equal(a.waveform, render(engine, text, take=4).waveform)
    assert engine.model.calls[1][0].startswith("listen carefully. ")
    assert engine.model.calls[4][1] == 0.955
    render(engine, "This is a reading.", EMMA)
    assert engine.model.calls[-1][1] == 1.0


def test_long_reading_keeps_all_text_with_title_and_bounded_groups(model_config):
    engine = load_engine(model_config, {})
    long_clause = " ".join(f"token{n:03}" for n in range(200))
    text = (
        'Mr. Smith Reports\n\nFirst\t sentence. "Second sentence!" Third sentence.\n\n'
        f"Look here, {long_clause}; and finish."
    )
    result = render(engine, text)
    phonemes = [call[0] for call in engine.model.calls]
    assert phonemes[0] == 'mr. smith reports. first sentence. "second sentence!" third sentence.'
    assert len(phonemes) > 4
    assert max(map(len, phonemes)) <= 510
    spoken_words = re.findall(r"\w+", " ".join(phonemes))
    assert spoken_words == re.findall(r"\w+", text.lower())
    assert sum(chunk.samples for chunk in result.chunks) + 9600 + 2880 * (len(phonemes) - 2) == len(
        result.waveform
    )
    assert np.all(result.waveform[2400:12000] == 0)
    assert np.all(result.waveform[14400:17280] == 0)
    with pytest.raises(AudioDurationError):
        render(engine, text, max_seconds=1)


def test_reading_rejects_one_indivisible_token_over_the_model_limit(model_config):
    engine = load_engine(model_config, {})
    with pytest.raises(GenerationLimitError):
        render(engine, "Look at " + "x" * 511 + ".")
    assert not engine.model.calls


@pytest.mark.parametrize(
    "entry",
    [
        "canadian\tconsist\tkənsˈɪst\tsource\n",
        "american\tCONSIST\tkənsˈɪst\tsource\n",
        "american\tnew\tʍˈɔt\tsource\n",
    ],
)
def test_startup_rejects_invalid_pronunciations(model_config, entry):
    with kokoro.PRONUNCIATIONS.open("a", encoding="utf-8") as table:
        table.write(entry)
    with pytest.raises(ValueError):
        load_engine(model_config, {})


def test_versions_include_table_lead_ins_pace_and_padding(model_config, monkeypatch):
    engine = load_engine(model_config, {})
    assert engine.voice_versions[ADAM] != engine.voice_versions[EMMA]
    with kokoro.PRONUNCIATIONS.open("a", encoding="utf-8") as table:
        table.write("american\tdemo\tdɛmO\thttps://example.org/us\n")
    changed = load_engine(model_config, {})
    assert changed.model_version == engine.model_version
    assert all(changed.voice_versions[v] != engine.voice_versions[v] for v in (ADAM, EMMA))
    for setting, value in (
        ("LEAD_INS", ("Say:",)),
        ("READING_SPEED", {"american": 0.9, "british": 1.0}),
        ("WORD_PADDING_MS", (40, 110)),
    ):
        with monkeypatch.context() as patch:
            patch.setattr(kokoro, setting, value)
            assert load_engine(model_config, {}).voice_versions != changed.voice_versions


@pytest.mark.parametrize("text", ["Words ❓ words", "Words omitted here"])
def test_unpronounceable_text_fails_as_a_whole(model_config, text):
    engine = load_engine(model_config, {})
    with pytest.raises(kokoro.UnpronounceableTextError):
        render(engine, text)
    assert not engine.model.calls
    assert render(engine, "Consist").waveform.size


def test_preview_uses_the_same_kokoro_voice_and_take(model_config, tmp_path):
    settings = InferenceSettings(
        engine="kokoro", kokoro_model_dir=model_config["kokoro_model_dir"], _env_file=None
    )
    directory = preview.generate("Consist", [ADAM], settings, tmp_path, take=2)
    manifest = json.loads((directory / "results.json").read_text(encoding="utf-8"))
    audio, rate = sf.read(directory / f"{ADAM}.wav")
    engine = load_engine(model_config, {})
    expected = render(engine, "Consist", take=2)
    assert manifest["take"] == 2
    assert manifest["tests"][0]["voice_version"] == engine.voice_versions[ADAM]
    assert rate == expected.sample_rate
    np.testing.assert_allclose(audio, expected.waveform, atol=1 / 32768)


def test_changed_kokoro_voice_pack_fails_startup(model_config):
    voice_file = Path(model_config["kokoro_model_dir"]) / "voices" / "bf_emma.pt"
    voice_file.write_bytes(b"changed since inventory")
    with pytest.raises(ValueError, match="Model inventory mismatch"):
        load_engine(model_config, {})
