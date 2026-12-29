# Projects, timing and markers

A library contains imported media, clip projects and sequences. An occurrence in a sequence has its own address. Two occurrences can refer to the same media and have different corrections. Use the actual IDs from `inspect`. Changing a title does not change the playback rules.

## Organize and assemble

Use [prepare](workflow-api.md#prepare) for a new job. To build incrementally, `project` takes a revision, note and command. Use `{"op":"create","name":"Cut 1"}` without a parent ID to start a sequence, or add `asset` for a clip project. For a sequence specify its ID as the outer `project`, then use `{"op":"append","project":"CHILD_ID","lane":1}`. Use `remove`, `earlier` or `later` with the current zero-based part `index`. Read back the layout after any structural change.

A folder groups projects without changing playback or turning them into a sequence. The library preset is independent of a project's export settings. Change `project_options` in `timeline` to set `loop`, `crf` and `canvas`. Loop checking is an explicit choice.

## Tracks and visibility

The `timeline` action takes `revision`, an explanatory `note` and one `command`. A checked batch accepts a list of compatible commands. Track IDs may be numbers or strings. Retrieve `layout.lanes`, `layout.placements` and actual frame `ref` values. Keep their types.

- `add` creates a normal track, with `above:true` for the top. `add_edit` adds an edit track. `mute` and `solo` toggle the supplied `lane`. Check current status before toggling. `delete` addresses the selected track. Confirm its contents before removing it.
- `group`, `ungroup`, `hide_cells` and `show_cells` take `frames` containing cell references. `move` also needs a signed nonzero track `delta`. An operation on a selected group can involve more cells than the one under the cursor.
- On a selected cell `patch` takes `lane`, `frames:[ref]`, an imported `image` ID, optional `opacity` from 0 to 1, and optional contour geometry. For a video donor also set a zero-based `source_frame`. `remove_patch` clears the patch. A patch is an image layer. A mask controls its coverage.
- In an explained batch use `cut` or `restore` with `clip` and **one-based** local `first` and `last`, inclusive. Supply the planned totals to `expected` for a length change. The direct `hide` action uses project columns and `mode` of `cut`, `restore`, `previous` or `next`. A cut shortens the output. A hidden layer can reveal lower content. All layers hidden can leave a blank output.
- A `comment` command has `clip`, zero-based `i`, `layer` of `base` or `edits` and `text`. The equivalent direct `frame-comment` uses `slot`. Use `note` for an editorial decision with actual verification.

Inspect `context` around the changed range. Compare the resulting `number`, `source`, `video_number`, `seconds`, track contributions and active modifiers. Being visible in source preview does not imply a contribution to the output.

## Timing

`timing` changes the exposure of source drawings on one track. In this command `first`, `last`, `pin` and `drawings` use zero-based local indices. The range ends at `last` inclusive. The source timing resumes at `pin`. Provide the clip occurrence and track ID.

~~~json
{"op":"timing","clip":"CLIP_ID","lane":1,"first":1,"last":5,"pin":9,"drawings":[1,2,4,5]}
~~~

Here four exposures cover five drawings. The intervening tail absorbs the shift before the pin. The list must be nondecreasing and end at `last`. Repetitions are explicit holds. Leave room for compensation. The covered interval, including compensation, cannot overlap another timing group on the same track and occurrence. Supply an existing group `id` to revise it, `set_timing_enabled` with `id` and `enabled` to switch it or `remove_timing` to remove it.

Check both rows of the timing editor, the mapping arrow, the compensation tail, the actual duration of short frames and the next join. Check whether a repeated drawing is intentional. This remapping does not synthesize intermediate motion.

## Optional markers

Use the Markers panel or right-click the marker row. Drag a marker or interval edge to change timing. Overlap is valid. Select a stacked marker again to cycle through entries. Editing metadata does not paint it onto the picture.

Read `markers` for the current occurrences, output counts, schema and problems. Write `markers` with `revision`, `note` and `upsert` and/or `remove`. Example request for a clip with at least twelve local output frames follows.

~~~json
{
  "revision": 18,
  "note": "Time the title to the first cut.",
  "upsert": [
    {"clip":"CLIP_ID","first":4,"label":"Title in","icon":"flag","color":"sky"},
    {"clip":"CLIP_ID","first":4,"last":12,"kind":"range","label":"Title visible","metadata":{"style":"small"}}
  ]
}
~~~

Use a returned `id` and all desired fields to replace an event. `remove` takes a list of IDs. A point has a zero-length time interval. A range includes the last frame and ends at its outgoing boundary. `startUs` and `endUs` are clip-local microseconds. `first` and `last` are **one-based local output frames**. To mark a single-frame duration, explicitly set `kind:"range"`.

Anchors retain the identity of a particular repeated drawing. Recheck `problems` after cutting or retiming. Remap removed occurrences explicitly. Use `marker-export` with revision and destination folder for a separate `contrast.markers.v1` JSON file. Project folders, markers, comments and activation of the marker row do not determine the project's loop setting.
