import hashlib
import json
import shutil
from dataclasses import dataclass
from pathlib import Path

MANIFEST_NAME = "voices.json"


@dataclass(frozen=True)
class Voice:
    name: str
    accent: str
    description: str
    engine: str
    # A speaker shipped with the model.
    preset_speaker: str | None = None
    # Delivery instruction sent with every request for a preset speaker.
    preset_instruct: str | None = None
    # Language the model is told to speak; it also sets the reference sample text.
    language: str = "English"
    # Voices outside the product audio are served only when TTS_VOICES names them.
    served_by_default: bool = True
    # A converted pack checked in with the service.
    bundled_pack: bool = False

    @property
    def needs_reference(self) -> bool:
        return not (self.preset_speaker or self.bundled_pack)


@dataclass(frozen=True)
class VoiceReference:
    path: Path
    transcript: str
    version: str


# Voice design only. References are synthesized from these descriptions on the GPU
# host; no person names, uploaded recordings or cloning of an identifiable speaker.
VOICES = {
    "en-us-neutral-v1": Voice(
        "English US neutral",
        "american",
        "A clear, calm adult male voice with a standard American accent, moderate pace",
        "voxcpm2",
    ),
    "qwen-en-us-aiden-v1": Voice(
        "English US Aiden",
        "american",
        "Qwen3-TTS preset: sunny American male voice with a clear midrange",
        "qwen3",
        preset_speaker="Aiden",
    ),
    # The MVP voice: a voice of our own design, read by the Base model from an
    # installed reference. The installed reference came from this description with
    # the short sample and seed 5; see the README for how it was chosen.
    "qwen-en-us-magnetic-v1": Voice(
        "English US magnetic",
        "american",
        "男性，35岁左右，低沉的男中音，胸腔共鸣明显，句尾带有明显的气泡音，"
        "嗓音略带沙哑和磁性，语速沉稳，标准美式英语",
        "qwen3",
    ),
    # Mandarin narration for promotional videos, not for word audio (ADR 0073).
    # Designed and read like the MVP voice; the reference speaks a Chinese sample.
    "qwen-zh-cn-narrator-v1": Voice(
        "Mandarin narrator",
        "mandarin",
        "女性，25岁左右，明亮清脆的青年女声，语气轻快活泼，略带俏皮和笑意，"
        "吐字清晰，标准普通话，语速偏快，像短视频旁白",
        "qwen3",
        language="Chinese",
        served_by_default=False,
    ),
    "kokoro-en-us-magnetic-v1": Voice(
        "English US magnetic",
        "american",
        "Kokoro voice pack converted from the product's designed reference",
        "kokoro",
        bundled_pack=True,
    ),
    "kokoro-en-gb-emma-v1": Voice(
        "English UK Emma",
        "british",
        "Kokoro preset: British female voice for words",
        "kokoro",
        preset_speaker="bf_emma",
    ),
}

PRESET_VERSION = "preset"


def engine_voices(engine: str) -> dict[str, Voice]:
    return {voice_id: voice for voice_id, voice in VOICES.items() if voice.engine == engine}


def default_voices(engine: str) -> list[str]:
    """Voice IDs an engine serves when TTS_VOICES is empty."""
    served = engine_voices(engine)
    return [voice_id for voice_id, voice in served.items() if voice.served_by_default]


def _digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def install_reference(voice_dir: Path, voice_id: str, source: Path, transcript: str) -> Path:
    if voice_id not in VOICES:
        raise ValueError("Unknown voice")
    if not VOICES[voice_id].needs_reference:
        raise ValueError("Preset voices do not use a reference")
    if not source.is_file() or not transcript.strip():
        raise ValueError("Reference audio and transcript are required")
    voice_dir.mkdir(parents=True, exist_ok=True)
    target = voice_dir / f"{voice_id}.wav"
    shutil.copyfile(source, target)
    manifest_path = voice_dir / MANIFEST_NAME
    manifest = (
        json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.is_file() else {}
    )
    manifest[voice_id] = {"sha256": _digest(target), "transcript": transcript.strip()}
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return target


def load_references(
    voice_dir: Path, engine: str, voice_ids: list[str] | None = None
) -> dict[str, VoiceReference]:
    """Load the references of the served voices; a missing or altered file is an error."""
    served = engine_voices(engine)
    required = [
        voice_id
        for voice_id in (default_voices(engine) if voice_ids is None else voice_ids)
        if served[voice_id].needs_reference
    ]
    if not required:
        return {}
    manifest = json.loads((voice_dir / MANIFEST_NAME).read_text(encoding="utf-8"))
    references = {}
    for voice_id in required:
        entry = manifest[voice_id]
        path = voice_dir / f"{voice_id}.wav"
        if _digest(path) != entry["sha256"] or not entry["transcript"]:
            raise ValueError("Voice reference mismatch; reinstall the reference")
        references[voice_id] = VoiceReference(path, entry["transcript"], entry["sha256"][:16])
    return references


def preset_version(voice: Voice) -> str:
    # The instruction is part of the voice: changing it must change the version.
    if not voice.preset_instruct:
        return PRESET_VERSION
    digest = hashlib.sha256(voice.preset_instruct.encode()).hexdigest()[:8]
    return f"{PRESET_VERSION}-{digest}"


def voice_versions(
    engine: str, references: dict[str, VoiceReference], voice_ids: list[str] | None = None
) -> dict[str, str]:
    served = engine_voices(engine)
    return {
        voice_id: references[voice_id].version
        if voice_id in references
        else preset_version(served[voice_id])
        for voice_id in (default_voices(engine) if voice_ids is None else voice_ids)
    }
