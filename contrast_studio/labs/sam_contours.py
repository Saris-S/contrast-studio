"""Convert a segmentation to an ordinary editor contour, reporting any topology loss."""
from typing import Any

from contrast_studio.media.vision import cv2 as cv, np
from contrast_studio.media.engine import patch_matte

MAX_POINTS = 192


def _outline(binary, positive, simplify):
    """Prefer a component containing inclusion prompts, then the largest region."""
    contours, hierarchy = cv.findContours(binary, cv.RETR_CCOMP, cv.CHAIN_APPROX_SIMPLE)
    if not contours:
        return None
    h, w = binary.shape
    seeds = [(x * (w - 1), y * (h - 1)) for x, y in positive]
    candidates = [i for i, row in enumerate(hierarchy[0]) if row[3] < 0]

    def score(i):
        hits = sum(cv.pointPolygonTest(contours[i], p, False) >= 0 for p in seeds)
        return hits, cv.contourArea(contours[i])

    index = max(candidates, key=score)
    contour = contours[index]
    if cv.contourArea(contour) < 2:
        return None
    epsilon = max(1.0, min(w, h) / 480) if simplify else .7
    while True:
        polygon = cv.approxPolyDP(contour, epsilon, True).reshape(-1, 2)
        if len(polygon) <= MAX_POINTS:
            break
        epsilon *= 1.2
    if len(polygon) < 3:
        return None
    if cv.contourArea(polygon, oriented=True) < 0:
        polygon = polygon[::-1]
    holes = sum(row[3] == index for row in hierarchy[0])
    return polygon / [w - 1, h - 1], len(candidates), int(holes)


def _extend(polygon, count):
    """Keep corners and insert missing vertices on the longest remaining edges."""
    while len(polygon) < count:
        following = np.roll(polygon, -1, axis=0)
        edge = int(np.argmax(((following - polygon) ** 2).sum(axis=1)))
        polygon = np.insert(polygon, edge + 1, (polygon[edge] + following[edge]) / 2, axis=0)
    return polygon


def _align(previous, polygon):
    # A contour's OpenCV start point can change abruptly as its highest pixel moves.
    distances = [np.sum((previous - np.roll(polygon, n, axis=0)) ** 2) for n in range(len(polygon))]
    return np.roll(polygon, int(np.argmin(distances)), axis=0)


def _measure(binary, points, frame, parts, holes):
    """Measure the final editable polygon, including any vertices added to match the track."""
    h, w = binary.shape
    drawn = patch_matte(w, h, {"points": points}, w) >= 128
    selected = binary > 0
    intersection = int(np.count_nonzero(drawn & selected))
    union = int(np.count_nonzero(drawn | selected))
    fidelity = intersection / union

    def inside(x, y):
        return drawn[round(y * (h - 1)), round(x * (w - 1))]

    issues = []
    if any(not inside(*p) for p in frame.get("positive", [])):
        issues.append("miss")
    if any(inside(*p) for p in frame.get("negative", [])):
        issues.append("spill")
    if parts > 1:
        issues.append("parts")
    if holes:
        issues.append("holes")
    if fidelity < .96:
        issues.append("detail")
    return dict(position=frame["position"], offset=frame["offset"], parts=parts, holes=holes,
                coverage=round(int(np.count_nonzero(selected)) / (h * w), 6),
                fidelity=round(fidelity, 5), issues=issues)


def convert(frames, anchor, read, checkpoint, *, simplify=False) -> dict[str, Any]:
    """Offsets include skipped columns. Do not extrapolate across a lost object."""
    outlines, missing = [], []
    for i, frame in enumerate(frames):
        checkpoint("converting", i, len(frames) * 2)
        binary = read(i)
        if binary is None or binary.ndim != 2 or min(binary.shape) < 2:
            raise ValueError("Invalid SAM output")
        result = _outline(binary, frame.get("positive", []), simplify)
        if result is None:
            missing.append(frame["position"])
        else:
            outlines.append(result)
    if missing:
        return dict(ok=False, error="lost", missing=missing)
    count = max(len(polygon) for polygon, _, _ in outlines)
    track, reports = {}, []
    previous = None
    for i, (polygon, parts, holes) in enumerate(outlines):
        checkpoint("converting", len(frames) + i, len(frames) * 2)
        current = _extend(polygon, count)
        if previous is not None:
            current = _align(previous, current)
        previous = current
        points = current.round(6).tolist()
        track[str(frames[i]["offset"])] = points
        # Read the small PNG again instead of retaining a full-resolution mask for each frame.
        reports.append(_measure(read(i), points, frames[i], parts, holes))
    options = dict(mask=dict(points=track[str(anchor)], feather=0))
    if len(track) > 1:
        options["track"] = track
    return dict(ok=True, options=options, frames=reports)
