import asyncio
import sys
import time
from types import ModuleType, SimpleNamespace

import pytest

from tts_provider import engines, voices, worker
from tts_provider.config import Settings
from tts_provider.runtime import ProviderError, Runtime


def stub_worker(connection, config):
    connection.send(
        {
            "ready": True,
            "device": "cuda:0",
            "modelVersion": "a" * 64,
            "sampleRate": 48000,
        }
    )
    while True:
        try:
            request = connection.recv()
        except EOFError:
            return
        if request["text"] == "timeout":
            time.sleep(20)
        else:
            time.sleep(0.1)
            connection.send({"bytes": b"audio", "durationMs": 1000})


def settings():
    return Settings(
        api_key="test-only-provider-key-12345678901234567890",
        inference_timeout_seconds=1,
        _env_file=None,
    )


def test_serial_execution_and_cancelled_waiter_keep_inference_slot(caplog):
    caplog.set_level("INFO", logger="tts_provider")

    async def scenario():
        runtime = Runtime(settings(), stub_worker)
        await runtime.start()
        try:
            job = runtime.submit({"text": "example"})
            waiter = asyncio.ensure_future(asyncio.shield(job))
            waiter.cancel()
            with pytest.raises(ProviderError, match="PROVIDER_BUSY"):
                runtime.submit({"text": "another"})
            assert (await job)["bytes"] == b"audio"
            assert not runtime.busy
            assert (await runtime.submit({"text": "next"}))["durationMs"] == 1000
            assert runtime.metadata["device"] == "cuda:0"
        finally:
            await runtime.close()
        assert not runtime.process.is_alive()

    asyncio.run(scenario())
    assert "model ready engine=qwen3 device=cuda:0" in caplog.text


def test_timeout_terminates_process_then_reloads():
    async def scenario():
        runtime = Runtime(settings(), stub_worker)
        await runtime.start()
        original_process = runtime.process
        try:
            with pytest.raises(ProviderError, match="INFERENCE_TIMEOUT"):
                await runtime.submit({"text": "timeout"})
            assert not original_process.is_alive()
            deadline = time.monotonic() + 10
            while not runtime.ready and time.monotonic() < deadline:
                await asyncio.sleep(0.05)
            assert runtime.ready
            assert runtime.process.pid != original_process.pid
            assert (await runtime.submit({"text": "recovered"}))["bytes"] == b"audio"
        finally:
            await runtime.close()

    asyncio.run(scenario())


@pytest.mark.parametrize(
    ("engine", "preference", "cuda", "expected"),
    [
        ("kokoro", "auto", True, "cuda:0"),
        ("kokoro", "auto", False, "cpu"),
        ("kokoro", "cuda", False, None),
        ("kokoro", "cpu", True, "cpu"),
        ("qwen3", "auto", True, "cuda:0"),
        ("qwen3", "auto", False, None),
        ("voxcpm2", "auto", True, "cuda:0"),
        ("voxcpm2", "auto", False, None),
    ],
)
def test_worker_starts_only_on_a_usable_device(
    monkeypatch, fake_torch, engine, preference, cuda, expected
):
    fake_torch.cuda.is_available = lambda: cuda
    monkeypatch.setattr(worker.os, "dup2", lambda *_: None)
    monkeypatch.setattr(voices, "load_references", lambda *_: {})
    loaded_on = []

    def load_engine(config, references):
        loaded_on.append(config["device"])
        return SimpleNamespace(model_version="model", sample_rate=24000, voice_versions={})

    def disconnect():
        raise EOFError

    monkeypatch.setattr(engines, "load_engine", load_engine)
    messages = []
    connection = SimpleNamespace(send=messages.append, recv=disconnect)
    worker.model_worker(
        connection, {"engine": engine, "device": preference, "voice_dir": "", "voices": []}
    )
    if expected is None:
        assert messages == [{"error": "CUDA_UNAVAILABLE"}]
        assert loaded_on == []
    else:
        assert len(messages) == 1 and messages[0]["ready"]
        assert messages[0]["device"] == expected
        assert loaded_on == [expected]


def test_cuda_engine_loading_preserves_backend_arguments(tmp_path, monkeypatch, fake_torch):
    from unittest.mock import Mock

    monkeypatch.setattr(engines, "verify_model", lambda path: "model-digest")
    qwen = ModuleType("qwen_tts")
    qwen.Qwen3TTSModel = SimpleNamespace(from_pretrained=Mock())
    vox = ModuleType("voxcpm")
    vox.VoxCPM = SimpleNamespace(
        from_pretrained=Mock(
            return_value=SimpleNamespace(
                tts_model=SimpleNamespace(sample_rate=48000, patch_size=2, _decode_chunk_size=960)
            )
        )
    )
    monkeypatch.setitem(sys.modules, "qwen_tts", qwen)
    monkeypatch.setitem(sys.modules, "voxcpm", vox)
    fake_torch.bfloat16 = object()

    voice = "qwen-en-us-aiden-v1"
    engines.load_engine(
        {
            "engine": "qwen3",
            "device": "cuda:0",
            "qwen_model_root_dir": str(tmp_path),
            "voices": [voice],
        },
        {},
    )
    qwen.Qwen3TTSModel.from_pretrained.assert_called_once_with(
        str(tmp_path / "Qwen3-TTS-12Hz-1.7B-CustomVoice"),
        device_map="cuda:0",
        dtype=fake_torch.bfloat16,
    )
    engines.load_engine(
        {
            "engine": "voxcpm2",
            "device": "cuda:0",
            "voxcpm_model_dir": str(tmp_path),
            "max_audio_seconds": 200,
        },
        {},
    )
    vox.VoxCPM.from_pretrained.assert_called_once_with(
        str(tmp_path), device="cuda:0", optimize=False, load_denoiser=False, local_files_only=True
    )
