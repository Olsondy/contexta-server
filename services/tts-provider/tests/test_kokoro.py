import hashlib
import json
import re
import shutil
import string
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

from tts_provider import doctor, kokoro, kokoro_phonetics, kokoro_spoken_text, preview
from tts_provider.config import InferenceSettings
from tts_provider.download import write_manifest
from tts_provider.engines import GenerationLimitError, load_engine
from tts_provider.kokoro_phonetics import InvalidPhoneticError
from tts_provider.synthesis import AudioDurationError, synthesize

MAGNETIC = "kokoro-en-us-magnetic-v1"
EMMA = "kokoro-en-gb-emma-v1"


class FakeG2P:
    def __init__(self, *, british, fallback):
        self.british = british

    def __call__(self, text, *, preprocess):
        assert not preprocess
        defaults = {
            "consist.": "kˈɒnsɪst." if self.british else "kˈɑnsˌɪst.",
            "permit.": "pˈɜɹmɪt.",
            "schedule.": "skˈɛʤul.",
            "water.": "wˈɔTəɹ.",
            "semiconductor.": "sˌɛmikəndˈʌktəɹ.",
        }
        phones = defaults.get(text.lower(), text.lower())
        if "omitted" in phones:
            return phones.replace("omitted", "").strip(), [
                SimpleNamespace(text="omitted", phonemes="")
            ]
        return phones, []


class FakeModel:
    vocab = dict.fromkeys(
        string.ascii_letters + string.digits + " .,?!—:;\"'()-’$%°" + "ˈˌːɡɛəɪɹɑɔʌʤɒʃɜæʊ"
    )

    def __init__(self, *, repo_id, config, model):
        assert config.endswith("config.json") and model.endswith("kokoro-v1_0.pth")
        self.calls = []

    def eval(self):
        return self

    def to(self, device):
        self.device = device
        return self

    def __call__(self, phonemes, style, speed, *, return_output):
        assert style[0, 0] == len(phonemes) - 1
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
    (root / "voices" / "bf_emma.pt").write_bytes(b"Emma fixture")
    write_manifest(root, "kokoro", "test")

    bundle = tmp_path / "bundle"
    shutil.copytree(kokoro.BUNDLED_VOICE_DIR, bundle)
    monkeypatch.setattr(kokoro, "BUNDLED_VOICE_DIR", bundle)
    monkeypatch.setattr(kokoro, "require_spacy_model", lambda: None)
    styles = np.broadcast_to(np.arange(510, dtype=np.float32)[:, None, None], (510, 1, 256))
    monkeypatch.setattr(fake_torch, "float32", styles.dtype, raising=False)
    monkeypatch.setattr(fake_torch, "load", lambda *args, **kwargs: styles, raising=False)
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
    return {
        "engine": "kokoro",
        "device": "cuda:0",
        "kokoro_model_dir": str(root),
        "voices": [MAGNETIC, EMMA],
    }


def render(engine, text, voice=MAGNETIC, *, take=0, seed=42, max_seconds=200, phonetic=None):
    return synthesize(
        engine,
        text,
        voice,
        seed=seed,
        take=take,
        phonetic=phonetic,
        chunk_characters=80,
        max_audio_seconds=max_seconds,
    )


def test_word_clip_excludes_lead_and_preserves_quiet_consonants(model_config):
    engine = load_engine(model_config, {})
    result = render(engine, "Consist", phonetic="/kənˈsɪst/")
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


def test_word_card_phonetic_fixes_primary_stress_and_changes_sounds(model_config):
    engine = load_engine(model_config, {})
    render(engine, "permit")
    render(engine, "permit", phonetic="/pɝˈmɪt/")
    render(engine, "SCHEDULE", MAGNETIC, phonetic="/ˈʃed.juːl/")
    render(engine, "SCHEDULE", EMMA, phonetic="/ˈʃed.juːl/")
    assert [call[0].split(": ")[-1] for call in engine.model.calls] == [
        "pˈɜɹmɪt.",
        "pɜɹmˈɪt.",
        "ʃˈɛdjul.",
        "ʃˈɛdjuːl.",
    ]


@pytest.mark.parametrize(
    ("word", "phonetic"),
    [("water", "/ˈwɑːtər/"), ("semiconductor", "/sɛmikənˈdʌktɚ/")],
)
def test_notation_differences_keep_the_default_pronunciation(model_config, word, phonetic):
    engine = load_engine(model_config, {})
    default = render(engine, word)
    alternate = render(engine, word, phonetic=phonetic)
    assert engine.model.calls[0] == engine.model.calls[1]
    assert np.array_equal(default.waveform, alternate.waveform)


