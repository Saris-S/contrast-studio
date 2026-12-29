"""One local command contract for the editor, CLI and agent transports."""
from contextlib import nullcontext
from dataclasses import dataclass
from pathlib import Path
from typing import Any, TypedDict
from uuid import uuid4

from contrast_studio.workspace import activity
from contrast_studio.commands import clip_commands
from contrast_studio.workspace import decisions
from contrast_studio.media import engine as e
from contrast_studio.review import evidence
from contrast_studio.commands import inspections
from contrast_studio.timeline import markers
from contrast_studio.clients import studio
from contrast_studio.commands import workflow

VERSION = 1


@dataclass(frozen=True)
class Action:
    title: str
    writes: bool = False
    output: str = ""
    guide: str = "workflow-api"
    actor: str = "either"
    needs_edit_access: bool = False


# The CLI, MCP discovery and the app help screen use this registry.
ACTIONS = {
    **{key: Action(title, guide="analysis", output="review" if key == "pixel-mask" else "")
       for key, title in inspections.TOOLS.items()},
    **{key: Action(title, True, guide="timeline") for key, title in clip_commands.WRITES.items()},
    "noise-check": Action("Compare a draft noise reduction preset with the saved image", guide="analysis"),
    "accept": Action("Record the human reviewer's sign-off from the local editor", True, guide="rendering", actor="human"),
    "inspect": Action("List projects or inspect the current timeline"),
    "resume": Action("Recover the brief, pending reviews and verified outputs"),
    "folders": Action("List, create, rename or organize folders"),
    "prepare": Action("Import one clip or an ordered sequence", True),
    "resource": Action("Import an original video or a replacement image", True),
    "project": Action("Create a clip or arrange a sequence", True),
    "timeline": Action("Change a track, effect, timing or project setting", True, guide="timeline"),
    "passport": Action("Read or update the project brief"),
    "context": Action("Inspect the context of a frame, cut or interval"),
    "frames": Action("Read output addresses or render the selected views", output="frames"),
    "materials": Action("Page through contact sheets from a particular review", guide="analysis"),
    "findings": Action("Read a page of measured transitions and review status", guide="analysis"),
    "contact-sheet": Action("Write labeled contact sheets", output="review"),
    "pass": Action("Analyze all visible frames and produce review sheets", output="review", guide="analysis"),
    "analyze": Action("Measure image continuity, motion, geometry and texture", guide="analysis"),
    "compare": Action("Compare two images at the same canvas size", guide="analysis"),
    "geometry": Action("Estimate camera alignment and regional motion", guide="analysis"),
    "track": Action("Measure a region on nearby visible frames", guide="analysis"),
    "track-mask": Action("Track a mask using the editor's optical flow", guide="masks"),
    "sam-mask": Action("Labs / Preview an editable mask with local SAM 2.1 using points or a box", guide="masks"),
    "color-map": Action("Build a local color reference map", guide="modifiers", needs_edit_access=True),
    "edit": Action("Apply one explained edit with the same checks as a batch", True, "review", "modifiers"),
    "batch": Action("Apply an explained, reversible group of edits", True, "review", "modifiers"),
    "verify": Action("Preview a batch and measure its effect without committing", output="review", guide="modifiers"),
    "assess": Action("Record a visual assessment of source drawings", True, guide="analysis", actor="ai"),
    "quality": Action("Read or resolve technical findings", guide="analysis"),
    "status": Action("Read the full project and review status"),
    "readiness": Action("Check editorial and delivery requirements", guide="rendering"),
    "complete": Action("Record review of the exact result that was inspected", True, guide="analysis", actor="ai"),
    "report": Action("Read decisions, open issues and edit history"),
    "note": Action("Explain a choice or close a pending review", True),
    "undo": Action("Undo one action in this project", True),
    "redo": Action("Redo one action in this project", True),
    "render": Action("Create a draft MP4", output="delivery", guide="rendering"),
    "verify-export": Action("Check an existing MP4 against the selected timeline", guide="rendering", needs_edit_access=True),
    "deliver": Action("Render, decode and verify every output frame", output="delivery", guide="rendering"),
    "markers": Action("Read or edit timed points and ranges", guide="timeline"),
    "marker-export": Action("Export marker timing and metadata to JSON", output="delivery", guide="timeline"),
    "activity": Action("List active jobs and their progress"),
    "cancel": Action("Request cancellation of a running job", True),
    "archive": Action("Save a portable project with its original media", output="delivery"),
    "restore": Action("Import a portable project as a separate copy", True),
}


class CommandCatalog(TypedDict):
    apiVersion: int
    actions: dict[str, dict[str, str | bool]]


def catalog() -> CommandCatalog:
    return CommandCatalog(apiVersion=VERSION, actions={name: dict(description=a.title, guide=a.guide,
                actor=a.actor,
                access="conditional" if name in ("folders", "markers", "passport", "quality")
                else "write" if needs_edit(name, {}) else "read", output=a.output,
                revisionRequired=a.writes and name != "cancel" or name == "marker-export")
                for name, a in ACTIONS.items()})


