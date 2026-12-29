"""Short-lived CLI status, kept outside the workspace undo log."""
from contextlib import contextmanager, suppress
from contextvars import ContextVar
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
import re
from typing import Any
from threading import Event, Thread
from time import time
from uuid import uuid4

from contrast_studio.media import engine as e

LABELS = {
    "sam-mask": "Labs / SAM 2.1 mask",
    "markers": "Timeline markers", "prepare": "Import clips",
    "deliver": "Render and verify MP4", "verify-export": "Verify MP4",
    "pass": "Full review", "analyze": "Analysis", "render": "Render", "contact-sheet": "Contact sheets",
    "verify": "Preview changes", "edit": "Edit", "batch": "Batch edit", "track": "Tracking",
    "frames": "Read frames", "geometry": "Geometry", "compare": "Compare",
    "archive": "Pack project", "restore": "Restore project",
}
CANCELLABLE = {"sam-mask", "deliver", "verify-export", "pass", "analyze", "render", "contact-sheet",
               "verify", "batch", "edit", "frames", "archive", "prepare", "restore"}


@dataclass
class ActiveJob:
    row: dict[str, Any]
    path: Path
    last_update: float = 0


_current: ContextVar[ActiveJob | None] = ContextVar("current_job", default=None)


class Cancelled(InterruptedError):
    """Stop only between units of work and before publishing a completed result."""


def cancel(project, ident):
    if not isinstance(ident, str) or not re.fullmatch("[a-f0-9]{32}", ident):
        raise ValueError("Choose a running job")
    path = location(project).with_suffix("") / (ident + ".json")
    if not path.is_file() or time() - path.stat().st_mtime > 120 or not e.read(path).get("cancellable"):
        raise ValueError("This job is no longer running or cannot be stopped")
    path.with_suffix(".cancel").touch()
    return dict(id=ident, stopping=True)


def checkpoint(completed=0, total=0, stage=""):
    job = _current.get()
    if job is None:
        return
    row, path = job.row, job.path
    if path.with_suffix(".cancel").is_file():
        raise Cancelled("Cancelled")
    if not stage:
        return
    now = time()
    if row.get("stage") != stage or now - job.last_update >= .3 or completed == total:
        row.update(stage=stage, completed=completed, total=total)
        with suppress(OSError):
            e.save(path, row)
        job.last_update = now


def location(project):
    return e.DATA/"activity"/(sha256(project.encode()).hexdigest()+".json")


def status(project,*,recovery=False):
    path=location(project)
    now=time()
    active=[]
    interrupted=[]
    for job in path.with_suffix("").glob("*.json"):
        try:
            touched=job.stat().st_mtime
            if now-touched<120:
                active.append(dict(e.read(job), stopping=job.with_suffix('.cancel').exists()))
            elif recovery:
                interrupted.append(dict(e.read(job),status="unknown",lastHeartbeat=touched))
        except (OSError,ValueError):
            continue
    active.sort(key=lambda row:row["time"])
    last=None
    try:
        row=e.read(path)
        if row["status"]!="running" and (recovery or now-row["time"]<60):last=row
    except (OSError,ValueError,TypeError,KeyError):
        pass
    if recovery:
        unresolved=[job for job in interrupted if not last or job["lastHeartbeat"]>last["time"]]
        return dict(tasks=active,last=last,interrupted=max(unresolved,key=lambda r:r["lastHeartbeat"],default=None))
    return dict(tasks=active,task=active[0] if active else last,last=last)


def latest(project):
    return status(project)["task"]


def heartbeat(path,stop):
    while not stop.wait(30):
        with suppress(OSError):
            path.touch(exist_ok=True)


@contextmanager
def observe(project,action,body):
    if action not in LABELS or (action == "sam-mask" and body.get("mode", "preview") != "preview"):
        yield
        return
    project = project or ""
    ident=uuid4().hex
    row=dict(id=ident,project=project,action=action,label=LABELS[action], cancellable=action in CANCELLABLE,
             name=str(body.get("name") or "")[:120],time=time(),status="running")
    path=location(project).with_suffix("")/(ident+".json")
    with suppress(OSError):
        e.save(path,row)
    stop=Event()
    worker=Thread(target=heartbeat,args=(path,stop),daemon=True)
    worker.start()
    token = _current.set(ActiveJob(row, path))
    try:
        yield
    except Cancelled:
        row.update(status="cancelled")
        raise
    except Exception as exc:
        row.update(status="error",error=str(exc)[:300])
        raise
    else:
        row.update(status="done")
    finally:
        _current.reset(token)
        stop.set()
        worker.join()
        with suppress(OSError):
            e.save(location(project),dict(row,time=time()))
        with suppress(OSError):
            path.unlink(missing_ok=True)
            path.with_suffix('.cancel').unlink(missing_ok=True)
