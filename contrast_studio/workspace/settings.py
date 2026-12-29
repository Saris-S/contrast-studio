"""Per-library preferences are independent of project revisions, exports and undo."""
from pathlib import Path
from threading import RLock
from typing import TypedDict
import os
import re
import sys

from contrast_studio.media import engine as e

CONFIG_LOCK = RLock()
ACCESS = ("off", "read", "edit")


def initialize():
    for path in (e.DATA, e.DATA / "Inbox", e.DATA / "Exports"):
        path.mkdir(parents=True, exist_ok=True)


class Preferences(TypedDict):
    language: str
    access: str
    directories: list[str]
    ui: dict[str, str]


def configuration() -> Preferences:
    path = e.DATA / "settings.json"
    values = e.read(path) if path.exists() else {}
    return {"language": values.get("language", "en"), "access": values.get("access", "edit"),
            "directories": values.get("directories", []), "ui": values.get("ui", {})}


def agent_command():
    argv = [sys.executable]
    if not getattr(sys, "frozen", False):
        argv.extend(["-B", str(e.ROOT / "application.py")])
    argv.append("mcp")
    env = {"CONTRAST_DATA": str(e.DATA)}
    if os.environ.get("STUDIO_SAM_HOME"):
        env["STUDIO_SAM_HOME"] = os.environ["STUDIO_SAM_HOME"]
    if "CONTRAST_FFMPEG" in os.environ:
        env["CONTRAST_FFMPEG"] = str(e.FF.resolve())
    return {"mcpServers": {"contrast-studio": {"command": argv[0], "args": argv[1:], "env": env}}}


def info():
    data = configuration()
    return dict(data, library=str(e.DATA), agent=agent_command(), inbox=str(e.DATA / "Inbox"),
                exports=str(e.DATA / "Exports"))


def update(changes):
    from contrast_studio.workspace.localization import languages
    if not isinstance(changes, dict) or set(changes) - {"language", "access", "ui", "remove"}:
        raise ValueError("Check the settings fields")
    with CONFIG_LOCK:
        cfg = configuration()
        if "language" in changes:
            if changes["language"] not in languages():
                raise ValueError("Unknown language")
            cfg["language"] = changes["language"]
        if "access" in changes:
            if changes["access"] not in ACCESS:
                raise ValueError("Choose an access mode")
            cfg["access"] = changes["access"]
        if "remove" in changes:
            cfg["directories"] = [p for p in cfg["directories"] if p != changes["remove"]]
        if "ui" in changes:
            fields = changes["ui"]
            if not isinstance(fields,dict):
                raise ValueError("Invalid preferences")
            for key, value in fields.items():
                if not re.fullmatch(r"[a-zA-Z0-9._:/-]{1,250}", key) or key in ("constructor","__proto__"):
                    raise ValueError("Invalid preference key")
                if value is None:
                    cfg["ui"].pop(key, None)
                elif isinstance(value, str) and len(value) <= 8192:
                    cfg["ui"][key] = value
                else:
                    raise ValueError("Invalid preference value")
            while len(cfg["ui"]) > 500:
                del cfg["ui"][next(iter(cfg["ui"]))]
        e.save(e.DATA / "settings.json", cfg)
    return cfg


def authorize_folder(folder):
    """Only invoked after the native directory chooser returns a local path."""
    root = Path(folder).resolve(strict=True)
    if not root.is_dir() or root == root.parent or e.DATA.is_relative_to(root) or root.is_relative_to(e.DATA):
        raise ValueError("Choose a specific media folder outside the library root")
    with CONFIG_LOCK:
        cfg = configuration()
        if root not in map(Path, cfg["directories"]):
            cfg["directories"].append(str(root))
            e.save(e.DATA / "settings.json", cfg)
    return cfg
