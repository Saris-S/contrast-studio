# Modifiers and keys

Read `inspect` without a project for the actual field order, ranges, defaults and units in `effects`. Read it with a project for `layout.effects` and target tracks. The same effect command addresses one or many frames. Keys belong to parameters over the bracket's timeline. A mask belongs to a specific modifier.

## Test a change

Send a command inside [verify](workflow-api.md#verify-and-apply) before committing a batch. For example, a small local exposure lift peaking at the middle of a five-column range can use the following shape. Replace the occurrence address and use values supported by the image.

~~~json
{
  "op":"effect", "kind":"color", "chunks":[["CLIP_ID",2,6]],
  "keys":[
    {"at":0,"ease":"linear","values":[0,100,100,100,100,100]},
    {"at":2,"ease":"linear","values":[1,100,100,100,100,100],"fields":[0]},
    {"at":4,"ease":"linear","values":[0,100,100,100,100,100],"fields":[0]}
  ]
}
~~~

Chunks are inclusive, zero-based local ranges in their supplied order. Never cover the same position twice in one bracket. `at` is the offset along the concatenated chunks. An initial key at zero specifies all values. Keys must increase without duplicates. A single key holds through the range. On later keys `fields` selects the zero-based parameters keyed at that time. Keep the full `values` vector. `eases` can override interpolation by string field index.

Available outgoing interpolation modes are `linear`, `smooth`, `in`, `out`, `expo`, `decay` and `hold`. A newly added effect in a batch simplifies redundant numeric keys unless `keep_keys:true` is set. Use the curve editor to compare simplification at a higher tolerance before accepting it. Preserve turning points, holds and deliberate changes of slope.

Use `op:"effect"` with the existing `id` and full desired state to update a modifier. Omitting `id` adds a new instance. `toggle_effect` toggles by `id`. `remove_effect` removes that instance. To reorder use `move_effect` with `id` and `other` in the same scope and processing stage. Read the resulting stack and compare with `frames` using `without` and that ID. A reused kind does not identify a unique instance.

## Choose a target and tool

Use `options.lane` with an existing track ID for a track-specific operation. The whole composition and an individual track are different targets. Contributions depend on track order, visibility, patches and opacity. Track corrections participate in compositing. Whole-picture corrections operate on the composite. Local noise reduction runs after compositing and spatial adjustments. Within compatible stages the saved order matters. Reorder only effects that share a target and processing stage.

| Kind | Values and intended use |
|---|---|
| `color` | Brightness offset, contrast, saturation, red, green and blue in percent. Neutral is `[0,100,100,100,100,100]`. Check clipped shadows and highlights. |
| `curves` | 12 output levels in 0 to 255. Three controls each for master RGB, red, green and blue in that order. Identity repeats `[64,128,192]` four times. |
| `crop` | Transform. Scale, X and Y in percent, then rotation in degrees. Neutral is `[100,50,50,0]`. For independent width, height, pivot, skew, edge trims and corner offsets, use the full field vector from `inspect`. Corners are TL, TR, BR and BL with X then Y. Check uncovered edges. |
| `opacity` | One visibility percentage. Set `options.target:"frame"` for the composite or assign the intended track for a layer. At zero test what is revealed underneath. |
| `lightmap` | One strength percentage, 0 to 200. Requires a calculated `options.map`. Check spatial drift and highlights when the reference differs in geometry. |
| `denoise` | Previous and reference thresholds, then strength in percent. Needs at least two columns. See [the temporal rules](masks.md#noise-reduction). |

A transform's `options.border` can be `edge`, `mirror`, `black` or `transparent`. Measure fixed landmarks on the outer frame as well as the subject. Correct fit, aspect ratio and registration before matching light. Avoid cropping a feature merely to improve a global score.

## References and replacements

- For `color-map` pass `revision`, `kind:"lightmap"`, `base` and `reference` as `[slot, zeroBasedPosition]`, and a radius from 2 to 128 pixels. Use same-sized images. A known `effect_id` lets you omit the existing effect while measuring. Use the returned map ID in a new or revised effect.
- For an overlay import a donor with `resource`, then use a masked `patch` in a batch. Keep it separate from the source. When replacing an entire drawing is warranted, the direct `picture-source` command uses `revision`, `note`, `slot`, zero-based `i` and either an art `asset`, a video `asset` plus zero-based `frame`, or `source_slot` plus `frame`. Use `remove-picture` at the same address to clear the replacement. Check source and target after changes.
- `tone-curve` and `transition-color` are direct operations on a one-based interval (`first` and `last`). A tone-curve request also supplies `curve`, an object with optional `master`, `red`, `green` or `blue` channels of three 0 to 255 integers each. Prefer an editable keyed modifier for a change that varies in time. Keep comparison mode, zoom, guides and the divider outside edit history.
- The application can import assets supplied by the user or another authorized tool. It does not contain a generative image or video model. Record the provenance of any replacement and keep the original recoverable.
