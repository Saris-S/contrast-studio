"""Portable project snapshots. Do not copy the host library, its caches or its access settings."""
import json
from pathlib import Path
import re
import shutil
import tempfile
from typing import Any
from uuid import uuid4
from zipfile import BadZipFile, ZipFile, ZIP_DEFLATED

from contrast_studio.workspace import activity
from contrast_studio.media import engine as e
from contrast_studio.timeline import projects
from contrast_studio.clients import studio


FORMAT = "contrast.project.v1"
FILE = re.compile(r"(video|images|color_maps)/([a-f0-9]{64})")
IDENT = re.compile(r"(?<![a-f0-9])[a-f0-9]{32}(?![a-f0-9])")
ASSET = re.compile(r"(?<![a-f0-9])[a-f0-9]{64}(?![a-f0-9])")
DIRECT = ("slots", "versions", "assemblies", "clip_names", "timelines", "passports",
          "batches", "marker_tracks", "quality_checks")
BY_CLIP = ("recipes", "assessments", "content_notes", "frame_comments", "groups")
TABLES = (*DIRECT, *BY_CLIP, "resources", "takes", "report_groups")
TEXT = {"name", "text", "title", "notes", "note", "observation", "comment", "label", "description", "reason",
        "alternatives", "verification", "revisit", "filters", "brief", "image_notes", "metadata", "value"}


def select(source, keys):
    return {k: v for k, v in source.items() if k in keys}


def asset_entries(data, catalog):
    """Follow media references, never hashes in captions, briefs, comments or marker metadata."""
    files = set()

    def add(kind, asset):
        if not isinstance(asset, str) or not ASSET.fullmatch(asset):
            raise ValueError("Invalid media reference")
        files.add(kind + "/" + asset)

    def visit(value):
        if isinstance(value, list):
            for item in value:
                visit(item)
        elif isinstance(value, dict):
            if "image" in value and value["image"] != "base":
                add("video" if "source_frame" in value else "images", value["image"])
            if value.get("map"):
                add("color_maps", value["map"])
            for field in ("repairs", "art_frames", "image_sources"):
                if isinstance(value.get(field), dict):
                    for asset in value[field].values():
                        add("images", asset)
            for key, child in value.items():
                if key not in TEXT and key not in ("check", "content", "assessments"):
                    visit(child)

    def previous_values(keys, before, after):
        # A disabled edit can still be switched back on after the project travels.
        for value in (before, after):
            if value is None:
                continue
            if len(keys) >= 2 and keys[-2] in ("repairs", "art_frames", "image_sources"):
                add("images", value)
            elif keys[-1] in ("repairs", "art_frames", "image_sources"):
                visit({keys[-1]: value})
            elif keys[-1] == "map" and value:
                add("color_maps", value)
            elif keys[-1] == "image" and value != "base":
                kind = catalog.get(value, {}).get("kind")
                add("video" if kind == "video" else "images", value)
            else:
                visit(value)

    for versions in data["versions"].values():
        for asset in versions:
            add("video", asset)
    for take in data["takes"].values():
        add("video", take["asset"])
        visit(take["recipe"])
    for field in ("recipes", "timelines"):
        visit(data[field])
    for groups in data["batches"].values():
        for row in groups.values():
            for keys, before, after, *_ in row["delta"]:
                if keys and keys[0] != "comments":
                    previous_values(keys, before, after)
    for group in data["report_groups"].values():
        for event in group.get("events", {}).values():
            for field, key, before, after in event["changes"]:
                previous_values([field, key] if key is not None else [field], before, after)

    # Processing provenance is a nested chain of resources, not a field of the recipe.
    for entry in list(files):
        if not entry.startswith("video/"):
            continue
        asset = entry.split("/")[1]
        visited = set()
        while asset:
            if asset in visited:
                raise ValueError("Circular source history")
            visited.add(asset)
            asset = catalog.get(asset, {}).get("processing", {}).get("parent")
            if asset:
                add("video", asset)
    return files


