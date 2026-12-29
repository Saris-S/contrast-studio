"""Optional annotations follow a specific occurrence of a drawing, including repeats."""
from copy import deepcopy
import json
import re
from uuid import uuid4
from typing import Any, TypedDict

from contrast_studio.workspace import decisions
from contrast_studio.timeline import frame_access
from contrast_studio.timeline import projects


class MarkerView(TypedDict):
    project: str
    revision: int
    schema: dict[str, Any]
    clips: list[dict[str, Any]]
    events: list[dict[str, Any]]
    problems: list[dict[str, Any]]
    durationUs: int


SCHEMA = {
    "kinds": ["point", "range"],
    "intervals": ["range"],
    "colors": ["gold", "sky", "mint", "violet", "rose", "slate"],
    "icons": ["pin", "flag", "star", "sound", "cut", "eye"],
}


def editing(body):
    return bool({"upsert", "remove"}.intersection(body))


class Take:
    def __init__(self, part, layout, ordinal):
        slot, meta, _, offset, plan = part
        self.clip = slot + "/" + meta["id"]
        self.positions = plan["positions"]
        self.times = [round(t*1_000_000) for t in [*plan["times"], plan["duration"]]]
        self.blank = set(meta.get("lane_off", ()))
        self.offset = offset
        # The same timing map is used by workflow frames with address=drawing.
        # Number repeats before cuts. Removing repeat 1 must not retarget it to repeat 2.
        origins = {dest: (int(src), ordinal)
                   for src, row in frame_access.exposures(layout, self.clip).items()
                   for ordinal, dest in enumerate(row["positions"], 1)}
        self.anchors = []
        self.lookup = {}
        for i, pos in enumerate(self.positions, 1):
            anchor = origins.get(pos, (pos, 1))
            self.anchors.append(anchor)
            self.lookup[anchor] = i
        self.info = dict(clip=self.clip, name=meta["name"], ordinal=ordinal,
                         prefix=meta.get("prefix"), offset=offset, frames=len(self.positions),
                         durationUs=self.times[-1], blankCount=sum(p in self.blank for p in self.positions))

    def anchor(self, frame):
        if type(frame) is not int or not 1 <= frame <= len(self.positions):
            raise ValueError(f"Enter an output frame between 1 and {len(self.positions)}")
        if self.positions[frame-1] in self.blank:
            raise ValueError("All tracks are hidden at this frame")
        return list(self.anchors[frame-1])

    def resolve(self, cue):
        first = self.lookup.get(tuple(cue["start"]))
        last = self.lookup.get(tuple(cue["stop"]))
        if not first or not last:
            return dict(error="This drawing or occurrence was removed. Select a new frame.")
        if first > last:
            return dict(error="The markers are out of order. Adjust the range.")
        a, b = self.positions[first-1], self.positions[last-1]
        if a in self.blank or b in self.blank:
            return dict(error="All tracks are hidden. Restore the frame or move this marker.")
        return dict(first=first, last=last, startPosition=self.offset+a+1, endPosition=self.offset+b+1,
                    startUs=self.times[first-1],
                    endUs=self.times[last if cue["kind"] == "range" else first-1])


