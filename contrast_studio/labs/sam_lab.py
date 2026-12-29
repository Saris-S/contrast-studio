"""Experimental, read-only segmentation command shared by the editor and agents."""
from dataclasses import dataclass, field
from pathlib import Path
import re
import tempfile
from threading import Event, Lock
from typing import Any
from uuid import uuid4

from contrast_studio.workspace import activity
from contrast_studio.timeline import frame_access
from contrast_studio.labs import sam_contours
from contrast_studio.labs import sam_runtime
from contrast_studio.media.vision import cv2 as cv, np

MAX_FRAMES = 120
MAX_POINTS = 64
_JOBS = {}
_GUARD = Lock()


class Stopped(Exception):
    """The preview was cancelled before being returned."""


@dataclass
class Job:
    stop: Event = field(default_factory=Event)
    progress: dict = field(default_factory=lambda: dict(stage="preparing", completed=0, total=0))

    def checkpoint(self, stage, completed, total):
        self.progress = dict(stage=stage, completed=completed, total=total)
        if self.stop.is_set():
            raise Stopped
        report = getattr(activity, "checkpoint", None)
        if report:
            report(completed, total, "SAM / " + stage)


def _coordinates(values, count):
    return (isinstance(values, list) and len(values) == count
            and all(type(value) in (float, int) and 0 <= value <= 1 for value in values))


def validate(body):
    positions, prompts, anchor = body.get("positions"), body.get("prompts"), body.get("anchor")
    if (not isinstance(positions, list) or not 1 <= len(positions) <= MAX_FRAMES
            or any(type(pos) is not int or pos < 1 for pos in positions)
            or len(set(positions)) != len(positions) or type(anchor) is not int or anchor not in positions):
        raise ValueError(f"Choose 1 to {MAX_FRAMES} distinct timeline positions and an anchor in this selection")
    if not isinstance(prompts, list) or not 1 <= len(prompts) <= len(positions):
        raise ValueError("Provide at least one frame with prompts")
    hints = {}
    for entry in prompts:
        if not isinstance(entry, dict):
            raise ValueError("Invalid SAM prompt")
        pos, box = entry.get("position"), entry.get("box")
        if type(pos) is not int or pos not in positions or pos in hints:
            raise ValueError("Each prompt frame must occur once in the selection")
        if box is not None and (not _coordinates(box, 4) or box[0] >= box[2] or box[1] >= box[3]):
            raise ValueError("Draw a box inside the image")
        positive, negative = entry.get("positive", []), entry.get("negative", [])
        if (not all(isinstance(points, list) for points in (positive, negative))
                or len(positive) + len(negative) > MAX_POINTS
                or not all(_coordinates(pair, 2) for pair in positive + negative)
                or not (positive or box)):
            raise ValueError(f"Use a box or inclusion point and at most {MAX_POINTS} normalized points per frame")
        hints[pos] = dict(positive=positive, negative=negative, box=box)
    if anchor not in hints:
        raise ValueError("Mark the anchor frame")
    return positions, anchor, hints


def _preview(state, project, params, installation, job, work, body):
    from contrast_studio.clients import studio
    positions, anchor, hints = params
    parts = studio.assembly_parts(state, project)
    request = dict(positions=positions, fields=[], views=["result"], width=0)
    original = studio.preview_frame
    step = 0

    def render(snapshot, query):
        nonlocal step
        job.checkpoint("preparing", step, len(positions))
        step += 1
        return original(snapshot, query)

    rows = frame_access.inspect_frames(state, project, parts, request, work, render)["frames"]
    frames, paths, prompts, skipped = [], [], [], []
    for offset, row in enumerate(rows):
        position = row["number"]
        if row["reason"]:
            if position in hints:
                return dict(ok=False, error="hidden", missing=[position])
            skipped.append(position)
            continue
        if position in hints:
            prompts.append(dict(index=len(frames), **hints[position]))
        frames.append(dict(position=position, offset=offset, **hints.get(position, {})))
        paths.append(row["images"]["result"])
    index = next(i for i, frame in enumerate(frames) if frame["position"] == anchor)
    job.checkpoint("loading", 0, len(frames))
    result = sam_runtime.infer(installation, work, dict(paths=paths, anchor=index, prompts=prompts), job.checkpoint)
    if not result["ok"]:
        return result

    def read(i):
        path = work / f"mask-{i}.png"
        return cv.imdecode(np.frombuffer(path.read_bytes(), np.uint8), cv.IMREAD_GRAYSCALE)

    detail = body.get("detail", "precise")
    converted = sam_contours.convert(frames, positions.index(anchor), read, job.checkpoint,
                                     simplify=detail == "simple")
    if converted["ok"] and detail == "both":
        alternate = sam_contours.convert(frames, positions.index(anchor), read, job.checkpoint, simplify=True)
        if alternate["ok"]:
            converted["simple"] = alternate
    if converted["ok"] and body.get("compact"):
        from contrast_studio.labs import sam_candidates
        sam_candidates.publish(state, project, rows, converted, job)
    return dict(converted, skipped=skipped, device=result["device"], positions=positions, anchor=anchor)


def run(state, project, body) -> dict[str, Any]:
    """Generate an editable candidate. Publishing it always requires a separate edit."""
    action = body.get("mode", "preview")
    ident = body.get("job", uuid4().hex)
    if not isinstance(ident, str) or not re.fullmatch("[a-f0-9]{32}", ident):
        raise ValueError("Invalid SAM job ID")
    key = project, ident
    if action in ("progress", "cancel"):
        with _GUARD:
            active = _JOBS.get(key)
            if active and action == "cancel":
                active.stop.set()
            return dict(running=bool(active), **(active.progress if active else {}))
    installation = sam_runtime.runtime()
    if action == "status":
        return dict(available=bool(installation), model="SAM 2.1 Large", maxFrames=MAX_FRAMES,
                    maxPoints=MAX_POINTS, maxVertices=sam_contours.MAX_POINTS)
    if action != "preview" or not project:
        raise ValueError("Choose a project and a SAM preview")
    params = validate(body)
    if type(body.get("compact", False)) is not bool or body.get("compact") and body.get("detail") == "both":
        raise ValueError("For a compact SAM preview choose a single detail level")
    if body.get("detail", "precise") not in ("precise", "simple", "both"):
        raise ValueError("Choose precise, simple or both for contour detail")
    media = state.get("media_revision", state["revision"])
    if body.get("media", media) != media or body.get("revision", state["revision"]) != state["revision"]:
        return dict(ok=False, error="stale")
    if not installation:
        return dict(ok=False, error="unavailable")
    job = Job()
    with sam_runtime.reserve() as acquired:
        if not acquired:
            return dict(ok=False, error="busy")
        with _GUARD:
            _JOBS[key] = job
        try:
            with tempfile.TemporaryDirectory(prefix="studio-sam-") as directory:
                result = _preview(state, project, params, installation, job, Path(directory), body)
            from contrast_studio.clients import studio
            current = studio.state()
            if current.get("media_revision", current["revision"]) != media:
                return dict(ok=False, error="stale")
            job.checkpoint("finished", 1, 1)
            return dict(result, media=media, project=project, revision=state["revision"])
        except Stopped:
            return dict(ok=False, error="cancelled")
        finally:
            with _GUARD:
                _JOBS.pop(key, None)
