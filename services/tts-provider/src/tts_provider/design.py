import argparse
import random
from pathlib import Path

from tts_provider.config import QWEN_VOICE_DESIGN, ModelSettings
from tts_provider.samples import SAMPLES, sample_text
from tts_provider.voices import VOICES, install_reference

# Preset voices ship with their model and need no reference.
DESIGNABLE = sorted(voice_id for voice_id, voice in VOICES.items() if not voice.preset_speaker)


def _voxcpm_designer(settings: ModelSettings):
    import torch
    from voxcpm import VoxCPM

    from tts_provider.model_files import verify_model

    verify_model(settings.voxcpm_model_dir)
    model = VoxCPM.from_pretrained(
        str(settings.voxcpm_model_dir),
        device="cuda:0",
        optimize=False,
        load_denoiser=False,
        local_files_only=True,
    )

    def design(description: str, text: str, language: str):
        # VoxCPM reads the language from the text itself.
        with torch.inference_mode():
            waveform = model.generate(
                text=f"({description}){text}",
                cfg_value=2.0,
                inference_timesteps=10,
            )
        return waveform, model.tts_model.sample_rate

    return design


def _qwen_designer(settings: ModelSettings):
    import torch
    from qwen_tts import Qwen3TTSModel

    from tts_provider.model_files import verify_model

    model_path = settings.qwen_model_root_dir / QWEN_VOICE_DESIGN
    verify_model(model_path)
    model = Qwen3TTSModel.from_pretrained(
        str(model_path), device_map="cuda:0", dtype=torch.bfloat16
    )

    def design(description: str, text: str, language: str):
        waveforms, sample_rate = model.generate_voice_design(
            text=text, language=language, instruct=description
        )
        return waveforms[0], sample_rate

    return design


def transcript_path(recording: Path) -> Path:
    return recording.with_suffix(".txt")


def generate(args: argparse.Namespace, settings: ModelSettings) -> None:
    import numpy as np
    import soundfile as sf
    import torch

    if not torch.cuda.is_available():
        raise SystemExit("CUDA is unavailable")
    voice = VOICES[args.voice]
    output_dir = args.output_dir or settings.voice_dir / "candidates"
    output_dir.mkdir(parents=True, exist_ok=True)
    # A longer reference holds timbre and pace steadier than a single sentence, but
    # every synthesis carries it along, so the short sample is there to compare.
    try:
        text = sample_text(args.sample, voice.language)
    except ValueError as error:
        raise SystemExit(str(error)) from None
    # The voice decides the engine, so run this inside that engine's Conda environment.
    design = (_qwen_designer if voice.engine == "qwen3" else _voxcpm_designer)(settings)
    for seed in args.seeds:
        torch.manual_seed(seed)
        np.random.seed(seed)
        random.seed(seed)
        waveform, sample_rate = design(args.description or voice.description, text, voice.language)
        target = output_dir / f"{args.voice}-{args.sample}-seed{seed}.wav"
        sf.write(target, waveform, sample_rate, subtype="PCM_16")
        # The transcript travels with the recording, so installing a candidate
        # never depends on what the sample file says later.
        transcript_path(target).write_text(text + "\n", encoding="utf-8")
        print(f"Candidate: {target}")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Design a synthetic reference recording for a registered voice"
    )
    commands = parser.add_subparsers(dest="command", required=True)
    candidates = commands.add_parser("generate", help="Synthesize candidate recordings")
    candidates.add_argument("--voice", choices=DESIGNABLE, required=True)
    candidates.add_argument("--seeds", type=int, nargs="+", default=[1, 2, 3, 4, 5])
    candidates.add_argument("--description", help="Override the registered voice description")
    candidates.add_argument(
        "--sample", choices=SAMPLES, default="long", help="Packaged text the reference speaks"
    )
    candidates.add_argument("--output-dir", type=Path)
    install = commands.add_parser("install", help="Adopt a candidate as the voice reference")
    install.add_argument("--voice", choices=DESIGNABLE, required=True)
    install.add_argument("--source", type=Path, required=True)
    install.add_argument(
        "--transcript-file",
        type=Path,
        help="Text spoken in the recording; defaults to the .txt beside --source",
    )
    args = parser.parse_args()
    settings = ModelSettings()
    if args.command == "generate":
        generate(args, settings)
        return
    transcript_file = args.transcript_file or transcript_path(args.source)
    if not transcript_file.is_file():
        parser.exit(
            1,
            f"Transcript not found: {transcript_file}\n"
            "Generate the candidate again or pass --transcript-file with its exact text.\n",
        )
    transcript = transcript_file.read_text(encoding="utf-8-sig").strip()
    target = install_reference(settings.voice_dir, args.voice, args.source, transcript)
    print(f"Installed reference: {target}")


if __name__ == "__main__":
    main()
