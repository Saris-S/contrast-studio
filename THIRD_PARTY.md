# Third-party software and source availability

The [MIT license](LICENSE) covers the original Contrast Studio code and build scripts. Preserve it when redistributing that code. Third-party components retain their own terms. A video, a model or a project does not acquire an MIT license by being used in this editor.

## Where to find the materials

Both the portable Windows package and the installed application include the following files. Keep them together when sharing a build. No internet connection is needed to obtain the covered source from either package.

| Location | Contents |
| --- | --- |
| `licenses/index.txt` | Readable list of components, licenses and files, including build tools |
| `licenses/index.json` | The same entries with relative paths and SHA-256 values |
| `licenses/catalog.json` and `licenses/upstream/` | Origins, hashes and unmodified notices that supplement the Python wheels and Rust crates |
| `licenses/sources/ffmpeg/` | Complete unmodified FFmpeg, x264, dav1d and zlib archives, build scripts, instructions and matching binary receipt |
| `licenses/sources/rust/` | The desktop dependency lock and unmodified source packages for every MPL 2.0 crate in the Windows build |

The editor source ZIP contains the build recipes and supplemental notices. It contains no FFmpeg executable. See [DEVELOPMENT.md](DEVELOPMENT.md) for a build from source. For each binary release, supply the matching source materials, including any downstream changes and build scripts, with the binaries. Do not mix material from different builds.

## Standalone FFmpeg

Contrast Studio starts a separate `engine/_internal/bin/ffmpeg.exe` process and exchanges media through files and pipes. The packaged FFmpeg 8.1.4 uses libx264 and the GPL and version 3 switches. This executable is available under the [GNU General Public License version 3 or later](licenses/GPLv3.txt). You can inspect, modify, rebuild and replace it. FFmpeg is a trademark of Fabrice Bellard, originator of the FFmpeg project.

The source directory contains the exact archives used for the build and their terms. Follow its `README.md` to rebuild from local files. The FFmpeg tree includes the original notices for its component libraries. x264 uses GPL version 2 or later. dav1d uses the two-clause BSD license. zlib uses the zlib license. See [FFmpeg licensing](https://ffmpeg.org/doxygen/trunk/md_LICENSE.html) and [distribution and patent guidance](https://ffmpeg.org/legal.html). No additional codec patent rights are granted by the editor's MIT license.

The Windows release omits the optional OpenCV FFmpeg video I/O plug-in. The original OpenCV wheel notices cover more configurations and platforms than this package. The standalone source-only `pixel_audit.py` utility can use the installed wheel's video backend in a development environment.

## Desktop, runtime and image processing

- Tauri and its dependencies are resolved for the Windows target from the desktop Cargo lock. For [MPL 2.0](licenses/upstream/MPL-2.0.txt) files, each supplied `.crate` is a gzip-compressed tar archive. For example, from `licenses/sources/rust` run `tar -xf selectors-0.41.0.crate` to read or change the source. These files remain under MPL 2.0.
- The package includes CPython, Tcl/Tk, NumPy with native math libraries, OpenCV, the MCP SDK and their dependencies. See the inventory for Python's Windows terms, the GCC runtime exception in the NumPy notices, the [PyInstaller bootloader exception](https://pyinstaller.org/en/stable/license.html), and the applicable OpenSSL and image library notices.
- This software is based in part on the work of the Independent JPEG Group. The original IJG README and libjpeg-turbo license are in `licenses/upstream`. The [Intel IPP terms](licenses/upstream/IPP-EULA.rtf) apply to the Intel components within the Windows OpenCV binary.
- The Rust WebView2 bindings and the Microsoft WebView2 Loader have separate notices. Microsoft supplies the Evergreen runtime separately. The installer uses the signed Microsoft bootstrapper if needed. See [Microsoft's distribution instructions](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution). Use the Microsoft distributable code only under its Windows terms as reproduced in the CPython notice. Keep its copyright and trademark notices intact.
- The installer uses NSIS 3.11 with zlib compression. Its [license file](licenses/upstream/NSIS.txt) also describes alternative NSIS compressors.

## Optional SAM lab

Only the original integration and worker are included. Users install [SAM 2](https://github.com/facebookresearch/sam2#license), the [SAM 2.1 Large checkpoint](https://huggingface.co/facebook/sam2.1-hiera-large), PyTorch and torchvision separately. Meta publishes SAM 2 code and checkpoints under Apache 2.0, with separate notices for third-party code. See [mask setup](docs/masks.md). Redistributing models or a separate inference environment would require a new inventory.
