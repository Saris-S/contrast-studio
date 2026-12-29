# Developing Contrast Studio

Read the [operating workflow](docs/workflow.md) before changing editing behavior. The primary operator is a visual agent. A person must be able to observe ongoing work, understand the reasons, compare the result, take over, undo or repeat the operation on the same project.

## Source layout

Run `application.py` from the checkout. It starts the CLI, MCP server or local editor through the same Python package. Use the module paths below to find each part of the application.

| Area | Responsibility |
|---|---|
| `contrast_studio/api.py`, `contrast_studio/commands/` | Command catalog, dispatch, requests and responses |
| `contrast_studio/clients/` | Process startup, HTTP, MCP and editor document assembly |
| `contrast_studio/workspace/` | Settings, project intent, activity, decisions and project archives |
| `contrast_studio/timeline/` | Clip occurrences, tracks, markers, timing, masks and keyframes |
| `contrast_studio/media/` | Frame I/O, geometry, composition, temporal processing and encoding |
| `contrast_studio/analysis/`, `contrast_studio/review/` | Measurements, review evidence and delivery decisions |
| `contrast_studio/labs/` | Optional segmentation worker and conversion to editable contours |
| `desktop/`, `web/`, `locales/` | Native Windows shell, editor UI and translations |
| `docs/`, `tests/`, `tools/` | Agent guides, automated checks and release tooling |

## One editor, multiple clients

- `api.py` is the command registry and dispatcher. Add an operation there once. Describe its scope, access, output and guide. Use the same handler for desktop requests, `application.py` CLI and `agent.py` MCP. Keep human file pickers in `http_adapter.py` and agent path checks in the adapter. Keep composition, validation, history and file layout independent of transport. No alternate agent library.
- `engine.py` owns frame access and encoding. `projects.py` resolves clip occurrences, tracks and layout. `frame_access.py` maps timeline, source and exposure addresses. `composition.py`, `keyframes.py`, `modifiers.py` and `temporal.py` resolve actual pixels. Reuse these paths for previews, inspections and renders. Expose identifiers, units and clear errors. Never infer intent from a file name.
- A write checks the current library revision under the common writer lock. Test stale versions and interrupted requests. `activity.py` reports active work and cooperatively cancels it. Publish only validated results. Keep view changes outside undo history. Isolate edit history, caches and approvals by project and actual inputs. Changes elsewhere may advance the library revision without invalidating the current picture.
- `quality_control.py` computes current assessments. `delivery.readiness` owns delivery eligibility. `evidence.py` exposes material from the actual reviewed version. Do not invent extra flags for approval. Update render or analysis digest inputs when implementation changes can affect outputs. Keep manual and AI history in the same project.
- Treat project files, original clips, comments and translations as data. Use bounded inputs and safe text rendering. Preserve path restrictions and desktop session checks. Do not make a local connector depend on a public service or a hidden browser profile.

The desktop startup is one local HTTP response. Keep each script and stylesheet in its own file. Declare it in `web/report.html` in execution order. `editor_document.py` combines only declared assets, scopes executable scripts to a fresh per-response nonce and passes translations and preferences as escaped JSON. The browser test uses this same entry point.

## Extend tools and guidance

1. Decide what owns the new behavior. Add a validated command and one state transition or measurement. Declare its guide in `api.ACTIONS` and include conditional writes in `mutates`. Apply the same preconditions to all clients. Use a typed transport field only for presentation or client policy.
2. Connect the existing component that owns the operation. For a new modifier, update the shared field definition, sampling, staging, masking rules, serialization, UI and evidence. Test undo, redo, copy, reopen, archive import and changes during review.
3. Add a language-neutral key to `locales/strings.csv` and fill English and Russian. Reference it as `tr("group.key")` in JavaScript or double braces in HTML. Keep machine IDs and user content independent of the language. Test longer labels and both locales.
4. Update the narrow reference in `docs/` and its example. Keep the workflow small. A new task can map to existing guides through `agent.TASKS`. For a new guide register it in `agent.GUIDES`, link it from the index and verify that the packaged client can open it. An agent must be able to start without access to code, a special skill or any prior chat.
5. Check on a fresh isolated library from both sides. Inspect the same pixels through the UI and MCP. A human edit must invalidate a conflicting agent write and remain visible in the next session. Compare results with the intended output and record limitations.

## Interface conventions

Keep the existing dark editor, typography, spacing, accent colors and roles. Use the shared timeline, inspector, dialog, transport, divider, tooltip and history components, including their input logic. Change a reused behavior in its owner. Reuse the same color and icon for the same object and its tooltip.

Keep editor preferences, project settings, the current object and its dependent controls separate. Use named blocks and visibly nested children. Make useful sections open initially and hide empty readouts. Place actions next to their targets. Keep toggles stationary when they reveal content. Reserve room for the longest state or translation. Label inputs and groups. Tooltips explain consequences, scopes and unavailable actions. Keep common icons compact and accessible. Name irreversible or ambiguous actions explicitly.

Preserve scroll, zoom, selection and typed text during updates. Offer optional following of agent edits. Make work, cancellation, errors and stale review status visible. Patch affected cells rather than rebuilding the timeline when possible. Keep local draft undo separate from global undo. Viewing controls never count as edits.

## Localization