def snapshot(state, project):
    all_projects = set(projects.library_projects(state))
    if project not in all_projects:
        raise ValueError("Choose a project to pack")
    selected = set()
    takes = set()

    def include(key):
        if key in selected:
            return
        selected.add(key)
        for part in projects.assemblies(state).get(key, {}).get("parts", []):
            include(part["project"])
            takes.update(part["clips"])
    include(project)
    data: dict[str, Any] = {field: select(state.get(field, {}), selected) for field in DIRECT}
    data["takes"] = select(state.get("takes", {}), takes)
    clip_keys = {slot + "/" + asset for slot, versions in data["versions"].items() for asset in versions}
    clip_keys.update(k + "/" + t["asset"] for k, t in data["takes"].items())
    clip_keys.update("assembly/" + k for k in selected)
    for field in BY_CLIP:
        data[field] = select(state.get(field, {}), clip_keys)
    data["decisions"] = [{k: v for k, v in row.items() if k not in ("check", "reviewFile")}
                         for row in state.get("decisions", []) if row["project"] in selected]
    catalog = projects.resources(state)
    data["report_groups"] = {k: v for k, v in state.get("report_groups", {}).items() if v["slot"] in selected}
    files = {}
    resources = set()
    for entry in sorted(asset_entries(data, catalog)):
        kind, asset = entry.split("/")
        path = media_path(kind, asset)
        if not path.is_file():
            raise ValueError("Missing source for " + entry)
        files[entry] = path
        if kind != "color_maps":
            resources.add(asset)
    data["resources"] = select(catalog, resources)
    manifest = dict(format=FORMAT, project=project, data=data, files=sorted(files))
    validate(manifest)
    return manifest, files


def media_path(group, asset):
    return e.content_dir(asset) / "original" if group == "video" else e.DATA / group / (asset + ".png")


def archive(state, project, out):
    manifest, files = snapshot(state, project)
    name = state.get("clip_names", {}).get(project) or projects.assemblies(state)[project]["name"]
    stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(" .")[:80] or "Project"
    destination = out / (stem + "-" + uuid4().hex[:8] + ".contrast")
    with tempfile.TemporaryDirectory(dir=out) as folder:
        draft = Path(folder) / "project.zip"
        with ZipFile(draft, "w", allowZip64=True) as bundle:
            bundle.writestr("project.json", json.dumps(manifest, ensure_ascii=False, allow_nan=False), ZIP_DEFLATED)
            for i, (entry, path) in enumerate(files.items(), 1):
                activity.checkpoint(i, len(files), "Pack project")
                if e.digest(path) != entry.split("/")[1]:
                    raise ValueError("An original asset has changed")
                bundle.write(path, entry)
        activity.checkpoint()
        draft.rename(destination)
    return dict(project=project, path=str(destination), assets=len(files), revision=state["revision"])


def validate(manifest):
    if not isinstance(manifest, dict) or manifest.get("format") != FORMAT:
        raise ValueError("Unsupported project file version")
    data = manifest["data"]
    data.setdefault("report_groups", {})
    if set(data) != {*TABLES, "decisions"} or not all(isinstance(data[k], dict) for k in TABLES):
        raise ValueError("Invalid project tables")
    keys = set(data["slots"]) | set(data["assemblies"])
    clips = set(data["takes"])
    ids = keys | clips
    files = set(manifest["files"])
    if (manifest["project"] not in keys or keys & clips or not all(IDENT.fullmatch(k) for k in ids)
            or len(files) != len(manifest["files"]) or not all(FILE.fullmatch(f) for f in files)):
        raise ValueError("Invalid project identifiers")
    reports = set(data["report_groups"])
    if (reports & ids or not all(IDENT.fullmatch(k) for k in reports)
            or any(group["slot"] not in keys for group in data["report_groups"].values())):
        raise ValueError("Invalid report owner")
    if any(not set(data[k]) <= keys for k in DIRECT):
        raise ValueError("Invalid project owner")
    for slot, asset in data["slots"].items():
        if asset not in data["versions"][slot] or slot + "/" + asset not in data["recipes"]:
            raise ValueError("Missing clip recipe")
        if any("video/" + v not in files for v in data["versions"][slot]):
            raise ValueError("Missing video source")
    for take in data["takes"].values():
        if take["owner"] not in keys or take["origin"] not in keys or "video/" + take["asset"] not in files:
            raise ValueError("Invalid clip source")
    for key, project in data["assemblies"].items():
        for part in project["parts"]:
            if part["project"] not in keys or any(data["takes"][c]["owner"] != key for c in part["clips"]):
                raise ValueError("Invalid sequence part")
    for group in BY_CLIP:
        for ident in data[group]:
            ref, sep, suffix = ident.partition("/")
            if ref == "assembly" and suffix in keys and group == "groups":
                continue
            if ref not in ids or not sep or "video/" + suffix not in files:
                raise ValueError("Invalid clip identifier")
    if any(not ASSET.fullmatch(k) or not any(f.endswith("/" + k) for f in files) for k in data["resources"]):
        raise ValueError("Missing resource")
    decisions = {row["id"] for row in data["decisions"]}
    if (len(decisions) != len(data["decisions"]) or decisions & (ids | reports)
            or not all(row["project"] in keys and IDENT.fullmatch(row["id"]) for row in data["decisions"])):
        raise ValueError("Invalid decision owner")
    if asset_entries(data, data["resources"]) != files:
        raise ValueError("The archive media do not match the project")
    return ids | reports | decisions


