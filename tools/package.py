"""Build the Windows x64 release into an empty staging directory, without modifying an installed app."""
import argparse
import json
import os
import shutil
import subprocess
import sys
import tomllib
from importlib.metadata import distributions
from pathlib import Path

from contrast_studio.fingerprints import source_digest
from tools.media import rebuild

ROOT = Path(__file__).resolve().parents[1]
PACKAGE = ROOT / "contrast_studio"
SAM_WORKER = PACKAGE / "labs" / "sam_worker.py"
DESKTOP = ROOT / "desktop"
VERSION = tomllib.loads((DESKTOP / "Cargo.toml").read_text("utf-8"))["package"]["version"]
APP = "Contrast Studio"


def fingerprints():
    sources = [ROOT / "application.py", *PACKAGE.rglob("*.py")]
    files = {path.relative_to(ROOT).as_posix(): source_digest(path) for path in sources}
    return {**files, "$python": sys.version, "$packages": {p.name: p.version for p in distributions()}}


def freeze(work, ffmpeg):
    if not ffmpeg.is_file():
        raise FileNotFoundError("Set --ffmpeg to a local FFmpeg build with the libx264 encoder")
    if ffmpeg.name != "ffmpeg.exe":
        ffmpeg = Path(shutil.copyfile(ffmpeg, work / "ffmpeg.exe"))
    binary = subprocess.check_output([ffmpeg, "-hide_banner", "-encoders"], encoding="utf-8", errors="replace")
    if " libx264 " not in binary:
        raise ValueError("The chosen FFmpeg build does not provide libx264")
    manifest = work / "source-digests.json"
    manifest.write_text(json.dumps(fingerprints(), sort_keys=True), encoding="utf-8")
    subprocess.run([
        sys.executable, "-B", "-m", "PyInstaller", "--onedir", "--console", "--noupx",
        "--name", "contrast", "--icon", str(DESKTOP / "icons/icon.ico"),
        "--distpath", str(work / "runtime"), "--workpath", str(work / "freeze"),
        "--specpath", str(work), "--paths", str(ROOT),
        "--copy-metadata", "mcp", "--copy-metadata", "mcp-types",
        "--collect-data", "jsonschema_specifications",
        "--add-data", f"{manifest}{os.pathsep}.",
        "--add-data", f"{SAM_WORKER}{os.pathsep}{SAM_WORKER.parent.relative_to(ROOT)}",
        "--add-data", f"{ffmpeg}{os.pathsep}bin",
        str(ROOT / "application.py")
    ], cwd=ROOT, check=True)
    return work / "runtime" / "contrast"


def shell():
    subprocess.run(["cargo", "build", "--release", "--locked", "--manifest-path", str(DESKTOP / "Cargo.toml")],
                   cwd=ROOT, check=True)
    return Path(os.environ.get("CARGO_TARGET_DIR", DESKTOP / "target")).resolve() / "release"


def copy_runtime(engine, destination):
    """Keep the editor runtime separate from benchmark data and development settings."""
    # Video I/O uses the standalone executable. Windows 10 and 11 supply their own UCRT.
    skip = shutil.ignore_patterns("opencv_videoio_ffmpeg*.dll", "ucrtbase.dll", "api-ms-win-*.dll")

    def exclude(folder, names):
        ignored = skip(folder, names)
        if Path(folder) == engine / "_internal" / "jsonschema":
            ignored.add("benchmarks")
        return ignored

    shutil.copytree(engine, destination, ignore=exclude)
    resources = destination / "_internal"
    shutil.copytree(ROOT / "web", resources / "web", ignore=shutil.ignore_patterns("jsconfig.json"))
    shutil.copytree(ROOT / "locales", resources / "locales")


