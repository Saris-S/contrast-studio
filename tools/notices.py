"""Collect and verify release notices and source archives for the Windows distribution."""
import json
import shutil
import subprocess
import sys
import tarfile
import tomllib
from hashlib import sha256
from importlib.metadata import distributions
from pathlib import Path

from tools.media import rebuild

ROOT = Path(__file__).resolve().parents[1]
CARGO = ROOT / "desktop"
FFMPEG = Path("engine/_internal/bin/ffmpeg.exe")
MEDIA = Path("sources/ffmpeg")
REGISTRY = "registry+https://github.com/rust-lang/crates.io-index"
NOTICE_WORDS = ("license", "licence", "copying", "copyright", "notice")


def notice_file(path):
    if path.suffix.lower() in {".py", ".pyc", ".pyi"}:
        return False
    return "licenses" in path.parts or any(word in path.name.lower() for word in NOTICE_WORDS)


def locked_crates(lock):
    rows = tomllib.loads(lock.read_text("utf-8"))["package"]
    return {f"{p['name']}-{p['version']}": p["checksum"] for p in rows if p.get("source") == REGISTRY}


def check_catalog(folder):
    rebuild.check(folder / "catalog.json", rebuild.sha(ROOT / "licenses/catalog.json"))
    data = json.loads((folder / "catalog.json").read_text("utf-8"))
    for name, info in data["files"].items():
        rebuild.check(folder / "upstream" / name, info["sha256"])
    for name, digest in data["binaries"].items():
        rebuild.check(folder.parent / name, digest)
    return data


