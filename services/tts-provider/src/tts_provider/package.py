"""Fill a Contexta TTS export package with audio from a running provider."""

import argparse
import json
import os
import re
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

SCHEMA_VERSIONS = {"tts-export-package.v2", "tts-export-package.v3", "tts-export-package.v4"}
MANIFEST = "manifest.json"
SIGNATURE = "manifest.sig"
# Mirrors the business side's rule for where a slot's audio may sit in a package.
AUDIO_FILE = re.compile(
    r"audio/[a-z0-9]+(?:-[a-z0-9]+)*/"
    r"(?:pron/(?:us|uk)(?:-[a-f0-9]{64})?|v[1-9][0-9]*(?:-[1-9][0-9]*)?/"
    r"(?:pron/(?:us|uk)|reading/reading-[1-9][0-9]*|questions/question-[1-9][0-9]*))\.mp3"
)
ACCENTS = ("american", "british")


class PackageError(Exception):
    pass


def read_items(package: Path) -> tuple[bytes, bytes, list[dict]]:
    """Return the manifest and signature as stored, and one entry per audio slot."""
    try:
        with zipfile.ZipFile(package) as archive:
            manifest_bytes = archive.read(MANIFEST)
            signature = archive.read(SIGNATURE)
    except (OSError, KeyError, zipfile.BadZipFile):
        raise PackageError("Not a Contexta TTS export package") from None
    try:
        manifest = json.loads(manifest_bytes)
        if manifest["schemaVersion"] not in SCHEMA_VERSIONS:
            raise PackageError("Unsupported package version; expected v2, v3 or v4")
        items = [
            {
                **{key: item[key] for key in ("audioFile", "text", "accent")},
                **({"phonetic": item["phonetic"]} if "phonetic" in item else {}),
            }
            for entry in manifest["entries"]
            for item in entry["items"]
        ]
    except (ValueError, KeyError, TypeError):
        raise PackageError("The package manifest is not readable") from None
    files = [item["audioFile"] for item in items]
    if (
        not items
        or len(set(files)) != len(files)
        or any(not isinstance(file, str) or not AUDIO_FILE.fullmatch(file) for file in files)
        or any(item["accent"] not in ACCENTS or not isinstance(item["text"], str) for item in items)
        or any(
            item.get("phonetic") is not None and not isinstance(item["phonetic"], str)
            for item in items
        )
    ):
        raise PackageError("The package manifest is not readable")
    return manifest_bytes, signature, items


class Provider:
    def __init__(self, url: str, key: str, *, timeout: float = 300):
        self.url = url.rstrip("/")
        self.key = key
        self.timeout = timeout

    def _open(self, path: str, body: dict | None = None):
        request = urllib.request.Request(
            self.url + path,
            data=json.dumps(body).encode() if body is not None else None,
            headers={"Authorization": f"Bearer {self.key}", "Content-Type": "application/json"},
        )
        return urllib.request.urlopen(request, timeout=self.timeout)

    def voices(self) -> dict[str, list[str]]:
        with self._open("/v1/voices") as response:
            served = json.load(response)["voices"]
        return {
            accent: [voice["id"] for voice in served if voice["accent"] == accent]
            for accent in ACCENTS
        }

    def speak(
        self, text: str, voice: str, *, phonetic: str | None = None, retries: int = 20
    ) -> bytes:
        body = {"text": text, "voice": voice, "format": "mp3"}
        if phonetic is not None:
            body["phonetic"] = phonetic
        for _ in range(retries):
            try:
                with self._open("/v1/audio/speech", body) as response:
                    return response.read()
            except urllib.error.HTTPError as error:
                # Busy or reloading: the provider says when to come back.
                if error.code not in (429, 503):
                    raise
                time.sleep(float(error.headers.get("Retry-After") or 5))
        raise PackageError("The provider stayed busy")


def choose_voices(
    needed: set[str], served: dict[str, list[str]], chosen: dict[str, str | None]
) -> dict[str, str]:
    """Pick the voice for each accent the package needs; a sole served voice needs no flag."""
    result = {}
    for accent in sorted(needed):
        voice = chosen.get(accent)
        if voice is None and len(served[accent]) == 1:
            voice = served[accent][0]
        if voice not in served[accent]:
            available = ", ".join(served[accent]) or "none"
            raise PackageError(
                f"Choose a served voice with --voice-{accent} (available: {available})"
            )
        result[accent] = voice
    return result


def fill(package: Path, output: Path, provider: Provider, chosen: dict[str, str | None]) -> dict:
    """
    Write a copy of the package with one MP3 per audio slot.

    The manifest and its signature are copied byte for byte; the business side rejects a
    package whose manifest changed. Audio already in the output is kept, so an interrupted
    run continues where it stopped.
    """
    manifest_bytes, signature, items = read_items(package)
    voices = choose_voices({item["accent"] for item in items}, provider.voices(), chosen)
    if output.exists():
        if read_items(output)[0] != manifest_bytes:
            raise PackageError("The output file belongs to another package")
    else:
        with zipfile.ZipFile(output, "w", zipfile.ZIP_STORED) as archive:
            archive.writestr(MANIFEST, manifest_bytes)
            archive.writestr(SIGNATURE, signature)
    with zipfile.ZipFile(output) as archive:
        done = set(archive.namelist())
    summary = {"total": len(items), "written": 0, "kept": 0, "failed": []}
    for index, item in enumerate(items, 1):
        file = item["audioFile"]
        if file in done:
            summary["kept"] += 1
            continue
        try:
            phonetic = item.get("phonetic")
            audio = provider.speak(
                item["text"], voices[item["accent"]], **({"phonetic": phonetic} if phonetic else {})
            )
        except urllib.error.HTTPError as error:
            # Text the provider refuses is left out; the business side imports partial packages.
            if error.code != 422:
                raise
            summary["failed"].append(file)
            print(f"[{index}/{len(items)}] rejected {file}", flush=True)
            continue
        with zipfile.ZipFile(output, "a", zipfile.ZIP_STORED) as archive:
            archive.writestr(file, audio)
        summary["written"] += 1
        # Paths only: the texts being read never reach the console.
        print(f"[{index}/{len(items)}] {file}", flush=True)
    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path, help="ZIP exported from the admin console")
    parser.add_argument("--output", type=Path, help="Default: <package>-filled.zip")
    parser.add_argument("--url", default="http://127.0.0.1:8808")
    parser.add_argument("--voice-american", help="Voice ID for American English slots")
    parser.add_argument("--voice-british", help="Voice ID for British English slots")
    args = parser.parse_args()
    key = os.environ.get("TTS_API_KEY")
    if not key:
        parser.exit(1, "Set TTS_API_KEY to the provider's key\n")
    output = args.output or args.package.with_name(f"{args.package.stem}-filled.zip")
    try:
        summary = fill(
            args.package,
            output,
            Provider(args.url, key),
            {"american": args.voice_american, "british": args.voice_british},
        )
    except PackageError as error:
        parser.exit(1, f"{error}\n")
    except (urllib.error.URLError, OSError) as error:
        parser.exit(1, f"Could not reach the provider or write the package: {error}\n")
    print(
        f"{output}: {summary['written']} written, {summary['kept']} kept, "
        f"{len(summary['failed'])} rejected of {summary['total']}"
    )


if __name__ == "__main__":
    main()
