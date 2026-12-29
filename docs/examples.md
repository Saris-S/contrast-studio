# Small, reproducible requests

These examples use illustrative addresses. Start with a copy or test library. Replace each ID, path, frame range and revision with the values you read. Adapt the observation to the evidence. Never copy example grades into a real project.

## 1. Start or continue

Call `contrast_start`. Check the library and access. Read `workflow` and the relevant task guides. For an existing project call `contrast_start` with its ID, follow `readBeforeDeciding` and use `context`. For a new clip call `contrast_command` with this structure.

~~~json
{
  "action":"prepare",
  "request":{
    "revision":0,
    "name":"Lantern study",
    "clips":["D:/Shared/source.mp4"],
    "loop":false
  }
}
~~~

Keep `project` and `clips[0].clip`. Inspect the project. Set the brief, including unresolved assumptions. With at least five timeline columns, request `context` for `{"first":2,"last":4,"radius":1}`. Inspect the visible positions in that response using `contrast_frames`. To locate a light jump compare `raw`, `result` and the active `layer`. Check if a cut or a deliberate light source explains it. Save first observations before reading the technical ranking.

## 2. Try a local adjustment

Suppose one frame has a localized dark patch and the surrounding highlights must stay unchanged. Choose the region by looking at the frame. The example uses the **second column of the first occurrence** of an uncut project. Pass the object below as the `request` for `verify`. Replace the ID and revision. The independent allowed box is slightly larger than the correction contour.

~~~json
{
  "revision":1,
  "name":"Lift the dim patch",
  "note":"One patch dims for a single exposure. Lift only its interior and keep the highlights outside untouched.",
  "commands":[{
    "op":"effect",
    "kind":"color",
    "chunks":[["CLIP_ID",1,1]],
    "keys":[{"at":0,"ease":"linear","values":[2,100,100,100,100,100]}],
    "options":{"mask":{"points":[[0.3,0.3],[0.6,0.3],[0.6,0.6],[0.3,0.6]],"feather":3}}
  }],
  "expected":{
    "positions":[2],
    "requireBoundary":true,
    "region":{"rect":[0.25,0.25,0.40,0.40]}
  },
  "strict":true
}
~~~

Check `changes`, `manualChanges`, `warnings`, `boundaries.checked` and `boundaries.unchecked`. Inspect `sheets.items` with `contrast_sheet`. Check the full-size neighbors for a new blink or edge. Reject a result with an unverified boundary. If the candidate meets its goal, send the same request to `batch`. Reread the project and compare `result` and `without` using the new effect ID. If the operator edited the project in between, revisit the current scene and redo the preview.

## 3. Continue without a prior chat

Ask for `resume` with the project ID. Read the full brief or status whenever omitted content is indicated. Use `report` with the last affected event ID and look for manual edits, rejected variants and conditions for reopening them. A question can be saved using `note` with a request like this one.

~~~json
{
  "revision":2,
  "title":"Check the lamp edge",
  "positions":[2,3],
  "note":"The line beside the lamp may still flicker at full size.",
  "alternatives":"A replacement would change adjacent lettering.",
  "verification":"The outside pixel check passed. Motion still needs review.",
  "revisit":"Review at intended playback size before export.",
  "outcome":"review"
}
~~~

Resolve the question only after checking it. Use a new note with the original event ID in `resolves` and a final outcome. Verify that `status.openReviews` changed. Run a fresh `pass` on the final edit. Keep the receipt and actual review separate. See [visual review](analysis.md) and [delivery](rendering.md).

## 4. Check a loop or optional markers

Use `project_options` with `loop:true` only for a requested loop. Check the final and initial visible outputs as a pair, including repeated playback. Compare duration and phase to detect an extra hold. Preserve an intended discontinuity in a sequence of unrelated shots. A marker can annotate a cut without modifying video or requiring a loop. The [timeline guide](timeline.md) shows timed points, ranges and a separate JSON export.
