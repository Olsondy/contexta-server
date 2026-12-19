import json
import sys


def main() -> None:
    import imageio_ffmpeg
    import torch

    from tts_provider.config import Settings
    from tts_provider.model_files import verify_model
    from tts_provider.voices import load_references, voice_versions

    try:
        settings = Settings()
    except Exception:
        raise SystemExit("Invalid TTS configuration; check .env (values hidden)") from None
    model_dirs = settings.runtime_model_dirs()
    result = {
        "python": sys.version.split()[0],
        "torch": torch.__version__,
        "cudaAvailable": torch.cuda.is_available(),
        "ffmpeg": str(settings.ffmpeg_exe)
        if settings.ffmpeg_exe
        else imageio_ffmpeg.get_ffmpeg_exe(),
        "engine": settings.engine,
        "modelDirectories": [str(path) for path in model_dirs],
        "modelVerified": False,
        "voiceDirectory": str(settings.voice_dir),
        "voicesVerified": False,
    }
    if torch.cuda.is_available():
        result["gpu"] = torch.cuda.get_device_name(0)
        result["vramGiB"] = round(torch.cuda.get_device_properties(0).total_memory / 1024**3, 2)
    try:
        result["modelVersions"] = [verify_model(path) for path in model_dirs]
        result["modelVerified"] = True
    except Exception:
        result["modelError"] = "MODEL_INTEGRITY_FAILED"
    try:
        served = settings.serving_voices()
        references = load_references(settings.voice_dir, settings.engine, served)
        result["voiceVersions"] = voice_versions(settings.engine, references, served)
        result["voicesVerified"] = True
    except Exception:
        result["voiceError"] = "VOICE_REFERENCE_MISSING"
    print(json.dumps(result, indent=2))
    if not (result["cudaAvailable"] and result["modelVerified"] and result["voicesVerified"]):
        raise SystemExit(1)
