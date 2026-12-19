"""Offline listening comparisons of registered Qwen CustomVoice presets."""

import argparse
import json
import os
import time
from datetime import datetime
from pathlib import Path

from tts_provider.config import QWEN_CUSTOM_VOICE, InferenceSettings
from tts_provider.engines import QwenEngine
from tts_provider.samples import SAMPLES, sample_text
from tts_provider.synthesis import (
    CHUNK_PAUSE_SECONDS,
    PARAGRAPH_PAUSE_SECONDS,
    AudioDurationError,
    synthesize,
)
from tts_provider.text import prepare_text
from tts_provider.voices import VOICES, preset_version

PRESET_VOICES = [
    voice_id
    for voice_id, voice in VOICES.items()
    if voice.engine == "qwen3" and voice.preset_speaker
]


def generate(
    text: str,
    voice_ids: list[str],
    settings: InferenceSettings,
    output_root: Path,
    *,
    whole: bool = False,
) -> Path:
    if not voice_ids or any(voice_id not in PRESET_VOICES for voice_id in voice_ids):
        raise ValueError("Choose registered Qwen preset voices")
    prepared = prepare_text(text)
    if not prepared or len(text) > settings.max_text_characters:
        raise ValueError("Preview text is empty or exceeds TTS_MAX_TEXT_CHARACTERS")
    import numpy as np
    import soundfile as sf
    import torch

    if not torch.cuda.is_available():
        raise RuntimeError("CUDA is unavailable; use the Qwen Conda environment on a GPU host")
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    started = time.perf_counter()
    # A preview loads what its own voices need, whatever the service is set to serve.
    engine = QwenEngine({**settings.model_dump(), "voices": voice_ids}, {}, preset_only=True)
    model_load_seconds = round(time.perf_counter() - started, 3)
    sampling = {**engine.custom_voice.generate_defaults, **engine.sampling}
    # The length cap is text-dependent and recorded for each chunk below.
    sampling.pop("max_new_tokens", None)
    output_dir = output_root / f"qwen-preview-{datetime.now():%Y%m%d-%H%M%S-%f}"
    output_dir.mkdir(parents=True, exist_ok=False)
    manifest = {
        "model": QWEN_CUSTOM_VOICE,
        "model_dir": str(settings.qwen_model_root_dir / QWEN_CUSTOM_VOICE),
        "model_version": engine.model_version,
        "model_load_seconds": model_load_seconds,
        "text": text,
        "prepared_text": prepared,
        "mode": "whole" if whole else "chunked",
        "chunk_characters": settings.chunk_characters,
        "chunk_pause_seconds": CHUNK_PAUSE_SECONDS,
        "paragraph_pause_seconds": PARAGRAPH_PAUSE_SECONDS,
        "seed": settings.seed,
        "qwen_temperature": settings.qwen_temperature,
        "sampling": sampling,
        "tests": [],
    }
    print(f"Output directory: {output_dir}", flush=True)
    print(f"Seed: {settings.seed}; sampling: {sampling}", flush=True)
    for voice_id in voice_ids:
        started = time.perf_counter()
        print(f"Generating {voice_id}", flush=True)
        try:
            # The same function serves HTTP requests, so a preview is what the
            # service would return for this text, voice and configuration.
            result_audio = synthesize(
                engine,
                text,
                voice_id,
                seed=settings.seed,
                chunk_characters=settings.chunk_characters,
                max_audio_seconds=settings.max_audio_seconds,
                whole=whole,
            )
        except AudioDurationError:
            raise ValueError(f"Audio exceeds TTS_MAX_AUDIO_SECONDS: {voice_id}") from None
        waveform = result_audio.waveform
        sample_rate = result_audio.sample_rate
        if sample_rate <= 0 or not np.isfinite(waveform).all() or not np.any(waveform):
            raise ValueError(f"Invalid generated waveform: {voice_id}")
        chunk_results = [
            {
                "text": chunk.text,
                "max_new_tokens": engine.token_cap(chunk.text),
                "duration_seconds": round(chunk.samples / sample_rate, 3),
            }
            for chunk in result_audio.chunks
        ]
        target = output_dir / f"{voice_id}.wav"
        sf.write(target, waveform, sample_rate, subtype="PCM_16")
        voice = VOICES[voice_id]
        result = {
            "voice_id": voice_id,
            "voice_version": preset_version(voice),
            "speaker": voice.preset_speaker,
            "instruct": voice.preset_instruct,
            "path": str(target),
            "sample_rate": sample_rate,
            "duration_seconds": round(len(waveform) / sample_rate, 3),
            "generation_seconds": round(time.perf_counter() - started, 3),
            "chunks": chunk_results,
        }
        manifest["tests"].append(result)
        (output_dir / "results.json").write_text(
            json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )
        print(
            f"Saved {target}: {result['duration_seconds']}s audio, "
            f"{result['generation_seconds']}s generation",
            flush=True,
        )
    return output_dir


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--sample", choices=SAMPLES, default="long")
    source.add_argument("--text-file", type=Path, help="Read custom UTF-8 text")
    parser.add_argument("--voices", choices=PRESET_VOICES, nargs="+", default=PRESET_VOICES)
    parser.add_argument(
        "--output-dir", type=Path, help="Parent directory for each new preview batch"
    )
    parser.add_argument("--seed", type=int)
    parser.add_argument("--temperature", type=float, help="Override TTS_QWEN_TEMPERATURE")
    parser.add_argument("--chunk-characters", type=int)
    parser.add_argument("--whole", action="store_true", help="Synthesize without service chunking")
    args = parser.parse_args()
    overrides = {"engine": "qwen3"}
    for field, value in (
        ("seed", args.seed),
        ("qwen_temperature", args.temperature),
        ("chunk_characters", args.chunk_characters),
    ):
        if value is not None:
            overrides[field] = value
    try:
        settings = InferenceSettings(**overrides)
        text = (
            args.text_file.read_text(encoding="utf-8-sig").strip()
            if args.text_file
            else sample_text(args.sample)
        )
        generate(
            text,
            list(dict.fromkeys(args.voices)),
            settings,
            args.output_dir or settings.voice_dir / "previews",
            whole=args.whole,
        )
    except (OSError, ValueError, RuntimeError) as error:
        parser.exit(1, f"Preview failed: {error}\n")


if __name__ == "__main__":
    main()
