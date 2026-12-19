"""The single synthesis path shared by the HTTP worker and the offline preview."""

import random
from dataclasses import dataclass

import numpy as np

from tts_provider.text import prepare_text, split_paragraphs, split_text

# Between chunks of one paragraph, and the longer breath between paragraphs.
CHUNK_PAUSE_SECONDS = 0.25
PARAGRAPH_PAUSE_SECONDS = 0.6


class AudioDurationError(Exception):
    """The text produced no audio or more than the configured maximum."""


@dataclass(frozen=True)
class Chunk:
    text: str
    samples: int


@dataclass(frozen=True)
class Synthesis:
    waveform: np.ndarray
    sample_rate: int
    chunks: list[Chunk]


def synthesize(
    engine,
    text: str,
    voice_id: str,
    *,
    seed: int,
    chunk_characters: int,
    max_audio_seconds: int,
    whole: bool = False,
) -> Synthesis:
    import torch

    pieces: list[np.ndarray] = []
    chunks: list[Chunk] = []
    total_samples = 0
    sample_rate = 0
    # A title, and each paragraph after it, is spoken on its own and set apart by
    # a pause. Within a paragraph, long text is synthesized sentence by sentence.
    # Either way the caller receives one complete recording.
    for paragraph in split_paragraphs(prepare_text(text)):
        parts = [paragraph] if whole else split_text(paragraph, chunk_characters)
        for index, part in enumerate(parts):
            # Every chunk starts from the same random state, so a chunk's audio
            # does not depend on how many chunks came before it.
            torch.manual_seed(seed)
            np.random.seed(seed)
            random.seed(seed)
            with torch.inference_mode():
                waveform = np.asarray(engine.speak(part, voice_id), dtype=np.float32)
            sample_rate = engine.sample_rate
            if pieces:
                seconds = PARAGRAPH_PAUSE_SECONDS if index == 0 else CHUNK_PAUSE_SECONDS
                pause = np.zeros(round(seconds * sample_rate), dtype=np.float32)
                pieces.append(pause)
                total_samples += len(pause)
            pieces.append(waveform)
            chunks.append(Chunk(part, len(waveform)))
            total_samples += len(waveform)
            if total_samples > max_audio_seconds * sample_rate:
                raise AudioDurationError
    if total_samples == 0:
        raise AudioDurationError
    return Synthesis(np.concatenate(pieces), sample_rate, chunks)
