import json
import sys

import pytest

from tts_provider.cli import main as serve
from tts_provider.config import DEFAULT_VOXCPM_MODEL_DIR, SERVICE_ROOT, ModelSettings, Settings
from tts_provider.download import main as download
from tts_provider.model_files import MANIFEST_NAME, inventory, inventory_digest


@pytest.mark.parametrize("override", [False, True])
def test_download_reuses_configured_directory_without_api_key(
    tmp_path, monkeypatch, capsys, override
):
    configured = tmp_path / "configured-model"
    selected = tmp_path / "other-model" if override else configured
    selected.mkdir()
    (selected / "config.json").write_text("{}")
    (selected / "model.safetensors").write_bytes(b"test weights")
    files = inventory(selected)
    (selected / MANIFEST_NAME).write_text(
        json.dumps({"files": files, "sha256": inventory_digest(files)})
    )
    monkeypatch.setenv("TTS_VOXCPM_MODEL_DIR", str(configured))
    monkeypatch.delenv("TTS_API_KEY", raising=False)
    monkeypatch.setattr(
        sys,
        "argv",
        ["download", "--model", "voxcpm2"] + (["--model-dir", str(selected)] if override else []),
    )
    download()
    assert f"Existing verified model: {selected}" in capsys.readouterr().out
    assert not selected.with_name(f".{selected.name}.download").exists()
    if override:
        assert not configured.exists()


