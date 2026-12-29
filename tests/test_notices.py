"""Offline release checks. Every negative test works on its own synthetic input."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from tools import notices
from tools.media import rebuild


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)

    def test_upstream_bytes_and_missing_crate_licenses(self):
        base = notices.ROOT / "licenses"
        catalog = json.loads((base / "catalog.json").read_text("utf-8"))
        expected = notices.locked_crates(notices.CARGO / "Cargo.lock")
        for crate, name in catalog["crates"].items():
            self.assertIn(crate, expected)
            self.assertIn(name, catalog["files"])
        for name, info in catalog["files"].items():
            self.assertTrue(info["origin"].startswith("https://"))
            rebuild.check(base / "upstream" / name, info["sha256"])

    def test_nested_and_alternate_notice_names(self):
        for path in ("LICENCE", "dragon4_LICENSE.txt", "Scintilla-License.txt", "pkg.dist-info/licenses/AUTHORS"):
            self.assertTrue(notices.notice_file(Path(path)))
        self.assertFalse(notices.notice_file(Path("packaging/licenses/_spdx.py")))

    def test_missing_and_blank_notices_fail(self):
        with patch.object(notices, "check_catalog", return_value={"files": {}}):
            inventory = notices.Inventory(self.root)
        blank = self.root / "LICENSE"
        blank.write_bytes(b" \r\n")
        for paths in ([], [blank]):
            with self.assertRaises(ValueError):
                inventory.add("example", "MIT", paths)

    def test_packaging_refuses_the_opencv_plugin(self):
        (self.root / "opencv_videoio_ffmpeg510_64.dll").write_bytes(b"plugin")
        with self.assertRaisesRegex(ValueError, "OpenCV"):
            notices.verify(self.root)

    def test_a_local_executable_needs_a_build_receipt(self):
        with self.assertRaisesRegex(ValueError, "sources"):
            rebuild.verify(self.root / "ffmpeg.exe", self.root)

    def test_wrong_binary_is_rejected_before_launch(self):
        binary = self.root / "ffmpeg.exe"
        binary.write_bytes(b"wrong")
        (self.root / rebuild.RECEIPT).write_text(json.dumps({"binary": "0" * 64}), encoding="utf-8")
        with patch.object(rebuild, "version") as launch:
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                rebuild.verify(binary, self.root)
            launch.assert_not_called()

    def test_no_download_without_opt_in(self):
        with patch.object(rebuild, "urlopen") as fetch:
            with self.assertRaises(FileNotFoundError):
                rebuild.prepare(self.root, self.root / "staging", False)
            fetch.assert_not_called()

    def test_external_codecs_require_review(self):
        extra = ("ffmpeg version 8.1.4 --enable-gpl --enable-version3 --enable-libx264 --enable-libdav1d "
                 "--enable-zlib --disable-autodetect --disable-network --enable-libexample")
        with (
            patch.object(rebuild, "version", return_value=extra),
            self.assertRaisesRegex(ValueError, "Untracked FFmpeg library"),
        ):
            rebuild.record(self.root / "ffmpeg.exe", self.root)

    def test_archive_and_recipe_mismatches_fail(self):
        original = self.root / "test.tar.gz"
        original.write_bytes(b"example")
        spec = {"test": {"file": original.name, "sha256": rebuild.sha(original)}}
        with patch.object(rebuild, "packages", return_value=spec):
            for name in (original.name, "build.sh", "sources.json", "rebuild.py"):
                stage = self.root / ("copy-" + name)
                rebuild.prepare(self.root, stage, False)
                (stage / name).write_bytes(b"changed")
                with self.assertRaisesRegex(ValueError, "SHA-256"):
                    rebuild.source_files(stage)


if __name__ == "__main__":
    unittest.main()
