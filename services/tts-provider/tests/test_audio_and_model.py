import io
import json

import numpy as np
import pytest
import soundfile as sf

from tts_provider.audio import encode_audio
from tts_provider.config import SERVICE_ROOT, Settings
from tts_provider.model_files import MANIFEST_NAME, inventory, inventory_digest, verify_model


def test_wav_is_pcm_and_mp3_is_encoded_without_output_files(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    sample_rate = 48000
    waveform = (np.sin(np.arange(4800) * 2 * np.pi * 440 / sample_rate) * 0.1).astype(np.float32)
    wav = encode_audio(waveform, sample_rate, "wav")
    info = sf.info(io.BytesIO(wav))
    assert info.subtype == "PCM_16"
    assert info.frames == 4800
    assert info.samplerate == 48000
    mp3 = encode_audio(waveform, sample_rate, "mp3")
    assert len(mp3) > 100
    decoded, decoded_rate = sf.read(io.BytesIO(mp3))
    assert decoded_rate == sample_rate and len(decoded) >= len(waveform)
    assert np.isfinite(decoded).all()
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("waveform", [np.array([]), np.array([float("nan")]), np.zeros((2, 2))])
def test_invalid_audio_is_rejected(waveform):
    with pytest.raises(ValueError):
        encode_audio(waveform, 48000, "wav")


def test_model_digest_detects_changed_or_extra_weights(tmp_path):
    (tmp_path / "config.json").write_text("{}")
    (tmp_path / "model.safetensors").write_bytes(b"weights")
    files = inventory(tmp_path)
    digest = inventory_digest(files)
    (tmp_path / MANIFEST_NAME).write_text(json.dumps({"files": files, "sha256": digest}))
    assert verify_model(tmp_path) == digest
    (tmp_path / "model.safetensors").write_bytes(b"changed")
    with pytest.raises(ValueError, match="mismatch"):
        verify_model(tmp_path)


def test_model_paths_are_independent_of_cwd_and_placeholder_keys_fail(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    config = Settings(api_key="a" * 40, voxcpm_model_dir="models/VoxCPM2", _env_file=None)
    assert config.voxcpm_model_dir == SERVICE_ROOT / "models" / "VoxCPM2"
    with pytest.raises(ValueError):
        Settings(api_key="replace-with-a-random-key-of-at-least-32-characters", _env_file=None)
