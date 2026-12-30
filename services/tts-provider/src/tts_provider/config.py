from pathlib import Path
from typing import Literal

from pydantic import (
    AliasChoices,
    Field,
    SecretStr,
    ValidationError,
    ValidationInfo,
    field_validator,
)
from pydantic_settings import BaseSettings, SettingsConfigDict

SERVICE_ROOT = Path(__file__).resolve().parents[2]
CACHE_ROOT = Path.home() / ".cache" / "contexta-tts"
DEFAULT_VOXCPM_MODEL_DIR = CACHE_ROOT / "models" / "VoxCPM2"
DEFAULT_QWEN_MODEL_ROOT_DIR = CACHE_ROOT / "models" / "Qwen3-TTS"
DEFAULT_KOKORO_MODEL_DIR = CACHE_ROOT / "models" / "Kokoro-82M"
DEFAULT_VOICE_DIR = CACHE_ROOT / "voices"

Engine = Literal["voxcpm2", "qwen3", "kokoro"]
DevicePreference = Literal["auto", "cuda", "cpu"]

# Directory names match the ModelScope repositories so existing downloads can be adopted.
QWEN_CUSTOM_VOICE = "Qwen3-TTS-12Hz-1.7B-CustomVoice"
QWEN_BASE = "Qwen3-TTS-12Hz-1.7B-Base"
QWEN_VOICE_DESIGN = "Qwen3-TTS-12Hz-1.7B-VoiceDesign"


class ModelSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="TTS_", env_file=SERVICE_ROOT / ".env", extra="ignore"
    )

    # One engine per process: each runs in its own Conda environment.
    engine: Engine = "qwen3"
    voxcpm_model_dir: Path = DEFAULT_VOXCPM_MODEL_DIR
    qwen_model_root_dir: Path = DEFAULT_QWEN_MODEL_ROOT_DIR
    kokoro_model_dir: Path = DEFAULT_KOKORO_MODEL_DIR
    voice_dir: Path = DEFAULT_VOICE_DIR
    # Comma-separated voice IDs to serve. Empty serves every voice of the engine;
    # naming fewer keeps the models only the others need out of GPU memory.
    voices: str = ""

    @field_validator("voxcpm_model_dir", "qwen_model_root_dir", "kokoro_model_dir", "voice_dir")
    @classmethod
    def resolve_directory(cls, value: Path) -> Path:
        return (value if value.is_absolute() else SERVICE_ROOT / value).resolve()

    def serving_voices(self) -> list[str]:
        """Voice IDs this process serves, in registration order unless TTS_VOICES names them."""
        from tts_provider.voices import default_voices, engine_voices

        available = list(engine_voices(self.engine))
        chosen = list(
            dict.fromkeys(part.strip() for part in self.voices.split(",") if part.strip())
        )
        if not chosen:
            return default_voices(self.engine)
        if any(voice_id not in available for voice_id in chosen):
            raise ValueError("TTS_VOICES names a voice the selected engine does not have")
        return chosen

    def runtime_model_dirs(self) -> list[Path]:
        """Model directories the selected engine loads to serve requests."""
        if self.engine == "qwen3":
            from tts_provider.voices import VOICES

            presets = [bool(VOICES[voice_id].preset_speaker) for voice_id in self.serving_voices()]
            directories = []
            # Presets speak through CustomVoice, designed voices through Base.
            if any(presets):
                directories.append(self.qwen_model_root_dir / QWEN_CUSTOM_VOICE)
            if not all(presets):
                directories.append(self.qwen_model_root_dir / QWEN_BASE)
            return directories
        if self.engine == "kokoro":
            return [self.kokoro_model_dir]
        return [self.voxcpm_model_dir]


class InferenceSettings(ModelSettings):
    """Inference controls shared by the HTTP service and local preview command."""

    device: DevicePreference = "auto"
    max_text_characters: int = Field(default=2000, ge=1, le=6000)
    max_audio_seconds: int = Field(default=200, ge=1, le=600)
    # Text is synthesized in chunks of at most this many characters. Each chunk is
    # generated on its own, so pace and tone can shift where two chunks join.
    chunk_characters: int = Field(default=280, ge=80, le=900)
    # Random seed applied before every chunk. The same text, voice and seed give
    # the same audio, so a sentence that reads badly keeps reading badly until
    # the seed or the sampling changes.
    seed: int = Field(default=42, ge=0, le=2**31 - 1)
    # Sampling temperature for Qwen3-TTS; unset keeps the model default (0.9).
    # Lower values give a steadier, less varied delivery.
    qwen_temperature: float | None = Field(default=None, ge=0.1, le=1.5)

    @field_validator("device")
    @classmethod
    def validate_device(cls, value: DevicePreference, info: ValidationInfo) -> DevicePreference:
        if value == "cpu" and info.data.get("engine") in {"qwen3", "voxcpm2"}:
            raise ValueError("Qwen3-TTS and VoxCPM2 require CUDA")
        return value


def configuration_error_message(error: Exception) -> str:
    if isinstance(error, ValidationError):
        for field in error.errors(include_input=False):
            if field["loc"] == ("device",):
                if field["type"] == "literal_error":
                    return "Invalid TTS_DEVICE; expected auto, cuda or cpu"
                return "Invalid TTS_DEVICE=cpu; Qwen3-TTS and VoxCPM2 require CUDA"
    return "Invalid TTS configuration; check .env and README (values hidden)"


class Settings(InferenceSettings):
    api_key: SecretStr = Field(repr=False)
    ffmpeg_exe: Path | None = Field(
        default=None, validation_alias=AliasChoices("IMAGEIO_FFMPEG_EXE", "ffmpeg_exe")
    )
    host: str = "127.0.0.1"
    port: int = Field(default=8808, ge=1024, le=65535)
    inference_timeout_seconds: float = Field(default=240, ge=1, le=900)
    startup_timeout_seconds: float = Field(default=300, ge=10, le=1800)

    @field_validator("api_key")
    @classmethod
    def validate_key(cls, value: SecretStr) -> SecretStr:
        secret = value.get_secret_value()
        if len(secret) < 32 or secret.startswith("replace-"):
            raise ValueError("Generate a unique TTS_API_KEY of at least 32 characters")
        return value

    @field_validator("ffmpeg_exe")
    @classmethod
    def resolve_ffmpeg_exe(cls, value: Path | None) -> Path | None:
        if value is None:
            return None
        resolved = (value if value.is_absolute() else SERVICE_ROOT / value).resolve()
        if not resolved.is_file():
            raise ValueError("IMAGEIO_FFMPEG_EXE must point to an existing executable file")
        return resolved