def test_readings_ignore_the_phonetic(model_config):
    engine = load_engine(model_config, {})
    default = render(engine, "Schedule is a noun.", EMMA)
    ignored = render(engine, "Schedule is a noun.", EMMA, phonetic="❓")
    assert engine.model.calls[0] == engine.model.calls[1]
    assert np.array_equal(default.waveform, ignored.waveform)


@pytest.mark.parametrize(
    ("written", "spoken"),
    [
        ("At 8:00 on moving day.", "At 8 o'clock on moving day."),
        ("At 10:00, we left.", "At 10 o'clock, we left."),
        ("Meet at 1:00 and 12:00.", "Meet at 1 o'clock and 12 o'clock."),
        ("At 08:00AM, we left.", "At 8 a.m., we left."),
        ("Meet at 10:00 A. M. there.", "Meet at 10 a.m. there."),
        ("We met at 12:00 p.m.", "We met at 12 p.m."),
        ("Adults aged 30–45.", "Adults aged 30 to 45."),
        ("Advanced LED lighting uses LEDs.", "Advanced L E D lighting uses L E D's."),
        ("Didn’t\nWe moved yesterday.", "Didn't. We moved yesterday."),
    ],
)
def test_kokoro_readings_send_spoken_forms_to_the_converter(model_config, written, spoken):
    engine = load_engine(model_config, {})
    converter = engine.converters["american"]
    inputs = []

    def record(text, *, preprocess):
        inputs.append(text)
        return converter(text, preprocess=preprocess)

    engine.converters["american"] = record
    render(engine, written)
    assert " ".join(inputs) == spoken


def test_kokoro_leaves_other_reading_forms_and_lone_words_alone(model_config):
    engine = load_engine(model_config, {})
    reading = (
        "AI, ID and TV led at 7:30, 13:00 and 12:00:30. "
        "$20, 20%, 2°C, 0.30 and 10 a.m. are written forms. "
        "Use 555-0100, A1-30, 2026-12-30 and ‘a quote’."
    )
    assert kokoro_spoken_text.normalize_reading(reading) == reading

    render(engine, "LED")
    render(engine, "Didn’t")
    word_phones = [phones.rsplit(": ", 1)[-1] for phones, _, _ in engine.model.calls]
    assert word_phones == ["led.", "didn’t."]


@pytest.mark.parametrize("phonetic", ["", "/ʍˈɔt/", "/(i)/"])
def test_bad_phonetics_are_rejected_before_synthesizing(model_config, phonetic):
    engine = load_engine(model_config, {})
    with pytest.raises(InvalidPhoneticError):
        render(engine, "water", phonetic=phonetic)
    assert not engine.model.calls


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


def test_versions_include_phonetic_rules_lead_ins_pace_and_padding(
    model_config, monkeypatch, tmp_path
):
    engine = load_engine(model_config, {})
    assert engine.voice_versions[MAGNETIC] != engine.voice_versions[EMMA]
    rules = tmp_path / "rules.py"
    original_rules = Path(kokoro_phonetics.__file__).read_text(encoding="utf-8")
    rules.write_text(original_rules.replace('("nʧ", "nʃ"),', ""), encoding="utf-8")
    with monkeypatch.context() as patch:
        patch.setattr(kokoro_phonetics, "__file__", str(rules))
        changed = load_engine(model_config, {})
    assert changed.model_version == engine.model_version
    assert all(changed.voice_versions[v] != engine.voice_versions[v] for v in (MAGNETIC, EMMA))
    spoken_rules = tmp_path / "spoken_rules.py"
    original_spoken_rules = Path(kokoro_spoken_text.__file__).read_text(encoding="utf-8")
    spoken_rules.write_text(original_spoken_rules.replace('"LED"', '"DVD"'), encoding="utf-8")
    with monkeypatch.context() as patch:
        patch.setattr(kokoro_spoken_text, "__file__", str(spoken_rules))
        assert load_engine(model_config, {}).voice_versions != engine.voice_versions
    for setting, value in (
        ("LEAD_INS", ("Say:",)),
        ("READING_SPEED", {"american": 0.9, "british": 1.0}),
        ("WORD_PADDING_MS", (40, 110)),
    ):
        with monkeypatch.context() as patch:
            patch.setattr(kokoro, setting, value)
            assert load_engine(model_config, {}).voice_versions != engine.voice_versions


