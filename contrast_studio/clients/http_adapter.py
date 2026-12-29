"""Local-only HTTP adapters. File selections are resolved by the native UI."""
import json
import secrets
from http.cookies import SimpleCookie
from pathlib import Path
from typing import Any
import subprocess
import sys
import tempfile

from contrast_studio import api
from contrast_studio.workspace import decisions
from contrast_studio.media import engine as e
from contrast_studio.workspace import localization
from contrast_studio.workspace import settings
from contrast_studio.clients import studio


def choose(kind, title):
    prefix = [sys.executable]
    if not getattr(sys, "frozen", False):
        prefix += ["-B", str(e.ROOT / "application.py")]
    label = localization.dictionary(localization.locale())[title]
    result = subprocess.run([*prefix, "choose", kind, label], capture_output=True, encoding="utf-8",
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if result.returncode:
        raise ValueError("The native file picker could not be opened")
    return json.loads(result.stdout)


def allow(handler, url, query):
    """Desktop sessions use a random first-navigation token and a host-only cookie."""
    if handler.headers.get("Sec-Fetch-Site") == "cross-site":
        raise ValueError("Use the local editor to make this request")
    token = getattr(handler.server, "secret", None)
    if token is None:
        return True
    name = "contrast_" + str(handler.server.server_port)
    if url.path == "/" and secrets.compare_digest(query.get("open", ""), token):
        handler.send_response(303)
        handler.send_header("Location", "/")
        handler.send_header("Cache-Control", "no-store")
        handler.send_header("Referrer-Policy", "no-referrer")
        handler.send_header("Set-Cookie", f"{name}={token}; Path=/; SameSite=Strict; HttpOnly")
        handler.end_headers()
        return False
    cookies = SimpleCookie(handler.headers.get("Cookie", ""))
    if name not in cookies or not secrets.compare_digest(cookies[name].value, token):
        raise ValueError("Open the editor from the desktop application")
    return True


def request(handler):
    size = int(handler.headers.get("Content-Length", "0"))
    if size < 0 or size > 4 << 20:
        raise ValueError("The request is too large")
    body = json.loads(handler.rfile.read(size) or b"{}")
    if not isinstance(body, dict):
        raise ValueError("Supply a JSON object")
    return body


def settings_route(handler, path, post):
    if not post:
        if path == "/api/settings":
            return handler.obj(settings.info())
        if path == "/api/v1":
            return handler.obj(api.catalog())
        raise ValueError("Unknown request")
    body = request(handler)
    if path == "/api/settings":
        settings.update(body)
        return handler.obj(settings.info())
    if path == "/api/authorize":
        folder = choose("folder", "dialog.share")
        if folder:
            settings.authorize_folder(folder)
        return handler.obj(settings.info())
    action = body.get("action")
    project = body.get("project")
    data = body.get("request", {})
    if not isinstance(data, dict):
        raise ValueError("Check the command fields")
    # HTTP never accepts arbitrary local paths. The file picker and uploaded assets are the only inputs.
    folder = None
    if "reviewFile" in data:
        raise PermissionError("AI sign-off requires an agent session")
    if action == "prepare":
        if "clips" not in data:
            files = choose("videos", "dialog.open")
            if not files:
                return handler.obj({"cancelled": True})
            data["clips"] = list(files)
            if not data.get("name"):
                data["name"] = Path(files[0]).stem[:80]
        elif not all(isinstance(row, dict) and "asset" in row and "path" not in row for row in data["clips"]):
            raise ValueError("Use imported assets")
    elif action == "restore":
        source = choose("archive", "dialog.restore")
        if not source:
            return handler.obj({"cancelled": True})
        data["path"] = source
    elif action in ("archive", "marker-export", "render", "deliver"):
        api.require_revision(studio.state(), data.get("revision"))
        folder = choose("folder", "dialog.render")
        if not folder:
            return handler.obj({"cancelled": True})
    elif action == "resource" or "path" in data:
        raise ValueError("Select a local file in the editor")
    with decisions.manual_session():
        snapshot = body.get("snapshot") is True
        response = api.call(action, project, data, folder, body.get("loop"), include_snapshot=snapshot)
    if snapshot:
        response["state"] = localization.presentation(response["state"])
    return handler.obj(response)


def upload(handler, query):
    """Stream a single file to an isolated staging path and use the standard resource action."""
    remaining = int(handler.headers.get("Content-Length", "-1"))
    if remaining < 0 or remaining > (512 << 20):
        raise ValueError("Maximum file size is 512 MiB")
    with tempfile.TemporaryDirectory(dir=e.DATA) as tmp:
        source = Path(tmp) / "upload"
        with source.open("wb") as stream:
            while remaining:
                chunk = handler.rfile.read(min(1 << 20, remaining))
                if not chunk:
                    raise ValueError("Incomplete file transfer")
                stream.write(chunk)
                remaining -= len(chunk)
        with decisions.manual_session():
            data = dict(query, path=str(source), revision=int(query["rev"]))
            result = api.call("resource", body=data, include_snapshot=True)
    return handler.obj({**result["state"], **result["result"]})


INSPECTION_PATHS = {
    "/api/" + name: name for name in (
        "traces", "markers", "passport", "quality", "review-spots", "seams", "curve-scope", "pixel-audit",
        "pixel-mask", "motion", "importance", "candidates", "audition"
    )
}
INSPECTION_PATHS.update({"/api/transition-color": "transition-preview", "/api/drawing-review": "track"})


def inspection(handler, path, query, state):
    """Adapt the existing controls to the shared API, including a temporary preview snapshot."""
    from contrast_studio.workspace import activity
    action = INSPECTION_PATHS[path]
    project = query.get("project") or query.get("slot")
    loop = query["loop"] == "1" if "loop" in query else None
    body: dict[str, Any] = {key: int(query[key]) for key in ("first", "last", "target", "max_offset", "max_percent",
                                             "width", "history", "radius") if key in query}
    if action == "review-spots" and query.get("full") == "1":
        action = "analyze"
    if action in ("quality", "analyze"):
        body["clip"] = query.get("clip")
        if action == "quality":
            body["cached"] = True
    elif action == "track" and "rect" in query:
        body["region"] = {"rect": list(map(float, query["rect"].split(",")))}
    elif action == "pixel-audit":
        body["percent"] = float(query.get("percent", 5))
    elif action == "importance":
        body["blocks"] = query.get("blocks", "1") == "1"
    elif action in ("motion", "candidates"):
        methods = set(query.get("methods", "").split(",")) - {""}
        body["methods"] = list(methods & {"lk", "dis"} if action == "candidates" else methods)
    elif action == "transition-preview":
        if query.get("without"):
            raise ValueError("Enable report blocks before matching colors.")
        body["saved"] = query.get("saved") == "1"
        if not body["saved"]:
            api.require_revision(state, int(query["rev"]))
    if api.mutates(action, body):
        raise ValueError("Use the edit command for this action")
    with activity.observe(project, action, body):
        data = api.invoke(action, state, project, body, loop=loop)
    if action == "pixel-mask":
        return handler.reply(data, "image/png")
    if not isinstance(data, dict):
        raise ValueError("Invalid inspection response")
    if action in ("traces", "seams"):
        data = data["rows" if action == "traces" else "joins"]
    return handler.obj(data)
