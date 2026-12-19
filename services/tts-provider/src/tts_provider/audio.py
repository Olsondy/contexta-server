import io
import subprocess

import imageio_ffmpeg
import numpy as np
import soundfile as sf


def encode_audio(
    waveform: np.ndarray, sample_rate: int, output_format: str, *, ffmpeg_exe: str | None = None
) -> bytes:
    if waveform.ndim != 1 or waveform.size == 0 or not np.isfinite(waveform).all():
        raise ValueError("Invalid waveform")
    buffer = io.BytesIO()
    sf.write(buffer, waveform, sample_rate, format="WAV", subtype="PCM_16")
    wav_bytes = buffer.getvalue()
    if output_format == "wav":
        return wav_bytes
    completed = subprocess.run(
        [
            ffmpeg_exe or imageio_ffmpeg.get_ffmpeg_exe(),
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-i",
            "pipe:0",
            "-map_metadata",
            "-1",
            "-codec:a",
            "libmp3lame",
            "-b:a",
            "128k",
            "-f",
            "mp3",
            "pipe:1",
        ],
        input=wav_bytes,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        timeout=30,
        check=True,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if not completed.stdout:
        raise ValueError("Empty audio encoding")
    return completed.stdout
