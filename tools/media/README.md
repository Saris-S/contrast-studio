# Rebuilding the Windows x64 FFmpeg executable

This folder is the build recipe for one standalone program, FFmpeg. Contrast Studio calls it through command-line arguments and pipes. The packaged copy of this folder also contains four unmodified source archives and `ffmpeg-build.json`. The latter records the executable hash, input hashes, version and configuration. No application checkout or model weights are required for an offline rebuild.

## Inputs

- FFmpeg 8.1.4 with the GPL and version 3 switches. Upstream signs the release with fingerprint `FCF986EA15E6E293A5644F10B4322F04D67658D8`. See [FFmpeg release verification](https://ffmpeg.org/download.html).
- x264 revision `0480cb05fa188d37ae87e8f4fd8f1aea3711f7ee` for H.264 encoding.
- dav1d 1.6.0 for AV1 decoding and zlib 1.4 for compressed images.

`sources.json` records the upstream addresses, SHA-256 values and license file names. `build.sh` contains all build options. The resulting program is GPL-3.0-or-later. The MIT file here covers the original Contrast Studio build scripts. Keep all upstream licenses and source archives with the program.

## Build tools

Use 64-bit Windows. The following tools must be available to the build shell. They are separate from the media sources.

- Python 3.14 and [Git for Windows](https://gitforwindows.org/) with Bash, tar, gzip, xz, awk, diff and the usual Unix utilities.
- GNU Make 4.4.1 for the MSYS shell. The reference build used [Git for Windows SDK Make](https://github.com/git-for-windows/git-sdk-64/blob/01d68912007b02059865cfb07b3a7b3a5aacd32c/usr/bin/make.exe), SHA-256 `91b7e155590d59db22e5eb0a3ffeec6350149f70f9ed2c242d133e584eb72fee`.
- [LLVM-MinGW UCRT x86_64 20261215](https://github.com/mstorsjo/llvm-mingw/releases/tag/20261215), ZIP SHA-256 `3a8a99a53ba23f48e8f9c41214e3170a97aeb1b0b7d9dd2eb4e2c514669a2797`.
- [NASM 2.16.03 win64](https://www.nasm.us/pub/nasm/releasebuilds/2.16.03/win64/), ZIP SHA-256 `3ee4782247bcb874378d02f7eab4e294a84d3d15f3f6ee2de2f47a46aa7226e6`.
- Meson 1.13.1, Ninja 1.13.2 and pkgconf 3.0.7.post0. Use a separate environment for these tools to keep them out of the editor inventory.

## Steps

For the example below, extract LLVM-MinGW to `D:\BuildTools\llvm`, place `make.exe` and `nasm.exe` under `D:\BuildTools\bin` and run PowerShell from this folder. Prepare the tools once before going offline.

~~~powershell
python -m venv D:\BuildTools\media
D:\BuildTools\media\Scripts\python.exe -m pip install meson==1.13.1 ninja==1.13.2 pkgconf==3.0.7.post0
~~~

With those tools installed, run the following. Choose a new work path without spaces.

~~~powershell
$env:Path = "D:\BuildTools\media\Scripts;D:\BuildTools\bin;D:\BuildTools\llvm\bin;C:\Program Files\Git\usr\bin;$env:Path"
python -B rebuild.py --work D:\Builds\media-001 --bash "C:\Program Files\Git\bin\bash.exe" --jobs 4
~~~

In a source checkout, provide the directory containing the archives with `--sources D:\Archives`, or add `--fetch` to download missing archives. No downloads are attempted by default. A mismatched archive stops the build before extraction. No files are installed system-wide.

The executable is `D:\Builds\media-001\ffmpeg.exe`. Run it with `-version` and `-L`. Keep the adjacent `sources` directory intact when packaging. Toolchain changes may change the output hash. For each new release review every changed input, update the versioned notices and run the package checks.
