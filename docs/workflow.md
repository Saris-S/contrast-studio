# Video editing workflow

The deliverables are the editable project, an intelligible history and the files the user requested. The same seven steps apply to one clip, a sequence or a loop. Use only the steps relevant to the request. An inspection alone does not authorize an edit. See [API requests](workflow-api.md), [editing decisions](editing.md) and [tool index](tools.md).

## 1. Recover the assignment

Start from `contrast_start` or `resume`. Match the library path and project ID. A title can be reused. For an existing edit, read the project before importing anything. Check the stage, last edit, last manual change, rejected proposals, open reviews, last checked scope, current work and next step.

- Follow `readBeforeDeciding` before related decisions. If `passport.truncated` has entries, load `passport`. Blank fields mean unknown.
- `resume` shows at most five open questions. If `openReviewCount` is greater than the list length, or any question has `truncated` or `totalSpans`, read `status`. Use `report` with the event ID to recover full reasoning and conditions for revisiting a decision. If the revision changed while reading, reconcile the newer state first.
- Record requested files, canvas, duration, frame rate expectations, loop boundaries, protected content and exceptions in the project brief. Check the output capabilities before promising a frame rate. A new task has no implicit clip roles, output dimensions or loop requirement.
- For new media use `prepare` with the clips in playback order. Give repeated occurrences separate addresses. Check dimensions, timing, crop and `fitRequired`. Explicitly choose a common canvas or document the observed fit. Use `context` to identify real neighbors, including cuts, hidden frames, timing edits and active tracks.
- After an interrupted operation inspect `activity`, `revision`, `lastEdit`, `lastManual` and `report`. If a response was lost, verify whether the change already committed before retrying. Check the exact file registered as the latest export.

## 2. Establish the baseline

Run `pass` on the current composition. Keep its folder, manifest, revision and review receipt. Use the saved loop policy for final checks. An override is useful for exploration. In the CLI, put review output under a directory such as `review/v1`. Each pass gets its own directory.

Watch the motion at the intended size and speed if playback is available. Inspect contact sheets in order, then seam sheets and individual frames. With MCP, page through `sheets` using `materials`, open each with `contrast_sheet` and request full pixels with `contrast_frames`. Before reading the metric ranking, write down the first visible issues, affected frames and confidence. If only ordered stills are available, record that limitation. Do not claim real-time playback.

Check each cut for compatible framing, perspective, light and trajectory. Compare the first and last *visible* frames of a loop in repeated playback. For unrelated shots preserve an intentional cut. Check separately delivered clips in the actual order the user will play them.

## 3. Test one cause at a time

Find the first incorrect stage by comparing source, track, composite, output timing and decoded file. Protect the current accepted version. In an uncertain experiment use a separate copy. Define the expected benefit and a visible failure condition. A geometric mismatch can masquerade as noise or color drift. Align before comparing texture on a static area.

1. Read the current revision. Supply a short `name` and a meaningful `note` explaining the observation, cause, chosen method, tradeoff and protected detail. Add an `expected` result. For localized repairs include `expected.requireBoundary=true` and cover every changed position with independently chosen boundaries.
2. Send the proposed commands to `verify`. Inspect the returned `manualChanges`, changed positions, new and removed positions, warnings, boundary coverage and difference images. Check the edges and neighboring frames at full size. Keep the human's changes. On a conflict, revise the proposal or ask about the specific artistic choice.
3. Use `batch` with the same request, revision, loop policy and checks. Keep strict checks on. If the revision changes, repeat the comparison against the new project. Persist artistic decisions in the project itself.
4. Compare the saved result in motion and in detail. Run a fresh `pass` after the change. Undo or disable the trial on regression. Record the rejected approach and reason so another session can avoid it.

<a id="final-review"></a>
## 4. Inspect the final picture

After the last picture change, inspect the complete visible output even when delivering a timeline alone. Capture the full `pass` response including project, revision, `reviewFile` and `reviewStamp` before inspection. Confirm the receipt scope through `materials`. Keep the sheets and manifest intact.

- Walk every one-based output position after compositing. Inspect the actual image with all visible tracks. Inspect source drawings separately where needed. Reassess missing or stale visible grades after observing the image. Report how many were inspected. A clean metric cannot stand in for a visual grade.
- Check every adjacent pair, including across hidden frames, cut boundaries, timing changes, repair edges, repeated occurrences and the loop seam when requested. Look at least two transitions on either side of each suspicious pair where available.
- Inspect grain, shimmer, smear, sudden sharpening and lost texture in matched stationary regions. Compare foreground and background separately. Compare individual RGB channels, saturation, brightness, contrast and clipping. Check for abrupt or slowly drifting changes.
- Before motion compensation, compare fixed landmarks, horizontal and vertical scale, offset, rotation, perspective and crop. Inspect silhouettes, anatomy where relevant, occlusion edges, fine features, new seams, double outlines, stalls and unintended repeats.
- Resolve each technical flag with a visual explanation. Look beyond flags for local defects. If a repair changes the picture, repeat this step for the current result. Record any positions that could not be inspected.

## 5. Check the timeline

Run `readiness` and inspect `pending`, `blanks`, `missing`, technical issues, output count, adjacent pair count and outstanding decisions. Use `status` for the full list and `findings` for detailed measurements. Record review coverage and any accepted tradeoffs.

Fetch `resume` again. Compare `timeline.stamp` with the saved stamp. When the signal or scope changes, get new materials and repeat the affected inspection. Never attach a new stamp to an old receipt. For an eligible timeline send `complete` with `target="timeline"`, the current revision, the original matching `stamp` and `reviewFile`, and the actual visual verdict. A user's acceptance belongs to the user.

## 6. Check each delivered file

When exporting part of a sequence, select the reviewed clip occurrence from `inspect`. Verify its offset, output count and neighbors. Use `deliver` or `render` followed by `verify-export`. A draft can be encoded before approval. Label it as a draft.

Check `attached`, path, exact hash, resolution, count, timestamps, duration, omissions, unexpected repeats, frozen regions, color, contrast and texture. Keep the MP4 receipt and stamp before visual review. Use `contrast_frames` with `view="export"`, local output numbers, `sha256` and the same optional `clip`. Compare every decoded frame with the corresponding timeline output. Review motion in delivery order when possible. Investigate encoding-only differences on the decoded file.

Refresh `resume` in the identical scope. Compare `exportReview.stamp` with the saved stamp. If the file or picture changed, verify and inspect the new version. For eligible files call `complete` with `target="export"`, the same scope and original matching receipt. A render completing later may have lost its registry slot. Check current status before reporting success.

## 7. Leave a handoff

Write a project `note` containing the decision, range, checks actually made, unresolved concerns and next action. Use `outcome="review"` for an open question. Close it with a new note containing `resolves` and a final outcome. Check `status` again. Summarize the editable version, output paths, coverage, remaining problems, review freshness and human acceptance separately. Keep originals and review evidence available to the next session.
