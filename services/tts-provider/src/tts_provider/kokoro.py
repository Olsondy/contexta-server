"""Offline Kokoro inference for isolated words and English readings."""

import hashlib
import io
import json
import os
import re
from collections.abc import Iterator
from pathlib import Path

import numpy as np

from tts_provider import kokoro_phonetics, kokoro_spoken_text
from tts_provider.config import SERVICE_ROOT
from tts_provider.engines import GenerationLimitError
from tts_provider.model_files import MANIFEST_NAME as MODEL_MANIFEST_NAME
from tts_provider.model_files import verify_model
from tts_provider.text import is_lone_word
from tts_provider.voices import MANIFEST_NAME as VOICE_MANIFEST_NAME
from tts_provider.voices import VOICES, engine_voices

MODEL_REPO = "hexgrad/Kokoro-82M"
MODEL_WEIGHTS = "kokoro-v1_0.pth"
SPACY_MODEL = "en_core_web_sm"
SPACY_MODEL_VERSION = "3.8.0"
BUNDLED_VOICE_DIR = SERVICE_ROOT / "voices" / "kokoro"
SAMPLE_RATE = 24_000
SAMPLES_PER_FRAME = 600
MAX_PHONEMES = 510
LEAD_INS = (
    "Now, please repeat after me:",
    "Listen carefully.",
    "The next word is:",
    "Here is the word,",
)
WORD_SPEED = 1.0
WORD_PADDING_MS = (50, 100)
WORD_FADES_MS = (5, 40)
TAIL_THRESHOLD_DB = 38
ENERGY_WINDOW = 480
ENERGY_STEP = 120
TAIL_MARGIN = 6 * ENERGY_STEP
# Kokoro does not sample pronunciations, but its decoder generates excitation noise.
DECODER_SEED = 0
READING_SPEED = {"american": 0.955, "british": 1.0}
READING_TAKES = ((250, 1.0), (235, 0.985), (265, 1.015), (250, 0.97))
GROUP_PAUSE = 0.12
PARAGRAPH_PAUSE = 0.4
SENTENCE_END = re.compile(r"""[.!?…]+["'”’)]*(?=\s|$)""")
TITLE_END = re.compile(r"""[.!?…]+["'”’)]*$""")
CLAUSE_END = re.compile(r"""[,;:—]+["'”’)]*(?=\s|$)""")

REQUIRED_FILES = (
    "config.json",
    MODEL_WEIGHTS,
    *(
        f"voices/{voice.preset_speaker}.pt"
        for voice in engine_voices("kokoro").values()
        if voice.preset_speaker
    ),
)


class UnpronounceableTextError(ValueError):
    """The converter could not produce supported phonemes for the input."""


def _is_spoken(phonemes: str) -> bool:
    return any(character.isalpha() for character in phonemes)


def load_voice_packs(
    directory: Path, model_version: str, voice_ids: list[str]
) -> tuple[dict[str, bytes], dict[str, str]]:
    model_files = json.loads((directory / MODEL_MANIFEST_NAME).read_text(encoding="utf-8"))["files"]
    rule_versions = tuple(
        hashlib.sha256(Path(module.__file__).read_text(encoding="utf-8").encode()).hexdigest()
        for module in (kokoro_phonetics, kokoro_spoken_text)
    )
    settings = (
        LEAD_INS,
        WORD_SPEED,
        WORD_PADDING_MS,
        WORD_FADES_MS,
        TAIL_THRESHOLD_DB,
        ENERGY_WINDOW,
        ENERGY_STEP,
        TAIL_MARGIN,
        DECODER_SEED,
        READING_SPEED,
        READING_TAKES,
        GROUP_PAUSE,
        PARAGRAPH_PAUSE,
    )
    packs, versions = {}, {}
    for voice_id in voice_ids:
        voice = VOICES[voice_id]
        if voice.bundled_pack:
            manifest = json.loads(
                (BUNDLED_VOICE_DIR / VOICE_MANIFEST_NAME).read_text(encoding="utf-8")
            )
            path = BUNDLED_VOICE_DIR / f"{voice_id}.pt"
            expected = manifest[voice_id]["sha256"]
        else:
            filename = f"voices/{voice.preset_speaker}.pt"
            path = directory / filename
            expected = model_files[filename]
        data = path.read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        if digest != expected:
            raise ValueError(f"Kokoro voice pack integrity check failed: {voice_id}")
        packs[voice_id] = data
        versions[voice_id] = hashlib.sha256(
            json.dumps((model_version, voice_id, digest, rule_versions, settings)).encode()
        ).hexdigest()[:16]
    return packs, versions


