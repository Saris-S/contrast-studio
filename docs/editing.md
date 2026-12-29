# Making editing decisions

Start with the [project brief](workflow-api.md#passport). Keep confirmed decisions. Mark unknown requirements explicitly. Never infer the delivery format, expected pose, acceptable noise level or pacing from a previous project.

## Decide from visible evidence

1. **Describe what you see first.** Review playback at the target size and speed if available. Inspect ordered frames around the fault. Save when it first appears and how it reads. If you already saw measurements, disclose that.
2. **Locate the cause.** Compare the source drawing, track cell, effective contribution, current composite and decoded export. Use `context` for the real neighbors. Disable one effect in the view to isolate it. Separate a generation error from a crop, timing change or compression loss.
3. **Check intent.** Read relevant human edits, accepted decisions, discarded alternatives and conditions for reconsideration. An exposure change could be an intentional flash. A high flow error alone cannot diagnose a bent joint. Check the subject and background independently on both sides of the event.
4. **Choose the smallest sufficient intervention.** Consider area, duration, preservation of drawing and motion, reversibility and how to prove improvement. Define the benefit, protected region and rejection condition first. Use a project copy for a risky alternative.
5. **Compare like with like.** Inspect the same pixels, crop, speed and ordering on the original, last accepted version and candidate. Review without guides, then with the mask and difference maps. Include neighbors and previously repaired transitions. A small global difference can hide a conspicuous local defect.
6. **Keep the decision in the project.** Explain the change with the batch. Include discarded alternatives, compromises and when to revisit them in a note. Leave unresolved issues as `review`. Keep observations distinct from hypotheses.

## When goals conflict

| Choice | Evidence to use |
|---|---|
| Smoothing or a deliberate accent | Preserve a readable accent if support, silhouette and trajectory remain convincing. Check for an unintended hold. |
| Static background or living detail | Compare aligned stationary regions. Protect fine edges and slow movement. Motion blur can legitimately reduce texture. |
| One attractive frame or convincing motion | Inspect the approach and departure. Reject a replacement that introduces a stop or a drifting nearby feature. |
| Better numbers or a natural result | Honor the brief and visible evidence. Record any justified exception to a technical flag. |
| Small gain with high risk | Keep the previously checked version and record what the trial damaged. |
| New finding in a user's edit | Check the conditions for reopening it. Preserve the manual work and ask a specific question only if the conflict changes the requested result. |

## Typical choices

- A small color blotch with intact detail often calls for a local chroma adjustment. Protect brightness and fine edges. A whole-frame replacement can shift the pose.
- For a momentary squeeze at a cut, compare stationary landmarks, aspect ratio, crop and scale on each axis before judging light or texture.
- For a grain jump, distinguish background noise from blur, exposure changes, misregistration and compression. Inspect matched source regions and mask borders. Stop if trails, frozen details or lost line work appear.
- For optional markers, place a point on the observed frame or a range over an interval. Keep uncertain timings explicitly provisional. Preserve the media when the task is metadata alone.
- For a loop, check support, direction, phase, scale and light across the intended join. Treat another exit or cut as a candidate until it has been checked in context.

## Stop deliberately

Once the task and [final review](workflow.md#final-review) are complete, continue only for a specific visible defect, an expected improvement and a check for regression. Keep the best verified version if a variant improves only the graph or introduces a worse artifact. Reopen a resolved observation only if the evidence or requirement has changed.

When a constraint is unresolved or footage could not be inspected, record the affected positions and next step. Distinguish the saved edit, the freshness of its review, the delivered file and personal acceptance.