def remap(value, mapping):
    if isinstance(value, dict):
        return {remap(k, mapping): v if k in TEXT else remap(v, mapping) for k, v in value.items()}
    if isinstance(value, list):
        return [remap(v, mapping) for v in value]
    if isinstance(value, str):
        return IDENT.sub(lambda match: mapping.get(match[0], match[0]), value)
    return value


def unpack(path, temp):
    with ZipFile(path) as bundle:
        names = bundle.namelist()
        if len(set(names)) != len(names) or "project.json" not in names or bundle.getinfo("project.json").file_size > 64 << 20:
            raise ValueError("Invalid project manifest")
        manifest = json.loads(bundle.read("project.json"))
        json.dumps(manifest, allow_nan=False)
        ids = validate(manifest)
        files = manifest["files"]
        if set(names) != {"project.json", *files}:
            raise ValueError("Unexpected files in project")
        if sum(f.file_size for f in bundle.infolist()) > shutil.disk_usage(temp).free:
            raise ValueError("Not enough space to open this project")
        # No member of the archive can choose a local path.
        for i, entry in enumerate(files, 1):
            activity.checkpoint(i, len(files), "Read project")
            target = temp / str(i)
            with bundle.open(entry) as source, target.open("xb") as dest:
                shutil.copyfileobj(source, dest)
            if e.digest(target) != entry.split("/")[1]:
                raise ValueError("A packed asset failed verification")
    for i, entry in enumerate(files, 1):
        activity.checkpoint(i, len(files), "Import media")
        group, asset = entry.split("/")
        source = temp / str(i)
        target = media_path(group, asset)
        if target.is_file() and e.digest(target) != asset:
            raise ValueError("A library asset does not match the original")
        if group == "video":
            label = manifest["data"]["resources"].get(asset, {}).get("name", "Video")
            e.ingest(source, label)
        elif not target.exists():
            e.image_read(source)
            target.parent.mkdir(parents=True, exist_ok=True)
            source.rename(target)
    return manifest, ids


def restore(state, path, name=None, folder=""):
    folder = projects.folder_id(state, folder)
    if name is not None and (not isinstance(name, str) or not name.strip() or len(name) > 80):
        raise ValueError("Enter a project name of up to 80 characters")
    try:
        with tempfile.TemporaryDirectory(dir=e.DATA) as temp:
            manifest, ids = unpack(path, Path(temp))
        data = manifest["data"]
        mapping = {k: uuid4().hex for k in ids}
        project = mapping[manifest["project"]]
        restored: dict[str, Any] = {k: remap(v, mapping) for k, v in data.items()}
        for field in ("clip_names", "frame_comments"):
            restored[field] = {remap(k, mapping): v for k, v in data[field].items()}
        for event in restored["decisions"]:
            if event.get("signoff"):
                # Keep the history, but a new project needs a fresh review.
                event["stamp"] = ""
                event.pop("reviewFile", None)
        for field in TABLES:
            dest = state.setdefault(field, {})
            for ident, value in restored[field].items():
                if field != "resources" and ident in dest:
                    raise ValueError("Project identifier conflict")
                dest.setdefault(ident, value)
        state.setdefault("decisions", []).extend(restored["decisions"])
        if folder:
            state.setdefault("project_locations", {}).update({mapping[k]: folder for k in projects.library_projects(data)})
        if project in state["slots"]:
            state["clip_names"][project] = name or (state["clip_names"][project][:73] + " (copy)")
        else:
            row = state["assemblies"][project]
            row["name"] = name or (row["name"][:73] + " (copy)")
        for key in projects.library_projects(data):
            studio.assembly_parts(state, mapping[key])
    except (BadZipFile, KeyError, TypeError, IndexError, AttributeError, OverflowError, RuntimeError) as exc:
        raise ValueError("Cannot read this project archive") from exc
    studio.commit(state, "Restore project", history=False)
    return dict(project=project, revision=state["revision"], assets=len(manifest["files"]))
