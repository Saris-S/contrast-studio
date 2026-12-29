"""Read-only timeline tools shared by the desktop and external clients."""
from copy import deepcopy

from contrast_studio.analysis import curves_report
from contrast_studio.media import engine as e
from contrast_studio.analysis import motion_analysis
from contrast_studio.timeline import projects
from contrast_studio.analysis import review_spots
from contrast_studio.clients import studio
from contrast_studio.analysis import transition_color
from contrast_studio.analysis.cut_analysis import AssemblyAnalysis


TOOLS = {
    "traces": "Measure the six graphs shown on the timeline",
    "review-spots": "Locate changed areas on nearby frames",
    "seams": "Compare images on both sides of project joins",
    "curve-scope": "Read tone curves and detect mixed values for a selection",
    "pixel-audit": "Measure local brightness changes on aligned pixels",
    "pixel-mask": "Show which pixels could not be aligned at a transition",
    "transition-preview": "Preview a proposed or saved color match at a join",
    "motion": "Measure optical flow and prediction in both directions",
    "importance": "Score frame importance and find candidate cuts",
    "candidates": "Search for a smooth join near a selected interval",
    "audition": "Preview a cut without editing the timeline",
    "key-samples": "Sample or simplify keyframes without modifying the saved effect",
}


def motion(state, key, methods, width, history, loop):
    sources = {}
    entries = []
    for slot, meta, recipe, _, plan in studio.assembly_parts(state, key):
        sources[slot] = meta, recipe
        ends = [*plan["times"][1:], plan["duration"]]
        durations = [b - a for a, b in zip(plan["times"], ends)]
        entries.extend((slot, i, dt, e.output_size(meta)[0])
                       for i, dt in zip(e.picture_refs(meta, plan), durations))

    def image(slot, index, size):
        meta, recipe = sources[slot]
        return e.output_frame(meta, recipe, index, size)

    rows = motion_analysis.analyse(entries, image, methods, width, history, wrap=loop)
    if "lk" in methods and entries:
        reverse = [(slot, i, entries[(j-1) % len(entries)][2], w)
                   for j, (slot, i, _, w) in reversed(list(enumerate(entries)))]
        back = motion_analysis.analyse(reverse, image, {"lk"}, width, history, wrap=loop)
        for j, row in enumerate(rows):
            if j or loop:
                row["lk_back"] = back[-j % len(back)].get("lk")
    return {"frames": rows}


def curve_scope(state, project, body):
    rows = studio.curve_scope(state, project, body["first"], body["last"])
    slot, source, n, pos, base = next((r for r in rows if r[2] == body.get("target")), rows[0])
    recipes = {k: studio.item(state, k)[1].get("tone_curves", {}) for k in {row[0] for row in rows}}
    curve = recipes[slot].get(str(source), {})
    mixed = any(recipes[k].get(str(i), {}) != curve for k, i, *_ in rows)
    return dict(slot=slot, i=source, number=n, pos=pos, base=base, curve=curve, count=len(rows), mixed=mixed)


def audition(original, key, first, last, loop):
    state = deepcopy(original)
    if key in projects.assemblies(state):
        parts = studio.edit_assembly(state, key, first, last, "cut")
        view = {slot: dict(plan=e.plan(m, r, include_muted=True), recipe=r) for slot, m, r, _, _ in parts}
        return dict(parts=view, analysis=AssemblyAnalysis(parts, loop=loop).report(False))
    studio.edit_frames(state, key, first, last, "cut")
    meta, recipe = studio.item(state, key)
    return dict(recipe=recipe, plan=e.plan(meta, recipe, include_muted=True),
                analysis=studio.analyzer(state, key, loop).report(include_blocks=False))


def run(action, state, project, body, loop, out):
    if action == "key-samples":
        args = body["kind"], body["keys"], body["count"]
        if "simplify" in body:
            return projects.keyframes.simplify(*args, body["simplify"], body.get("tolerance", 0))
        return {"samples": projects.keyframes.samples(*args)}
    if action == "seams":
        return {"joins": studio.seams(state, project, loop)}
    if not project:
        raise ValueError("Specify a project with -p")
    if loop is None:
        loop = projects.loop_enabled(state, project)
    if action == "traces":
        rows = curves_report.traces(studio.assembly_parts(state, project), loop)
        return dict(fields=["position0", *curves_report.FIELDS], rows=rows)
    if action == "review-spots":
        return review_spots.analyse(studio.assembly_parts(state, project), loop)
    if action == "curve-scope":
        return curve_scope(state, project, body)
    if action == "pixel-audit":
        return studio.project_pixel_audit(state, project, body.get("percent", 5), loop)
    if action == "pixel-mask":
        png = studio.mask_for_transition(state, project, body["target"], loop)
        if out is None:
            return png
        path = out / "alignment.png"
        path.write_bytes(png)
        return dict(path=str(path), revision=state["revision"], target=body["target"])
    if action == "transition-preview":
        args = studio.assembly_parts(state, project), body["first"], body["last"], loop
        if body.get("saved"):
            return transition_color.saved_review(*args, state.get("history", {}).get("undo", []))
        return transition_color.propose(*args)[1]
    if action == "importance":
        return studio.analyzer(state, project, loop).report(include_blocks=body.get("blocks", True))
    if action == "audition":
        return audition(state, project, body["first"], body["last"], loop)
    methods = set(body.get("methods", ["lk", "dis"] if action == "motion" else []))
    width, history = body.get("width", 240), body.get("history", 3)
    if action == "motion":
        return motion(state, project, methods, width, history, loop)
    if action == "candidates":
        if methods - {"lk", "dis"} or width not in (144, 240, 360) or not 1 <= history <= 5:
            raise ValueError("Check the analysis method, width and history")
        result = studio.analyzer(state, project, loop).search(
            body["first"], body["last"], max_percent=body.get("max_percent", 50),
            max_offset=body.get("max_offset", 10))
        if not methods:
            return result
        score = studio.assembly_candidate_motion if project in projects.assemblies(state) else studio.candidate_motion
        return score(state, project, result, methods, width, history)
    raise ValueError("Unknown command. Read the command catalog.")