def test_download_without_model_covers_every_model_of_the_engine(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("TTS_ENGINE", "qwen3")
    monkeypatch.setenv("TTS_QWEN_MODEL_ROOT_DIR", str(tmp_path))
    for name in ("Qwen3-TTS-12Hz-1.7B-CustomVoice", "Qwen3-TTS-12Hz-1.7B-Base"):
        (tmp_path / name).mkdir()
        (tmp_path / name / "config.json").write_text("{}")
        (tmp_path / name / "model.safetensors").write_bytes(b"test weights")
    monkeypatch.setattr(sys, "argv", ["download", "--adopt"])
    with pytest.raises(SystemExit, match="Qwen3-TTS-12Hz-1.7B-VoiceDesign"):
        download()
    assert capsys.readouterr().out.count("Adopted model:") == 2
    monkeypatch.setattr(sys, "argv", ["download", "--model-dir", str(tmp_path)])
    with pytest.raises(SystemExit):
        download()
    assert "--model-dir needs --model" in capsys.readouterr().err


def test_adopting_a_manual_qwen_download_records_its_files(tmp_path, monkeypatch, capsys):
    root = tmp_path / "Qwen3-TTS"
    target = root / "Qwen3-TTS-12Hz-1.7B-Base"
    target.mkdir(parents=True)
    (target / "config.json").write_text("{}")
    (target / "model.safetensors").write_bytes(b"test weights")
    monkeypatch.setenv("TTS_QWEN_MODEL_ROOT_DIR", str(root))
    monkeypatch.setattr(sys, "argv", ["download", "--model", "qwen3-base", "--adopt"])
    download()
    assert f"Adopted model: {target}" in capsys.readouterr().out
    manifest = json.loads((target / MANIFEST_NAME).read_text())
    assert manifest["model"] == "Qwen/Qwen3-TTS-12Hz-1.7B-Base"
    monkeypatch.setattr(sys, "argv", ["download", "--model", "qwen3-base"])
    download()
    assert f"Existing verified model: {target}" in capsys.readouterr().out
    # Presets need CustomVoice and the designed voice needs Base; VoiceDesign is a tool.
    custom_voice = root / "Qwen3-TTS-12Hz-1.7B-CustomVoice"
    settings = ModelSettings(engine="qwen3", _env_file=None)
    assert settings.serving_voices() == ["qwen-en-us-aiden-v1", "qwen-en-us-magnetic-v1"]
    assert settings.runtime_model_dirs() == [custom_voice, target]
    # Serving one kind of voice leaves the other model unloaded.
    designed = ModelSettings(engine="qwen3", voices=" qwen-en-us-magnetic-v1 ", _env_file=None)
    assert designed.runtime_model_dirs() == [target]
    preset = ModelSettings(engine="qwen3", voices="qwen-en-us-aiden-v1", _env_file=None)
    assert preset.runtime_model_dirs() == [custom_voice]
    with pytest.raises(ValueError, match="TTS_VOICES"):
        ModelSettings(engine="qwen3", voices="en-us-neutral-v1", _env_file=None).serving_voices()


def test_dotenv_selects_external_model_and_existing_ffmpeg(tmp_path, monkeypatch):
    monkeypatch.delenv("TTS_VOXCPM_MODEL_DIR", raising=False)
    monkeypatch.delenv("TTS_QWEN_MODEL_ROOT_DIR", raising=False)
    monkeypatch.delenv("IMAGEIO_FFMPEG_EXE", raising=False)
    executable = tmp_path / "ffmpeg.exe"
    executable.write_bytes(b"test executable")
    config_file = tmp_path / ".env"
    config_file.write_text(
        f"TTS_VOXCPM_MODEL_DIR={tmp_path.as_posix()}/VoxCPM2\n"
        f"TTS_QWEN_MODEL_ROOT_DIR={tmp_path.as_posix()}/Qwen3-TTS\n"
        f"IMAGEIO_FFMPEG_EXE={executable.as_posix()}\n"
    )
    settings = Settings(api_key="a" * 40, engine="voxcpm2", _env_file=config_file)
    assert settings.voxcpm_model_dir == tmp_path / "VoxCPM2"
    assert settings.qwen_model_root_dir == tmp_path / "Qwen3-TTS"
    assert settings.runtime_model_dirs() == [settings.voxcpm_model_dir]
    qwen_settings = ModelSettings(engine="qwen3", _env_file=config_file)
    assert all(
        path.parent == settings.qwen_model_root_dir for path in qwen_settings.runtime_model_dirs()
    )
    assert settings.ffmpeg_exe == executable
    executable.unlink()
    with pytest.raises(ValueError, match="existing executable"):
        Settings(api_key="a" * 40, _env_file=config_file)


def test_pace_controls_are_bounded_and_optional():
    defaults = Settings(api_key="a" * 40, _env_file=None)
    assert defaults.chunk_characters == 280
    assert defaults.qwen_temperature is None
    assert defaults.seed == 42
    tuned = Settings(api_key="a" * 40, chunk_characters=800, qwen_temperature=0.7, _env_file=None)
    assert (tuned.chunk_characters, tuned.qwen_temperature) == (800, 0.7)
    with pytest.raises(ValueError):
        Settings(api_key="a" * 40, chunk_characters=2000, _env_file=None)


def test_default_model_directory_is_outside_service(monkeypatch):
    monkeypatch.delenv("TTS_VOXCPM_MODEL_DIR", raising=False)
    settings = ModelSettings(_env_file=None)
    assert settings.voxcpm_model_dir == DEFAULT_VOXCPM_MODEL_DIR.resolve()
    assert not settings.voxcpm_model_dir.is_relative_to(SERVICE_ROOT)


def test_device_defaults_to_auto_and_uses_the_process_override(tmp_path, monkeypatch):
    monkeypatch.delenv("TTS_DEVICE", raising=False)
    config_file = tmp_path / ".env"
    config_file.write_text("TTS_DEVICE=cuda\n")
    config = {"api_key": "a" * 40, "engine": "kokoro"}
    assert Settings(**config, _env_file=None).device == "auto"
    assert Settings(**config, _env_file=config_file).device == "cuda"
    monkeypatch.setenv("TTS_DEVICE", "cpu")
    assert Settings(**config, _env_file=config_file).device == "cpu"


@pytest.mark.parametrize(
    ("engine", "device", "reason"),
    [
        ("kokoro", "bad-device-secret", "expected auto, cuda or cpu"),
        ("voxcpm2", "cpu", "require CUDA"),
        ("qwen3", "cpu", "require CUDA"),
    ],
)
def test_bad_device_setting_fails_startup_with_a_safe_reason(monkeypatch, engine, device, reason):
    monkeypatch.setenv("TTS_API_KEY", "a" * 40)
    monkeypatch.setenv("TTS_ENGINE", engine)
    monkeypatch.setenv("TTS_DEVICE", device)
    monkeypatch.setenv("TTS_VOICES", "")
    with pytest.raises(SystemExit, match=f"TTS_DEVICE.*{reason}") as error:
        serve()
    assert "bad-device-secret" not in str(error.value)
