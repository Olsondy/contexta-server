import contextlib
import os
from multiprocessing.connection import Connection


def model_worker(connection: Connection, config: dict) -> None:
    # Provider libraries sometimes print input text and progress. Suppress both
    # streams for this process; only stable status codes cross the private pipe.
    with open(os.devnull, "w") as sink:
        os.dup2(sink.fileno(), 1)
        os.dup2(sink.fileno(), 2)
        with contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
            _run(connection, config)


def _failure(code: str, error: Exception, **extra) -> dict:
    # The exception class names the fault without carrying text or paths.
    return {"error": code, "detail": type(error).__name__, **extra}


def _run(connection: Connection, config: dict) -> None:
    try:
        from pathlib import Path

        import torch

        from tts_provider.audio import encode_audio
        from tts_provider.engines import (
            CudaUnavailableError,
            GenerationLimitError,
            load_engine,
            resolve_device,
        )
        from tts_provider.kokoro import UnpronounceableTextError
        from tts_provider.kokoro_phonetics import InvalidPhoneticError
        from tts_provider.synthesis import AudioDurationError, synthesize
        from tts_provider.voices import load_references, voice_versions

        try:
            device = resolve_device(
                config["engine"], config["device"], cuda_available=torch.cuda.is_available()
            )
        except CudaUnavailableError:
            connection.send({"error": "CUDA_UNAVAILABLE"})
            return
        try:
            references = load_references(
                Path(config["voice_dir"]), config["engine"], config["voices"]
            )
        except Exception as error:
            connection.send(_failure("VOICE_REFERENCE_MISSING", error))
            return
        engine = load_engine({**config, "device": device}, references)
        versions = (
            engine.voice_versions
            if config["engine"] == "kokoro"
            else voice_versions(config["engine"], references, config["voices"])
        )

        def speak(text: str, voice_id: str, take: int = 0, phonetic: str | None = None):
            return synthesize(
                engine,
                text,
                voice_id,
                seed=config["seed"],
                take=take,
                phonetic=phonetic,
                chunk_characters=config["chunk_characters"],
                max_audio_seconds=config["max_audio_seconds"],
            )

        for voice_id in versions:
            speak("Ready" if config["engine"] == "kokoro" else "Ready.", voice_id)
        connection.send(
            {
                "ready": True,
                "engine": config["engine"],
                "device": device,
                "modelVersion": engine.model_version,
                "sampleRate": engine.sample_rate,
                "voiceVersions": versions,
            }
        )
    except Exception as error:
        connection.send(_failure("MODEL_STARTUP_FAILED", error))
        return

    while True:
        try:
            request = connection.recv()
        except (EOFError, OSError):
            return
        try:
            result = speak(
                request["text"], request["voice"], request.get("take", 0), request.get("phonetic")
            )
            audio = encode_audio(
                result.waveform,
                result.sample_rate,
                request["format"],
                ffmpeg_exe=config.get("ffmpeg_exe"),
            )
            if len(audio) > 10 * 1024 * 1024:
                connection.send({"error": "AUDIO_SIZE_INVALID"})
                continue
            connection.send(
                {
                    "bytes": audio,
                    "durationMs": round(len(result.waveform) / result.sample_rate * 1000),
                }
            )
        except InvalidPhoneticError:
            connection.send({"error": "INVALID_PHONETIC"})
        except UnpronounceableTextError:
            connection.send({"error": "INVALID_REQUEST"})
        except AudioDurationError:
            connection.send({"error": "AUDIO_DURATION_INVALID"})
        except GenerationLimitError:
            connection.send({"error": "AUDIO_GENERATION_LIMIT"})
        except torch.cuda.OutOfMemoryError as error:
            connection.send(_failure("GPU_OUT_OF_MEMORY", error, restart=True))
            return
        except Exception as error:
            connection.send(_failure("SYNTHESIS_FAILED", error, restart=True))
            return