def publish(engine, native, target, media_sources):
    """Place resources next to the executable. No source tree or installed Python is needed."""
    manifest = json.loads((engine / "_internal/source-digests.json").read_text("utf-8"))
    if manifest != fingerprints():
        raise RuntimeError("Python sources or dependencies have changed. Rebuild the runtime first.")
    target.mkdir(parents=True, exist_ok=False)
    shutil.copyfile(native / "contrast-studio.exe", target / f"{APP}.exe")
    shutil.copyfile(native / "WebView2Loader.dll", target / "WebView2Loader.dll")
    copy_runtime(engine, target / "engine")
    shutil.copytree(ROOT / "docs", target / "docs")
    for name in ("AGENTS.md", "DEVELOPMENT.md", "README.md", "LICENSE", "THIRD_PARTY.md"):
        shutil.copyfile(ROOT / name, target / name)
    from tools.notices import collect
    collect(target, media_sources)


def package(target, installer, bootstrap, compiler, work):
    verify = ("$ErrorActionPreference='Stop'; $env:PSModulePath=Join-Path $PSHOME 'Modules'; "
              "$s=Get-AuthenticodeSignature -LiteralPath $env:BOOTSTRAP_FILE; "
              "if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notlike '*Microsoft Corporation*') "
              "{throw 'Invalid WebView2 publisher'}")
    subprocess.run(["powershell.exe", "-NoProfile", "-Command", verify], check=True,
                   env={**os.environ, "BOOTSTRAP_FILE": str(bootstrap)})
    # Never recursively remove an install location or the library. Only list packaged files.
    manifest = work / "installed.nsh"
    lines = []
    for path in sorted(target.rglob("*"), key=lambda p: len(p.parts), reverse=True):
        op = "RMDir" if path.is_dir() else "Delete"
        relative = str(path.relative_to(target)).replace("$", "$$")
        lines.append(f'{op} "$INSTDIR\\{relative}"')
    manifest.write_text("\n".join(lines), encoding="utf-8-sig")
    subprocess.run([compiler, "/V2", "/DVERSION=" + VERSION, "/DSOURCE=" + str(target),
                    "/DDEST=" + str(installer), "/DBOOTSTRAP=" + str(bootstrap),
                    "/DMANIFEST=" + str(manifest), str(DESKTOP / "installer.nsi")], check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", type=Path, required=True, help="Empty build directory")
    parser.add_argument("--output", type=Path, default=ROOT / "dist")
    parser.add_argument("--ffmpeg", type=Path, default=ROOT / "bin" / "ffmpeg.exe",
                        help="For a release use ffmpeg.exe from tools/media/rebuild.py with its sources directory")
    parser.add_argument("--runtime-only", action="store_true", help="Build just the engine for testing")
    parser.add_argument("--runtime", type=Path, help="Use a matching staged engine instead of freezing it again")
    parser.add_argument("--bootstrap", type=Path, help="Microsoft WebView2 Evergreen bootstrapper for the installer")
    parser.add_argument("--makensis", default="makensis")
    args = parser.parse_args()
    work = args.work.resolve()
    work.mkdir(parents=True, exist_ok=True)
    if any(work.iterdir()):
        parser.error("Choose an empty --work directory to preserve previous builds")
    if sys.platform != "win32" or sys.maxsize < 2**32:
        parser.error("This build target requires Windows and 64-bit CPython")
    os.environ.update(TEMP=str(work), TMP=str(work), TMPDIR=str(work), PYINSTALLER_CONFIG_DIR=str(work / "config"))
    ffmpeg = args.ffmpeg.resolve()
    media_sources = ffmpeg.parent / "sources"
    if not args.runtime_only:
        rebuild.verify(ffmpeg, media_sources)
    runtime = args.runtime.resolve() if args.runtime else freeze(work, ffmpeg)
    if args.runtime_only:
        print(runtime)
        return
    target = args.output.resolve() / APP
    publish(runtime, shell(), target, media_sources)
    if args.bootstrap:
        installer = target.parent / f"Contrast-Studio-{VERSION}-windows-x64-setup.exe"
        if installer.exists():
            parser.error("The installer exists. Choose a new --output folder.")
        package(target, installer, args.bootstrap.resolve(), args.makensis, work)
        print(installer, rebuild.sha(installer))
    print(target / f"{APP}.exe")


if __name__ == "__main__":
    main()
