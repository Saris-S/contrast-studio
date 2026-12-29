# Masks and noise reduction

A donor image adds pixels. A mask limits where its owner may act. Attach the mask to the effect or patch it controls. If two independent effects need different contours, give each its own options. An effect applied to the full composite can still be masked. A contour does not create another image track.

## Labs / SAM 2.1

Use this optional tool to outline a detail in the saved composite. It cannot paint a replacement, detect defects or see uncommitted changes. Normal editing and rendering work without the model.

1. In **Editor settings / Labs**, check local availability and show the SAM button. Add or select a mask on an effect or overlay. Open **Labs / SAM 2.1** inside that mask.
2. On a clear frame, draw a tight box around the part you want. Click inside to include it and right-click unwanted areas to exclude them. Repeating a point with the same tool removes it. For a changing shape, mark more frames and track in both directions. A single shape uses only the current frame and stays fixed across the range.
3. Preview the mask, play or scrub through **every** frame and inspect fine edges. Toggle **Fewer points** to compare without running the model again. One mask keeps one outer contour. Check highlighted frames for filled holes or discarded islands. Split complex selections into separate masks. An empty result on any visible frame blocks transfer. Refine the prompts and recalculate.
4. **Use in draft** or **Replace contour** changes the selected shape and its shape animation only. Review feather, inversion, the effect and adjacent frames before applying the parent edit. Undo in the parent window restores the old contour. Closing the lab without transfer discards the preview.

### Agent request

Call `contrast_command` with `action="sam-mask"`, the project ID and `request={"mode":"status"}` first. The CLI equivalent is `contrast sam-mask -p ID --input request.json`. For a preview use the current revision and adapt these positions and prompts to the actual subject.

~~~json
{
  "revision": 7, "positions": [4, 5, 6], "anchor": 5,
  "prompts": [{"position": 5, "positive": [[0.3, 0.5]], "negative": [[0.7, 0.3]],
               "box": [0.2, 0.3, 0.5, 0.75]}],
  "detail": "simple", "compact": true
}
~~~

- Supply 1 to 120 distinct one-based timeline positions in playback order. Skipped columns retain their offsets. Put prompts only on visible frames, including the anchor. Each marked frame needs a box (left, top, right, bottom) or a positive point. Use normalized image coordinates and up to 64 points per frame. Longer selections and the project noise preset use a static shape in the UI.
- Open every returned sheet with `contrast_sheet(path)`. Inspect `check[].issues` for excluded object points (`miss`), included background points (`spill`), extra regions (`parts`), filled gaps (`holes`) and loss of detail (`detail`). The `minFidelity` score measures contour overlap with the model's bitmap before feather and inversion. A high score can still describe the wrong object.
- Copy the exact returned `chunks` into an `op="effect"` command. Pass its `options.samPreview` token and optionally `options.mask.feather`. Run `verify`, inspect the result and boundaries, then use the same commands in an explained `batch`. A changed revision, project or range requires a new preview. The saved edit contains ordinary points and tracking keys.
- Omit `compact` for direct native `options`. Choose `detail` of `precise` (default), `simple` or `both` (noncompact only). One inference runs at a time on this account. For progress or cancellation, supply a fresh 32-character lowercase hex `job` on preview and send the same project and job with `mode="progress"` or `mode="cancel"` to the same running server.

### Optional local installation

