# Canvas, render and delivery

The editable timeline, the encoded file, AI completion and personal acceptance have distinct states. A successful encoder exit cannot show that the result satisfies the brief. Always use [the final review](workflow.md#final-review) for the actual deliverables.

## Canvas and occurrence

Read `inspect`. Check the visible outputs, each occurrence, the planned duration and the active canvas. With no explicit canvas size a sequence uses its source-based canvas. In `timeline` or a checked batch, the `project_options` command takes boolean `loop`, `crf` of 12, 16 or 20 and optional `canvas`. Supply even dimensions from 16 to 8192. `contain` fits the entire image. `cover` fills the canvas and may crop its edges. Inspect the result, including both ends and every join. For example, the following command preserves a portrait frame.

~~~json
{"op":"project_options","loop":false,"crf":16,"canvas":{"size":[720,1080],"fit":"contain"}}
~~~

Set the intent in `passport` separately. `size`, `seconds` and `fps` there do not transform a video. Check actual durations, particularly for very short and variable-rate shots. The editor uses H.264 video in MP4 and encodes available audio as AAC. Verify any audio requirement separately. The frame verifier measures the picture and its timing.

To export a corrected occurrence, pass the **full** `clip` address from the reviewed sequence to `render`, `deliver`, `verify-export`, the export state reads and final `complete`. Rendering the original child project could omit the parent sequence's adjustments. Check the extracted clip's boundaries against its actual neighbors. For the entire sequence omit `clip`.

## Commands

| Action | Use |
|---|---|
| `readiness` | Check brief mismatches, expected and checked pairs, grades, findings, open decisions, topics, export state and review stamps. |
| `render` | Write a uniquely named draft. This is allowed while review work remains. |
| `deliver` | Render the requested scope, decode the file and verify every frame. This may run a missing technical pass. Check `readyBeforeRender` and current `readiness`. |
| `verify-export` | Check an existing MP4 against the selected composition. Supply its absolute `path` when using MCP. An unrelated file can be measured without replacing the registered render. |
| `materials` | Read the original receipt using `reviewFile`. The MP4 receipt identifies the actual bytes. |
| `complete` | Record an AI review for the inspected timeline or export. |
| `accept` | Record the human operator's decision in the desktop app. |

Use an output folder with write access. MCP defaults to the shared Exports folder. The CLI needs `--out` when rendering. Each movie keeps a unique filename. Verification details are placed under `review/<movie stem>/`. Keep temporary sheets, JSON and comparisons separate from final files. Preserving an older render does not make it the latest registered version. An older job that finishes later cannot replace a newer job's entry.

## Inspect the evidence

1. Confirm project, clip, file, revision and `attached`. Inspect `verification.ok`, `flags`, `frames`, `expectedFrames`, `size`, `seconds`, `expectedSeconds` and `sha256`. A stale input or an unattached result needs investigation. If the editor has advanced, read the current registry and compare the project stamp.
2. Review missing or extra frames, presentation timestamps, frame durations, ordering, unintended repeats, earlier-frame substitutions, localized freezes, RGB drift, contrast and fine texture. These are measurements with tolerances. Compression changes pixels. Check flags at the corresponding timeline columns with the [address table](workflow-api.md#context).
3. Preserve the original `reviewFile` and `reviewStamp`. Use the editor's **Analysis** panel to compare a selected output with the verified MP4. An MCP agent can request `contrast_frames` with `view:"export"`, `width:0`, the exact `sha256` and one to eight local file positions. For a clip export, include the identical `clip` address. Inspect every decoded frame in order and compare to `result`. Verify motion and any required audio in a player when available.
4. Refresh `resume` for the same scope. Check current file identity and `exportReview.stamp` against the original stamp. A file replacement, changed composition or changed scope requires checking the new result again. Never reuse proof from a different target.
5. For eligible results send `complete` with `target:"export"`, current `revision`, original `reviewFile`, `stamp` copied from the original `reviewStamp` and the actual visual verdict in `note`. Record unfinished work as unfinished. A person alone can record personal acceptance.

A timeline receipt comes from a complete `pass`. Its integrity covers the manifest and associated sheets. It cannot certify a file. `timelineReady` describes eligibility. Read `timeline.ai`, `timeline.human`, `exportReview.ai`, `exportReview.human` and any requested `deliverables` to distinguish actual decisions from eligibility. Keep all review materials until handoff.
