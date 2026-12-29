# Technical and visual review

Study ordered images and record initial observations before reading the ranking. A measurement identifies a place to look. It cannot determine whether a gesture, change of light or visual accent is intentional. Use [the workflow](workflow.md) to review the saved version.

## Get an appropriate result

- `pass` analyzes the full composition, writes the manifest, contact sheets and analysis JSON, and returns a timeline receipt. `contact-sheet` makes sheets without a full review. To open a contact sheet over MCP, give its full returned path to `contrast_sheet`. For more pages use `materials` with the original `reviewFile`, `offset` and `limit`. The next offset is null at the end.
- `analyze` returns detailed data. A full pass is cached for the current media and loop policy. An optional normalized `region` isolates an area. Regional output cannot certify the full video.
- `findings` reads the matching full pass. It returns four transitions per page by default. Supply `offset`, `limit` from 1 to 100 and optional `kind`, `pending:true` or `all:true`. Each row includes reasons and their review status. Follow `nextOffset` to the end. Use `status` for open questions and missing coverage.
- `quality` reads visual grades, technical findings, topics and readiness. Add `cached:true` to include the full matching report. For a narrow inquiry use `context`. This avoids transferring an entire large project's measurements.
- `frames` and `contrast_frames` show current pixels. Check `raw`, `cell`, `layer`, `contribution`, `without` and `result` to distinguish a source flaw from the result of stacking. See the [address table](workflow-api.md#context).

## Measurements behind the editor controls

The desktop and the agent read one project snapshot and share these commands. Pass a project ID except where noted. `first`, `last` and `target` are one-based timeline positions. Use the project's loop setting unless testing a different boundary. Large results such as full-resolution frame sequences or dense motion fields can exceed a client's display limit. Start with `findings` or `context` for a small window. Use `traces` for numerical graph data.

| Action | Request and result |
| --- | --- |
| `traces` | Returns `fields` and `rows` for the six timeline graphs. Each row begins with `position0`, the zero-based timeline column. Add one for `target`. Light is mean grayscale, chroma is the change in mean Lab color channels, flow is motion in pixels at the 95th percentile, contrast is grayscale standard deviation, sharpness is Laplacian variance and texture is aligned similarity. Null means the measurement is unavailable, including the first transition of an open sequence. |
| `review-spots` | Locate regions with abrupt changes between visible frames. Review the crops and neighboring images before labeling them. |
| `seams` | Compare joins of the selected project, including the end-to-start join when looping. With no project this lists joins for the library. Source indices `last` and `first` in the result are zero-based. |
| `pixel-audit` | Supply `percent` from 0.1 to 100 for the minimum relative brightness change, default 5. Returns aligned regions, coverage and changed pixels. |
| `pixel-mask` | Supply `target`. Open the returned PNG `path` with `contrast_sheet`. Tinted pixels lack reliable correspondence with the preceding frame. This is diagnostic information, not an edit mask. |
| `curve-scope` | Supply `first`, `last` and optional `target` to read current RGB curves and whether the range contains different settings. |
| `transition-preview` | Supply `first` and `last`. Calculates the same proposed adjustment as the join editor. Use `saved:true` for an existing correction. Leave an unchanged reference on each side. Apply separately with `transition-color`. |
| `motion` | Use `methods` such as `["lk","dis"]`, `["cv"]` or `["importance"]`. Set `width` to 144, 240 or 360 and `history` from 1 to 5. Defaults are 240 and 3. Returns frame measurements with backward predictions when available. |
| `importance` | Score drawings and suggest cut intervals. Use `blocks:false` for frame scores only. |
| `candidates` | Supply `first` and `last`. Optional `max_percent` is an integer threshold from 0 to 100. `max_offset` is the maximum whole-frame shift on either side. Optional `methods` can include `lk` and `dis` with the same width and history as motion. |
| `audition` | Preview the effect of removing `first` through `last` on timing and joins. The saved edit stays unchanged. |
| `key-samples` | No project required. Supply `kind`, `keys` and frame `count`. Read interpolated values, or set `simplify` to a zero-based field index and a nonnegative `tolerance` in that field's units. Use `simplify:null` for exact simplification of all fields. No keys are saved. |

`track` with `target` and an optional `radius` returns a frame window. Include `region.rect` to measure a region within that window.## Choose a measurement

| Signal | Question to resolve visually |
|---|---|
| Brightness and contrast | Did highlights clip, shadows lift or a local light jump? Compare fixed areas and per-channel changes. |
| Chroma | Did hue or saturation change while light stayed stable? Inspect neutral objects as well as the subject. |
| Grain, sharpness and edges | Did fine details disappear, acquire extra outlines, smear or freeze? Check aligned still regions at 1:1. |
| RGB difference and residual | Which pixels changed directly? Which still differ after accounting for motion? Check both maps at the same scale. |
| Flow and motion prediction | Did visible detail follow the same trajectory? Verify uncertain regions, occlusion and independent movement. |
| Geometry and coverage | Are landmarks, crop, anisotropic scale, rotation and perspective consistent? Test background and subject separately. |
| Pauses, jumps and joins | Is a hold deliberate? Check durations, repeated exposures, phase and actual visible neighbors. |
| Importance | Which drawings contribute unique motion or detail? Low measured variation is insufficient reason to remove a frame. |

Use `compare` with one-based `first` and `last` for a pair of final timeline images. `geometry` accepts these positions, optional `region` or `regions`, `perspective:true` and an optional existing transform `effect` to omit. `track` takes a visible `target`, optional `radius` and `region.rect`. Rectangles are normalized left, top, width, height. Compare stable landmarks in multiple places. Verify alignment before interpreting the residual.

The editor groups automatic results in **Technical analysis**. Its **AI review** shows saved visual observations. Timeline view options affect graphs and markers only. Turning off a graph does not suspend measurements or remove saved judgments.

<a id="texture"></a>
## Grain and texture

Inspect flags with `findings` and `kind:"texture"`. The full report includes `pixelAudit` and the per-transition `pixel.texture` details. Inspect the suggested boxes, several stationary regions and the subject. Grain changes, loss of ink or sharp detail, compression, defocus and motion blur can look similar to a metric.

Check at full size on the source, fitted composite and decoded export. Inspect consecutive edges of each event, including transitions into and out of a filter. Align first, then compare local contrast, light and residuals. Use an exclusion mask to protect motion when only the background needs treatment. Reject changes that flatten texture, create trails or freeze fine detail. A low texture value alone is not a request for noise reduction.

## Record verified observations

Send `quality` with the current `revision` and a nonempty `updates` list. Each item requires a concrete `reason`. Use these forms only after inspection.

~~~json
{
  "revision": 15,
  "updates": [
    {"to": 21, "quality": "good", "reason": "The lettering remains aligned during the pan."},
    {"from": 20, "to": 21, "kind": "brighter", "status": "intent", "reason": "The lamp switches on in the source."},
    {"topic": "drawing", "reason": "The lettering and wall edges stay legible in the reviewed range."}
  ]
}
~~~

- Frame grades are `good`, `uncertain` or `bad` on the actual composited timeline column. Use `quality` to fill gaps or replace stale assessments after checking the new result.
- A finding uses consecutive visible `from` and `to` numbers and the exact reason key from the report. Status is `defect`, `allowed`, `intent`, `fixed` or `recheck`. Confirm a fix by inspecting the new version. A loop seam pairs the last visible column with the first.
- Conclusions use `anatomy`, `drawing`, `movement`, `transitions`, `art` and `summary`. Explain when a topic does not apply. State the actual scope. Never invent evidence, blanket-grade a range or suppress an unresolved issue to make a check green.
- For a drawing-level annotation use `assess` with `revision`, `slot`, the matching asset ID as `source`, and `frames` containing one-based local `frame`, `quality`, `reason` and optional `layer` of `visible`, `base` or `edits`. Optional `pin` protects a drawing from cuts or replacement. Drawing annotations do not replace the output review.

Compare the latest `readiness`, the observed result and the brief before [sign-off](rendering.md).