class Inventory:
    def __init__(self, folder):
        self.folder = folder
        self.catalog = check_catalog(folder)
        self.seen = {info["sha256"]: "upstream/" + name for name, info in self.catalog["files"].items()}
        self.rows = {}

    def add(self, component, terms, paths, sources=()):
        refs = []
        for source in sorted(set(paths)):
            data = source.read_bytes()
            if not data.strip():
                raise ValueError(f"Empty notice for {component} in {source.name}")
            digest = sha256(data).hexdigest()
            if source.is_relative_to(self.folder):
                ref = source.relative_to(self.folder).as_posix()
            elif digest in self.seen:
                ref = self.seen[digest]
            else:
                suffix = ".html" if source.suffix == ".html" else ".txt"
                ref = f"{len(self.seen) + 1:04d}-{source.stem}{suffix}"
                (self.folder / ref).write_bytes(data)
                self.seen[digest] = ref
            if ref not in refs:
                refs.append(ref)
        if not refs:
            raise ValueError(f"Missing notice for {component}")
        if component in self.rows:
            raise ValueError(f"Duplicate inventory entry for {component}")
        self.rows[component] = {"license": terms, "files": refs, "sources": list(sources)}

    def native(self):
        for name, files in self.catalog["components"].items():
            self.add(name, "See original terms", [self.folder / "upstream" / f for f in files])

    def python(self):
        base = Path(sys.base_prefix)
        self.add("Python " + sys.version.split()[0], "PSF and bundled components", [base / "LICENSE.txt"])
        self.add("Tk", "Tcl/Tk", (base / "tcl").glob("tk*/license.terms"))
        for package in sorted(distributions(), key=lambda p: p.name.lower()):
            paths = [Path(str(package.locate_file(f))) for f in package.files or () if notice_file(f)]
            terms = package.metadata.get("License-Expression") or package.metadata.get("License", "")
            if not terms or len(terms) > 75 or "\n" in terms:
                terms = "See original terms"
            if package.name.lower() == "opencv-python-headless":
                terms = "MIT wrapper, Apache-2.0 OpenCV and bundled components"
            self.add(f"{package.name} {package.version}", terms, paths)

    def rust(self):
        def rustc(*args):
            return subprocess.check_output(["rustc", *args], cwd=ROOT, encoding="utf-8").strip()

        host = next(line[6:] for line in rustc("-vV").splitlines() if line.startswith("host: "))
        docs = Path(rustc("--print", "sysroot")) / "share/doc/rust"
        self.add(rustc("--version"), "Rust standard library and runtimes",
                 [docs / "COPYRIGHT-library.html", *sorted((docs / "licenses").glob("*.txt"))])
        metadata = json.loads(subprocess.check_output([
            "cargo", "metadata", "--offline", "--locked", "--format-version", "1",
            "--filter-platform", host, "--manifest-path", str(CARGO / "Cargo.toml")
        ], cwd=ROOT))
        destination = self.folder / "sources/rust"
        destination.mkdir(parents=True)
        pinned = locked_crates(Path(shutil.copyfile(CARGO / "Cargo.lock", destination / "Cargo.lock")))
        for row in metadata["packages"]:
            if row["id"] in metadata["workspace_members"]:
                continue
            ident = f"{row['name']}-{row['version']}"
            if row["source"] != REGISTRY or ident not in pinned:
                raise ValueError(f"Review non-registry dependency {ident} before packaging")
            root = Path(row["manifest_path"]).parent
            files = [p for p in root.iterdir() if p.is_file() and p.name.lower().startswith(NOTICE_WORDS)]
            if row["license_file"]:
                files.append(root / row["license_file"])
            if not files and ident in self.catalog["crates"]:
                files.append(self.folder / "upstream" / self.catalog["crates"][ident])
            sources = []
            if "MPL-2.0" in (row["license"] or ""):
                archive = root.parents[2] / "cache" / root.parent.name / (ident + ".crate")
                rebuild.check(archive, pinned[ident])
                shutil.copyfile(archive, destination / archive.name)
                sources.append("sources/rust/" + archive.name)
            self.add(ident, row["license"] or "See original terms", files, sources)

    def media(self, binary, source):
        data = rebuild.verify(binary, source)
        dest = self.folder / MEDIA
        dest.mkdir()
        for name in (*data["inputs"], rebuild.RECEIPT):
            shutil.copyfile(source / name, dest / name)
        shutil.copyfile(ROOT / "tools/media/README.md", dest / "README.md")
        shutil.copyfile(ROOT / "LICENSE", dest / "LICENSE")
        for key, row in rebuild.packages().items():
            archive = dest / row["file"]
            copies = []
            with tarfile.open(archive, "r:*") as upstream:
                for name in row["notices"]:
                    member = upstream.getmember(row["file"].split(".tar.")[0] + "/" + name)
                    if not member.isfile():
                        raise ValueError(f"Expected a regular notice for {key}")
                    notice = self.folder / f"{key}-{name}.txt"
                    original = upstream.extractfile(member)
                    if original is None:
                        raise ValueError(f"Missing media notice for {key}")
                    with original:
                        notice.write_bytes(original.read())
                    copies.append(notice)
            self.add(key, row["license"], copies, [archive.relative_to(self.folder).as_posix()])
        return data

    def write(self, media):
        (self.folder / "index.txt").write_text(index_text(self.rows, media), encoding="utf-8")
        files = {path.relative_to(self.folder).as_posix(): rebuild.sha(path)
                 for path in sorted(self.folder.rglob("*")) if path.is_file()}
        manifest = {"components": self.rows, "sha256": files}
        (self.folder / "index.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


def index_text(rows, media):
    lines = ["Windows build inventory including build-time dependencies",
             "Paths are relative to licenses. See THIRD_PARTY.md for the distribution terms.", ""]
    for name, row in rows.items():
        refs = ", ".join(row["files"] + row["sources"])
        lines.append(f"{name} | {row['license']} | {refs}")
    lines.extend(["", "FFmpeg build and source package in sources/ffmpeg", media["version"],
                  "SHA-256 " + media["binary"], ""])
    return "\n".join(lines)


def verify(target):
    folder = target / "licenses"
    if list(target.rglob("opencv_videoio_ffmpeg*.dll")):
        raise ValueError("Unexpected OpenCV FFmpeg plugin in the Windows release")
    for name in ("LICENSE", "THIRD_PARTY.md"):
        rebuild.check(target / name, rebuild.sha(ROOT / name))
    check_catalog(folder)
    manifest = json.loads((folder / "index.json").read_text("utf-8"))
    for file, digest in manifest["sha256"].items():
        rebuild.check(folder / file, digest)
    media = rebuild.verify(target / FFMPEG, folder / MEDIA)
    rows = manifest["components"]
    readable = (folder / "index.txt").read_text("utf-8")
    if not rebuild.packages().keys() <= rows.keys() or index_text(rows, media) != readable:
        raise ValueError("The readable and machine-readable inventories must cover the same components")
    pinned = locked_crates(folder / "sources/rust/Cargo.lock")
    if pinned != locked_crates(CARGO / "Cargo.lock"):
        raise ValueError("The packaged Cargo lock does not match the desktop build")
    for name, row in rows.items():
        if not row["files"] or not all(p in manifest["sha256"] for p in row["files"] + row["sources"]):
            raise ValueError(f"Incomplete license inventory for {name}")
        if "MPL-2.0" in row["license"]:
            archive = f"sources/rust/{name}.crate"
            if archive not in row["sources"]:
                raise ValueError(f"Missing corresponding source for {name}")
            rebuild.check(folder / archive, pinned[name])


def collect(target, source):
    folder = Path(shutil.copytree(ROOT / "licenses", target / "licenses"))
    inventory = Inventory(folder)
    inventory.native()
    inventory.python()
    inventory.rust()
    inventory.write(inventory.media(target / FFMPEG, source))
    verify(target)
