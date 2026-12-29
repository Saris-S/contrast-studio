"""One reversible group of native timeline commands. No media or project snapshots in the report."""
from copy import deepcopy
from uuid import uuid4

from contrast_studio.workspace import decisions
from contrast_studio.timeline import projects

SETS = {"hidden_cells", "mute", "solo", "cut", "drop"}


def delta(old, new, path=()):
    if old == new:
        return
    if isinstance(old, dict) and isinstance(new, dict):
        for key in sorted(old.keys() | new.keys()):
            yield from delta(old.get(key), new.get(key), path+(key,))
    elif path[-1] in SETS:
        left, right = set(old or []), set(new or [])
        for value in sorted(left ^ right, key=str):
            yield [list(path), value in left, value in right, value]
    elif (path[-1] in ("effects", "groups", "patches", "placements", "timing_groups", "base", "edits")
          or len(path)==2 and path[0]=="comments" or path[:-1]==("timeline","patches")) and (old is None or new is None):
        yield from delta(old or {}, new or {}, path)
    else:
        yield [list(path), old, new]


def view(state, project):
    recipes={}
    for slot,asset in clip_ids(state,project):
        take=state.get("takes",{}).get(slot)
        recipes[slot]=deepcopy(take["recipe"] if take else state["recipes"][slot+"/"+asset])
    return {"timeline":deepcopy(projects.timeline(state, project)),
            "recipes":recipes,
            "comments":deepcopy(state.get("frame_comments", {}))}


def toggle(state, project, ident, enabled):
    entry = state.get("batches", {}).get(project, {}).get(ident)
    if not entry or type(enabled) is not bool or entry["enabled"] == enabled:
        raise ValueError("The group is unavailable or its state has changed")
    if entry["clips"]!=clip_ids(state,project):
        raise ValueError("Project contents changed. Check group links.")
    draft = view(state, project)
    for path, before, after, *member in entry["delta"]:
        current, target = (before, after) if enabled else (after, before)
        parent = draft
        for name in path[:-1]:
            parent = parent.setdefault(name, {})
            if not isinstance(parent, dict):
                raise ValueError("Track structure changed")
        name = path[-1]
        if member:
            values = parent.get(name, [])
            actual = member[0] in values
        else:
            actual = parent.get(name)
        if actual != current:
            raise ValueError("Conflict with another edit ("+str(name)+"). Disable the dependent group first.")
        if member:
            parent[name] = values+[member[0]] if target else [v for v in values if v != member[0]]
        elif target is None:
            parent.pop(name, None)
        else:
            parent[name] = deepcopy(target)
    layout = draft["timeline"]
    if layout["lanes"] != entry["lanes"] and not any(p[0]==["timeline","lanes"] for p in entry["delta"]):
        raise ValueError("Tracks changed. Check group links.")
    used = {str(k) for k,v in layout.get("patches",{}).items() if v}
    used.update(str(v) for v in layout.get("placements",{}).values() if v is not None)
    used.update(str(v) for v in layout["solo"]+layout["mute"])
    for effect in layout.get("effects",{}).values():
        opts = effect.get("options",{})
        used.update(str(v) for v in [opts.get("lane"),*opts.get("lane_track",[])] if v is not None)
    if used - set(map(str,layout["lanes"])):
        raise ValueError("Another edit uses this track")
    for slot,asset in entry["clips"]:
        if slot in state.get("takes",{}):
            state["takes"][slot]["recipe"]=draft["recipes"][slot]
        else:
            state["recipes"][slot+"/"+asset]=draft["recipes"][slot]
    state.setdefault("timelines",{})[project] = layout
    state["frame_comments"] = draft["comments"]
    entry["enabled"] = enabled
    return ("Group enabled " if enabled else "Group disabled ")+entry["name"]


def clip_ids(state,project):
    return [[part["key"],state.get("takes",{}).get(part["key"],{}).get("asset") or state["slots"].get(part["key"])]
            for part in projects.segments(state,project)]


