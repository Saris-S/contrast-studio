"""Short references to reviewed native contours for verify and batch commands."""
import hashlib
import json
from pathlib import Path
import re
from typing import Any

from contrast_studio.analysis import audit
from contrast_studio.media import engine as e
from contrast_studio.media.vision import cv2 as cv, np


def chunks(rows):
    ranges = []
    for row in rows:
        clip, pos = row["clip"], row["pos"]
        if ranges and ranges[-1][0] == clip and ranges[-1][2] + 1 == pos:
            ranges[-1][2] = pos
        else:
            ranges.append([clip, pos, pos])
    return ranges


def _tile(row, offset, options):
    path = Path(row["images"]["result"])
    image = cv.imdecode(np.frombuffer(path.read_bytes(), np.uint8), cv.IMREAD_COLOR)
    h, w = image.shape[:2]
    points = options.get("track", {}).get(str(offset), options["mask"]["points"])
    vertices = np.rint(np.asarray(points) * [w - 1, h - 1]).astype(np.int32)
    overlay = image.copy()
    cv.fillPoly(overlay, [vertices], (164, 234, 63), lineType=cv.LINE_AA)
    cv.addWeighted(overlay, .28, image, .72, 0, image)
    cv.polylines(image, [vertices], True, (213, 255, 116), 2, cv.LINE_AA)
    if h > 2 * w:
        image = cv.copyMakeBorder(image, 0, 0, 0, h // 2 - w, cv.BORDER_CONSTANT)
    return str(row["number"]), image


def publish(state, project, rows, result, job):
    """Only explicit compact requests create review sheets. Normal UI previews are temporary."""
    options = result.pop("options")
    ranges = chunks(rows)
    candidate = dict(project=project, revision=state["revision"], chunks=ranges, options=options)
    payload = json.dumps(candidate, separators=(",", ":"), allow_nan=False).encode()
    token = hashlib.sha256(payload).hexdigest()
    folder = e.DATA / "checks" / ("sam-" + token)
    folder.mkdir(parents=True, exist_ok=True)
    visible = [(i, row) for i, row in enumerate(rows) if not row["reason"]]
    sheets = []
    for start in range(0, len(visible), 12):
        job.checkpoint("converting", start, len(visible))
        subset = visible[start:start + 12]
        page = folder / f"selection-{start + 1}.png"
        audit.page(page, (_tile(row, offset, options) for offset, row in subset),
                   cols=min(len(subset), 4), width=360)
        sheets.append(str(page))
    (folder / "contour.json").write_bytes(payload)
    metrics = result.pop("frames")
    result.update(samPreview=token, chunks=ranges, sheets=sheets, vertices=len(options["mask"]["points"]),
                  minFidelity=min(item["fidelity"] for item in metrics),
                  check=[item for item in metrics if item["issues"]])


def _load(token, state, project, ranges):
    if not isinstance(token, str) or not re.fullmatch("[0-9a-f]{64}", token):
        raise ValueError("Invalid SAM preview reference")
    path = e.DATA / "checks" / ("sam-" + token) / "contour.json"
    if not path.is_file() or path.stat().st_size > 2 << 20:
        raise ValueError("SAM preview missing. Recalculate and review the mask")
    payload = path.read_bytes()
    if hashlib.sha256(payload).hexdigest() != token:
        raise ValueError("SAM preview changed. Recalculate and review the mask")
    candidate = json.loads(payload)
    if (candidate["project"] != project or candidate["revision"] != state["revision"]
            or candidate["chunks"] != ranges):
        raise ValueError("Use the reviewed project, revision and exact chunks for the SAM preview")
    return candidate["options"]


def _resolve(options, state, project, ranges):
    if "samPreview" in options:
        override = options.get("mask", {})
        if (not isinstance(override, dict) or set(override) - {"feather"}
                or "shape_keys" in options or "track" in options):
            raise ValueError("Choose either an existing contour or a SAM preview")
        native = _load(options.pop("samPreview"), state, project, ranges)
        options.update(native)
        options["mask"].update(override)
    return options


def expand(state, project, body) -> dict[str, Any]:
    """Resolve references before the ordinary edit pipeline. The history stores actual coordinates."""
    if not isinstance(body.get("commands"), list):
        return body
    commands = []
    for command in body["commands"]:
        options = command.get("options")
        if command.get("op") == "effect" and isinstance(options, dict):
            extra = options.get("extra_masks", [])
            if "samPreview" not in options and not (isinstance(extra, list) and any(
                    isinstance(item, dict) and "samPreview" in item for item in extra)):
                commands.append(command)
                continue
            ranges = command.get("chunks")
            resolved = _resolve(dict(options), state, project, ranges)
            if extra and isinstance(extra, list):
                resolved["extra_masks"] = [_resolve(dict(mask), state, project, ranges) for mask in extra]
            command = dict(command, options=resolved)
        commands.append(command)
    return dict(body, commands=commands)
