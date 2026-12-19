import io
import json
import urllib.error
import zipfile

import pytest

from tts_provider import package

MANIFEST = {
    "schemaVersion": "tts-export-package.v2",
    "entries": [
        {
            "revisionId": "22222222-2222-4222-8222-222222222222",
            "word": "plan",
            "revisionNumber": 3,
            "directory": "audio/plan/v3",
            "items": [
                {"accent": "american", "text": "plan", "audioFile": "audio/plan/v3/pron/us.mp3"},
                {
                    "accent": "american",
                    "text": "A secret reading.",
                    "audioFile": "audio/plan/v3/reading/reading-1.mp3",
                },
            ],
        }
    ],
}


class FakeProvider:
    def __init__(self, served=None, rejected=()):
        self.served = served or {"american": ["us-voice"], "british": []}
        self.rejected = rejected
        self.calls = []

    def voices(self):
        return self.served

    def speak(self, text, voice):
        if text in self.rejected:
            raise urllib.error.HTTPError("", 422, "", {}, io.BytesIO())
        self.calls.append((text, voice))
        return f"mp3:{text}".encode()


def write_package(path, manifest=MANIFEST):
    with zipfile.ZipFile(path, "w") as archive:
        # Deliberately not canonical JSON: the bytes must survive untouched.
        archive.writestr("manifest.json", json.dumps(manifest, indent=3) + "\n\n")
        archive.writestr("manifest.sig", "signature\n")
        archive.writestr("audio/", b"")
    return path


def test_fill_keeps_the_signed_manifest_and_writes_each_slot(tmp_path, capsys):
    source = write_package(tmp_path / "export.zip")
    output = tmp_path / "filled.zip"
    provider = FakeProvider()
    summary = package.fill(source, output, provider, {"american": None, "british": None})
    assert summary == {"total": 2, "written": 2, "kept": 0, "failed": []}
    assert provider.calls == [("plan", "us-voice"), ("A secret reading.", "us-voice")]
    with zipfile.ZipFile(source) as before, zipfile.ZipFile(output) as after:
        assert after.read("manifest.json") == before.read("manifest.json")
        assert after.read("manifest.sig") == before.read("manifest.sig")
        assert after.read("audio/plan/v3/pron/us.mp3") == b"mp3:plan"
        assert sorted(after.namelist()) == [
            "audio/plan/v3/pron/us.mp3",
            "audio/plan/v3/reading/reading-1.mp3",
            "manifest.json",
            "manifest.sig",
        ]
    assert "secret" not in capsys.readouterr().out


def test_fill_resumes_and_leaves_out_text_the_provider_refuses(tmp_path):
    source = write_package(tmp_path / "export.zip")
    output = tmp_path / "filled.zip"
    first = package.fill(
        source,
        output,
        FakeProvider(rejected=("A secret reading.",)),
        {"american": None, "british": None},
    )
    assert first["written"] == 1
    assert first["failed"] == ["audio/plan/v3/reading/reading-1.mp3"]
    provider = FakeProvider()
    second = package.fill(source, output, provider, {"american": None, "british": None})
    assert second == {"total": 2, "written": 1, "kept": 1, "failed": []}
    assert provider.calls == [("A secret reading.", "us-voice")]


def test_fill_needs_an_explicit_voice_unless_one_is_served(tmp_path):
    source = write_package(tmp_path / "export.zip")
    served = {"american": ["a", "b"], "british": []}
    with pytest.raises(package.PackageError, match="--voice-american"):
        package.fill(source, tmp_path / "out.zip", FakeProvider(served), {"american": None})
    provider = FakeProvider(served)
    package.fill(source, tmp_path / "out.zip", provider, {"american": "b"})
    assert {voice for _, voice in provider.calls} == {"b"}


@pytest.mark.parametrize(
    "change",
    [
        {"schemaVersion": "tts-export-package.v1"},
        {"entries": []},
        {"entries": [{"items": [{"accent": "american", "text": "x", "audioFile": "../x.mp3"}]}]},
    ],
)
def test_fill_rejects_packages_it_does_not_understand(tmp_path, change):
    source = write_package(tmp_path / "export.zip", {**MANIFEST, **change})
    with pytest.raises(package.PackageError):
        package.fill(source, tmp_path / "out.zip", FakeProvider(), {})


def test_fill_refuses_an_output_from_another_package(tmp_path):
    source = write_package(tmp_path / "export.zip")
    other = {**MANIFEST, "entries": [{**MANIFEST["entries"][0], "word": "other"}]}
    output = write_package(tmp_path / "out.zip", other)
    with pytest.raises(package.PackageError, match="another package"):
        package.fill(source, output, FakeProvider(), {})
