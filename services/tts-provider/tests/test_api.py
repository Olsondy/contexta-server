import asyncio

import pytest
from fastapi.testclient import TestClient

from tts_provider.api import create_app
from tts_provider.config import Settings
from tts_provider.runtime import ProviderError

KEY = "test-only-provider-key-12345678901234567890"
AUTH = {"Authorization": f"Bearer {KEY}"}


class StubRuntime:
    ready = True
    busy = False
    metadata = {
        "device": "cuda:0",
        "modelVersion": "a" * 64,
        "sampleRate": 48000,
        "voiceVersions": {"en-us-neutral-v1": "b" * 16},
    }

    async def start(self):
        pass

    async def close(self):
        pass

    def submit(self, request):
        if self.busy:
            raise ProviderError("PROVIDER_BUSY", 429)

        async def result():
            return {"bytes": b"test-audio", "durationMs": 1200}

        return asyncio.create_task(result())


@pytest.fixture
def client():
    settings = Settings(api_key=KEY, engine="voxcpm2", max_text_characters=1000, _env_file=None)
    with TestClient(create_app(settings, StubRuntime())) as test_client:
        yield test_client


def test_authentication_required_for_health_and_inference(client):
    assert client.get("/health/live").status_code == 401
    response = client.post("/v1/audio/speech", json={"text": "private-business-text"})
    assert response.status_code == 401
    assert "private-business-text" not in response.text
    assert client.get("/health/live", headers=AUTH).status_code == 200


@pytest.mark.parametrize(
    "payload",
    [
        {"text": "private-business-text", "voice": "missing"},
        {"text": "private-business-text", "voice": "en-us-neutral-v1", "revisionId": "secret"},
        {"text": "( )", "voice": "en-us-neutral-v1"},
        {"text": "private-business-text", "voice": "en-us-neutral-v1", "format": "bad"},
        {"text": "private-business-text" * 1000, "voice": "en-us-neutral-v1"},
    ],
)
def test_validation_never_echoes_input(client, payload):
    response = client.post("/v1/audio/speech", headers=AUTH, json=payload)
    assert response.status_code in (413, 422)
    assert "private-business-text" not in response.text
    assert "secret" not in response.text


def test_response_is_binary_and_versioned(client):
    response = client.post(
        "/v1/audio/speech",
        headers=AUTH,
        json={"text": "Evidence.", "voice": "en-us-neutral-v1"},
    )
    assert response.status_code == 200
    assert response.content == b"test-audio"
    assert response.headers["content-type"] == "audio/mpeg"
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-audio-duration-ms"] == "1200"
    assert response.headers["x-model-version"] == "a" * 64
    assert response.headers["x-voice-version"] == "b" * 16


def test_take_is_optional_and_must_be_a_non_negative_integer(client):
    payload = {"text": "Evidence.", "voice": "en-us-neutral-v1"}
    assert client.post("/v1/audio/speech", headers=AUTH, json=payload).status_code == 200
    again = client.post("/v1/audio/speech", headers=AUTH, json={**payload, "take": 3})
    assert again.status_code == 200
    for invalid in (-1, 1.5, "2"):
        response = client.post("/v1/audio/speech", headers=AUTH, json={**payload, "take": invalid})
        assert response.status_code == 422


def test_parenthesized_asides_are_accepted_as_speech(client):
    response = client.post(
        "/v1/audio/speech",
        headers=AUTH,
        json={"text": "The CEO (chief executive officer) agreed.", "voice": "en-us-neutral-v1"},
    )
    assert response.status_code == 200


def test_chunked_request_size_is_bounded(client):
    response = client.post(
        "/v1/audio/speech",
        headers=AUTH,
        content=(b"x" * 1000 for _ in range(20)),
    )
    assert response.status_code == 413


def test_busy_is_retryable_and_query_credentials_rejected():
    settings = Settings(api_key=KEY, engine="voxcpm2", _env_file=None)
    runtime = StubRuntime()
    runtime.busy = True
    with TestClient(create_app(settings, runtime)) as client:
        response = client.post(
            "/v1/audio/speech",
            headers=AUTH,
            json={"text": "Evidence.", "voice": "en-us-neutral-v1"},
        )
        assert response.status_code == 429
        assert response.headers["retry-after"] == "5"
        response = client.get("/health/live?key=private-key", headers=AUTH)
        assert response.status_code == 400
        assert "private-key" not in response.text