The UTF-8 CSV uses stable row keys and language columns. Add a language code such as `es` or `zh-CN`, set `language.name` and `language.flag`, then translate each row from English. Keep placeholders such as `{count}` intact. CSV fields with commas or quotes must be quoted. Empty values fall back to English.

For an installed application copy `engine/_internal/locales/strings.csv` to `locales/strings.csv` inside the library and add a column there. A smaller file containing `key`, the new column and selected rows also works. Reopen the app and choose the language. An invalid custom table leaves the built-in languages available. A placeholder mismatch in a custom translation falls back to the original row and shows the key in settings. Avoid editing the packaged files in place.

## Checks

Use the environment from [README](README.md) with FFmpeg available. Run these commands from the source root. The test scripts use isolated temporary libraries. The Python suite includes the offline packaging checks. The browser check needs a browser and the timeline tests need Node.js. Supply two short clips for the handoff check.

~~~powershell
python -B -m unittest discover
node --test tests/test_timeline.cjs
python -B -m tests.browser_check --open --frames 1200
python -B -m tests.handoff_check --primary "D:/Fixtures/a.mp4" --secondary "D:/Fixtures/b.mp4"
~~~

The browser check generates test video and a temporary server. Check `ok`, `checks` and `errors`. Verify masks, color keys, comparison views, timing compensation, local draft undo, project undo, timeline positions and retained neighboring cells. Increase `--frames` to 3000 for a stress run. Compare on the same machine and viewport. `seekP95` measures event handling and layout, excluding asynchronous picture loading. `replacedNodes` measures timeline removals across edits.

The handoff check runs separate processes and an HTTP edit, then simulates a render interruption. `--alternate` supplies an extra source. Test a new session with a long constraint and more than five questions. Verify that a stale timeline or MP4 receipt cannot be approved. Simulate a lost response and ensure edits are not repeated. Test performance and visible motion separately.

## Build Windows x64

The reference Windows 10/11 x64 build uses CPython 3.14.6 with Tcl/Tk, PyInstaller 6.22.3, the packages in `requirements.txt`, Rust 1.101.0 for `x86_64-pc-windows-gnu`, LLVM-MinGW UCRT 20261215 and Microsoft WebView2. Cargo uses `desktop/Cargo.lock`. Use a clean Python environment. The inventory includes installed build tools. Keep media build tools in a separate environment.

1. Follow [the media recipe](tools/media/README.md) to create `D:\Builds\media-001\ffmpeg.exe` and `D:\Builds\media-001\sources`. For a packaged copy of this guide the recipe is in `licenses/sources/ffmpeg`.
2. Make the Rust toolchain, LLVM-MinGW bin directory and Python environment available in PowerShell. For an installer, provide NSIS 3.11 and the signed [Microsoft Evergreen bootstrapper](https://developer.microsoft.com/en-us/microsoft-edge/webview2/).
3. From the project root run the following. Choose fresh build, output and test folders.

~~~powershell
python -m pip install -r requirements.txt pyinstaller==6.22.3
$env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER = "x86_64-w64-mingw32-clang"
$env:CC = "x86_64-w64-mingw32-clang"
$env:RUSTFLAGS = "-C link-self-contained=yes"
python -B -m tools.package --work D:/Builds/contrast-001 --output dist/Release --ffmpeg D:/Builds/media-001/ffmpeg.exe --bootstrap D:/Tools/MicrosoftEdgeWebview2Setup.exe --makensis D:/Tools/NSIS/makensis.exe
python -B -m tests.check_package --app "dist/Release/Contrast Studio" --work D:/Builds/check-001
~~~

Without `--bootstrap` the build produces just the runnable folder. Compress the entire folder for the portable ZIP. `--runtime-only` creates a development engine. Reuse it with `--runtime` and the matching `--ffmpeg` only if the Python code, interpreter and installed dependencies still match. The release step checks the media recipe, source hashes and executable against their build receipt even for a reused engine. Local development with `CONTRAST_FFMPEG` remains independent of release packaging.

The package check verifies the shipped license inventory, covered sources and media binary. It starts its own local worker and a new MCP client on a clean library, hides system Python and FFmpeg from the child process search path and compares CLI, HTTP and MCP behavior. It checks read-only mode, stale edits, reversible previews, MP4 decoding and archive transfer. The work directory retains the results.

The launcher owns a private loopback worker with a random port and a per-launch session, confined navigation and no remote shell permissions. The smoke-test option `--test-window` creates a hidden window with a 90-second lifetime. Separately test a real WebView2 window with a fresh profile, changing language, observing an external edit and closing the application.

## Release review

- Review new native dependencies and changes to Python, OpenCV, Rust, the WebView2 loader, NSIS and the media toolchain. Update `licenses/catalog.json` and the original files in `licenses/upstream/` together. Keep the upstream bytes intact. Missing notices or source archives must fail packaging. The inventory cannot decide whether a new license requires additional source or permits a particular distribution.
- Read [the distribution notes](THIRD_PARTY.md). Check the installer and portable ZIP from fresh directories. Existing installations of earlier test builds can retain obsolete files. Verify startup, export, the MCP adapter and uninstall without using a personal library.
- Check publisher signing and generate final checksums after all packaging and signing steps. Keep build output, environments, personal data and footage out of the source archive.
