"""Model engines. Each is imported only inside the Conda environment that provides it."""

import hashlib
import math
from pathlib import Path
from typing import Literal

from tts_provider.config import QWEN_BASE, QWEN_CUSTOM_VOICE, DevicePreference, Engine
from tts_provider.model_files import verify_model
from tts_provider.voices import VOICES, VoiceReference


class GenerationLimitError(Exception):
    """The model ran to its length cap instead of finishing the text."""


class CudaUnavailableError(RuntimeError):
    """The selected engine or device setting requires CUDA."""


def resolve_device(
    engine: Engine, preference: DevicePreference, *, cuda_available: bool
) -> Literal["cpu", "cuda:0"]:
    if engine == "kokoro" and (
        preference == "cpu" or (preference == "auto" and not cuda_available)
    ):
        return "cpu"
    if cuda_available:
        return "cuda:0"
    raise CudaUnavailableError("CUDA_UNAVAILABLE")


class VoxCpmEngine:
    def __init__(self, config: dict, references: dict[str, VoiceReference]):
        from voxcpm import VoxCPM

        model_path = Path(config["voxcpm_model_dir"])
        self.model_version = verify_model(model_path)
        self.references = references
        self.model = VoxCPM.from_pretrained(
            str(model_path),
            device=config["device"],
            optimize=False,
            load_denoiser=False,
            local_files_only=True,
        )
        tts_model = self.model.tts_model
        self.sample_rate = tts_model.sample_rate
        # Samples produced per generation step; VoxCPM 2.0.3 exposes no public accessor.
        self.step_samples = tts_model.patch_size * tts_model._decode_chunk_size
        self.step_limit = math.ceil(
            (config["max_audio_seconds"] + 4) * self.sample_rate / self.step_samples
        )

    def speak(self, text: str, voice_id: str):
        reference = self.references[voice_id]
        # The reference fixes timbre and accent; the prompt continues its delivery.
        waveform = self.model.generate(
            text=text,
            prompt_wav_path=str(reference.path),
            prompt_text=reference.transcript,
            reference_wav_path=str(reference.path),
            cfg_value=2.0,
            inference_timesteps=10,
            max_len=self.step_limit,
            retry_badcase=True,
        )
        # VoxCPM caps a runaway generation at six steps per text token and returns
        # it anyway once its retries are spent; treat that cap as a failure.
        token_cap = len(self.model.tts_model.text_tokenizer(text)) * 6 + 10
        if len(waveform) >= min(token_cap, self.step_limit) * self.step_samples:
            raise GenerationLimitError
        return waveform


class QwenEngine:
    # Qwen3-TTS-12Hz emits 12.5 codec frames per second.
    FRAME_RATE = 12.5
    HARD_TOKEN_LIMIT = 2048

    # English runs near 15 characters a second, about 0.85 frames per character;
    # Mandarin near 4.5 characters a second, about 2.8 frames per character.
    # Allowing 2.5 times that leaves room for slow delivery; reaching the cap
    # means the model failed to stop.
    FRAMES_PER_CHARACTER = {"English": 2.1, "Chinese": 7.0}

    @staticmethod
    def token_cap(text: str, language: str = "English") -> int:
        frames = QwenEngine.FRAMES_PER_CHARACTER[language]
        return min(QwenEngine.HARD_TOKEN_LIMIT, 100 + int(len(text) * frames))

    def __init__(
        self, config: dict, references: dict[str, VoiceReference], *, preset_only: bool = False
    ):
        import torch
        from qwen_tts import Qwen3TTSModel

        if preset_only and references:
            raise ValueError("Preset-only inference cannot use voice references")
        root = Path(config["qwen_model_root_dir"])
        digests = []

        def load(name: str):
            digests.append(verify_model(root / name))
            return Qwen3TTSModel.from_pretrained(
                str(root / name), device_map=config["device"], dtype=torch.bfloat16
            )

        # Each model stays out of GPU memory unless a served voice speaks through it:
        # presets through CustomVoice, designed voices through Base.
        presets = any(VOICES[voice_id].preset_speaker for voice_id in config["voices"])
        self.custom_voice = load(QWEN_CUSTOM_VOICE) if presets else None
        self.base = load(QWEN_BASE) if references and not preset_only else None
        self.model_version = hashlib.sha256("".join(digests).encode()).hexdigest()
        # Encoding the reference once keeps every request on the same voice prompt.
        self.prompts = {
            voice_id: self.base.create_voice_clone_prompt(
                ref_audio=str(reference.path), ref_text=reference.transcript
            )
            for voice_id, reference in references.items()
        }
        self.sample_rate = 0
        temperature = config.get("qwen_temperature")
        # Both the codec talker and its sub-talker sample; steady them together.
        self.sampling = (
            {"temperature": temperature, "subtalker_temperature": temperature}
            if temperature is not None
            else {}
        )

    def speak(self, text: str, voice_id: str):
        voice = VOICES[voice_id]
        token_cap = self.token_cap(text, voice.language)
        if voice.preset_speaker:
            waveforms, sample_rate = self.custom_voice.generate_custom_voice(
                text=text,
                language=voice.language,
                speaker=voice.preset_speaker,
                instruct=voice.preset_instruct,
                max_new_tokens=token_cap,
                **self.sampling,
            )
        else:
            waveforms, sample_rate = self.base.generate_voice_clone(
                text=text,
                language=voice.language,
                voice_clone_prompt=self.prompts[voice_id],
                max_new_tokens=token_cap,
                **self.sampling,
            )
        self.sample_rate = sample_rate
        waveform = waveforms[0]
        if len(waveform) >= (token_cap - 2) / self.FRAME_RATE * sample_rate:
            raise GenerationLimitError
        return waveform


def load_engine(config: dict, references: dict[str, VoiceReference]):
    if config["engine"] == "kokoro":
        from tts_provider.kokoro import KokoroEngine

        return KokoroEngine(config)
    return (QwenEngine if config["engine"] == "qwen3" else VoxCpmEngine)(config, references)
