"""Build the standalone Windows FFmpeg from pinned archives, including offline from a release."""
import argparse
import json
import shutil
import subprocess
from hashlib import file_digest
from pathlib import Path
from urllib.request import urlopen

HERE = Path(__file__).resolve().parent
RECIPE = ("rebuild.py", "build.sh", "sources.json")
RECEIPT = "ffmpeg-build.json"
BINARY = "ffmpeg.exe"


def sha(path):
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def packages():
    return json.loads((HERE / "sources.json").read_text("utf-8"))


def check(path, expected):
    if not path.is_file() or sha(path) != expected:
        raise ValueError(f"Missing file or SHA-256 mismatch for {path.name}. Rebuild from the pinned sources.")


def source_files(folder):
    """Only distribute these exact files, even if a builder left other files next to them."""
    pinned = {name: sha(HERE / name) for name in RECIPE}
    pinned.update({row["file"]: row["sha256"] for row in packages().values()})
    for name, digest in pinned.items():
        check(folder / name, digest)
    return pinned


def version(binary):
    return subprocess.check_output([binary, "-version"], encoding="utf-8", errors="replace").strip()


def record(binary, folder):
    config = version(binary)
    expected = Path(packages()["ffmpeg"]["file"]).name.removeprefix("ffmpeg-").split(".tar.")[0]
    required = ("--enable-gpl", "--enable-version3", "--enable-libx264", "--enable-libdav1d",
                "--enable-zlib", "--disable-autodetect", "--disable-network")
    if (not config.startswith(f"ffmpeg version {expected} ") or "--enable-nonfree" in config
            or not all(flag in config.split() for flag in required)):
        raise ValueError("Unexpected FFmpeg version or configuration. Check the release build recipe.")
    for flag in config.split():
        if flag.startswith("--enable-lib") and flag.removeprefix("--enable-lib") not in packages():
            raise ValueError(f"Untracked FFmpeg library in {flag}. Include its source and review its license.")
    return {"binary": sha(binary), "inputs": source_files(folder), "version": config}


def verify(binary, folder):
    """Check the staged executable, build inputs and configuration against the original build receipt."""
    receipt = folder / RECEIPT
    if not receipt.is_file():
        raise ValueError("Release packaging needs the matching FFmpeg sources. Run tools/media/rebuild.py.")
    built = json.loads(receipt.read_text("utf-8"))
    check(binary, built["binary"])
    if built != record(binary, folder):
        raise ValueError("FFmpeg sources or build options have changed. Rebuild the media tool.")
    return built


def prepare(source, folder, fetch):
    folder.mkdir()
    for name in RECIPE:
        shutil.copyfile(HERE / name, folder / name)
    for row in packages().values():
        archive = source / row["file"]
        dest = folder / row["file"]
        if archive.is_file():
            shutil.copyfile(archive, dest)
        elif fetch:
            with urlopen(row["url"], timeout=180) as response, dest.open("xb") as out:
                shutil.copyfileobj(response, out)
        else:
            raise FileNotFoundError(f"Missing {archive}. Supply the archives or use --fetch.")
    source_files(folder)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", type=Path, required=True, help="Empty directory for sources and build results")
    parser.add_argument("--sources", type=Path, default=HERE, help="Directory with the four source archives")
    parser.add_argument("--fetch", action="store_true", help="Download missing archives from the pinned URLs")
    parser.add_argument("--bash", default="bash", help="Git Bash or MSYS2 bash.exe")
    parser.add_argument("--jobs", default=4, type=int)
    args = parser.parse_args()
    work = args.work.resolve()
    work.mkdir(parents=True, exist_ok=True)
    if any(work.iterdir()) or any(c.isspace() for c in str(work)) or args.jobs < 1:
        parser.error("Use an empty work directory without whitespace and a positive job count")
    folder = work / "sources"
    prepare(args.sources.resolve(), folder, args.fetch)
    subprocess.run([args.bash, "--noprofile", "--norc", "sources/build.sh", str(args.jobs)],
                   cwd=work, check=True)
    built = record(work / BINARY, folder)
    (folder / RECEIPT).write_text(json.dumps(built, indent=2) + "\n", encoding="utf-8")
    print(work / BINARY, built["binary"])


if __name__ == "__main__":
    main()
