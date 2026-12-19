"""Spot-check generated audio against its source text with Whisper (ADR 0111).

Reads a JSONL list of {key, slot, text, file}, transcribes each file with
faster-whisper (on CPU, or on an NVIDIA GPU with --device cuda) and Silero VAD,
and writes one JSONL verdict per item. Runs in its own Conda environment; it
never touches the business database or the TTS service.

Word pronunciation is flagged when the audio holds more than one speech segment
(trailing sounds) or Whisper hears another word; homophones listed in
homophones.json pass. A reading is flagged when a long run of words that are not
in the source is inserted, or speech continues well after the last source word.
"""

import argparse
import difflib
import json
import re
import sys
from pathlib import Path

SAMPLE_RATE = 16000
HOMOPHONES_PATH = Path(__file__).with_name("homophones.json")
# A run of this many inserted words in a reading is not a mishearing.
INSERTED_RUN_WORDS = 4
# Speech this long after the last source word is extra audio, not a pause.
TRAILING_SPEECH_SECONDS = 2.0


def tokens(text: str) -> list[str]:
    text = text.lower().replace("’", "'").replace("-", " ")
    return re.findall(r"[a-z0-9']+", text)


def load_homophones(path: Path = HOMOPHONES_PATH) -> dict[str, frozenset[str]]:
    """Groups of forms that pass for each other; a form may be several words ("of ford")."""
    groups = json.loads(path.read_text(encoding="utf-8"))
    table: dict[str, frozenset[str]] = {}
    for group in groups:
        members = frozenset(" ".join(tokens(word)) for word in group)
        for word in members:
            table[word] = table.get(word, frozenset()) | members
    return table


def word_verdict(
    text: str, heard: str, speech_segments: int, homophones: dict[str, frozenset[str]]
) -> list[str]:
    """Reasons a single-word clip is suspect; empty when it passes."""
    reasons = []
    if speech_segments > 1:
        reasons.append("extra_speech")
    expected, got = tokens(text), tokens(heard)
    if not got:
        reasons.append("no_speech_heard")
    elif got != expected:
        same_sound = " ".join(got) in homophones.get(" ".join(expected), frozenset())
        if not same_sound:
            reasons.append("misheard")
    return reasons


def reading_verdict(
    text: str, heard_words: list[tuple[str, float]], speech_end: float
) -> tuple[list[str], dict]:
    """Reasons a reading is suspect, plus the alignment details behind them.

    heard_words holds each recognized token with the time it ends.
    """
    expected = tokens(text)
    heard = [word for word, _ in heard_words]
    matcher = difflib.SequenceMatcher(a=expected, b=heard, autojunk=False)
    edits, inserted_runs, last_matched = 0, [], None
    for op, a0, a1, b0, b1 in matcher.get_opcodes():
        if op == "equal":
            last_matched = b1 - 1
            continue
        edits += max(a1 - a0, b1 - b0)
        extra = (b1 - b0) - (a1 - a0)
        if extra >= INSERTED_RUN_WORDS:
            inserted_runs.append(" ".join(heard[b0:b1]))
    last_source_end = heard_words[last_matched][1] if last_matched is not None else 0.0
    trailing = max(0.0, speech_end - last_source_end)
    reasons = []
    if inserted_runs:
        reasons.append("inserted_speech")
    if trailing > TRAILING_SPEECH_SECONDS:
        reasons.append("trailing_speech")
    details = {
        "wer": round(edits / max(len(expected), 1), 3),
        "insertedRuns": inserted_runs,
        "trailingSeconds": round(trailing, 2),
    }
    return reasons, details


def check(
    items: list[dict],
    model_name: str,
    homophones: dict[str, frozenset[str]],
    device: str = "cpu",
):
    from faster_whisper import WhisperModel, decode_audio
    from faster_whisper.vad import VadOptions, get_speech_timestamps

    compute_type = "float16" if device == "cuda" else "int8"
    model = WhisperModel(model_name, device=device, compute_type=compute_type)
    for item in items:
        audio = decode_audio(item["file"], sampling_rate=SAMPLE_RATE)
        speech = get_speech_timestamps(
            audio, VadOptions(min_silence_duration_ms=150, speech_pad_ms=30, threshold=0.5)
        )
        segments, _ = model.transcribe(
            audio,
            language="en",
            beam_size=5,
            temperature=0.0,
            condition_on_previous_text=False,
            word_timestamps=True,
            vad_filter=False,
        )
        segments = list(segments)
        heard_text = " ".join(segment.text.strip() for segment in segments)
        verdict = {
            "key": item["key"],
            "slot": item["slot"],
            "file": item["file"],
            "audioSeconds": round(len(audio) / SAMPLE_RATE, 2),
            "heard": heard_text,
            "speechSpans": [
                [round(span["start"] / SAMPLE_RATE, 2), round(span["end"] / SAMPLE_RATE, 2)]
                for span in speech
            ],
        }
        if item["slot"].startswith("word."):
            reasons = word_verdict(item["text"], heard_text, len(speech), homophones)
        else:
            heard_words = [
                (token, word.end)
                for segment in segments
                for word in segment.words or []
                for token in tokens(word.word)
            ]
            speech_end = speech[-1]["end"] / SAMPLE_RATE if speech else 0.0
            reasons, details = reading_verdict(item["text"], heard_words, speech_end)
            verdict.update(details)
        verdict["reasons"] = reasons
        verdict["flagged"] = bool(reasons)
        yield verdict


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("items", type=Path, help="JSONL of {key, slot, text, file}")
    parser.add_argument("--out", type=Path, help="verdict JSONL (default: <items>.verdicts.jsonl)")
    parser.add_argument("--model", default="small.en")
    parser.add_argument(
        "--device",
        default="cpu",
        choices=["cpu", "cuda"],
        help="cuda needs an NVIDIA GPU with the CUDA 12 cuBLAS and cuDNN 9 libraries",
    )
    args = parser.parse_args()
    out = args.out or args.items.with_suffix(".verdicts.jsonl")
    base = args.items.resolve().parent
    items = []
    for line in args.items.read_text(encoding="utf-8").splitlines():
        if line.strip():
            item = json.loads(line)
            item["file"] = str((base / item["file"]).resolve())
            items.append(item)
    homophones = load_homophones()
    flagged = 0
    with out.open("w", encoding="utf-8") as handle:
        for index, verdict in enumerate(check(items, args.model, homophones, args.device), start=1):
            handle.write(json.dumps(verdict, ensure_ascii=False) + "\n")
            handle.flush()
            if verdict["flagged"]:
                flagged += 1
                print(
                    f"[{index}/{len(items)}] FLAG {verdict['key']} {verdict['slot']}: "
                    f"{', '.join(verdict['reasons'])} | heard {verdict['heard'][:80]!r}",
                    flush=True,
                )
    print(f"{flagged} of {len(items)} flagged; verdicts in {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
