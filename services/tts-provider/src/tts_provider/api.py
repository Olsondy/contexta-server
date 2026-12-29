import asyncio
import hmac
import logging
import time
import uuid
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, ConfigDict, Field, field_validator
from starlette.responses import JSONResponse, Response

from tts_provider.config import Settings
from tts_provider.runtime import ProviderError, Runtime
from tts_provider.text import prepare_text
from tts_provider.voices import VOICES

logger = logging.getLogger("tts_provider")


class SpeechRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=1, max_length=6000)
    voice: str = Field(min_length=1, max_length=80)
    format: Literal["mp3", "wav"] = "mp3"
    phonetic: str | None = None
    # Which generation of this content the caller is asking for. The same text,
    # voice and take always give the same audio; another take gives another
    # result in the same voice. It never changes the voice itself.
    take: int = Field(default=0, ge=0, le=1_000_000, strict=True)

    @field_validator("text")
    @classmethod
    def validate_text(cls, value: str) -> str:
        text = value.strip()
        if any(ord(character) < 32 and character not in "\n\r\t" for character in text):
            raise ValueError("Text contains control characters")
        # Parentheses are spoken as plain asides; see prepare_text.
        if not prepare_text(text):
            raise ValueError("Text must contain speech")
        return text


def create_app(settings: Settings, runtime: Runtime | None = None) -> FastAPI:
    engine = runtime or Runtime(settings)
    voices_by_id = {voice_id: VOICES[voice_id] for voice_id in settings.serving_voices()}

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        await engine.start()
        try:
            yield
        finally:
            await engine.close()

    app = FastAPI(
        title="Contexta TTS Provider",
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )

    def failure(request: Request, code: str, status: int) -> JSONResponse:
        headers = {"Retry-After": "5"} if status in (429, 503) else {}
        return JSONResponse(
            {"code": code, "message": code, "requestId": request.state.request_id},
            status_code=status,
            headers=headers,
        )

    @app.middleware("http")
    async def request_boundary(request: Request, call_next):
        supplied_id = request.headers.get("x-request-id", "")
        try:
            request.state.request_id = str(uuid.UUID(supplied_id))
        except ValueError:
            request.state.request_id = str(uuid.uuid4())
        # No query strings are accepted. Do not log paths, credentials or bodies.
        if request.url.query:
            response = failure(request, "QUERY_NOT_ALLOWED", 400)
        elif not hmac.compare_digest(
            request.headers.get("authorization", "").encode(),
            f"Bearer {settings.api_key.get_secret_value()}".encode(),
        ):
            response = failure(request, "UNAUTHORIZED", 401)
        else:
            # Bound actual streamed bytes too; Content-Length alone is insufficient.
            total = 0
            chunks = []
            async for chunk in request.stream():
                total += len(chunk)
                if total > 16384:
                    response = failure(request, "REQUEST_TOO_LARGE", 413)
                    break
                chunks.append(chunk)
            else:
                request._body = b"".join(chunks)
                try:
                    response = await call_next(request)
                except Exception:
                    response = failure(request, "INTERNAL_ERROR", 500)
        response.headers["X-Request-Id"] = request.state.request_id
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request: Request, error: RequestValidationError):
        # FastAPI's default 422 includes submitted values; never echo business text.
        return failure(request, "INVALID_REQUEST", 422)

    @app.exception_handler(ProviderError)
    async def provider_error(request: Request, error: ProviderError):
        return failure(request, error.code, error.status)

    @app.get("/health/live")
    async def live():
        return {"status": "alive"}

    @app.get("/health/ready")
    async def ready(request: Request):
        if not engine.ready:
            return failure(request, "MODEL_NOT_READY", 503)
        return {"status": "ready", "busy": engine.busy, **engine.metadata}

    @app.get("/v1/voices")
    async def voices():
        return {
            "voices": [
                {
                    "id": code,
                    "name": voice.name,
                    "accent": voice.accent,
                    "version": engine.metadata.get("voiceVersions", {}).get(code),
                    "qualityStatus": "unverified",
                }
                for code, voice in voices_by_id.items()
            ]
        }

    @app.post("/v1/audio/speech")
    async def speech(request: Request, payload: SpeechRequest):
        # Voices belong to one engine; the other engine's IDs are unknown to this process.
        if payload.voice not in voices_by_id:
            return failure(request, "INVALID_REQUEST", 422)
        if len(payload.text) > settings.max_text_characters:
            return failure(request, "TEXT_TOO_LONG", 422)
        started = time.monotonic()
        task = engine.submit(payload.model_dump(exclude_none=True))
        # A client disconnect does not release the running model's execution slot.
        # The independent task finishes or its deadline kills the model process.
        try:
            result = await asyncio.shield(task)
        finally:
            logger.info(
                "synthesis request_id=%s characters=%d elapsed_ms=%d",
                request.state.request_id,
                len(payload.text),
                round((time.monotonic() - started) * 1000),
            )
        return Response(
            result["bytes"],
            media_type="audio/mpeg" if payload.format == "mp3" else "audio/wav",
            headers={
                "X-Model-Version": engine.metadata["modelVersion"],
                "X-Voice-Version": engine.metadata["voiceVersions"][payload.voice],
                "X-Audio-Duration-Ms": str(result["durationMs"]),
                "X-Audio-Sample-Rate": str(engine.metadata["sampleRate"]),
            },
        )

    return app
