"""Shared user installation and interruptible, offline inference for the mask lab."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import subprocess
import time

WORKER = Path(__file__).with_name("sam_worker.py")
_LOCAL = Path.home() / "AppData" / "Local" if os.name == "nt" else Path.home() / ".local" / "share"
SETTINGS = Path(os.environ.get("LOCALAPPDATA") or _LOCAL) / "StudioSAM"


def runtime():
    """Only trusted per-user configuration may select the interpreter or model."""
    directory = os.environ.get("STUDIO_SAM_HOME")
    if not directory:
        config = SETTINGS / "lab.json"
        if not config.exists():
            return None
        try:
            directory = json.loads(config.read_text(encoding="utf-8-sig"))["runtime"]
        except (OSError, ValueError, KeyError, TypeError):
            return None
    if not isinstance(directory, str) or not Path(directory).is_absolute():
        return None
    home = Path(directory)
    executables = ("env/python.exe", "env/Scripts/python.exe") if os.name == "nt" else ("env/bin/python",)
    interpreter = next((home / path for path in executables if (home / path).is_file()), None)
    if not interpreter or not WORKER.is_file() or not (home / "sam2.1_hiera_large.pt").is_file():
        return None
    if not (home / "meta-sam2" / "sam2" / "build_sam.py").is_file():
        return None
    return home, interpreter


@contextmanager
def reserve():
    """The desktop, CLI and second editor may compete for the same GPU."""
    SETTINGS.mkdir(parents=True, exist_ok=True)
    with (SETTINGS / "inference.lock").open("a+b") as lock:
        try:
            if os.name == "nt":
                import msvcrt
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            yield False
            return
        yield True  # Closing the descriptor releases the OS lock, including after a crash.


def _events(stream):
    while True:
        offset = stream.tell()
        line = stream.readline()
        if not line.endswith(b"\n"):
            stream.seek(offset)
            return
        try:
            data = json.loads(line)
        except ValueError:
            continue
        if isinstance(data, dict) and "stage" in data:
            yield data


def infer(installation, work, request, checkpoint):
    home, interpreter = installation
    (work / "request.json").write_text(json.dumps(request), encoding="utf-8")
    env = {k: v for k, v in os.environ.items() if not k.startswith(("PYTHON", "_PYI_"))}
    env.update(TEMP=str(work), TMP=str(work), TMPDIR=str(work), OMP_NUM_THREADS="4",
               HF_HUB_OFFLINE="1", PYINSTALLER_RESET_ENVIRONMENT="1")
    command = [str(interpreter), "-I", "-B", "-u", str(WORKER), str(home), str(work)]
    log = work / "progress.jsonl"
    stage, completed, device = "loading", 0, None
    started = time.monotonic()
    with log.open("wb") as out, log.open("rb") as events, (work / "worker.log").open("wb") as errors:
        with subprocess.Popen(command, cwd=home, env=env, stdin=subprocess.DEVNULL, stdout=out,
                              stderr=errors, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)) as process:
            try:
                while True:
                    finished = process.poll() is not None
                    for message in _events(events):
                        stage = message["stage"]
                        completed = message.get("completed", completed)
                        device = message.get("device", device)
                    checkpoint(stage, completed, len(request["paths"]))
                    if finished:
                        break
                    if time.monotonic() - started > 1800:
                        return dict(ok=False, error="timeout")
                    time.sleep(.15)
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait()
    if process.returncode or stage != "finished":
        reason = stage if stage in ("checksum", "memory", "dependencies") else "failed"
        return dict(ok=False, error=reason)
    return dict(ok=True, device=device)