def require_spacy_model() -> None:
    from importlib.metadata import PackageNotFoundError, version

    try:
        if version(SPACY_MODEL) == SPACY_MODEL_VERSION:
            return
    except PackageNotFoundError:
        pass
    raise RuntimeError(f"Install {SPACY_MODEL} {SPACY_MODEL_VERSION} before starting Kokoro")


def _split_after(text: str, boundary: re.Pattern) -> list[str]:
    parts = []
    start = 0
    for match in boundary.finditer(text):
        parts.append(text[start : match.end()].strip())
        start = match.end()
    if tail := text[start:].strip():
        parts.append(tail)
    return parts


class KokoroEngine:
    sample_rate = SAMPLE_RATE

    def __init__(self, config: dict):
        import torch

        root = Path(config["kokoro_model_dir"])
        voice_ids = config["voices"]
        self.model_version = verify_model(root, required=REQUIRED_FILES)
        packs, self.voice_versions = load_voice_packs(root, self.model_version, voice_ids)
        # Misaki otherwise tries to install this package when constructing its converter.
        require_spacy_model()
        from kokoro import KModel
        from misaki.en import G2P
        from misaki.espeak import EspeakFallback

        # Keep CUDA inference reproducible as well as fixing decoder noise per call.
        if config["device"] == "cuda:0":
            os.environ.setdefault("CUBLAS_WORKSPACE_CONFIG", ":4096:8")
        torch.use_deterministic_algorithms(True)
        self.model = (
            KModel(
                repo_id=MODEL_REPO,
                config=str(root / "config.json"),
                model=str(root / MODEL_WEIGHTS),
            )
            .eval()
            .to(config["device"])
        )
        self.converters = {}
        self.styles = {}
        for voice_id in voice_ids:
            voice = VOICES[voice_id]
            if voice.accent not in self.converters:
                british = voice.accent == "british"
                self.converters[voice.accent] = G2P(
                    british=british, fallback=EspeakFallback(british=british)
                )
            style = torch.load(io.BytesIO(packs[voice_id]), map_location="cpu", weights_only=True)
            if style.shape != (MAX_PHONEMES, 1, 256) or style.dtype != torch.float32:
                raise ValueError(f"Invalid Kokoro voice pack tensor: {voice_id}")
            self.styles[voice_id] = style

    def _phonemes(self, text: str, accent: str) -> str:
        phonemes, tokens = self.converters[accent](text, preprocess=False)
        phonemes = phonemes.strip()
        if any(phone not in self.model.vocab for phone in phonemes):
            raise UnpronounceableTextError
        if any(
            any(character.isalnum() for character in token.text)
            and not _is_spoken(token.phonemes or "")
            for token in tokens
        ):
            raise UnpronounceableTextError
        return phonemes

    def _infer(self, phonemes: str, voice_id: str, speed: float, *, durations: bool = False):
        import torch

        if not _is_spoken(phonemes):
            raise UnpronounceableTextError
        if len(phonemes) > MAX_PHONEMES:
            raise GenerationLimitError
        torch.manual_seed(DECODER_SEED)
        style = self.styles[voice_id][len(phonemes) - 1]
        return self.model(phonemes, style, speed, return_output=durations)

    def speak_parts(
        self, text: str, voice_id: str, take: int, phonetic: str | None
    ) -> Iterator[tuple[str, np.ndarray, float]]:
        accent = VOICES[voice_id].accent
        stripped = text.strip()
        if is_lone_word(stripped):
            yield stripped, self._word(stripped, voice_id, accent, take, phonetic), 0.0
            return

        limit, pace = READING_TAKES[take % len(READING_TAKES)]
        speed = READING_SPEED[accent] * pace
        for part, phones, pause in self._reading_groups(stripped, accent, limit):
            waveform = np.asarray(self._infer(phones, voice_id, speed).numpy(), dtype=np.float32)
            yield part, waveform, pause

    def _word(
        self, word: str, voice_id: str, accent: str, take: int, phonetic: str | None
    ) -> np.ndarray:
        lead = self._phonemes(LEAD_INS[take % len(LEAD_INS)], accent)
        supplied = (
            kokoro_phonetics.from_ipa(
                phonetic, american=accent == "american", vocabulary=self.model.vocab
            )
            if phonetic is not None
            else None
        )
        core = self._phonemes(word.capitalize() + ".", accent).removesuffix(".")
        if supplied is not None and (
            kokoro_phonetics.pronunciation_key(core) != kokoro_phonetics.pronunciation_key(supplied)
        ):
            core = supplied
        phonemes = f"{lead} {core}."
        result = self._infer(phonemes, voice_id, WORD_SPEED, durations=True)
        duration = result.pred_dur.tolist()
        waveform = np.asarray(result.audio.numpy(), dtype=np.float32)
        if len(duration) != len(phonemes) + 2 or waveform.ndim != 1 or not waveform.size:
            raise ValueError("Invalid Kokoro word alignment")

        # Durations include a leading and trailing special token. Search the closing
        # punctuation and space for the quiet point immediately before the word.
        before_punctuation = sum(duration[: len(lead)]) * SAMPLES_PER_FRAME
        word_start = sum(duration[: len(lead) + 2]) * SAMPLES_PER_FRAME
        word_end = sum(duration[: len(phonemes)]) * SAMPLES_PER_FRAME
        if not 0 <= before_punctuation < word_start < word_end < len(waveform):
            raise ValueError("Invalid Kokoro word alignment")
        energy = np.convolve(waveform**2, np.ones(ENERGY_WINDOW) / ENERGY_WINDOW, mode="same")
        positions = np.arange(before_punctuation, word_start + 1, ENERGY_STEP)
        start = int(positions[energy[positions].argmin()])
        peak = energy[word_start:word_end].max()
        if peak <= 0:
            raise UnpronounceableTextError
        threshold = peak * 10 ** (-TAIL_THRESHOLD_DB / 10)
        tail = np.flatnonzero(energy[word_end::ENERGY_STEP] <= threshold)
        end = word_end + int(tail[0]) * ENERGY_STEP + TAIL_MARGIN if tail.size else len(waveform)
        clip = waveform[start:end].copy()
        fade_in, fade_out = (min(len(clip), round(ms * SAMPLE_RATE / 1000)) for ms in WORD_FADES_MS)
        clip[:fade_in] *= np.linspace(0, 1, fade_in)
        clip[-fade_out:] *= np.linspace(1, 0, fade_out)
        return np.pad(clip, tuple(round(ms * SAMPLE_RATE / 1000) for ms in WORD_PADDING_MS))

    def _sentence_parts(self, text: str, accent: str, limit: int) -> Iterator[tuple[str, str]]:
        phonemes = self._phonemes(text, accent)
        if len(phonemes) <= limit:
            yield text, phonemes
            return
        # Keep contextual phonemes when a sentence or clause fits. An oversized
        # clause is split at word boundaries, retaining every word in order.
        for clause in _split_after(text, CLAUSE_END):
            phones = self._phonemes(clause, accent) if clause != text else phonemes
            if len(phones) <= limit:
                yield clause, phones
                continue
            for word in clause.split():
                phones = self._phonemes(word, accent)
                if len(phones) > MAX_PHONEMES:
                    raise GenerationLimitError
                yield word, phones

    def _reading_groups(
        self, text: str, accent: str, limit: int
    ) -> Iterator[tuple[str, str, float]]:
        paragraphs = [" ".join(line.split()) for line in text.splitlines() if line.strip()]
        # The current caller sends an unpunctuated title on its own line.
        title = ""
        if len(paragraphs) > 1 and not TITLE_END.search(paragraphs[0]):
            title = kokoro_spoken_text.normalize_reading(paragraphs.pop(0))
            if not TITLE_END.search(title):
                title += "."
        for index, paragraph in enumerate(paragraphs):
            parts = _split_after(kokoro_spoken_text.normalize_reading(paragraph), SENTENCE_END)
            pending_text, pending_phones = "", ""
            pause = PARAGRAPH_PAUSE if index else 0.0
            if index == 0 and title:
                parts.insert(0, title)
            for sentence in parts:
                for part, phones in self._sentence_parts(sentence, accent, limit):
                    # Allow the title and first body fragment to share a call up
                    # to the hard model cap.
                    cap = MAX_PHONEMES if pending_text == title and pending_text else limit
                    combined = " ".join(piece for piece in (pending_phones, phones) if piece)
                    if pending_text and len(combined) > cap:
                        yield pending_text, pending_phones, pause
                        pause = GROUP_PAUSE
                        pending_text, pending_phones = "", ""
                        combined = phones
                    pending_text = f"{pending_text} {part}".strip()
                    pending_phones = combined
            if pending_text:
                yield pending_text, pending_phones, pause
