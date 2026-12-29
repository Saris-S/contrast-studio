"""Exercise the actual packaged CLI, HTTP and MCP adapters on an isolated synthetic library."""
import argparse
import asyncio
import base64
import json
import os
import re
import subprocess
from http.cookiejar import CookieJar
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPCookieProcessor, ProxyHandler, Request, build_opener

from tools import notices
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


def check(ok, detail):
    if not ok:
        raise RuntimeError(detail)


class Window:
    """Use a private worker started by this test, never a user's active library."""
    def __init__(self, address):
        url = urlsplit(address)
        check(url.scheme == "http" and url.hostname == "127.0.0.1" and url.port, "Invalid local address")
        self.base = f"http://127.0.0.1:{url.port}"
        self.client = build_opener(ProxyHandler({}), HTTPCookieProcessor(CookieJar()))
        self.open(address)

    def open(self, url, body=None):
        data = json.dumps(body).encode() if body is not None else None
        headers = {"Origin": self.base, "Content-Type": "application/json", "X-Contrast-Studio": "1"}
        with self.client.open(Request(url, data, headers), timeout=30) as reply:
            return reply.read()

    def api(self, path, body=None):
        return json.loads(self.open(self.base + "/api/" + path, body))


async def exercise(ui, engine, folder):
    config = ui.api("settings")
    lib = folder / "library"
    connector = config["agent"]["mcpServers"]["contrast-studio"]
    check(Path(config["library"]).resolve() == lib, "Wrong test library")
    check(Path(connector["command"]).resolve() == engine, "Connection does not use this package")
    check(Path(connector["env"]["CONTRAST_DATA"]).resolve() == lib, "Connection points to another library")
    source = lib / "Inbox" / "Test scene.mp4"
    ffmpeg = engine.parent / "_internal" / "bin" / "ffmpeg.exe"
    await asyncio.to_thread(subprocess.run, [
        ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=128x192:r=25:d=0.6",
        "-pix_fmt", "yuv420p", "-c:v", "libx264", source
    ], check=True, timeout=30)

    def cli(*args):
        return json.loads(subprocess.check_output([engine, *args], cwd=folder, timeout=30))

    params = StdioServerParameters(**connector, cwd=folder)
    async with stdio_client(params) as (read, write), ClientSession(read, write) as mcp:
        server = await mcp.initialize()
        check(server.server_info.name == "Contrast Studio", "Unexpected server")

        async def tool(name, **args):
            result = await mcp.call_tool(name, args)
            check(not result.is_error, str(result.content)[:500])
            return result

        async def command(action, **args):
            result = await tool("contrast_command", action=action, **args)
            return result.structured_content

        async def pixels(project, **args):
            reply = await tool("contrast_frames", project=project, positions=[1, 2], width=0, **args)
            images = [base64.b64decode(item.data) for item in reply.content if item.type == "image"]
            check(len(images) == 2 and all(b.startswith(b"\x89PNG") for b in images), "Missing PNG frames")
            return images

        start = (await tool("contrast_start")).structured_content
        catalog = await command("catalog")
        check(catalog == cli("catalog") == ui.api("v1"), "Command catalog differs by transport")
        check(start["context"]["revision"] == 0, "Test library must be new")
        guides = {}
        for name in start["guides"]:
            guide = (await tool("contrast_guide", section=name)).content[0]
            if guide.type != "text":
                raise RuntimeError(f"Expected a text guide for {name}")
            guides[name] = guide.text
            check(len(guides[name]) > 200, f"Empty guide {name}")
        print(f"Shared commands {len(catalog['actions'])}, guides {len(guides)}", flush=True)
        examples = [json.loads(d) for d in re.findall(r"~~~json\s*(.*?)~~~", guides["examples"], re.DOTALL)]
        prepare = next(d["request"] for d in examples if d.get("action") == "prepare")
        data = await command("prepare", request=dict(prepare, clips=[str(source)], revision=0))
        key, clip = data["project"], data["clips"][0]["clip"]
        status = await command("sam-mask", project=key, request={"mode": "status"})
        check("sam-mask" in guides["masks"] and status["maxFrames"] > 0, "Missing lab guide or handler")
        check(status == ui.api("v1", {"action": "sam-mask", "project": key, "request": {"mode": "status"}}),
              "Agent and editor do not see the same mask lab")
        before = await pixels(key)
        cue = {"clip": clip, "label": "A marker", "first": 1, "last": 3, "kind": "range"}
        manual = {"action": "markers", "project": key, "request": {"upsert": [cue], "revision": data["revision"]}}
        update = ui.api("v1", manual)
        check((await command("markers", project=key)) == cli("markers", "-p", key) == update, "Marker mismatch")
        try:
            ui.api("v1", manual)
        except HTTPError as exc:
            check(exc.code == 400, "Unexpected response to a stale change")
        else:
            raise RuntimeError("The editor accepted an outdated write")

        body = next(d for d in examples if d.get("commands"))
        body["revision"] = update["revision"]
        body["commands"][0]["chunks"][0][0] = clip
        draft = await command("verify", project=key, request=body)
        check(draft["boundaries"]["checked"] == 1 and not draft["warnings"], "Unexpected edit boundary")
        sheet = await tool("contrast_sheet", path=draft["sheets"]["items"][0])
        check(any(c.type == "image" for c in sheet.content), "No preview sheet")
        check(before == await pixels(key), "Preview changed the project")
        saved = await command("batch", project=key, request=body)
        check(ui.api("state")["revision"] == saved["revision"], "The editor cannot see the edit")
        actual = await pixels(key)
        check(before[0] == actual[0] and before[1] != actual[1], "The change affected the wrong frame")
        review = await command("pass", project=key)
        materials = await command("materials", project=key, request={"reviewFile": review["reviewFile"]})
        check(materials["sheets"]["total"] > 0, "Missing review materials")
        output = await command("deliver", project=key)
        proof = output["verification"]
        check(proof["ok"] and proof["frames"] == 15 and Path(output["path"]).is_file(), "MP4 check failed")
        await pixels(key, view="export", sha256=proof["sha256"])
        package = await command("archive", project=key)
        restore = {"path": package["path"], "revision": saved["revision"]}
        ui.api("settings", {"access": "read"})
        refusal = await mcp.call_tool("contrast_command", {"action": "restore", "request": restore})
        check(refusal.is_error, "Read-only access failed")
        ui.api("settings", {"access": "edit"})
        clone = await command("restore", request=restore)
        check(clone["project"] != key and await pixels(clone["project"]) == actual, "Archive mismatch")
        print("PASS. CLI, editor, MCP, access changes, preview, export and archive agree.", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", type=Path, required=True, help="Unpacked application directory")
    parser.add_argument("--work", type=Path, required=True, help="New or empty test directory")
    args = parser.parse_args()
    folder = args.work.resolve()
    folder.mkdir(parents=True, exist_ok=True)
    if any(folder.iterdir()):
        parser.error("Use an empty --work directory")
    app = args.app.resolve()
    runtime = app / "engine" / "_internal"
    for extra in ("web/jsconfig.json", "jsonschema/benchmarks", "tests", "web/browser-check.js"):
        check(not (runtime / extra).exists(), f"Unexpected development file or folder: {extra}")
    check((runtime / "contrast_studio/labs/sam_worker.py").is_file(), "Missing Labs worker")
    notices.verify(app)
    print("PASS. License notices, source archives and packaged FFmpeg match.", flush=True)
    engine = app / "engine" / "contrast.exe"
    os.environ.update(CONTRAST_DATA=str(folder / "library"), TMP=str(folder), TEMP=str(folder))
    os.environ.pop("CONTRAST_FFMPEG", None)
    if os.name == "nt":
        root = os.environ["SystemRoot"]
        os.environ["PATH"] = os.pathsep.join([str(Path(root) / "System32"), root])
    with subprocess.Popen([engine, "serve", "--desktop", "--port", "0", "--parent", str(os.getpid())],
                          cwd=folder, stdout=subprocess.PIPE, encoding="utf-8") as worker:
        try:
            if worker.stdout is None:
                raise RuntimeError("The packaged editor did not open its startup channel")
            ui = Window(worker.stdout.readline().strip())
            asyncio.run(exercise(ui, engine, folder))
        finally:
            worker.terminate()
            worker.wait(timeout=10)


if __name__ == "__main__":
    main()
