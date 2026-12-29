"""Small, paged responses for clients that cannot open the editor's filesystem."""
from pathlib import Path
import re

from contrast_studio.media import engine as e
from contrast_studio.review import quality_control as qc


def page(items, body, default=10):
    offset, limit = body.get("offset", 0), body.get("limit", default)
    if type(offset) is not int or offset < 0 or type(limit) is not int or not 1 <= limit <= 100:
        raise ValueError("Choose a nonnegative offset and a limit from 1 to 100")
    end = offset + limit
    return dict(total=len(items), offset=offset, nextOffset=end if end < len(items) else None, items=items[offset:end])


def read_receipt(path):
    if not re.fullmatch(r"review-[a-f0-9]{24}\.json", path.name) or not path.is_file() or path.stat().st_size > 8192:
        raise ValueError("Review file not found")
    proof = e.read(path)
    if not isinstance(proof, dict) or path.stem != "review-" + qc.digest(proof)[:24]:
        raise ValueError("Invalid review receipt")
    return proof


def materials(project, body):
    path = Path(body["reviewFile"]).resolve()
    proof = read_receipt(path)
    if proof["project"] != project:
        raise ValueError("A different project was reviewed")
    files = []
    if proof["target"] == "timeline":
        for prefix in ("sheet", "seam", "check"):
            files.extend(str(file) for file in sorted(path.parent.glob(prefix + "-*.png")) if file.is_file())
    return dict(receipt=proof, sheets=page(files, body, 24))


def summary(result, folder=None):
    if not isinstance(result, dict):
        return result
    if result.get("reviewFile"):
        view = materials(result["project"], result)
        result = dict(result, reviewStamp=view["receipt"]["stamp"], sheets=view["sheets"])
    elif folder and (set(result) == {"folder"} or "boundaries" in result):
        paths = [str(file) for file in sorted(folder.glob("*.png"))]
        result = dict(result, sheets=page(paths, {}, 24))
    return result


def findings(state, project, parts, loop, body):
    """Report only findings that match this exact timeline, with the current review status."""
    path = qc.cache_file(project, loop, qc.media_stamp(parts))
    if not path.is_file():
        raise ValueError("Run technical analysis on the entire sequence")
    report = e.read(path)
    view = qc.overview(state, project, parts, loop)
    status = {(f["from"], f["to"], f["kind"]): f["status"] for f in view["findings"]}
    rows = []
    for row in report.get("rows", []):
        reasons = {k: status.get((row["from"], row["to"], k), "unknown") for k in row["reasons"]}
        if body.get("kind") and body["kind"] not in reasons:
            continue
        if body.get("pending") and not any(v in ("unknown", "defect", "recheck") for v in reasons.values()):
            continue
        if reasons or body.get("all"):
            rows.append(dict(row, review=reasons))
    return dict(project=project, revision=state["revision"], loop=loop, **page(rows, body, 4))
