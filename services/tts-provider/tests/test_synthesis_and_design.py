import sys

import numpy as np
import pytest

from tts_provider import design
from tts_provider.samples import sample_text
from tts_provider.synthesis import AudioDurationError, synthesize
from tts_provider.text import prepare_text, split_text
from tts_provider.voices import load_references


class FakeEngine:
    sample_rate = 1000

    def __init__(self, torch):
        self.torch = torch
        self.calls = []

    def speak(self, text, voice_id):
        self.calls.append((text, voice_id, self.torch.initial_seed()))
        return [0.1] * 500


def test_chunks_are_seeded_alike_and_joined_with_a_pause(fake_torch):
    engine = FakeEngine(fake_torch)
    text = sample_text("long")
    expected = split_text(prepare_text(text), 280)
    result = synthesize(
        engine, text, "voice", seed=7, chunk_characters=280, max_audio_seconds=60, phonetic="❓"
    )
    assert len(expected) > 1
    assert engine.calls == [(chunk, "voice", 7) for chunk in expected]
    assert [chunk.text for chunk in result.chunks] == expected
    # 0.25 seconds of silence between chunks at 1000 samples per second.
    assert len(result.waveform) == 500 * len(expected) + 250 * (len(expected) - 1)
    assert result.waveform.dtype == np.float32 and result.sample_rate == 1000


def test_a_title_and_each_paragraph_are_spoken_apart_with_a_longer_pause(fake_torch):
    engine = FakeEngine(fake_torch)
    text = "A Friendly Morning Habit\n\nEvery morning he greets them. They smile back."
    result = synthesize(engine, text, "voice", seed=7, chunk_characters=280, max_audio_seconds=60)
    # The title has no closing punctuation; only its line break keeps it apart.
    assert [chunk.text for chunk in result.chunks] == [
        "A Friendly Morning Habit",
        "Every morning he greets them. They smile back.",
    ]
    # 0.6 seconds between paragraphs at 1000 samples per second.
    assert len(result.waveform) == 500 + 600 + 500
    whole = synthesize(
        engine, text, "voice", seed=7, chunk_characters=20, max_audio_seconds=60, whole=True
    )
    assert len(whole.chunks) == 2


def test_the_homograph_sample_repeats_each_word_with_both_readings():
    text = sample_text("homograph")
    for word in ("record", "present", "read", "wind"):
        assert text.lower().count(word) == 2
    with pytest.raises(ValueError):
        sample_text("missing")


def test_whole_mode_skips_chunking_and_overlong_audio_is_rejected(fake_torch):
    engine = FakeEngine(fake_torch)
    text = sample_text("long")
    whole = synthesize(
        engine, text, "voice", seed=7, chunk_characters=80, max_audio_seconds=60, whole=True
    )
    assert [chunk.text for chunk in whole.chunks] == [prepare_text(text)]
    with pytest.raises(AudioDurationError):
        synthesize(engine, text, "voice", seed=7, chunk_characters=80, max_audio_seconds=1)


def test_install_records_the_transcript_stored_beside_the_candidate(tmp_path, monkeypatch):
    voice_dir = tmp_path / "voices"
    candidate = tmp_path / "en-us-neutral-v1-seed1.wav"
    candidate.write_bytes(b"candidate audio")
    monkeypatch.setenv("TTS_VOICE_DIR", str(voice_dir))
    monkeypatch.setattr(
        sys,
        "argv",
        ["design", "install", "--voice", "en-us-neutral-v1", "--source", str(candidate)],
    )
    # Without the transcript the recording cannot be installed.
    with pytest.raises(SystemExit):
        design.main()
    assert not voice_dir.exists()
    # The stored text is what this recording says, whatever the sample file says now.
    design.transcript_path(candidate).write_text("An earlier sample sentence.\n", "utf-8")
    design.main()
    reference = load_references(voice_dir, "voxcpm2")["en-us-neutral-v1"]
    assert reference.transcript == "An earlier sample sentence."
