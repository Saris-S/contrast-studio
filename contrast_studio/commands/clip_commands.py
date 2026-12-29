"""Shared actions for frame images, comments, source timing and color correction."""
from contrast_studio.workspace import decisions
from contrast_studio.media import engine
from contrast_studio.timeline import projects
from contrast_studio.clients import studio


WRITES = {
    "hide": "Hide, restore or replace an interval of drawings",
    "picture-source": "Replace one drawing with an asset or another drawing",
    "remove-picture": "Remove a replacement from one drawing",
    "frame-comment": "Annotate the base or edited image at one drawing",
    "tone-curve": "Set or reset RGB tone curves across an interval",
    "transition-color": "Apply the proposed color match at a join",
}


def explanation(body):
    value = body.get("note", "")
    if not isinstance(value, str) or decisions.actor.get() == "ai" and not value.strip():
        raise ValueError("Explain the change in note")
    return value.strip()[:3000]


def interval_spans(state, project, first, last):
    spans = []
    for slot, meta, _, offset, _ in studio.assembly_parts(state, project):
        lo = max(0, first - 1 - offset)
        hi = min(last - 1 - offset, meta["count"] - 1)
        if lo <= hi:
            spans.append([slot + "/" + meta["id"], lo, hi])
    return spans


def set_curve(state, project, body):
    rows = studio.curve_scope(state, project, body["first"], body["last"])
    key = engine.curve_key(body["curve"])
    if key:
        engine.ffmpeg_curve_lut(key)
    curve = {channel: list(values) for channel, values in key}
    changed = False
    for target, source in {(row[0], row[1]) for row in rows}:
        _, recipe = studio.item(state, target)
        current = recipe.get("tone_curves", {})
        if current.get(str(source), {}) == curve:
            continue
        if curve:
            recipe.setdefault("tone_curves", {})[str(source)] = curve
        else:
            current.pop(str(source), None)
            if not current:
                recipe.pop("tone_curves", None)
        changed = True
    return changed


def apply(state, project, action, body):
    if not project or project in state.get("takes", {}):
        raise ValueError("Choose one project for this command")
    slots = {part["key"] for part in projects.segments(state, project)}
    why = "" if action == "frame-comment" else explanation(body)
    details = None

    def save(title, spans):
        event = decisions.event(project, title, kind="operation", spans=spans, note=why)
        studio.commit(state, title, details, event=event)
        return dict(project=project, revision=state["revision"], title=title)

    if action in ("tone-curve", "transition-color", "hide"):
        first, last = body["first"], body["last"]
        spans = interval_spans(state, project, first, last)
        if action == "tone-curve":
            if not set_curve(state, project, body):
                return dict(project=project, revision=state["revision"], changed=False)
            return save(f"FFmpeg tone curves, frames {first}-{last}", spans)
        if action == "transition-color":
            changes, preview = studio.color_proposal(project, first, last, state["revision"])
            if preview["issue"]:
                raise ValueError(preview["issue"])
            for key, values in changes.items():
                meta, recipe = studio.item(state, key)
                recipe.setdefault("match_rgb", {}).update(values)
                engine.validate(meta, recipe)
            title = f"Transition color matching, frames {first}-{last}"
            if project in state["slots"]:
                details = (project, title, None)
            return save(title, spans)
        mode = body["mode"]
        if project in projects.assemblies(state):
            studio.edit_assembly(state, project, first, last, mode)
            if body.get("group"):
                studio.assembly_group(state, {**body, "project": project, "op": "add", "source_grid": True}, save=False)
            title = {"cut": "Hide frames", "previous": "Replace with previous frame",
                     "next": "Replace with next frame", "restore": "Restore frames"}[mode]
        else:
            title = studio.change_visibility(state, project, first, last, mode, body.get("group") is True,
                                             body.get("source"))
        return save(title, spans)

    slot = body.get("slot") or project
    if slot not in slots:
        raise ValueError("Check the clip")
    meta, recipe = studio.item(state, slot)
    index = body["i"]
    if type(index) is not int or not 0 <= index < meta["count"]:
        raise ValueError("Check frame position")
    ref = slot + "/" + meta["id"]
    if action == "frame-comment":
        layer, text = body["layer"], body["text"]
        if layer not in ("base", "edits") or not isinstance(text, str) or len(text) > 2000:
            raise ValueError("Check the frame, track and comment text (up to 2000 characters).")
        notes = state.setdefault("frame_comments", {}).setdefault(ref, {})
        notes.setdefault(layer, {})[str(index)] = text.strip()
        title = f"Frame comment {index + 1}" if layer == "base" else f"Comment on edits track, frame {index + 1}"
        details = (slot, title, index)
    elif action == "picture-source":
        if index in recipe["protect"]:
            raise ValueError("Frame pinned")
        studio.assign_picture(state, slot, body)
        title = "Replace frame image " + str(index + 1)
    elif action == "remove-picture":
        if index in recipe["protect"]:
            raise ValueError("Frame pinned")
        for field in ("holds", "foreign_frames", "art_frames", "repairs", "picture_origins"):
            recipe.get(field, {}).pop(str(index), None)
        engine.plan(meta, recipe)
        title = "Replacement removed from frame " + str(index + 1)
    else:
        raise ValueError("Unknown operation")
    return save(title, [[ref, index, index]])
