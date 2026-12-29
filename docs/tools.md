# Tool index

Start with [the workflow](workflow.md). On a return visit call `contrast_start` or `resume` with the project ID. Choose the guide for the work in front of you. Each section is also available through `contrast_guide` without a checkout.

| Need | Guide key | Typical actions |
|---|---|---|
| Recover intent or start a project | [workflow-api](workflow-api.md) | `resume`, `passport`, `prepare`, `inspect` |
| Locate a defect and its neighbors | [workflow-api](workflow-api.md#context) | `context`, `frames`, `report` |
| Decide what to preserve or reject | [editing](editing.md) | `verify`, `note` |
| Measure light, movement, texture or alignment | [analysis](analysis.md) | `pass`, `findings`, `compare`, `geometry`, `track` |
| Inspect or resolve quality flags | [analysis](analysis.md) | `quality`, `status`, `materials` |
| Work with tracks, cuts, markers or speed | [timeline](timeline.md) | `project`, `timeline`, `markers` |
| Choose effect order and keys | [modifiers](modifiers.md) | `verify`, `batch`, `undo` |
| Limit a repair to a region | [masks](masks.md) | `track-mask`, `verify` |
| Verify geometry, MP4 delivery and approval | [rendering](rendering.md) | `readiness`, `deliver`, `verify-export`, `complete` |
| See requests with their expected evidence | [examples](examples.md) | `catalog`, `context`, `verify` |

## Reading visual evidence

Use `contrast_frames` to see PNGs at the specified positions and `contrast_sheet` for contact sheets or before/after strips. The ordinary command interface returns local paths. The MCP image tools relay the actual pixels. Keep the revision and the full clip address with observations. Use output positions for the visible result and source positions for source-specific work.

## Quality decisions

A full measurement pass is cached by composition and loop policy. A regional measurement cannot replace it. `quality` returns the visible outputs and their visual grades, findings and conclusions. With `cached=true` it includes the cached report if one matches. Start with `findings` for a page of measured transitions. Keep technical flags separate from the visual assessment and the final conclusion. Use `status` before a handoff.

<a id="texture"></a>
## Grain and texture

Read the texture candidates in the [analysis guide](analysis.md#texture). Check matched quiet areas away from moving edges. A stable background and a moving subject can require different treatments. Compare the source, composition and export before changing any filter. Inspect both ends of a local filter for the appearance of trails or a new seam.