def entry(raw, takes):
    fields = {"id", "kind", "first", "last", "clip", "color", "icon", "label", "value", "metadata"}
    if not isinstance(raw, dict) or set(raw) - fields:
        raise ValueError("Check the marker fields")
    clip = raw.get("clip")
    if not isinstance(clip, str) or clip not in takes:
        raise ValueError("Choose a clip in this project")
    uid = raw.get("id", uuid4().hex)
    if not isinstance(uid, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", uid):
        raise ValueError("Use up to 64 letters, digits, hyphens or underscores for the marker ID")
    first = raw.get("first")
    last = raw.get("last", first)
    start, stop = takes[clip].anchor(first), takes[clip].anchor(last)
    kind = raw.get("kind", "point" if first == last else "range")
    if kind not in SCHEMA["kinds"] or last < first or (last != first and kind != "range"):
        raise ValueError("Enter one frame for a point or an ordered interval for a range")
    cue = dict(id=uid, clip=clip, start=start, stop=stop, kind=kind)
    for field in ("color", "icon"):
        choices = SCHEMA[field + "s"]
        value = raw.get(field, choices[0])
        if value not in choices:
            raise ValueError("Choose a marker color and symbol")
        cue[field] = value
    for field in ("label", "value"):
        value = raw.get(field, "")
        if not isinstance(value, str) or len(value) > 120 or any(ord(c) < 32 for c in value):
            raise ValueError("Use one line of up to 120 characters for the label or tag")
        cue[field] = value.strip()
    data = raw.get("metadata", {})
    if not isinstance(data, dict) or len(json.dumps(data, ensure_ascii=False, allow_nan=False)) > 4096:
        raise ValueError("Marker metadata must be a JSON object up to 4096 characters")
    cue["metadata"] = deepcopy(data)
    return cue


class Track:
    def __init__(self, state, key, parts):
        self.state = state
        self.key = key
        layout = projects.timeline(state, key)
        clips = [Take(p, layout, i) for i, p in enumerate(parts, 1)]
        self.takes = {take.clip: take for take in clips}
        self.saved = state.get("marker_tracks", {}).get(key, {"events": []})

    def view(self) -> MarkerView:
        clips, events, problems = [], [], []
        elapsed = 0
        starts = {}
        for take in self.takes.values():
            starts[take.clip] = elapsed
            clips.append(dict(take.info, positions=[take.offset+p+1 for p in take.positions],
                              drawings=[take.offset+p+1 for p, _ in take.anchors],
                              boundariesUs=take.times, offsetUs=elapsed))
            elapsed += take.times[-1]
        for marker in self.saved["events"]:
            take = self.takes.get(marker["clip"])
            row = dict(marker)
            if take:
                row.update(take.resolve(marker))
            else:
                row["error"] = "The clip was removed. Choose another clip for this marker."
            if "error" in row:
                problems.append(dict(id=row["id"], error=row["error"]))
            else:
                row.update(timelineStartUs=starts[take.clip]+row["startUs"],
                           timelineEndUs=starts[take.clip]+row["endUs"])
            events.append(row)
        events.sort(key=lambda c: c.get("timelineStartUs", -1))
        return dict(project=self.key, revision=self.state["revision"], schema=SCHEMA, clips=clips,
                    events=events, problems=problems, durationUs=elapsed)

    def update(self, body, commit):
        if type(body.get("revision")) is not int or body["revision"] != self.state["revision"]:
            raise ValueError("Markers may have changed. Reload this project.")
        track = deepcopy(self.saved)
        changed = {}
        remove = body.get("remove", [])
        upsert = body.get("upsert", [])
        if not isinstance(remove, list) or not isinstance(upsert, list):
            raise ValueError("Supply a list of markers or marker IDs")
        events = {c["id"]: c for c in track["events"]}
        for uid in remove:
            if not isinstance(uid, str) or uid not in events:
                raise ValueError("The marker no longer exists")
            del events[uid]
        for raw in upsert:
            cue = entry(raw, self.takes)
            if cue["id"] in changed or cue["id"] in remove:
                raise ValueError("A marker was specified twice")
            changed[cue["id"]] = cue
            events[cue["id"]] = cue
        if len(events) > 2000:
            raise ValueError("A project can contain up to 2000 markers")
        track["events"] = list(events.values())
        if track == self.saved:
            return False
        note = body.get("note", "")
        if not isinstance(note, str) or len(note) > 2000:
            raise ValueError("Limit the explanation to 2000 characters")
        if decisions.actor.get() == "ai" and not note.strip():
            raise ValueError("Explain your marker changes in note")
        before = {c["id"]: c for c in self.saved["events"]}
        diff = [uid for uid in dict.fromkeys([*before, *events]) if before.get(uid) != events.get(uid)]
        spans = []
        for cue in [*self.saved["events"], *events.values()]:
            if cue["id"] in diff:
                span = [cue["clip"], cue["start"][0], cue["stop"][0]]
                if span not in spans:
                    spans.append(span)
        title = "Markers / " + str(len(diff))
        if len(diff) == 1:
            uid = diff[0]
            verb = "Remove" if uid not in events else "Add" if uid not in before else "Edit"
            title = verb + " marker / " + ((events.get(uid) or before[uid])["label"] or uid)
        event = decisions.event(self.key, title, kind="decision", spans=spans, note=note.strip(), markerIds=diff)
        self.state.setdefault("marker_tracks", {})[self.key] = track
        commit(self.state, title, event=event)
        self.saved = track
        return True
