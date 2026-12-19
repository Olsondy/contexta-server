"""Save what the running service synthesizes, for listening tests.

Audio goes through the same HTTP path as production, so every .env setting and
voice definition applies. Files are written only to the chosen output folder.
"""

import argparse
import json
import os
import re
import time
import urllib.error
import urllib.request
from pathlib import Path

# The same sample files the offline preview and voice design read.
SAMPLE_DIR = Path(__file__).resolve().parents[1] / "src" / "tts_provider" / "samples"
SAMPLES = ("short", "long", "homograph")


def sample_text(sample: str) -> str:
    return (SAMPLE_DIR / f"{sample}_en.txt").read_text(encoding="utf-8").strip()


def request(url: str, key: str, payload: dict | None = None):
    data = json.dumps(payload).encode() if payload is not None else None
    return urllib.request.urlopen(
        urllib.request.Request(
            url,
            data=data,
            headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
        ),
        timeout=300,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--url", default="http://127.0.0.1:8808")
    parser.add_argument("--voice", action="append", help="Voice ID; repeat to compare voices")
    parser.add_argument(
        "--sample", action="append", choices=SAMPLES, help="Packaged sample; default is all of them"
    )
    parser.add_argument("--text", action="append", help="Text to speak; repeat for more")
    parser.add_argument("--text-file", type=Path, help="UTF-8 file with one text per line")
    parser.add_argument("--repeat", type=int, default=1, help="Synthesize each text this often")
    parser.add_argument("--output-dir", type=Path, default=Path("audition"))
    args = parser.parse_args()
    key = os.environ["TTS_API_KEY"]

    texts = list(args.text or [])
    if args.text_file:
        lines = args.text_file.read_text(encoding="utf-8").splitlines()
        texts += [line.strip() for line in lines if line.strip()]
    samples = args.sample or ([] if texts else list(SAMPLES))
    texts = [sample_text(sample) for sample in samples] + texts
    with request(args.url + "/v1/voices", key) as response:
        available = [voice["id"] for voice in json.load(response)["voices"]]
    voices = args.voice or available
    args.output_dir.mkdir(parents=True, exist_ok=True)

    for voice in voices:
        for index, text in enumerate(texts, start=1):
            for attempt in range(1, args.repeat + 1):
                started = time.monotonic()
                try:
                    with request(
                        args.url + "/v1/audio/speech",
                        key,
                        {"text": text, "voice": voice, "format": "mp3"},
                    ) as response:
                        audio = response.read()
                        duration_ms = int(response.headers["X-Audio-Duration-Ms"])
                except urllib.error.HTTPError as error:
                    print(
                        f"{voice} #{index}: failed with HTTP {error.code} {error.read().decode()}"
                    )
                    continue
                suffix = f"-r{attempt}" if args.repeat > 1 else ""
                target = args.output_dir / f"{voice}-{index:02d}{suffix}.mp3"
                target.write_bytes(audio)
                words = len(re.findall(r"[A-Za-z']+", text))
                print(
                    f"{target.name}: {duration_ms / 1000:.1f}s, "
                    f"{words / (duration_ms / 1000):.1f} words/s, "
                    f"{round((time.monotonic() - started) * 1000)}ms to synthesize"
                )


if __name__ == "__main__":
    main()
