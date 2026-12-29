"""Frame exposure modifiers stored against a clip occurrence and a track."""


def mapping(group):
    first, last, pin = (group[k] for k in ("first", "last", "pin"))
    drawings = group["drawings"]
    end = first + len(drawings) - 1
    result = dict(enumerate(drawings, first))
    for pos in range(end + 1, pin):
        source = last + (pos - end) * (pin - last) / (pin - end)
        result[pos] = min(pin - 1, int(source + .5))
    return {pos: source for pos, source in result.items() if pos != source}


def save(catalog, ident, draft, count):
    first, last, pin = (draft.get(k) for k in ("first", "last", "pin"))
    drawings = draft.get("drawings")
    if not all(type(v) is int for v in (first, last, pin)) or not 0 <= first < last < pin <= count:
        raise ValueError("Choose a continuous range and the frame at which original timing resumes.")
    if not isinstance(drawings, list) or not 1 <= len(drawings) <= pin - first:
        raise ValueError("Too few positions before the pinned frame to apply this shift.")
    if (any(type(i) is not int for i in drawings) or drawings != sorted(drawings)
            or drawings[0] < first or drawings[-1] != last):
        raise ValueError("Preserve image order and the last frame in the group.")
    if last < pin - 1 and len(drawings) == pin - first:
        raise ValueError("Leave at least one position for motion before the pinned frame.")
    for key, group in catalog.items():
        if key == ident or group["lane"] != draft["lane"] or group["clip"] != draft["clip"]:
            continue
        if max(first, group["first"]) < min(pin, group["pin"]):
            raise ValueError("This range overlaps another timing group on this track.")
    enabled = catalog.get(ident, {}).get("enabled", True)
    catalog[ident] = {k: draft[k] for k in ("lane", "clip", "first", "last", "pin", "drawings")}
    if not enabled:
        catalog[ident]["enabled"] = False