def prepare(source, project, body, metadata, edit_frames):
    """Only publish this copy after all commands and checks succeed."""
    state = deepcopy(source)
    parts = projects.segments(state,project)
    if not parts:
        raise ValueError("Add a clip")
    if body.get("op") == "toggle_batch":
        title = toggle(state, project, body["id"], body["enabled"])
        return state, title, body["id"]
    name = body.get("name","").strip()
    commands = body.get("commands")
    if not name or not isinstance(commands,list) or not 1 <= len(commands) <= 1000:
        raise ValueError("Provide a name and a list of commands")
    if any(cmd.get("op") not in ("comment","add","add_edit","group","ungroup") for cmd in commands):
        if not isinstance(body.get("note"),str) or not body["note"][:3000].strip():
            raise ValueError("Explain the reason and goal of the creative edit in note")
    baseline = view(state,project)
    steps = []
    slots = {p["key"] for p in parts}
    for cmd in commands:
        if cmd.get("key",project)!=project or "source_slot" in cmd:
            raise ValueError("Use one project and registered assets")
        spans=decisions.ranges(cmd,projects.timeline(state,project))
        if cmd["op"] in ("cut","restore"):
            slot,asset=cmd["clip"].split("/")
            if [slot,asset] not in clip_ids(state,project):raise ValueError("Clip missing from project")
            first,last=cmd["first"],cmd["last"]
            if not 1<=first<=last<=metadata(asset)["count"]:raise ValueError("Check range boundaries")
            recipe=view(state,project)["recipes"][slot]
            if cmd["op"]=="cut" and set(range(first-1,last)) & set(recipe.get("protect",[])):
                raise ValueError("Range includes protected frames")
            edit_frames(state,slot,first,last,cmd["op"])
            title=("Excluded" if cmd["op"]=="cut" else "Restored")+f" frames {first}-{last}"
        elif cmd["op"]=="comment":
            clip, idx, layer = cmd["clip"], cmd["i"], cmd.get("layer","base")
            slot, asset = clip.split("/")
            actual = state.get("takes",{}).get(slot,{}).get("asset") or state["slots"].get(slot)
            if (slot not in slots or actual != asset or type(idx)!=int or not 0<=idx<metadata(asset)["count"]
                    or layer not in ("base","edits") or len(cmd["text"])>2000):
                raise ValueError("Check comment address and length")
            notes = state.setdefault("frame_comments",{}).setdefault(clip,{}).setdefault(layer,{})
            notes[str(idx)] = cmd["text"].strip()
            title = f"Frame comment {idx+1}"
        else:
            if cmd["op"]=="effect" and not cmd.get("keep_keys") and not cmd.get("id"):
                chunks=cmd.get("chunks")
                if isinstance(chunks,list) and all(isinstance(c,list) and len(c)==3 and
                        type(c[1])==type(c[2])==int for c in chunks):
                    count=sum(b-a+1 for _,a,b in chunks)
                    plan=projects.keyframes.simplify(cmd.get("kind"),cmd.get("keys"),count)
                    cmd=dict(cmd,keys=plan["keys"])
            _,title = projects.edit_timeline(state,{**cmd,"key":project},metadata)
        steps.append({"title":title,"command":cmd,"spans":spans})
    final = view(state,project)
    changes = list(delta(baseline,final))
    if not changes:
        raise ValueError("Commands made no changes to the edit")
    ident = uuid4().hex
    state.setdefault("batches",{}).setdefault(project,{})[ident] = dict(
        name=name[:150],note=str(body.get("note",""))[:3000],enabled=True,
        clips=clip_ids(state,project),lanes=deepcopy(final["timeline"]["lanes"]),steps=steps,delta=changes)
    return state, name, ident


def summaries(state):
    return {project:{ident:{k:v for k,v in group.items() if k not in ("delta","lanes")}
                     for ident,group in groups.items()} for project,groups in state.get("batches",{}).items()}
