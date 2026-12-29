# Contrast Studio

**Repair AI-generated video frame by frame.** Connect a visual AI agent over the Model Context Protocol (MCP) to inspect footage, preview fixes and verify the exported MP4. You and the agent share one local timeline. You can compare the result, read the reasons for each edit and undo changes.

**Windows x64** / **0.1.0 Beta 1** / English and Russian

[**Download installer**](https://github.com/Saris-S/contrast-studio/releases/download/v0.1.0-beta.1/Contrast-Studio-0.1.0-windows-x64-setup.exe) | [Portable ZIP](https://github.com/Saris-S/contrast-studio/releases/download/v0.1.0-beta.1/Contrast-Studio-0.1.0-windows-x64-portable.zip) | [Release notes](https://github.com/Saris-S/contrast-studio/releases/tag/v0.1.0-beta.1) | [SHA-256 checksums](https://github.com/Saris-S/contrast-studio/releases/download/v0.1.0-beta.1/SHA256SUMS.txt)

[Open the app](#open-the-app) | [Connect a local AI agent](#connect-a-local-ai-agent)

## Five repairs in one AI-generated animation

An AI agent reviewed this bear animation frame by frame. When we replayed the edits in Contrast Studio, all 211 frames across both clips matched the approved result pixel for pixel.

Each 18-second loop shows the problem first, then replays the same frames after repair. We measured the full-resolution frames before GIF compression.

### Match scale and color across a cut

The bear changes pose as it moves. Tracking 495 points in the background revealed a separate jump in scale and color across the whole scene.

![Clip 1 and Clip 2 alternate before and after alignment. The horizontal scale difference falls from 1.26% to under 0.01% and the color difference from 1.45 to 0.21 ΔE.](https://raw.githubusercontent.com/Saris-S/contrast-studio/main/.github/examples/bear-scale-and-color.gif)

### Restore a missing toe and claw

The agent fitted a mask to each pose and blended in supplied artwork for the missing toe. Watch the short claw beside the muzzle as the paw rises.

![Four claws are visible on the raised paw before repair. The restored fifth claw moves with the paw through four successive frames.](https://raw.githubusercontent.com/Saris-S/contrast-studio/main/.github/examples/bear-missing-claw.gif)

### Remove a one-frame color flash

Pink and turquoise patches appear on the bear's forehead for a single frame. Aligning the neighboring frames let the agent recover the fur color while keeping the original shading.

![The color flash on frame 61 disappears. Measured color deviation drops by 86%.](https://raw.githubusercontent.com/Saris-S/contrast-studio/main/.github/examples/bear-color-flash.gif)

### Stabilize flickering fur

The difference map below the close-up amplifies brightness changes eightfold. After repair, the scattered speckles fade while the bear keeps breathing.

![The fur stops flickering between frames 79 and 80. Texture similarity across 23 matching regions rises from 0.792 to 0.975.](https://raw.githubusercontent.com/Saris-S/contrast-studio/main/.github/examples/bear-texture-flicker.gif)

### Catch an artifact left by the first repair

A second inspection caught a bright speck between the claws. The agent removed it on frame 41, preserving the highlights on the claws and leaving both neighboring frames untouched.

![A close-up shows the stray highlight between the claws before and after cleanup. Peak brightness in the affected area drops from 150 to 20 on a scale of 0 to 255.](https://raw.githubusercontent.com/Saris-S/contrast-studio/main/.github/examples/bear-stray-highlight.gif)

## Open the app

The beta is unsigned. Windows may warn or block installation. Both downloads include Python, NumPy, OpenCV, FFmpeg and the MCP adapter. The installer downloads Microsoft Edge WebView2 if needed. The portable build requires WebView2 to be present.

1. Run the installer or extract the entire portable ZIP. Open **Contrast Studio.exe**. Keep the engine, guides, licenses and WebView2 loader together.
2. Drop a short clip onto **Start with a video**, choose **Import video** or open a **.contrast** archive. Multiple clips form a sequence in the supplied order. Check their order and canvas in **Project**.
3. Use **Editor settings** to change the language. Save any pending edits before reloading. Switching languages preserves project names, notes and markers.

## Connect a local AI agent

Bring an MCP client with a vision model. The editor runs locally and includes no model subscription or video generation service.

1. Choose **Connect an agent** on the welcome screen or **Editor settings > AI agent / MCP**.
2. Select **Read only** for a first inspection. Click **Copy MCP configuration**.
3. Merge the server entry into your client configuration. If the format differs, copy the executable, arguments and environment into the matching fields. Restart the client if needed.
4. Ask the agent to inspect a clip. Switch to **Read and edit** when you want to apply a repair.

> Inspect the current clip for sudden changes in texture or exposure. Show me the first suspicious frame alongside its neighbors. Explain what you would change before applying a fix.

### Access and privacy

- The connector uses standard input and output. It shares the desktop library without exposing a network port. Access applies to the whole selected library. Use a separate library for unrelated or private work. **Off** disables this adapter. An agent with independent shell permissions keeps those permissions.
- By default the connector can use the library's **Inbox** and **Exports** folders. Share only additional media directories you intend it to read and write. Revoke a folder from the same settings. The editor can import a clip directly without sharing its parent directory.
- Frame views, contact sheets and notes returned to a model are visible to its client. Check the client's data policy before sending private footage. The desktop application has no built-in upload to an AI service.

### Agent guides

The agent starts with `contrast_start` to discover the library, permissions, available tasks and instructions. It can read the guides and request frames over MCP without a source checkout.

[Start here](AGENTS.md) | [Workflow](docs/workflow.md) | [Decision rules](docs/editing.md) | [Tools](docs/tools.md) | [API reference](docs/workflow-api.md) | [Example requests](docs/examples.md)

## Review and edit

- **Editor settings / Labs** controls the optional [SAM 2.1 mask tool](docs/masks.md). Preview a local selection from a box or points in an effect or overlay mask. The model is installed separately. Once applied, the contour stays editable on machines without SAM.
- **Project** holds requirements, clip order, canvas, loop checking, project noise reduction and export choices. Use **Frame** or the active group for local changes. Import originals and authorized replacement images through **Assets**.
- Compare drawings, individual tracks, the visible result and verified exports. Use independent timing, keyframes, transform, color, tone curves, opacity, masks, motion tracking and noise reduction. The editor can apply a supplied replacement. It cannot invent missing detail without an external tool.
- **Analysis** separates measured transitions from visual assessments. CV flags are candidates to inspect. Look at real pixels before deciding what to repair. Use **History** to find who changed a region, why and what remains open. Editor view settings do not alter the exported picture.
- **Markers** are optional points and intervals. Change them on the timeline and export JSON separately. They do not appear in the rendered image.
- Use the render control for MP4. Check the latest file in **Analysis** and compare it with the edited result. Technical verification, AI review and your own acceptance are recorded separately. See [delivery](docs/rendering.md).

## Library and backups

The default Windows library is `%LOCALAPPDATA%\Contrast Studio\Library`. Set `CONTRAST_DATA` before starting the desktop app and its agent to select a different directory. The copied MCP configuration includes the chosen path. To relocate a library, close all associated editors, jobs and agent sessions, then copy the entire directory and point all clients to the copy.

Original media are copied into content-addressed storage. Display-order frames and thumbnails are decoded locally. A short high-resolution clip can occupy much more disk space than its compressed source. Test a representative sample and plan free space before a long import. For a transfer use **Project > Project files > Save archive**. A project archive includes the selected project, its nested projects, referenced media, original videos linked to processed versions, report groups and edit decisions. Imported approvals remain historical and must be repeated. The archive excludes machine settings, caches, undo stacks and external delivery files. Import it as a new project and verify it before relying on it. Treat archives, comments and project briefs as potentially private.

`workspace.json` is saved atomically. `workspace.previous.json` preserves the preceding saved state after a subsequent write. It is not a full backup. To recover manually, close all writers, copy the library to a separate directory and restore the previous file as `workspace.json` **in the copy**. Preserve both originals. Recheck the timeline and outputs. A failed desktop startup can leave diagnostics in `%LOCALAPPDATA%\Contrast Studio\startup.log`.

## From source

Use a fresh 64-bit Python 3.14 environment. Supply an FFmpeg executable with libx264 at `bin/ffmpeg.exe` or set `CONTRAST_FFMPEG` to its absolute path. From the project root on Windows run the following.

~~~powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -B application.py serve --open
~~~

This development command opens the same interface in a browser. Keep the temporary startup URL private. The packaged desktop opens its own WebView. For the CLI use `python -B application.py catalog` or run `.\engine\contrast.exe catalog` from the installed folder. For MCP use `python -B application.py mcp` or the copied client settings. See [building and extending](DEVELOPMENT.md) for native packaging, testing and localization.

## Beta feedback

[Report a problem](https://github.com/Saris-S/contrast-studio/issues/new?template=bug_report.md) or [suggest an improvement](https://github.com/Saris-S/contrast-studio/issues/new?template=feature_request.md). Issues are public. Use a small example you can share and remove personal paths, client configuration and private footage.

## License

The original Contrast Studio code uses the [MIT license](LICENSE). The Windows package includes a separate GPL-3.0-or-later FFmpeg executable. Its complete source archives and build instructions are in `licenses/sources/ffmpeg`. The MPL 2.0 Rust sources are in `licenses/sources/rust`. Keep the entire `licenses` directory with the application. See [third-party notices and distribution requirements](THIRD_PARTY.md).
