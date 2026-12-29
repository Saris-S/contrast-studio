"""Check the real API boundary using synthetic, disposable media."""
import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
import re
import shutil
import subprocess
import unicodedata
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from contrast_studio.workspace import activity
from contrast_studio.clients import agent
from contrast_studio import api
from contrast_studio.media import engine as e
from contrast_studio.clients import http_adapter
from contrast_studio.workspace import settings
from contrast_studio.clients import studio
from contrast_studio.fingerprints import source_digest
from tests.test_workflow import CommandFixture


class Integration(CommandFixture):
    def setUp(self):
        super().setUp()
        settings.initialize()
        self.source = e.DATA / "Inbox" / "test scene.mp4"
        shutil.copyfile(self.out / "source.mp4", self.source)
        self.session = agent.Session()

    def prepare(self, sequence=False):
        request = dict(revision=studio.state()["revision"], name="Travel",
                       clips=[str(self.source)] * (2 if sequence else 1))
        return self.session.command("prepare", request=request)["project"]

    def test_review_fingerprints_survive_windows_checkout(self):
        path = self.out / "sample.py"
        path.write_bytes(b"result = 1\r\n")
        original = source_digest(path)
        path.write_bytes(b"result = 1\n")
        self.assertEqual(source_digest(path), original)
        path.write_bytes(b"result = 2\n")
        self.assertNotEqual(source_digest(path), original)

    def test_scope_keeps_private_library_data_out_of_shared_folders(self):
        for folder in (e.DATA, e.DATA.parent, e.DATA / "clips"):
            folder.mkdir(parents=True, exist_ok=True)
            with self.assertRaises(ValueError):
                settings.authorize_folder(folder)
        shared = self.out / "shared"
        shared.mkdir()
        settings.authorize_folder(shared)
        self.assertIn(shared, self.session.roots())
        settings.update({"remove": str(shared)})
        self.assertNotIn(shared, self.session.roots())

    def test_scoped_permissions_and_revisions(self):
        key = self.prepare()
        self.assertEqual(self.session.command("resume", key), api.call("resume", key))
        with self.assertRaises(PermissionError):
            self.session.command("prepare", request={"clips": [str(self.out / "source.mp4")]})
        with self.assertRaises(PermissionError):
            self.session.command("render", key, folder=str(self.out))
        settings.update({"access": "read"})
        current = studio.state()["revision"]
        with self.assertRaises(PermissionError):
            self.session.command("timeline", key, {"revision": current, "command": {"op": "add"}})
        self.assertEqual(self.session.command("frames", key, {"positions": [3]})["revision"], current)
        settings.update({"access": "off"})
        with self.assertRaises(PermissionError):
            self.session.start()
        settings.update({"access": "edit"})
        with self.assertRaises(ValueError):
            self.session.command("prepare", request={"revision": current - 1, "clips": [str(self.source)]})
        self.assertEqual(studio.state()["revision"], current)

    def test_portable_sequence_restored_twice(self):
        key = self.prepare(True)
        data = studio.state()
        part = studio.projects.segments(data, key)[0]["key"]
        clip = part + "/" + data["takes"][part]["asset"]
        api.call("markers", key, dict(revision=data["revision"], note="Highlight",
                 upsert=[dict(clip=clip, first=2, last=3, label="Main event")]))
        body = {"positions": [2, 12], "views": ["result"]}
        def pixels(project):
            return [e.digest(Path(row["images"]["result"])) for row in api.call("frames", project, body)["frames"]]
        expected = pixels(key)
        packed = self.session.command("archive", key)
        self.assertEqual(packed["assets"], 1)
        with ZipFile(packed["path"]) as archive:
            embedded = json.loads(archive.read("project.json"))
            self.assertNotIn("primary", embedded["data"]["slots"])
            self.assertNotIn("history", embedded["data"])
        for library in (e.DATA, self.out / "new library"):
            with patch.object(e, "DATA", library):
                studio.metadata.cache_clear()
                restored = api.call("restore", body=dict(revision=studio.state()["revision"], path=packed["path"]))
                new = restored["project"]
                self.assertNotEqual(key, new)
                self.assertEqual(pixels(new), expected)
                self.assertEqual(api.call("markers", new)["events"][0]["label"], "Main event")
        with ZipFile(packed["path"], "a") as bad:
            bad.writestr("../test.txt", b"unexpected")
        prior = studio.state()
        with self.assertRaises(ValueError):
            api.call("restore", body=dict(revision=prior["revision"], path=packed["path"]))
        self.assertEqual(studio.state(), prior)

    def test_portable_media_scope_and_processing_history(self):
        original = self.clip.split("/")[1]
        processed = e.DATA / "Inbox" / "processed.mp4"
        subprocess.run([str(e.FF), "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=96x128:r=8:d=0.5",
                        str(processed)], check=True)
        version = self.session.command("resource", request=dict(revision=studio.state()["revision"],
                    kind="video", path=str(processed), parent=original, filters="Trim source"))
        asset = version["imported_asset"]
        data = self.session.command("prepare", request=dict(clips=[dict(asset=asset)], name="Processed",
                                    revision=version["revision"]))
        project, clip = data["project"], data["clips"][0]["clip"]
        private_image = e.store_image(e.np.full((48, 48, 3), 123, e.np.uint8))
        cue = dict(clip=clip, first=1, last=1, label=private_image, value=project,
                   metadata={"image": private_image, "id": project})
        self.session.command("markers", project, dict(revision=data["revision"], note="Highlight", upsert=[cue]))
        packed = self.session.command("archive", project)
        with ZipFile(packed["path"]) as archive:
            self.assertEqual(set(archive.namelist()), {"project.json", "video/" + asset, "video/" + original})
        with patch.object(e, "DATA", self.out / "incoming"):
            studio.metadata.cache_clear()
            new = api.call("restore", body=dict(revision=0, path=packed["path"]))["project"]
            resources = studio.projects.resources(studio.state())
            self.assertIn(resources[asset]["processing"]["parent"], resources)
            marker = api.call("markers", new)["events"][0]
            self.assertEqual(marker["value"], project)
            self.assertEqual(marker["metadata"], cue["metadata"])

    def test_portable_archive_includes_color_maps_and_replacement_pixels(self):
        project = self.prepare()
        clip = project + "/" + studio.state()["slots"][project]
        def call(action, **fields):
            return self.session.command(action, project, {**fields, "revision": studio.state()["revision"]})
        image = e.DATA / "Inbox" / "drawing.png"
        image.write_bytes(e.encode(e.np.full((100, 100, 3), 80, e.np.uint8), ".png"))
        asset = call("resource", kind="art", path=str(image))["imported_asset"]
        call("picture-source", i=3, asset=asset, note="Replace the drawing")
        info = call("color-map", base=[project, 0], reference=[project, 1], kind="lightmap", radius=6)
        cmd = dict(op="effect", kind="lightmap", chunks=[[clip, 0, 4]],
                   options={"map": info["map"]}, keys=[dict(at=0, ease="linear", values=[50])])
        call("batch", name="Match light", note="Keep exposure stable", strict=False, commands=[cmd])
        def result(key):
            rows = api.call("frames", key, {"positions": [1, 4], "views": ["result"]})["frames"]
            return [Path(r["images"]["result"]).read_bytes() for r in rows]
        expected = result(project)
        packed = call("archive")
        with ZipFile(packed["path"]) as archive:
            self.assertIn("color_maps/" + info["map"], archive.namelist())
            self.assertIn("images/" + asset, archive.namelist())
        with patch.object(e, "DATA", self.out / "fresh"):
            studio.metadata.cache_clear()
            self.assertEqual(result(api.call("restore", body=dict(revision=0, path=packed["path"]))["project"]),
                             expected)

    def test_job_safe_point_and_recovery(self):
        key = self.prepare()
        revision = studio.state()["revision"]
        self.assertEqual(e.read(e.DATA / "workspace.previous.json")["revision"], revision - 1)
        with self.assertRaises(activity.Cancelled):
            with activity.observe(key, "batch", {}):
                activity.checkpoint(1, 3, "Compare edits")
                job = api.call("activity", key)["tasks"][0]
                self.assertEqual(job["completed"], 1)
                api.call("cancel", key, {"id": job["id"]})
                studio.commit(studio.state(), "Never saved")
        self.assertEqual(studio.state()["revision"], revision)
        self.assertEqual(api.call("activity", key)["last"]["status"], "cancelled")

    def test_mcp(self):
        asyncio.run(self.client())

    def test_read_tools_match_the_window_and_preserve_the_snapshot(self):
        key = self.prepare()
        before = studio.state()
        source = before["revision"]
        window = SimpleNamespace(obj=lambda result: result, reply=lambda blob, mime: blob)
        cases = {
            "traces": {}, "review-spots": {}, "seams": {}, "pixel-audit": {"percent": 5.0},
            "pixel-mask": {"target": 3}, "importance": {}, "curve-scope": {"first": 2, "last": 3},
            "transition-preview": {"first": 2, "last": 3}, "motion": {"methods": ["lk"], "width": 144},
            "candidates": {"first": 3, "last": 4}, "audition": {"first": 2, "last": 3},
            "track": {"target": 4, "radius": 2},
        }
        paths = {v: k for k, v in http_adapter.INSPECTION_PATHS.items()}
        for action, request in cases.items():
            with self.subTest(action=action):
                query = {k: ",".join(v) if isinstance(v, list) else str(v) for k, v in request.items()}
                query.update(project=key, rev=str(source))
                result = http_adapter.inspection(window, paths[action], query, before)
                reply = self.session.command(action, key, dict(request, revision=source))
                if action == "pixel-mask":
                    self.assertEqual(result, Path(reply["path"]).read_bytes())
                    continue
                if action == "candidates":
                    # The cost of the search is diagnostic. Its chosen frames and scores must match.
                    for record in (result, reply):
                        elapsed = record.pop("milliseconds")
                        self.assertIsInstance(elapsed, int)
                        self.assertGreaterEqual(elapsed, 0)
                if action in ("traces", "seams"):
                    reply = reply["rows" if action == "traces" else "joins"]
                self.assertEqual(json.dumps(result, sort_keys=True, allow_nan=False),
                                 json.dumps(reply, sort_keys=True, allow_nan=False))
        args = dict(kind="opacity", count=5, keys=[dict(at=0, ease="linear", values=[100]),
                                                    dict(at=4, ease="linear", values=[0])])
        self.assertEqual(self.session.command("key-samples", request=args)["samples"][2], [50])
        self.assertEqual(studio.state(), before)

    def test_catalog_matches_access_checks(self):
        catalog = api.catalog()["actions"]
        for name in ("deliver", "render", "restore", "verify-export", "color-map", "cancel"):
            self.assertEqual(catalog[name]["access"], "write")
        self.assertEqual(catalog["assess"]["actor"], "ai")
        self.assertEqual(catalog["accept"]["actor"], "human")
        self.assertFalse(catalog["cancel"]["revisionRequired"])
        self.assertTrue(catalog["marker-export"]["revisionRequired"])
        with self.assertRaises(PermissionError):
            self.session.command("accept", request={"revision": 0})

    def test_agent_measurement_uses_the_same_revision_as_the_editor(self):
        key = self.prepare()
        call = self.session.command
        state = call("inspect", key)
        request = dict(revision=state["revision"], preset=dict(enabled=True, values=[3, 6, 90]))
        automatic = call("noise-check", key, request)
        explicit = call("noise-check", key, dict(request, media=state["mediaRevision"]))
        self.assertEqual(explicit, automatic)
        with self.assertRaises(ValueError):
            call("noise-check", key, dict(request, revision=state["revision"] - 1))

    def test_agent_guides_and_example_are_executable(self):
        sections = {name: agent.guide(name) for name in agent.GUIDES}
        for guides in agent.TASKS.values():
            self.assertTrue(set(guides) <= sections.keys())
        for action, spec in api.catalog()["actions"].items():
            self.assertIn(spec["guide"], sections)
            self.assertIn(action, " ".join(sections.values()))
        examples = {}
        for name, section in sections.items():
            self.assertFalse(any("CYRILLIC" in unicodedata.name(ch, "") for ch in section))
            examples[name] = [json.loads(data) for data in re.findall(r"~~~json\n(.*?)\n~~~", section, re.S)]
        prepare, change, note = examples["examples"]
        call = self.session.command
        request = prepare["request"]
        request.update(revision=studio.state()["revision"], clips=[str(self.source)])
        info = call(prepare["action"], request=request)
        key = info["project"]
        change["revision"] = info["revision"]
        change["commands"][0]["chunks"][0][0] = info["clips"][0]["clip"]
        check = call("verify", key, change)
        self.assertEqual(studio.state()["revision"], info["revision"])
        self.assertTrue(check["sheets"]["items"])
        self.assertEqual(check["boundaries"], dict(checked=1, unchecked=[], required=True))
        self.assertFalse(check["warnings"])
        updated = call("batch", key, change)
        self.assertGreater(updated["revision"], info["revision"])
        note["revision"] = updated["revision"]
        call("note", key, note)
        self.assertEqual(self.session.start(key)["context"]["openReviewCount"], 1)

    def test_paged_review_and_decoded_export(self):
        key = self.prepare(True)
        call = self.session.command
        review = call("pass", key)
        self.assertTrue(review["sheets"]["items"])
        data = call("materials", key, {"reviewFile": review["reviewFile"], "limit": 1})
        self.assertEqual(len(data["sheets"]["items"]), 1)
        self.assertEqual(review["reviewStamp"], data["receipt"]["stamp"])
        findings = call("findings", key, {"all": True, "limit": 2})
        self.assertEqual(len(findings["items"]), 2)
        self.assertEqual(findings["nextOffset"], 2)
        rendered = call("deliver", key)
        digest = rendered["verification"]["sha256"]
        request = dict(address="output", positions=[3, 1, 2, 1], views=["export"], width=0, sha256=digest)
        images = call("frames", key, request)
        self.assertEqual(images["sha256"], digest)
        self.assertEqual([row["output"] for row in images["frames"]], [3, 1, 2, 1])
        self.assertLess(images["frames"][1]["pts"], images["frames"][0]["pts"])
        self.assertTrue(Path(images["frames"][0]["images"]["export"]).is_file())
        with self.assertRaisesRegex(ValueError, "changed"):
            call("frames", key, dict(request, sha256="stale"))
        with self.assertRaises(ValueError):
            call("frames", key, dict(request, positions=[0]))

    async def client(self):
        from mcp import ClientSession, StdioServerParameters
        from mcp.client.stdio import stdio_client
        config = settings.agent_command()["mcpServers"]["contrast-studio"]
        config["env"]["CONTRAST_FFMPEG"] = str(e.FF)
        params = StdioServerParameters(**config)
        async with stdio_client(params) as (read, write), ClientSession(read, write) as client:
            info = await client.initialize()
            self.assertEqual(info.server_info.name, "Contrast Studio")
            self.assertIn("contrast_start", {item.name for item in (await client.list_tools()).tools})
            catalog = await client.read_resource("contrast://studio/catalog")
            description = getattr(catalog.contents[0], "text", None)
            if not isinstance(description, str):
                self.fail("Expected the command catalog as JSON text")
            self.assertEqual(json.loads(description), api.catalog())
            start = await client.call_tool("contrast_start", {})
            self.assertFalse(start.is_error, start.content)
            revision = start.structured_content["context"]["revision"]
            imported = await client.call_tool("contrast_command", {"action": "prepare", "request":
                {"clips": [str(self.source)], "name": "New clip", "revision": revision}})
            self.assertFalse(imported.is_error, imported.content)
            key = imported.structured_content["project"]
            self.assertIn(key, studio.state()["slots"])
            images = await client.call_tool("contrast_frames", {"project": key, "positions": [2], "width": 0})
            self.assertFalse(images.is_error, images.content)
            import base64
            png = next(item for item in images.content if item.type == "image")
            command = api.call("frames", key, {"positions": [2], "views": ["result"]})
            self.assertEqual(base64.b64decode(png.data), Path(command["frames"][0]["images"]["result"]).read_bytes())
            settings.update({"access": "read"})
            denied = await client.call_tool("contrast_command", {"action": "undo", "project": key,
                                              "request": {"revision": studio.state()["revision"]}})
            self.assertTrue(denied.is_error)
            reason = denied.content[0]
            if reason.type != "text":
                self.fail("Expected a text explanation of denied access")
            self.assertIn("inspection only", reason.text)


if __name__ == "__main__":
    unittest.main()
