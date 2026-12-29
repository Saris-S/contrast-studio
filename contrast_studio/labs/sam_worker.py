"""Isolated optional SAM 2.1 process. The editor passes only its own lossless frames."""
from contextlib import nullcontext
import hashlib
import json
import os
from pathlib import Path
import sys

CHECKPOINT_SHA256 = "2647878d5dfa5098f2f8649825738a9345572bae2d4350a2468587ece47dd318"


def write_event(stage, completed=0):
    print(json.dumps({"stage": stage, "completed": completed}), flush=True)


def main(home, work):
    write_event("loading")
    weights = home / "sam2.1_hiera_large.pt"
    with weights.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != CHECKPOINT_SHA256:
            write_event("checksum")
            return 2
    # Prefer the explicitly installed local checkout. Never import from the work directory.
    sys.path.insert(0, str(home / "meta-sam2"))
    os.environ["TQDM_DISABLE"] = "1"
    import torch
    import numpy as np
    from PIL import Image
    import sam2.sam2_video_predictor as video
    from sam2.build_sam import build_sam2_video_predictor
    from sam2.utils.misc import _load_img_as_tensor

    def png_sequence(video_path, image_size, offload_video_to_cpu, async_loading_frames, compute_device):
        # The public loader expects a video or JPEGs. Use its transform on the original PNGs.
        batch = torch.empty(len(video_path), 3, image_size, image_size, dtype=torch.float32)
        sizes = set()
        for i, path in enumerate(video_path):
            image, h, w = _load_img_as_tensor(path, image_size)
            sizes.add((h, w))
            batch[i] = image
        if len(sizes) != 1:
            raise ValueError("Use a single output canvas")
        if not offload_video_to_cpu:
            batch = batch.to(compute_device)
        batch.sub_(batch.new_tensor((.485, .456, .406))[:, None, None])
        batch.div_(batch.new_tensor((.229, .224, .225))[:, None, None])
        return batch, *sizes.pop()

    video.load_video_frames = png_sequence
    device = "cuda" if torch.cuda.is_available() else "cpu"
    request = json.loads((work / "request.json").read_text(encoding="utf-8"))
    model = build_sam2_video_predictor("configs/sam2.1/sam2.1_hiera_l.yaml", str(weights),
                                      device=device, mode="eval")
    model.fill_hole_area = 0  # No optional compiled postprocessing extension required.
    precision = nullcontext()
    if device == "cuda" and torch.cuda.is_bf16_supported():
        precision = torch.autocast("cuda", dtype=torch.bfloat16)
    write_event("segmenting")
    with torch.inference_mode(), precision:
        state = model.init_state(video_path=request["paths"], offload_video_to_cpu=True,
                                 offload_state_to_cpu=len(request["paths"]) > 24)
        scale = np.array([state["video_width"] - 1, state["video_height"] - 1], np.float32)
        for prompt in request["prompts"]:
            positive, negative = prompt["positive"], prompt["negative"]
            pairs = positive + negative
            box = prompt.get("box")
            model.add_new_points_or_box(
                inference_state=state, frame_idx=prompt["index"], obj_id=1,
                points=np.asarray(pairs, np.float32) * scale if pairs else None,
                labels=np.asarray([1] * len(positive) + [0] * len(negative), np.int32) if pairs else None,
                box=np.asarray(box, np.float32) * np.tile(scale, 2) if box else None)
        done = set()
        for reverse in (False, True):
            if reverse and request["anchor"] == 0:
                break
            for index, _, logits in model.propagate_in_video(
                    state, start_frame_idx=request["anchor"], reverse=reverse):
                if index in done:
                    continue
                binary = (logits[0, 0] > 0).cpu().numpy()
                Image.fromarray(binary).save(work / f"mask-{index}.png")
                done.add(index)
                write_event("tracking", len(done))
    print(json.dumps({"stage": "finished", "device": device}), flush=True)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(Path(sys.argv[1]), Path(sys.argv[2])))
    except Exception as error:
        if "out of memory" in str(error).lower() or isinstance(error, MemoryError):
            write_event("memory")
        elif isinstance(error, ImportError):
            write_event("dependencies")
        else:
            write_event("failed")
        raise
