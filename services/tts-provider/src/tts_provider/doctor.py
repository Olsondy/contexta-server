import json
import sys


def main() -> None:
    import imageio_ffmpeg

    from tts_provider.config import Settings, configuration_error_message
    from tts_provider.engines import CudaUnavailableError, resolve_device
    from tts_provider.kokoro import REQUIRED_FILES, load_voice_packs, require_spacy_model
    from tts_provider.model_files import verify_model
    from tts_provider.voices import load_references, voice_versions

    try:
        settings = Settings()
        model_dirs = settings.runtime_model_dirs()
    except Exception as error:
        raise SystemExit(configuration_error_message(error)) from None
    import torch

    cuda_available = torch.cuda.is_available()
    result = {
        "python": sys.version.split()[0],
        "torch": torch.__version__,
        "cudaAvailable": cuda_available,
        "ffmpeg": str(settings.ffmpeg_exe)
        if settings.ffmpeg_exe
        else imageio_ffmpeg.get_ffmpeg_exe(),
        "engine": settings.engine,
        "modelDirectories": [str(path) for path in model_dirs],
        "modelVerified": False,
        "voiceDirectory": str(settings.voice_dir),
        "voicesVerified": False,
    }
    try:
        result["device"] = resolve_device(
            settings.engine, settings.device, cuda_available=cuda_available
        )
    except CudaUnavailableError:
        result.update(device=None, deviceError="CUDA_UNAVAILABLE")
    if cuda_available:
        result["gpu"] = torch.cuda.get_device_name(0)
        result["vramGiB"] = round(torch.cuda.get_device_properties(0).total_memory / 1024**3, 2)
    kokoro = settings.engine == "kokoro"
    required = REQUIRED_FILES if kokoro else ()
    try:
        result["modelVersions"] = [verify_model(path, required=required) for path in model_dirs]
        result["modelVerified"] = True
    except Exception:
        result["modelError"] = "MODEL_INTEGRITY_FAILED"
    try:
        served = settings.serving_voices()
        if kokoro:
            require_spacy_model()
            if not result["modelVerified"]:
                raise ValueError("Kokoro model integrity check failed")
            _, result["voiceVersions"] = load_voice_packs(
                settings.kokoro_model_dir, result["modelVersions"][0], served
            )
        else:
            references = load_references(settings.voice_dir, settings.engine, served)
            result["voiceVersions"] = voice_versions(settings.engine, references, served)
        result["voicesVerified"] = True
    except Exception:
        result["voiceError"] = "KOKORO_SETUP_INVALID" if kokoro else "VOICE_REFERENCE_MISSING"
    print(json.dumps(result, indent=2))
    if not (result["device"] and result["modelVerified"] and result["voicesVerified"]):
        raise SystemExit(1)