def mutates(action, body):
    return (ACTIONS[action].writes or (action == "folders" and "op" in body)
            or (action == "markers" and markers.editing(body))
            or (action == "passport" and "fields" in body)
            or (action == "quality" and "updates" in body))


def needs_edit(action, body):
    definition = ACTIONS[action]
    return mutates(action, body) or definition.needs_edit_access or definition.output == "delivery"


def output_directory(action, body, folder):
    mode = ACTIONS[action].output
    if mode == "delivery" and not folder:
        raise ValueError("Choose an output folder")
    out = Path(folder).expanduser().resolve() if folder else None
    if mode == "review" or mode == "frames" and body.get("views"):
        out = (out or e.DATA / "checks") / (action + "-" + uuid4().hex[:12])
    if out:
        out.mkdir(parents=True, exist_ok=True)
    return out


def require_revision(state, revision):
    if type(revision) is not int or revision != state["revision"]:
        raise ValueError("The workspace changed. Read the current revision and review your changes.")


def resource(s, source, body):
    kind = body.get("kind")
    name = Path(body.get("name") or source.name).name[:160]
    if kind not in ("art", "video") or not name:
        raise ValueError("Choose a video or image and give it a name")
    asset = e.ingest(source, name) if kind == "video" else e.put_image(source)
    studio.projects.register_resource(s, asset, name, kind, body.get("parent", ""),
                                      body.get("filters", ""), body.get("observation", ""))
    studio.commit(s, "Import / " + name)
    return dict(revision=s["revision"], imported_asset=asset)


def invoke(action, state, project, body, out=None, loop=None):
    """Run against the caller's locked state or immutable read snapshot."""
    if action in inspections.TOOLS:
        return inspections.run(action, state, project, body, loop, out)
    if action in clip_commands.WRITES:
        return clip_commands.apply(state, project, action, body)
    if action == "resource":
        return resource(state, Path(body["path"]), body)
    if action in ("project", "timeline"):
        command = dict(body["command"])
        if action == "timeline" or command.get("op") != "create":
            if not project or command.get("key", project) != project:
                raise ValueError("Choose one project for this command")
            command["key"] = project
        return studio.change_project(state, command, action == "timeline", clip_commands.explanation(body))
    if action == "sam-mask":
        from contrast_studio.labs import sam_lab
        return sam_lab.run(state, project, body)
    if action in ("track-mask", "color-map", "noise-check"):
        if body.get("project", project) != project:
            raise ValueError("Use the selected project")
        if "media" not in body:
            require_revision(state, body.get("revision"))
            body = {**body, "media": state.get("media_revision", state["revision"])}
        if action == "noise-check":
            return studio.noise_check.check(state, dict(body, project=project), studio.assembly_parts)
        return studio.modifier_analysis(state, dict(body, project=project), action == "track-mask")
    if action in ("archive", "restore"):
        from contrast_studio.workspace import portable
        if action == "archive":
            return portable.archive(state, project, out)
        return portable.restore(state, Path(body["path"]), body.get("name"), body.get("folder", ""))
    return workflow.execute(action, state, project, body, out, loop)


def call(action, project=None, body=None, folder=None, loop=None, *, include_snapshot=False) -> dict[str, Any]:
    """Entry point for trusted local transports. Authorship is set by the transport."""
    if action not in ACTIONS:
        raise ValueError("Unknown command. Read the command catalog.")
    body = {} if body is None else body
    if not isinstance(body, dict) or not (loop is None or type(loop) is bool):
        raise ValueError("Use a JSON object and an optional boolean loop override")
    if project is not None:
        studio.check_slot(project)
    required = ACTIONS[action].actor
    if required != "either" and decisions.actor.get() != required:
        if required == "human":
            raise PermissionError("Human approval is available only in the editor")
        raise PermissionError("AI sign-off requires an agent session")
    if action == "activity":
        return activity.status(project or "", recovery=True)
    if action == "cancel":
        return activity.cancel(project or "", body.get("id"))
    if action == "folders" and body and not body.get("op"):
        raise ValueError("Supply a folder operation or an empty request")
    saving = mutates(action, body)
    with activity.observe(project, action, body):
        with studio.writer() if saving else nullcontext():
            state = studio.state()
            if saving or "revision" in body:
                require_revision(state, body.get("revision"))
            out = output_directory(action, body, folder)
            result = invoke(action, state, project, body, out, loop)
            if not isinstance(result, dict):
                raise TypeError(f"Expected a structured response from {action}")
            if action in ("pass", "deliver", "verify-export", "contact-sheet", "verify"):
                result = evidence.summary(result, out)
            if include_snapshot:
                return dict(result=result, state=studio.snapshot(studio.state()))
            if out and action != "render":
                return dict(result, folder=str(out))
            return result
