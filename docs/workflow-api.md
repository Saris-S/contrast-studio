# Command reference

All operators use API v1. The desktop client sends the same structured operations to a private local service. A bundled agent or terminal client calls that service's command dispatcher in its own process. Shared locks, revisions, metadata, history and rendering are identical. The transport supplies the actor. Never set an author in a request.

## Transports

- In MCP, call `contrast_start`, then `contrast_command` with `action` and optional `project`, `request`, `folder` and `loop`. Send request objects directly. `contrast_guide` reads a named guide. `contrast_frames` and `contrast_sheet` return images. `contrast://studio/catalog` lists supported actions. `contrast://studio/guides/workflow` is a resource equivalent of the workflow guide.
- In the installed folder use `.\engine\contrast.exe ACTION -p ID --input request.json --out D:/Exports`. For source runs use `python -B application.py ACTION` with the same arguments. Omit unused parameters. `--input` is the request object alone in UTF-8. `--loop` and `--no-loop` override one check. The CLI writes JSON. Read errors and exit status before continuing.
- In a local client send `{"action":"resume","project":"ID","request":{}}` to `POST /api/v1` within the signed-in desktop session. The response may include the refreshed editor snapshot. For external clients use MCP or CLI. Do not copy browser cookies, scrape the UI or open an inbound network listener.
- `catalog` exposes action names, author restrictions, access, output type and guide. For persistent writes include the integer `revision` from the same library. Always pass a revision for an operation that depends on a particular version. A mismatch requires rereading and comparing the state. Never retry a write blindly.

Agent paths must be absolute and in a listed folder. By default use Inbox for sources, Exports for deliverables and the default checks directory for evidence. The user can share more folders or revoke access in Settings. A read-only session can inspect frames and generate local review material. It cannot change an edit, export media, change access, or accept a user's delivery. These settings govern the MCP adapter. A local shell runs with the operator's OS permissions.

## Prepare

`resume` without a project lists the library, revision, folder IDs, clips and sequences. `inspect` without a project also lists resources and effect definitions. For one or more files send `prepare` without a project. Replace paths and revision in examples with actual values.

~~~json
{
  "revision": 0,
  "name": "City lights",
  "clips": ["D:/Shared/wide.mp4", {"path":"D:/Shared/detail.mp4","name":"Detail","lane":1}],
  "canvas": {"size":[1920,1080],"fit":"contain"},
  "crf": 16,
  "loop": false,
  "passport": {"goal":{"value":"Preserve window detail through the cut","source":"user"}}
}
~~~

Supply 1 to 64 ordered entries. Each uses a path or an imported video `asset`. A single clip can use `sequence:true`. Multiple clips create a sequence with independent occurrences. A `lane` is a one-based track number at import. Clip names and folders are descriptive only. Reusing an asset does not reuse an occurrence. Keep the returned `project`, `revision` and each `clip` address. Inspect the new project and `fitRequired`.

- `resource` imports `kind` of `video` or `art` from `path`. Optional `name`, `parent`, `filters` and `observation` record provenance. Use the resulting `imported_asset`.
- `folders` without a project reads the organization. Add `revision` and an `op` of `create` with `name`, `update` with `folder` and changes, `move` with `projects` and `folder`, or `delete` with `folder`. Use an empty target ID to unfile projects. Deleting a folder keeps its projects.
- `project` and `timeline` take `revision`, `command` and an explanatory `note`. See the [timeline guide](timeline.md). For pixel edits prefer a checked batch.
- `archive` with a project and output folder creates a portable .contrast package. `restore` without a project takes `path`, `revision` and optionally `name` and `folder`. Import creates a separate copy. Inspect it before using it for delivery.

## Passport

`passport` reads intent and current facts. Patch only changed fields with `{"revision":7,"fields":{"loop":{"value":true,"source":"agreed"}}}`. A null field clears it. Sources are `user`, `agreed`, `ai` or `assumption`. Keep the difference between confirmed requirements and working choices.

Text fields are `goal`, `intent`, `constraints`, `features`, `transitions`, `audio` and `delivery`. Other fields are `size` such as `"1280x720"`, positive `fps` or `"VFR"`, positive `seconds`, boolean `loop` and `exports` as a list of occurrence IDs and/or `"project"`. A brief describes targets. Change the actual timeline options separately.

## Context

`resume` for a project gives a compact handoff. Follow `readBeforeDeciding`. Read `passport` for truncated intent and `status` for omitted questions, addresses or text. `report` with `event` retrieves the complete decision. `status` and `resume` can take an occurrence `clip` for export status. Read `inspect` for exact `layout`, `clips`, `groups` and `outputs`. Use IDs from these responses.