def test_changed_bundled_voice_requires_a_matching_manifest_and_changes_its_version(model_config):
    engine = load_engine(model_config, {})
    voice_file = kokoro.BUNDLED_VOICE_DIR / f"{MAGNETIC}.pt"
    data = b"replacement pack fixture"
    voice_file.write_bytes(data)
    with pytest.raises(ValueError, match="Kokoro voice pack integrity check failed"):
        load_engine(model_config, {})
    manifest_path = kokoro.BUNDLED_VOICE_DIR / "voices.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest[MAGNETIC]["sha256"] = hashlib.sha256(data).hexdigest()
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    changed = load_engine(model_config, {})
    assert changed.model_version == engine.model_version
    assert changed.voice_versions[MAGNETIC] != engine.voice_versions[MAGNETIC]
    assert changed.voice_versions[EMMA] == engine.voice_versions[EMMA]


@pytest.mark.parametrize("text", ["Words ❓ words", "Words omitted here"])
def test_unpronounceable_text_fails_as_a_whole(model_config, text):
    engine = load_engine(model_config, {})
    with pytest.raises(kokoro.UnpronounceableTextError):
        render(engine, text)
    assert not engine.model.calls
    assert render(engine, "Consist").waveform.size


def test_cpu_preview_without_cuda_preserves_kokoro_voice_versions_and_take(
    model_config, tmp_path, fake_torch, monkeypatch
):
    monkeypatch.delenv("CUBLAS_WORKSPACE_CONFIG")
    fake_torch.cuda.is_available = lambda: False
    settings = InferenceSettings(
        engine="kokoro", kokoro_model_dir=model_config["kokoro_model_dir"], _env_file=None
    )
    directory = preview.generate("Consist", [MAGNETIC], settings, tmp_path, take=2)
    manifest = json.loads((directory / "results.json").read_text(encoding="utf-8"))
    audio, rate = sf.read(directory / f"{MAGNETIC}.wav")
    cpu = load_engine({**model_config, "device": "cpu"}, {})
    cuda = load_engine(model_config, {})
    assert (cpu.model.device, cuda.model.device) == ("cpu", "cuda:0")
    assert cpu.voice_versions == cuda.voice_versions
    expected = render(cpu, "Consist", take=2)
    assert manifest["take"] == 2
    assert manifest["device"] == "cpu"
    assert manifest["tests"][0]["voice_version"] == cuda.voice_versions[MAGNETIC]
    assert rate == expected.sample_rate
    np.testing.assert_allclose(audio, expected.waveform, atol=1 / 32768)


@pytest.mark.parametrize(
    ("preference", "cuda", "device"),
    [("auto", False, "cpu"), ("cpu", True, "cpu"), ("cuda", False, None)],
)
def test_doctor_reports_usable_device_and_only_available_gpu_details(
    model_config, monkeypatch, fake_torch, capsys, preference, cuda, device
):
    monkeypatch.setenv("TTS_API_KEY", "a" * 40)
    monkeypatch.setenv("TTS_ENGINE", "kokoro")
    monkeypatch.setenv("TTS_VOICES", "")
    monkeypatch.setenv("TTS_DEVICE", preference)
    monkeypatch.setenv("TTS_KOKORO_MODEL_DIR", model_config["kokoro_model_dir"])
    fake_torch.__version__ = "test"
    fake_torch.cuda.is_available = lambda: cuda
    if cuda:
        fake_torch.cuda.get_device_name = lambda index: "Test GPU"
        fake_torch.cuda.get_device_properties = lambda index: SimpleNamespace(total_memory=8 << 30)
    if device is None:
        with pytest.raises(SystemExit) as error:
            doctor.main()
        assert error.value.code == 1
    else:
        doctor.main()
    report = json.loads(capsys.readouterr().out)
    assert report["device"] == device and report["cudaAvailable"] == cuda
    assert report["modelVerified"] and report["voicesVerified"]
    assert set(report["voiceVersions"]) == {MAGNETIC, EMMA}
    if cuda:
        assert (report["gpu"], report["vramGiB"]) == ("Test GPU", 8.0)
    else:
        assert {"gpu", "vramGiB"}.isdisjoint(report)
    if device is None:
        assert report["deviceError"] == "CUDA_UNAVAILABLE"


def test_changed_kokoro_voice_pack_fails_startup(model_config):
    voice_file = Path(model_config["kokoro_model_dir"]) / "voices" / "bf_emma.pt"
    voice_file.write_bytes(b"changed since inventory")
    with pytest.raises(ValueError, match="Model inventory mismatch"):
        load_engine(model_config, {})