def test_only_the_selected_engine_voices_are_served():
    settings = Settings(api_key=KEY, engine="qwen3", _env_file=None)
    runtime = StubRuntime()
    runtime.metadata = {
        **StubRuntime.metadata,
        "voiceVersions": {"qwen-en-us-aiden-v1": "preset"},
    }
    with TestClient(create_app(settings, runtime)) as client:
        listed = client.get("/v1/voices", headers=AUTH).json()["voices"]
        assert {voice["id"] for voice in listed} == {
            "qwen-en-us-aiden-v1",
            "qwen-en-us-magnetic-v1",
        }
        accepted = client.post(
            "/v1/audio/speech",
            headers=AUTH,
            json={"text": "Evidence.", "voice": "qwen-en-us-aiden-v1"},
        )
        assert accepted.status_code == 200
        assert accepted.headers["x-voice-version"] == "preset"
        other_engine = client.post(
            "/v1/audio/speech",
            headers=AUTH,
            json={"text": "Evidence.", "voice": "en-us-neutral-v1"},
        )
        assert other_engine.status_code == 422


def test_tts_voices_limits_what_is_listed_and_accepted():
    settings = Settings(
        api_key=KEY, engine="qwen3", voices="qwen-en-us-magnetic-v1", _env_file=None
    )
    runtime = StubRuntime()
    runtime.metadata = {
        **StubRuntime.metadata,
        "voiceVersions": {"qwen-en-us-magnetic-v1": "d" * 16},
    }
    with TestClient(create_app(settings, runtime)) as client:
        listed = client.get("/v1/voices", headers=AUTH).json()["voices"]
        assert [voice["id"] for voice in listed] == ["qwen-en-us-magnetic-v1"]
        payload = {"text": "Evidence.", "voice": "qwen-en-us-magnetic-v1"}
        assert client.post("/v1/audio/speech", headers=AUTH, json=payload).status_code == 200
        # A registered voice that this process does not serve is refused.
        unserved = {**payload, "voice": "qwen-en-us-aiden-v1"}
        assert client.post("/v1/audio/speech", headers=AUTH, json=unserved).status_code == 422


def test_readiness_and_voice_quality_are_explicit(client):
    ready = client.get("/health/ready", headers=AUTH).json()
    assert ready["status"] == "ready" and ready["device"] == "cuda:0"
    voices = client.get("/v1/voices", headers=AUTH).json()["voices"]
    assert all(voice["qualityStatus"] == "unverified" for voice in voices)


def test_kokoro_serves_both_accents_with_the_same_protocol():
    magnetic = "kokoro-en-us-magnetic-v1"
    emma = "kokoro-en-gb-emma-v1"
    versions = {magnetic: "magnetic-version", emma: "emma-version"}

    class KokoroRuntime(StubRuntime):
        metadata = {
            **StubRuntime.metadata,
            "device": "cpu",
            "sampleRate": 24000,
            "voiceVersions": versions,
        }

        def submit(self, request):
            assert request["take"] == 1
            if request.get("phonetic") == "❓":
                raise ProviderError("INVALID_PHONETIC", 422)
            assert request["phonetic"] == "/kənˈsɪst/"
            return super().submit(request)

    settings = Settings(api_key=KEY, engine="kokoro", _env_file=None)
    with TestClient(create_app(settings, KokoroRuntime())) as client:
        listed = client.get("/v1/voices", headers=AUTH).json()["voices"]
        assert {voice["id"]: voice["accent"] for voice in listed} == {
            magnetic: "american",
            emma: "british",
        }
        ready = client.get("/health/ready", headers=AUTH).json()
        assert ready["device"] == "cpu" and ready["voiceVersions"] == versions
        for voice in (magnetic, emma):
            result = client.post(
                "/v1/audio/speech",
                headers=AUTH,
                json={"text": "Consist", "voice": voice, "take": 1, "phonetic": "/kənˈsɪst/"},
            )
            assert result.content == b"test-audio"
            assert result.headers["X-Voice-Version"] == versions[voice]
            assert result.headers["X-Audio-Sample-Rate"] == "24000"
        invalid = client.post(
            "/v1/audio/speech",
            headers=AUTH,
            json={"text": "Consist", "voice": emma, "take": 1, "phonetic": "❓"},
        )
        assert invalid.status_code == 422 and invalid.json()["code"] == "INVALID_PHONETIC"
        assert "❓" not in invalid.text
