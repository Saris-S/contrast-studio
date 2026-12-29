"""Check the boundary between the development checkout and the packaged editor."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from contrast_studio.review import quality_control
from tools import package


class PackageTests(unittest.TestCase):
    def test_runtime_keeps_schemas_and_assets_but_omits_development_files(self):
        with TemporaryDirectory() as work:
            source = Path(work) / "runtime"
            target = Path(work) / "engine"
            data = source / "_internal"
            benchmark = data / "jsonschema/benchmarks/issue232/issue.json"
            schema = data / "jsonschema_specifications/schemas/draft.json"
            for fixture in (benchmark, schema):
                fixture.parent.mkdir(parents=True)
                fixture.write_text("{}", encoding="utf-8")
            package.copy_runtime(source, target)
            resources = target / "_internal"
            self.assertFalse((resources / "jsonschema/benchmarks").exists())
            self.assertFalse((resources / "web/jsconfig.json").exists())
            self.assertTrue((resources / "web/report.html").is_file())
            self.assertTrue((resources / "locales/strings.csv").is_file())
            self.assertTrue((target / schema.relative_to(source)).is_file())
            self.assertTrue(benchmark.is_file())

    def test_packaged_and_source_review_versions_agree(self):
        manifest = package.fingerprints()
        self.assertIn("contrast_studio/labs/sam_worker.py", manifest)
        self.assertFalse(any(path.startswith(("tests/", "tools/")) for path in manifest))
        selection = "media/engine timeline/projects review/quality_control"
        expected = quality_control.version(selection)
        with TemporaryDirectory() as work, patch.object(quality_control.e, "ROOT", Path(work)):
            receipt = Path(work) / "source-digests.json"
            receipt.write_text(json.dumps(manifest), encoding="utf-8")
            self.assertEqual(quality_control.version(selection), expected)
            manifest["contrast_studio/timeline/projects.py"] = "changed"
            receipt.write_text(json.dumps(manifest), encoding="utf-8")
            self.assertNotEqual(quality_control.version(selection), expected)
