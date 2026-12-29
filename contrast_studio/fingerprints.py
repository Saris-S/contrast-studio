"""Make review fingerprints portable between Windows checkouts and packaged builds."""
from hashlib import sha256
from pathlib import Path


def source_digest(path: Path) -> str:
    return sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
