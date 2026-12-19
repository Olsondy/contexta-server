"""Verify real synthesis in memory; save only aggregate evidence when requested."""

import argparse
import hashlib
import io
import json
import os
import time
import urllib.request
from datetime import UTC, datetime
from pathlib import Path

import numpy as np
import soundfile as sf


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="http://127.0.0.1:8808")
    parser.add_argument("--report", type=Path)
    parser.add_argument("--repeat", type=int, default=1)
    args = parser.parse_args()
    key = os.environ["TTS_API_KEY"]
    results = []
    samples = [
        ("en-us-neutral-v1", "Evidence.", "wav"),
        ("en-us-neutral-v1", "Analyze.", "mp3"),
        (
            "en-us-neutral-v1",
            "Evidence supports the conclusion. Researchers analyze the results.",
            "mp3",
        ),
    ]
    for _ in range(args.repeat):
        for voice, text, output_format in samples:
            started = time.monotonic()
            request = urllib.request.Request(
                args.url + "/v1/audio/speech",
                data=json.dumps({"text": text, "voice": voice, "format": output_format}).encode(),
                headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
            )
            with urllib.request.urlopen(request, timeout=210) as response:
                audio = response.read()
                assert response.status == 200 and len(audio) > 100
                waveform, sample_rate = sf.read(io.BytesIO(audio))
                assert waveform.ndim == 1 and len(waveform) > 0
                assert np.isfinite(waveform).all()
                assert sample_rate == int(response.headers["X-Audio-Sample-Rate"])
                assert (
                    abs(
                        len(waveform) / sample_rate * 1000
                        - int(response.headers["X-Audio-Duration-Ms"])
                    )
                    < 100
                )
                results.append(
                    {
                        "format": output_format,
                        "voice": voice,
                        "bytes": len(audio),
                        "durationMs": int(response.headers["X-Audio-Duration-Ms"]),
                        "elapsedMs": round((time.monotonic() - started) * 1000),
                        "audioSha256": hashlib.sha256(audio).hexdigest(),
                        "modelVersion": response.headers["X-Model-Version"],
                    }
                )
    report = {"verifiedAt": datetime.now(UTC).isoformat(), "results": results}
    print(json.dumps(report, indent=2))
    if args.report:
        args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