Use a trusted absolute directory outside the media library. Create a 64-bit Python 3.12 environment under `env`. Install matching [PyTorch](https://pytorch.org/get-started/locally/) and torchvision builds for CUDA or CPU (tested with 2.8.0 and 0.23.0 on CUDA 12.8), plus `numpy Pillow tqdm hydra-core iopath`. Place the linked [SAM 2](https://github.com/facebookresearch/sam2/tree/2b90b9f5ceec907a1c18123530e92e794ad901a4) source tree in `meta-sam2` and [sam2.1_hiera_large.pt](https://huggingface.co/facebook/sam2.1-hiera-large/resolve/main/sam2.1_hiera_large.pt) at the root of that directory beside `env`. The worker checks SHA-256 `2647878d5dfa5098f2f8649825738a9345572bae2d4350a2468587ece47dd318` before loading. No compiled SAM extension is needed.

Set `STUDIO_SAM_HOME` to that directory before launching the app and MCP client, or save `{"runtime":"D:/Models/SAM2.1"}` with your own path in `%LOCALAPPDATA%/StudioSAM/lab.json`. The editor never installs or downloads a model from a project. CPU inference can be slow. Shorten the range if memory runs low.

## Define the area

For an effect include the following in `options`. Coordinates use the image extent, with the origin at top left. This example protects a smaller area inside a larger correction.

~~~json
{
  "mask":{"points":[[0.2,0.2],[0.8,0.2],[0.8,0.8],[0.2,0.8]],"feather":5},
  "invert":false,
  "extra_masks":[
    {"mode":"subtract","mask":{"points":[[0.4,0.4],[0.6,0.4],[0.6,0.6],[0.4,0.6]],"feather":2}}
  ]
}
~~~

Use 3 to 256 ordered normalized point pairs. Optional `smooth` and `handles` shape the contour. `feather` is 0 to 128 source pixels, softened inward. Each contour can be inverted before combining. Extra masks are evaluated in list order. `add` takes the maximum coverage, `intersect` the minimum and `subtract` the minimum with the complement of the new coverage. Additional contours need a first contour. For a patch put the contour fields directly on the patch command.

## Animate or track

A constant contour needs only its starting shape. To animate use `shape_keys` with increasing `at` values beginning at zero, `ease` and flat `values`. Each vertex contributes six numbers for position X/Y and the two handle pairs. Keep matching vertex counts, direction and start point. When adding a point, subdivide the corresponding segment across keys before moving it at the edited time. Check the in-between shapes for twists. `feather_keys` use the same structure with a single value.

For `track-mask` send `revision`, `kind`, `frames` as ordered `[slot, zeroBasedPosition]` pairs, zero-based anchor `at`, `mask` and optional `effect_id`. Use a frame with clear contrast and little occlusion. Inspect the returned `track` in both directions. `stops` identifies lost tracking. Do not extrapolate through a disappearance without checking. A sparse track uses its nearest available contour. Track offsets are strings. A single contour cannot combine a track with shape keys. Each extra mask may have independent geometry, tracking, feather and inversion.

## Check the boundary

Before testing the effect, define a region large enough to include the intended correction and small enough to protect nearby detail. Supply this in `expected` for both `verify` and `batch`. Positions are one-based timeline columns. For example, two separately measured boxes can use the following.

~~~json
{
  "positions":[12,13], "requireBoundary":true,
  "regions":{
    "12":{"rect":[0.20,0.25,0.25,0.30]},
    "13":{"rect":[0.22,0.25,0.25,0.30]}
  }
}
~~~

A shared `region` can use `rect`, `points` or an explicit `{"effect":"EFFECT_ID"}`. `"auto"` requires exactly one active masked modifier. An effect-derived check tests against that modifier's actual coverage. It cannot prove the selected region was semantically correct. Use an independent boundary to guard against a misplaced mask. Inspect the outside pixel count, spatial alignment, sharpness and changes outside the intended times. Never treat `unchecked` as success.

Disable the layer and confirm recovery of the previous result. Check adjacent details, the background and light beyond the mask. Verify overlaps, the first and last transitions and the fully composited image, especially when a later temporal operation can propagate an earlier correction.

## Noise reduction

Use `kind:"denoise"` on at least two positions with `values:[previousThreshold,referenceThreshold,strengthPercent]`. Ranges are 0 to 32, 0 to 64 and 0 to 100. Start from the project's measured behavior. Verify both visible noise and preserved detail. A mask is optional. For a noisy background, an inverted subject contour can protect feathers, hair, lettering or other moving detail.

- `options.method` is `previous`, `anchor` or `ffmpeg`. The previous-frame method uses the first threshold. The reference method also uses a zero-based `anchor` and the reference threshold. The FFmpeg method uses its own temporal filter. Strength blends the candidate into the current frame.
- `protect` guards motion. `trend` guards gradual changes. Both default to true. `loop` defaults to false and concerns the local filter's temporal context. Enable it only across a genuinely continuous bracket. Review both ends. In a nonlooping previous/reference pass the initial frame has no previous exposure and passes through.
- Local filters operate on the composite. They cannot be assigned a single lane. Overlapping local filters run in their saved order. A later one processes the earlier result. They cannot move into a spatial processing stage.
- `project_noise` takes one constant `preset` with `enabled`, `values`, `options` and optional `protect_seams`. No tracked contours or keyed masks at project scope. The reference is local to each clip. The project preset yields to active local denoise on those positions, even at zero strength. Disabling the last local filter restores the project preset. Compare with `noise-check` using `revision` and `preset`.
- Examine stationary texture separately from motion. Reject ghosting, loss of ink, locked highlights, drifting masks, altered edges or seams. A still frame and a low noise score cannot establish the quality of a temporal filter.
