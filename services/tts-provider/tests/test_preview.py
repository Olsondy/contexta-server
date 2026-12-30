import json
import sys
from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

from tts_provider import preview
from tts_provider.config import InferenceSettings
from tts_provider.text import prepare_text, split_text
from tts_provider.voices import VOICES


@pytest.mark.parametrize("whole", [False, True])
def test_preview_preserves_text_and_uses_configured_chunking_without_api_key(
    tmp_path, monkeypatch, fake_torch, whole
):
    monkeypatch.delenv("TTS_API_KEY", raising=False)
    calls = []

    class FakeEngine:
        model_version = "test-model-version"
        sample_rate = 24000
        sampling = {"temperature": 0.7, "subtalker_temperature": 0.7}
        custom_voice = SimpleNamespace(
            generate_defaults={"temperature": 0.9, "top_k": 50, "max_new_tokens": 8192}
        )

        @staticmethod
        def token_cap(text):
            return 400

        def __init__(self, config, references, *, preset_only):
            assert references == {} and preset_only
            assert config["device"] == "cuda:0"
            assert config["qwen_temperature"] == 0.7

        def speak(self, text, voice_id):
            calls.append((text, voice_id, fake_torch.initial_seed()))
            return np.full(2400, 0.1, dtype=np.float32)

    monkeypatch.setattr(preview, "QwenEngine", FakeEngine)
    settings = InferenceSettings(
        seed=123, qwen_temperature=0.7, chunk_characters=280, _env_file=None
    )
    text = preview.sample_text("long")
    expected = [prepare_text(text)] if whole else split_text(prepare_text(text), 280)
    assert len(expected) == (1 if whole else 3)
    directory = preview.generate(text, preview.PRESET_VOICES, settings, tmp_path, whole=whole)
    manifest = json.loads((directory / "results.json").read_text(encoding="utf-8"))
    assert manifest["text"] == text
    assert manifest["sampling"] == {**FakeEngine.sampling, "top_k": 50}
    assert len(manifest["tests"]) == len(preview.PRESET_VOICES)
    for result in manifest["tests"]:
        voice_id = result["voice_id"]
        assert result["instruct"] == VOICES[voice_id].preset_instruct
        assert [chunk["text"] for chunk in result["chunks"]] == expected
        waveform, sample_rate = sf.read(result["path"])
        assert sample_rate == 24000
        assert len(waveform) == 2400 * len(expected) + 6000 * (len(expected) - 1)
        assert [(part, seed) for part, voice, seed in calls if voice == voice_id] == [
            (chunk, 123) for chunk in expected
        ]
    assert preview.sample_text("short") != text


def test_invalid_text_or_voice_is_rejected_before_loading_models(tmp_path, monkeypatch):
    def unexpected_engine(*args, **kwargs):
        pytest.fail("Invalid input must not load models")

    monkeypatch.setattr(preview, "QwenEngine", unexpected_engine)
    settings = InferenceSettings(max_text_characters=10, _env_file=None)
    for text, voices in (
        (" ", preview.PRESET_VOICES),
        ("x" * 11, preview.PRESET_VOICES),
        ("Evidence.", ["en-us-neutral-v1"]),
    ):
        with pytest.raises(ValueError):
            preview.generate(text, voices, settings, tmp_path)
    assert not list(tmp_path.iterdir())


def test_cli_reads_utf8_text_and_applies_single_run_overrides(tmp_path, monkeypatch):
    monkeypatch.setenv("TTS_ENGINE", "qwen3")
    monkeypatch.setenv("TTS_DEVICE", "auto")
    source = tmp_path / "custom.txt"
    source.write_text("Evidence matters.\nRead carefully.", encoding="utf-8-sig")
    captured = {}

    def capture(text, voices, settings, output_root, *, whole, take):
        captured.update(
            text=text, voices=voices, settings=settings, output=output_root, whole=whole
        )

    monkeypatch.setattr(preview, "generate", capture)
    voice_id = preview.PRESET_VOICES[0]
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "preview",
            "--text-file",
            str(source),
            "--voices",
            voice_id,
            voice_id,
            "--seed",
            "7",
            "--temperature",
            "0.6",
            "--chunk-characters",
            "800",
            "--output-dir",
            str(tmp_path),
            "--whole",
        ],
    )
    preview.main()
    assert captured["text"] == "Evidence matters.\nRead carefully."
    assert captured["voices"] == [voice_id]
    assert captured["output"] == tmp_path and captured["whole"]
    settings = captured["settings"]
    assert (
        settings.engine,
        settings.seed,
        settings.qwen_temperature,
        settings.chunk_characters,
    ) == ("qwen3", 7, 0.6, 800)