`context` takes `{"positions":[11,12],"radius":2,"offset":0,"limit":8}` or inclusive `first` and `last` instead of positions. Choose 1 to 64 distinct timeline positions. Radius 0 to 5 walks actual visible neighbors. A reversed range wraps only in loop mode. Page related history using `offset` and `limit` (1 to 30). Inspect `activeLanes`, `frames`, `effects`, `timing`, `signals` and `findings` before editing.

| Address | Meaning |
|---|---|
| `number`, `positions`, `context.first/last`, `quality.to/from` | One-based project timeline columns. A cut leaves a gap. |
| `inspect.outputs[].output`, `video_number` | Consecutive one-based frames in the rendered sequence. Use `outputs[].number` to find the corresponding column. |
| `clip` | A particular occurrence, including the slot and asset ID. Copy the full string. |
| `pos`, `i` and effect chunks | Zero-based positions within that occurrence. Chunks include both ends. |
| `source` | One-based drawing number after timing remapping. |
| `at` in an effect key | Zero-based index through concatenated chunks. |
| Marker `first` and `last`, decoded MP4 positions | One-based local output frames of the chosen clip or file. Marker ranges include the last frame. |
| `pts` and `seconds` | Presentation start and duration in seconds. Use these for variable-rate media. |

`frames` takes `positions`, `address` of `output` (timeline columns) or `drawing` (find actual exposures), `fields` drawn from `effects`, `layers`, `recipe`, optional `views`, `width` and optional `lane` or `effect`. Without views the result is metadata. For images use `raw`, `result`, `cell`, `layer`, `contribution` or `without`. Supply a track ID for cell/layer/contribution, or a modifier ID for without. A cut or omitted drawing may have no image. A blank output is still a frame. For decoded files use `views:["export"]` alone and include the reviewed `sha256` and optional `clip`.

`contrast_frames` accepts one `view` and 1 to 8 `positions` at a time. Width 0 keeps full resolution. A request can return multiple images for repeated exposures. Keep the returned addresses. Use the [analysis guide](analysis.md) for measurements and review decisions.

For the same graphs, pixel checks, cut suggestions, color previews and motion fields as the window, use [the measurement reference](analysis.md). `catalog` exposes the required actor, edit access and unconditional revision requirements. Conditional writes always require a revision, even if the corresponding read does not. A cancellation targets a unique active job ID. It does not need the editing revision.

## Verify and apply

For `verify` and `batch` send the same `revision`, `name`, `note`, `commands` (1 to 1000), `expected` and `strict:true`. `edit` accepts a single `command`. A batch operates within one project. Use registered assets. A successful preview never publishes a change.

- For picture-only work `expected.frames` and `expected.seconds` default to the previous totals. For deliberate timing changes supply the planned totals. `visible` counts nonblank outputs. `positions` is the list of timeline columns allowed to change.
- For a local repair set `requireBoundary:true` inside `expected`. Set `region` for all affected frames or `regions` keyed by decimal timeline numbers. Use a normalized `rect` of `[left,top,width,height]` or polygon `points`. See [mask checks](masks.md).
- Read `warnings`, `changes`, `boundaries`, `removed`, `added`, `transitions` and `manualChanges`. Review the before/after strips in `sheets.items`. Read the actual saved result after the commit. Undo and redo take a project and revision. To disable or enable a compatible batch use `batch` with `op:"toggle_batch"`, `id`, `enabled` and revision. Check the current effect and track dependencies first.

## History and jobs

Read `report` for a project, a range, `positions` or a specific `event`. Write `note` with `revision`, `title`, `note`, optional `alternatives`, `verification`, `revisit`, scope and `outcome` of `accepted`, `rejected` or `review`. Supply `resolves` with an open decision ID to close it. Use `activity` to inspect a running job and `cancel` with the displayed job `id` to request a stop at a safe checkpoint. Confirm the final state before retrying.

## Complete

`readiness` lists current review gates. A full `pass` issues the timeline receipt. A successful registered `deliver` or `verify-export` issues an export receipt. Preserve `reviewFile` and `reviewStamp` **before** viewing. `materials` with `reviewFile` reads the receipt and lists contact sheets. The `stamp` to submit is the original `reviewStamp`. Compare it with fresh `timeline.stamp` or `exportReview.stamp` after viewing. Review again if different.

`complete` takes `revision`, `target` of `timeline` or `export`, `stamp`, `reviewFile`, `note` and the same optional export `clip`. Use an eligible scope and the saved loop policy. Only the human operator in the desktop app can use `accept`. See [delivery](rendering.md) and [examples](examples.md).
