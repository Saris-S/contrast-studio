"""Exercise the optional lab without a model installation, private footage or a GPU."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from contrast_studio.media import engine as e
from contrast_studio.timeline import modifiers
from contrast_studio.labs import sam_candidates
from contrast_studio.labs import sam_contours
from contrast_studio.labs import sam_lab
from contrast_studio.labs import sam_runtime
from contrast_studio.clients import studio
from contrast_studio.media.vision import cv2 as cv, np


class MaskLab(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        for obj, attr in ((e, "DATA"), (sam_runtime, "SETTINGS")):
            setting = patch.object(obj, attr, self.root)
            setting.start()
            self.addCleanup(setting.stop)
        self.body = dict(positions=[4, 5, 6], anchor=4, prompts=[
            dict(position=4, positive=[[.1, .2]], box=[.05, .06, .75, .9])])
        self.state = dict(revision=7, media_revision=4)

    def test_require_inclusion_and_validate_frame_and_coordinates(self):
        sam_lab.validate(self.body)
        for fields in (dict(positions=[]), dict(positions=[4, 4]), dict(anchor=5),
                       dict(positions=[4, True]), dict(positions=list(range(1, 123)))):
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                sam_lab.validate(dict(self.body, **fields))
        for fields in (dict(negative=[[.1, .3]]), dict(box=[.5, 0, .4, .6]),
                       dict(positive=[[.4, 1.01]]), dict(positive=[[False, 1]]),
                       dict(positive=[[.2, .4]] * 65), dict(box=[0, 0, 1, float("nan")])):
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                sam_lab.validate(dict(self.body, prompts=[dict(position=4, **fields)]))

    def test_no_model_or_stale_media_never_runs_process(self):
        with patch.object(sam_runtime, "runtime", return_value=None), patch.object(sam_runtime, "infer") as model:
            self.assertFalse(sam_lab.run(self.state, None, dict(mode="status"))["available"])
            for fields, reason in (({}, "unavailable"), (dict(media=3), "stale"), (dict(revision=8), "stale")):
                body = dict(self.body, **fields, runtime="ignored", interpreter="ignored")
                self.assertEqual(sam_lab.run(self.state, "p", body)["error"], reason)
            model.assert_not_called()

    def test_runtime_directory_must_be_absolute_and_user_controlled(self):
        with patch.dict("os.environ", {"STUDIO_SAM_HOME": "untrusted-project"}):
            self.assertIsNone(sam_runtime.runtime())
        with patch.dict("os.environ", {"STUDIO_SAM_HOME": ""}):
            (self.root / "lab.json").write_text("{}", encoding="utf-8")
            self.assertIsNone(sam_runtime.runtime())
            (self.root / "lab.json").write_text(json.dumps({"runtime": str(self.root)}), encoding="utf-8")
            self.assertIsNone(sam_runtime.runtime())

    def test_only_one_gpu_job_and_lock_released(self):
        with sam_runtime.reserve() as first:
            self.assertTrue(first)
            with sam_runtime.reserve() as other:
                self.assertFalse(other)
        with sam_runtime.reserve() as again:
            self.assertTrue(again)

    def test_components_holes_and_empty_predictions(self):
        binary = np.zeros((100, 100), np.uint8)
        binary[5:80, 5:60] = 255
        binary[15:30, 12:31] = 0
        binary[70:90, 77:95] = 255
        job = sam_lab.Job()
        frames = [dict(position=1, offset=0, positive=[[.84, .81]])]
        result = sam_contours.convert(frames, 0, lambda i: binary, job.checkpoint)
        self.assertEqual(result["frames"][0]["parts"], 2)
        self.assertLess(result["frames"][0]["fidelity"], .2)
        self.assertTrue(all(x > .7 for x, _ in result["options"]["mask"]["points"]))
        frames[0]["positive"] = [[.1, .1]]
        result = sam_contours.convert(frames, 0, lambda i: binary, job.checkpoint)
        self.assertEqual(result["frames"][0]["holes"], 1)
        binary.fill(0)
        result = sam_contours.convert(frames, 0, lambda i: binary, job.checkpoint)
        self.assertFalse(result["ok"])
        self.assertEqual(result["missing"], [1])
        self.assertNotIn("options", result)

    def test_final_contour_reports_prompt_conflicts_and_actual_raster_overlap(self):
        rectangle = np.zeros((104, 100), np.uint8)
        rectangle[6:100, 8:96] = 255
        rectangle[34:36, 34:36] = 0
        circle = np.zeros_like(rectangle)
        cv.circle(circle, (46, 46), 40, 255, -1)
        frames = [dict(position=4, offset=0, positive=[[.6, .6]], negative=[[34/99, 34/103]]),
                  dict(position=5, offset=1, positive=[[0, 0]])]
        images = [rectangle, circle]
        result = sam_contours.convert(frames, 0, images.__getitem__, sam_lab.Job().checkpoint)
        first, second = result["frames"]
        self.assertIn("holes", first["issues"])
        self.assertIn("spill", first["issues"])
        self.assertIn("miss", second["issues"])
        self.assertNotIn("miss", first["issues"])
        for i, item in enumerate(result["frames"]):
            polygon = dict(points=result["options"]["track"][str(i)])
            drawn = e.patch_matte(100, 104, polygon, 100) >= 128
            original = images[i] > 0
            expected = np.count_nonzero(drawn & original) / np.count_nonzero(drawn | original)
            self.assertEqual(item["fidelity"], round(expected, 5))

    def simulate(self, request, current=None, callback=None):
        def fake_frames(state, key, parts, body, work, render):
            rows = []
            for number in body["positions"]:
                path = work / f"{number}.png"
                path.write_bytes(e.encode(np.zeros((100, 100, 3), np.uint8), ".png"))
                rows.append(dict(number=number, reason="cut" if number == 5 else None,
                                 pos=number - 1, clip="slot/take", images=dict(result=str(path))))
            return dict(frames=rows)

        def fake_model(installation, work, inputs, checkpoint):
            self.assertEqual(len(inputs["paths"]), 2)
            self.assertEqual(inputs["prompts"][0]["index"], 0)
            if callback:
                callback()
            for index in range(2):
                checkpoint("tracking", index, 2)
                image = np.zeros((100, 100), np.uint8)
                if index:
                    cv.circle(image, (50, 50), 24, 255, -1)
                else:
                    image[20:70, 32:80] = 255
                (work / f"mask-{index}.png").write_bytes(e.encode(image, ".png"))
            return dict(ok=True, device="test")

        with (patch.object(studio, "state", return_value=current or self.state),
              patch.object(studio, "assembly_parts", return_value=[]),
              patch.object(sam_lab.frame_access, "inspect_frames", side_effect=fake_frames),
              patch.object(sam_runtime, "runtime", return_value="isolated"),
              patch.object(sam_runtime, "infer", side_effect=fake_model)):
            return sam_lab.run(self.state, "p", request)

    def test_hidden_columns_offsets_native_validation_and_simple_shape(self):
        result = self.simulate(dict(self.body, detail="both"))
        self.assertEqual(result["skipped"], [5])
        for version in (result, result["simple"]):
            options = version["options"]
            self.assertEqual(set(options["track"]), {"0", "2"})
            self.assertEqual(options["mask"]["points"], options["track"]["0"])
            self.assertLessEqual(len(options["mask"]["points"]), sam_contours.MAX_POINTS)
            modifiers.validate_contour(options, {}, 3)
        self.assertLessEqual(len(result["simple"]["options"]["mask"]["points"]),
                             len(result["options"]["mask"]["points"]))
        invalid = dict(self.body, anchor=5, prompts=[dict(position=5, positive=[[.5, .5]])])
        self.assertEqual(self.simulate(invalid)["error"], "hidden")
        self.assertEqual(self.simulate(self.body, dict(revision=8, media_revision=5))["error"], "stale")

    def test_cancel_is_scoped_and_never_returns_a_partial_track(self):
        ident = "a" * 32

        def stop():
            request = dict(mode="cancel", job=ident)
            self.assertFalse(sam_lab.run(self.state, "other", request)["running"])
            self.assertTrue(sam_lab.run(self.state, "p", request)["running"])

        result = self.simulate(dict(self.body, job=ident), callback=stop)
        self.assertEqual(result, dict(ok=False, error="cancelled"))
        self.assertFalse(sam_lab.run(self.state, "p", dict(mode="progress", job=ident))["running"])

    def test_compact_preview_is_pinned_and_resolved_before_normal_edits(self):
        result = self.simulate(dict(self.body, compact=True))
        self.assertIn("miss", result["check"][0]["issues"])
        self.assertNotIn("options", result)
        self.assertTrue(Path(result["sheets"][0]).is_file())
        token = result["samPreview"]
        options = dict(samPreview=token, mask=dict(feather=2), invert=True)
        cmd = dict(op="effect", chunks=result["chunks"], options=options)
        body = dict(commands=[cmd])
        native = sam_candidates.expand(self.state, "p", body)["commands"][0]["options"]
        self.assertEqual(native["mask"]["feather"], 2)
        self.assertTrue(native["invert"])
        self.assertNotIn("samPreview", native)
        self.assertEqual(options["samPreview"], token)
        modifiers.validate_contour(native, {}, 3)
        for state, project, ranges in ((self.state, "q", result["chunks"]),
                                       (dict(revision=8), "p", result["chunks"]),
                                       (self.state, "p", [["slot/take", 4, 6]])):
            with self.assertRaises(ValueError):
                sam_candidates.expand(state, project, dict(commands=[dict(cmd, chunks=ranges)]))
        (Path(result["sheets"][0]).parent / "contour.json").write_text("{}", encoding="utf-8")
        with self.assertRaises(ValueError):
            sam_candidates.expand(self.state, "p", body)
