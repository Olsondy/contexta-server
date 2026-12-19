import asyncio
import time

import pytest

from tts_provider.config import Settings
from tts_provider.runtime import ProviderError, Runtime


def stub_worker(connection, config):
    connection.send({"ready": True, "modelVersion": "a" * 64, "sampleRate": 48000})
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


def test_serial_execution_and_cancelled_waiter_keep_gpu_slot():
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
        finally:
            await runtime.close()
        assert not runtime.process.is_alive()

    asyncio.run(scenario())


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
