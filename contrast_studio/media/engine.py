"""Frame IO, visual diagnostics, non-destructive edit recipes and CFR rendering."""
import hashlib
from functools import lru_cache
from collections import deque
from bisect import bisect_left
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import uuid
from fractions import Fraction
from typing import Any, NotRequired, TypedDict

from contrast_studio import ROOT
from contrast_studio.media.vision import cv2, np
from contrast_studio.timeline import keyframes

USER_HOME = Path(os.environ.get("LOCALAPPDATA", Path.home() / ".local" / "share")) / "Contrast Studio"
DATA = Path(os.environ.get("CONTRAST_DATA", USER_HOME / "Library")).expanduser().resolve()
FF = Path(os.environ.get("CONTRAST_FFMPEG", ROOT / "bin" / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")))
BASE_RECIPE = {"speed": 1, "fps": 0, "drop": [], "protect": [], "grades": {}, "repairs": {}}
PICTURE_FIELDS = ("repairs", "grades", "art_frames", "foreign_frames", "match_rgb", "region_grades", "tone_curves")


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(uuid.uuid4().hex + ".tmp")
    try:
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        # Windows thumbnail readers can briefly hold the destination without delete sharing.
        for attempt in range(8):
            try:
                tmp.replace(path)
                break
            except PermissionError as err:
                if getattr(err,"winerror",None) not in (5,32) or attempt==7:
                    raise
                time.sleep(.015*(attempt+1))
    finally:
        tmp.unlink(missing_ok=True)


def read(path) -> Any:
    # A writer can replace a JSON file while another process opens it on Windows.
    for attempt in range(6):
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except PermissionError:
            if os.name != "nt" or attempt == 5:
                raise
            time.sleep(.01 * (attempt + 1))


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def content_dir(key):
    if not re.fullmatch("[a-f0-9]{64}", key):
        raise ValueError("Invalid clip ID")
    return DATA / "clips" / key


def image_read(path):
    img = cv2.imdecode(np.fromfile(path, dtype=np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("Cannot decode the image")
    return img


def small(img, width):
    if img.shape[1] <= width:
        return img
    return cv2.resize(img, (width, max(1, round(img.shape[0] * width / img.shape[1]))),
                      interpolation=cv2.INTER_AREA)


def encode(img, extension=".jpg"):
    params = [cv2.IMWRITE_JPEG_QUALITY, 92] if extension == ".jpg" else []
    ok, buf = cv2.imencode(extension, img, params)
    if not ok:
        raise ValueError("Image encoding failed")
    return buf.tobytes()


def raw_path(folder, index):
    return folder / "frames" / f"{index:05}.png"


def measure(a, b):
    b = cv2.resize(b, (a.shape[1], a.shape[0]), interpolation=cv2.INTER_AREA)
    diff = cv2.absdiff(a, b)
    lab = cv2.cvtColor(b, cv2.COLOR_BGR2LAB).mean(axis=(0, 1)) - cv2.cvtColor(a, cv2.COLOR_BGR2LAB).mean(axis=(0, 1))
    return {"mad": round(float(np.mean(diff)), 3), "luma": round(float(lab[0]) * 100 / 255, 3),
            "a": round(float(lab[1]), 3), "b": round(float(lab[2]), 3)}


def ingest(path, name=None):
    key = digest(path)
    dest = content_dir(key)
    if (dest / "meta.json").exists():
        return key
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        work = Path(tmp) / "build"
        (work / "frames").mkdir(parents=True)
        (work / "thumb").mkdir()
        source = work / "original"
        shutil.copyfile(path, source)
        if digest(source) != key:
            raise ValueError("Source changed while reading")
        # Decode display-order frames once. showinfo supplies frame PTS without a separate ffprobe executable.
        cmd = [str(FF), "-nostdin", "-hide_banner", "-xerror", "-protocol_whitelist", "file",
               "-format_whitelist", "mov,matroska,webm,avi", "-i", str(source), "-map", "0:v:0", "-an",
               "-vf", "showinfo", "-fps_mode", "passthrough", "-start_number", "0", str(raw_path(work, 0)).replace("00000.png", "%05d.png")]
        proc = subprocess.run(cmd, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), capture_output=True, encoding="utf-8", errors="replace")
        if proc.returncode:
            raise ValueError("FFmpeg: " + proc.stderr[-900:])
        stamps = []
        sizes = set()
        for line in proc.stderr.splitlines():
            m = re.search(r"\bn:\s*(\d+).*?\bpts_time:([-\d.eE+]+)", line)
            if m:
                if int(m[1]) != len(stamps):
                    raise ValueError("Frame numbers are not sequential")
                d = re.search(r"\bduration_time:([-\d.eE+]+)", line)
                stamps.append((float(m[2]), float(d[1]) if d else 0))
                size = re.search(r"\bs:(\d+x\d+)", line)
                if size:
                    sizes.add(size[1])
        if not stamps or len(stamps) != len(list((work / "frames").glob("*.png"))) or len(sizes) > 1:
            raise ValueError("Could not obtain a consistent frame size and timestamps")
        times = [round(t - stamps[0][0], 8) for t, _ in stamps]
        steps = np.diff(times)
        if np.any(steps <= 0):
            raise ValueError("Timestamps must increase")
        tail = stamps[-1][1] or (float(np.median(steps)) if len(steps) else 1/24)
        duration = times[-1] + tail
        scores = []
        prev = None
        from contrast_studio.workspace import activity
        for i in range(len(times)):
            activity.checkpoint(i + 1, len(times), 'Index video')
            img = image_read(raw_path(work, i))
            height, width = img.shape[:2]
            thumb = small(img, 300)
            (work / "thumb" / f"{i:05}.jpg").write_bytes(encode(thumb))
            proxy = small(thumb, 144)
            scores.append(measure(prev, proxy) if prev is not None else None)
            prev = proxy
        meta = {"id": key, "name": name or path.name, "count": len(times), "width": width, "height": height,
                "duration": duration, "times": times, "scores": scores,
                "vfr": bool(len(steps) and np.max(np.abs(steps - np.median(steps))) > 0.001),
                "audio": bool(re.search(r"Stream #0:\d+.*?: Audio:", proc.stderr))}
        save(work / "meta.json", meta)
        work.rename(dest)
    return key


def frame_interval(count,first,last):
    """One-based inclusive endpoints on a loop, returned as immutable zero-based IDs."""
    if type(first)!=int or type(last)!=int or not (1<=first<=count and 1<=last<=count):
        raise ValueError("Check range boundaries")
    length=(last-first)%count+1
    return [(first-1+i)%count for i in range(length)]


def validate(meta, recipe):
    if set(recipe) - {"range", "cut", "holds","art_frames","foreign_frames","image_notes","image_sources","match_rgb","picture_origins","region_grades","tone_curves"} != set(BASE_RECIPE):
        raise ValueError("Incomplete clip settings")
    for k, low, high in [("speed", 0.05, 8), ("fps", 0, 120)]:
        v = recipe[k]
        if type(v) not in (int, float) or not math.isfinite(v) or not low <= v <= high:
            raise ValueError("Check speed and frame rate")
    n = meta["count"]
    bounds = recipe.get("range", [0, n-1])
    if not isinstance(bounds, list) or len(bounds) != 2 or not all(type(i) is int for i in bounds) or not 0 <= bounds[0] <= bounds[1] < n:
        raise ValueError("Check clip start and end")
    for k in ("drop", "protect", "cut"):
        seq = recipe.get(k, [])
        if not isinstance(seq, list) or any(type(i) != int or not 0 <= i < n for i in seq) or len(set(seq)) != len(seq):
            raise ValueError("Invalid frame number")
    removed = set(recipe.get("cut", [])) | set(recipe["drop"])
    holds = recipe.get("holds", {})
    if not isinstance(holds, dict) or any(not re.fullmatch(r"0|[1-9][0-9]*", k) or int(k)>=n
            or not (side in ("previous", "next") or type(side) is int and 0<=side<n) for k,side in holds.items()):
        raise ValueError("Check the frame replacement source")
    empty_allowed=meta.get("assembly_part") and all(i in recipe.get("cut",[]) for i in range(bounds[0],bounds[1]+1))
    if removed & set(recipe["protect"]) or (not empty_allowed and all(i in removed for i in range(bounds[0],bounds[1]+1))):
        raise ValueError("Excluded and protected frames conflict")
    if any(not bounds[0] <= i <= bounds[1] for i in recipe["protect"]):
        raise ValueError("Protected pose outside the clip")
    for k in ("grades", "repairs", "match_rgb", "region_grades", "tone_curves"):
        values = recipe.get(k, {})
        if not isinstance(values, dict) or any(str(int(i)) != i or not 0 <= int(i) < n for i in values):
            raise ValueError("Invalid key number")
    arts=recipe.get("art_frames",{})
    for curve in recipe.get("tone_curves",{}).values():
        curve_key(curve)
    for masks in recipe.get("region_grades",{}).values():
        if not isinstance(masks,list):
            raise ValueError("Invalid local mask list")
        for mask in masks:
            if not isinstance(mask,dict) or set(mask)!={"rect","gain","feather","image"}:
                raise ValueError("Invalid local mask settings")
            rect=mask["rect"]
            if not isinstance(rect,list) or len(rect)!=4 or not all(type(v) in (float,int) and math.isfinite(v) for v in rect):
                raise ValueError("Invalid correction region")
            x,y,w,h=rect
            if min(x,y)<0 or min(w,h)<=0 or max(x+w,y+h)>1.000001:
                raise ValueError("Mask outside the frame")
            if (type(mask["gain"]) not in (float,int) or not .5<=mask["gain"]<=2
                    or type(mask["feather"]) not in (float,int) or not 0<mask["feather"]<=1
                    or not isinstance(mask["image"],str) or not re.fullmatch(r"(base|[0-9a-f]{64})",mask["image"])):
                raise ValueError("Invalid gain, feather or mask image")
    notes=recipe.get("image_notes",{})
    sources=recipe.get("image_sources",{})
    origins=recipe.get("picture_origins",{})
    if not isinstance(origins,dict) or any(not k.isdecimal() or int(k)>=n or not isinstance(v,list) or len(v)!=2
            or not all(isinstance(x,str) for x in v) or not re.fullmatch("[0-9a-f]{64}",v[0]) or not re.fullmatch(r"[0-9a-f]{64}(/[0-9]+)?",v[1]) for k,v in origins.items()):
        raise ValueError("Invalid image assessment reference")
    if not isinstance(sources,dict) or any(not isinstance(v,str) or not re.fullmatch("[a-f0-9]{64}",v) or not re.fullmatch("[a-f0-9]{64}",k) for k,v in sources.items()):
        raise ValueError("Unknown image asset")
    if not isinstance(notes,dict) or any(not re.fullmatch("[a-f0-9]{64}",k) or not isinstance(v,str) or len(v)>2000 for k,v in notes.items()):
        raise ValueError("Invalid replacement image description")
    foreign=recipe.get("foreign_frames",{})
    if not isinstance(foreign,dict) or any(k not in arts or not isinstance(v,list) or len(v)!=2 or not isinstance(v[0],str) or type(v[1])!=int for k,v in foreign.items()):
        raise ValueError("Invalid reference to another clip's frame")
    if not isinstance(arts,dict) or any(str(int(i))!=i or not 0<=int(i)<n for i in arts):
        raise ValueError("Invalid target frame for image")
    for gains in (*recipe["grades"].values(), *recipe.get("match_rgb", {}).values()):
        if not isinstance(gains, list) or len(gains) != 3 or any(type(x) not in (int, float) or not 0.25 <= x <= 4 for x in gains):
            raise ValueError("RGB multipliers must range from 0.25 to 4")
    for key in (*recipe["repairs"].values(),*arts.values()):
        if not re.fullmatch("[a-f0-9]{64}", key) or not (DATA / "images" / (key + ".png")).is_file():
            raise ValueError("Replacement image missing")


class FrameSchedule(TypedDict):
    indices: list[int]
    times: list[float]
    duration: float
    rate: float


class FramePlan(FrameSchedule):
    positions: list[int]
    runs: list[dict[str, float]]
    edit_donors: NotRequired[dict[str, int]]


def plan(meta, recipe, include_muted=False) -> FramePlan:
    """Map a compact edit clock back to immutable source IDs. Runs also drive the audio edit."""
    validate(meta, recipe)
    first, last = recipe.get("range", [0, meta["count"]-1])
    cut = set(recipe.get("cut", []))
    ids = [i for i in range(first,last+1) if i not in cut]
    if not ids:
        return {"positions":[],"indices":[],"times":[],"runs":[],"duration":0,"rate":0}
    stamps = [*meta["times"], meta["duration"]]
    runs, times = [], []
    duration = 0.0
    for j, i in enumerate(ids):
        if j == 0 or i != ids[j-1]+1:
            runs.append({"start": stamps[i], "out": duration})
        times.append(duration)
        runs[-1]["end"] = stamps[i+1]
        duration = runs[-1]["out"] + (stamps[i+1] - runs[-1]["start"])
    compact = {"count": len(ids), "duration": duration, "times": times}
    drop, keep = set(recipe["drop"]), set(recipe["protect"])
    holds = recipe.get("holds", {})
    keep.update(int(k) for k,v in holds.items() if type(v) is int and int(k) not in drop)
    local = {**recipe, "drop": [j for j,i in enumerate(ids) if i in drop],
             "protect": [j for j,i in enumerate(ids) if i in keep]}
    p = _schedule(compact, local)
    sources = [ids[j] for j in p["indices"]]
    positions = ids if len(sources)==len(ids) else sources
    donors = sorted({i for i in sources if not isinstance(holds.get(str(i)),str)})
    indices = []
    for i in sources:
        side = holds.get(str(i))
        if isinstance(side,str):
            if not donors:
                raise ValueError("At least one visible frame is required at the selected rate")
            at = bisect_left(donors, i)
            i = donors[(at - (side == "previous")) % len(donors)]
            side = holds.get(str(i))
        if type(side) is int:
            i = side
        indices.append(i)
    result: FramePlan = {**p, "positions": positions, "indices": indices, "runs": runs}
    if meta.get("edits_off") or meta.get("hidden_edits"):
        result["edit_donors"]={str(pos):src for pos,src in zip(positions,indices) if pos!=src}
        bypass=set(meta.get("hidden_edits",[]))
        indices=positions if meta.get("edits_off") else [pos if pos in bypass else src for pos,src in zip(positions,indices)]
        result["indices"]=indices
    if timing_base:=meta.get("timing_base"):
        result["indices"]=[timing_base.get(str(pos),src) for pos,src in zip(positions,result["indices"])]
        indices=result["indices"]
    if include_muted or not meta.get("lane_off"):return result
    off=set(meta["lane_off"])
    active=[j for j,pos in enumerate(positions) if pos not in off]
    ends=[*p["times"][1:],p["duration"]]
    times=[]
    duration=0.
    for j in active:
        times.append(duration)
        duration+=ends[j]-p["times"][j]
    return {**result,"positions":[positions[j] for j in active],"indices":[indices[j] for j in active],
            "times":times,"duration":duration,"rate":len(active)/duration if duration else 0}


def _schedule(meta, recipe) -> FrameSchedule:
    n, duration = meta["count"], meta["duration"]
    times = np.array(meta["times"])
    drop, keep = set(recipe["drop"]), set(recipe["protect"])
    eligible = [i for i in range(n) if i not in drop]
    if not recipe["fps"]:
        # Preserve each original presentation time. Hold a neighbor across excluded samples.
        indices = [min(eligible, key=lambda j: abs(times[j] - t)) for t in times] if drop else list(range(n))
        return {"indices": indices, "times": times.tolist(), "duration": duration, "rate": n / duration}
    slots = max(1, round(duration * recipe["fps"] / recipe["speed"]))
    if slots >= n:
        # All original exposures already fit the target budget.
        return _schedule(meta, {**recipe, "fps": 0})
    if len(eligible) < slots or len(keep) > slots:
        raise ValueError("Too few usable frames or too many pinned frames for this cadence")
    step = duration / slots
    # Restrict timing drift to one slot. Bonus exceeds all possible timing costs, then verify all anchors.
    previous = np.full(n, np.inf)
    parents = np.full((slots, n), -1, dtype=np.int32)
    for k in range(slots):
        current = np.full(n, np.inf)
        options = deque()
        max_gap = step + duration / n + 0.0001
        for i in range(n):
            if i and np.isfinite(previous[i-1]):
                while options and previous[options[-1]] >= previous[i-1]:
                    options.pop()
                options.append(i-1)
            while options and times[i] - times[options[0]] > max_gap:
                options.popleft()
            parent = options[0] if options else -1
            drift = abs(times[i] - k * step) / step
            if i in drop or drift > 1 or (k and parent < 0):
                continue
            current[i] = (previous[parent] if k else 0) + drift ** 2 - ((slots + 1) if i in keep else 0)
            parents[k, i] = parent
        previous = current
    end = int(np.argmin(previous))
    if not np.isfinite(previous[end]):
        raise ValueError("The selected cadence requires too large a timing shift")
    result = []
    for k in reversed(range(slots)):
        result.append(end)
        end = int(parents[k, end])
    result.reverse()
    if not keep.issubset(result):
        raise ValueError("Pinned frames conflict with this cadence")
    return {"indices": result, "times": [k * step for k in range(slots)], "duration": duration, "rate": slots / duration}


def picture_ref(meta,pos,src):
    timed=meta.get("timing_base",{}).get(str(pos))
    if timed is not None:src=timed
    base=meta.get("edits_off") or pos in meta.get("hidden_edits",()) or timed is not None
    layers=meta.get("patch_stack",{}).get(str(pos))
    effects=meta.get("effects",{}).get(str(pos))
    if layers or effects:
        under="blank" if pos in meta.get("patch_blank",()) else "base" if base else "edited"
        payload=layers
        if effects:
            from contrast_studio.media import composition
            payload={"layers":layers or [],"effects":effects}
            if "input_lanes" in meta:payload["lanes"]=composition.sources(meta,pos)
        return src,under+"|"+json.dumps(payload,sort_keys=True,separators=(",",":"))
    return (src,"base") if pos in meta.get("hidden_edits",()) or timed is not None else src


def base_picture(ref):
    return isinstance(ref,tuple) and ref[1].split("|",1)[0] in ("base","blank")


def picture_refs(meta,plan):
    if meta.get("lane_off"):
        off=set(meta["lane_off"])
        return [(src,"blank") if pos in off else picture_ref(meta,pos,src)
                for pos,src in zip(plan["positions"],plan["indices"])]
    if not any(meta.get(k) for k in ("patch_stack","hidden_edits","timing_base","effects")):return plan["indices"]
    return [picture_ref(meta,pos,src) for pos,src in zip(plan["positions"],plan["indices"])]


def picture_recipe(meta,recipe):
    if meta.get("edits_off"):
        return {**recipe,"repairs":{},"art_frames":{},"foreign_frames":{}}
    return recipe


def color_gains(meta, recipe, index):
    gains = None
    if recipe["grades"] and str(index) not in recipe.get("foreign_frames",{}):
        keys = sorted(map(int, recipe["grades"]))
        pts = [meta["times"][k] for k in keys]
        grades = [dict(values=recipe["grades"][str(k)],ease="linear") for k in keys]
        gains = keyframes.sample(pts,grades,meta["times"][index])[::-1]
    match = recipe.get("match_rgb", {}).get(str(index))
    if match:
        gains = np.asarray(match[::-1]) * (gains if gains is not None else 1)
    return gains


def apply_region_grade(img, mask):
    """Smooth rectangular brightening/dimming in normalized picture coordinates."""
    x,y,w,h=mask["rect"]
    height,width=img.shape[:2]
    fade=mask["feather"]*min(width*w,height*h)
    def weights(length, low, high):
        start=max(0,math.floor(low-fade))
        end=min(length,math.ceil(high+fade))
        centers=np.arange(start,end,dtype=np.float32)+.5
        t=np.clip(1-np.maximum(low-centers,centers-high)/fade,0,1)
        return slice(start,end), t*t*(3-2*t)
    xs,ax=weights(width,x*width,(x+w)*width)
    ys,ay=weights(height,y*height,(y+h)*height)
    tile=img[ys,xs]
    gains=1+(mask["gain"]-1)*ay[:,None]*ax
    tile[:]=np.rint(tile*gains[:,:,None]).clip(0,255).astype(np.uint8)


CURVE_INPUTS = (64,128,192)


def curve_key(curve):
    if not isinstance(curve,dict) or curve.keys()-{"master","red","green","blue"}:
        raise ValueError("Unknown curve channel.")
    key=[]
    for channel,ys in sorted(curve.items()):
        if not isinstance(ys,list) or len(ys)!=3 or any(type(y)!=int or not 0<=y<=255 for y in ys):
            raise ValueError("Provide three curve values from 0 to 255.")
        if tuple(ys)!=CURVE_INPUTS:
            key.append((channel,tuple(ys)))
    return tuple(key)


@lru_cache(maxsize=128)
def ffmpeg_curve_lut(key):
    options=[]
    for ch,ys in key:
        points=" ".join(f"{x/255:.10f}/{y/255:.10f}" for x,y in zip(CURVE_INPUTS,ys))
        options.append(f"{ch}=0/0 {points} 1/1")
    ramp=np.repeat(np.arange(256,dtype=np.uint8),3).tobytes()
    proc=subprocess.run([str(FF),"-v","error","-f","rawvideo","-pix_fmt","bgr24","-s","256x1",
                         "-i","pipe:0","-vf","curves="+":".join(options),"-frames:v","1",
                         "-f","rawvideo","-pix_fmt","bgr24","pipe:1"],input=ramp,capture_output=True,timeout=15,
                        creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    if proc.returncode or len(proc.stdout)!=len(ramp):
        raise ValueError("FFmpeg could not build the curve "+proc.stderr.decode(errors="replace")[:400])
    return np.frombuffer(proc.stdout,np.uint8).reshape(256,1,3)


def apply_effects(img, effects, source_width=None):
    if "_stack" in effects:
        for row in effects["_stack"]:
            kind=row["kind"]
            img=apply_effects(img,{kind:row["values"],"_options":{kind:row["options"]}},source_width)
        return img
    from contrast_studio.timeline import modifiers
    options=effects.get("_options",{})
    source_width=source_width or img.shape[1]
    crop=effects.get("crop")
    if crop and crop!=keyframes.geometry.DEFAULT[:len(crop)]:
        opts=options.get("crop",{})
        result=keyframes.geometry.warp(img,crop,modifiers.BORDERS[opts.get("border","edge")])
        img=modifiers.blend(img,result,opts,source_width)
    color=effects.get("color")
    if color and color != [0,100,100,100,100,100]:
        brightness,contrast,saturation,r,g,b=color
        sat=saturation/100
        gain=np.array([b,g,r],np.float32)[:,None]/100
        matrix=np.eye(3,dtype=np.float32)*sat+(1-sat)*np.array([.114,.587,.299],np.float32)
        bias=127.5*(1-contrast/100)+255*brightness/100
        result=cv2.transform(img,np.hstack((matrix*(contrast/100)*gain,bias*gain)))
        img=modifiers.blend(img,result,options.get("color",{}),source_width)
    if effects.get("curves"):
        values=effects["curves"]
        channels={name:[int(v+.5) for v in values[i:i+3]]
                  for i,name in zip(range(0,12,3),("master","red","green","blue"))}
        if key:=curve_key(channels):
            result=cv2.LUT(img,ffmpeg_curve_lut(key))
            img=modifiers.blend(img,result,options.get("curves",{}),source_width)
    if effects.get("lightmap"):
        opts=options["lightmap"]
        result=modifiers.apply_map(img,opts["map"],effects["lightmap"][0])
        img=modifiers.blend(img,result,opts,source_width)
    return img


def frame(meta, recipe, index, width=0, original=False):
    lanes=None
    layers=[]
    effects={}
    blank=False
    if isinstance(index,tuple):
        index,layer=index
        if layer=="blank" and not original:
            image=np.zeros((meta["height"],meta["width"],3),np.uint8)
            return small(image,width) if width else image
        under,sep,payload=layer.partition("|")
        if sep:
            layers=json.loads(payload)
            if isinstance(layers,dict):
                lanes=layers.get("lanes")
                effects=layers["effects"]
                layers=layers["layers"]
                if not original and "denoise" in effects:
                    from contrast_studio.media import temporal
                    result=temporal.render(meta,effects)
                    if result is not None:return small(result,width) if width else result
        blank=under=="blank"
        if under in ("base","blank"):meta={**meta,"edits_off":True}
    if not 0 <= index < meta["count"]:
        raise ValueError("Frame out of range")
    folder = content_dir(meta["id"])
    recipe=picture_recipe(meta,recipe)
    repair = None if original else recipe.get("art_frames",{}).get(str(index)) or recipe["repairs"].get(str(index))
    if repair:
        path = DATA / "images" / (repair + ".png")
    elif 0 < width <= 300:
        path = folder / "thumb" / f"{index:05}.jpg"
    else:
        path = raw_path(folder, index)
    img = image_read(path)
    if width:
        img = small(img, width)
    gains = None if original else color_gains(meta,recipe,index)
    if gains is not None:
        lut = np.clip(np.arange(256)[:, None] * gains, 0, 255).round().astype("uint8")
        img = cv2.LUT(img, lut.reshape(256, 1, 3))
    if not original:
        for mask in recipe.get("region_grades",{}).get(str(index),[]):
            if mask["image"]==(repair or "base"):
                apply_region_grade(img,mask)
        curve=recipe.get("tone_curves",{}).get(str(index))
        if curve and (key:=curve_key(curve)):
            img=cv2.LUT(img,ffmpeg_curve_lut(key))
        if blank:img=np.zeros_like(img)
        if layers or effects:
            from contrast_studio.media import composition
            img=composition.render(img,layers,effects,lanes,meta["width"])
    return img


def output_size(meta):
    """The project canvas is fixed before selecting an individual take."""
    return tuple(meta.get("canvas",{}).get("size") or
                 [(meta[k]+1)//2*2 for k in ("width","height")])


def canvas_rect(meta):
    """Source rectangle in output pixels. Negative origins mean cropped edges."""
    w,h=output_size(meta)
    iw,ih=meta["width"],meta["height"]
    fit=max if meta.get("canvas",{}).get("fit")=="cover" else min
    scale=fit(w/iw,h/ih)
    rw,rh=max(1,round(iw*scale)),max(1,round(ih*scale))
    return int((w-rw)/2),int((h-rh)/2),rw,rh


def output_image(meta,img):
    if "width" not in meta and not meta.get("canvas"):return img
    w,h=output_size(meta)
    if img.shape[:2]==(h,w):return img
    x,y,rw,rh=canvas_rect(meta)
    resized=cv2.resize(img,(rw,rh),interpolation=cv2.INTER_AREA if rw<img.shape[1] else cv2.INTER_CUBIC)
    if rw>=w and rh>=h:return resized[-y:h-y,-x:w-x]
    return cv2.copyMakeBorder(resized,y,h-rh-y,x,w-rw-x,cv2.BORDER_CONSTANT)


def output_frame(meta,recipe,ref,width=0):
    image=output_image(meta,frame(meta,recipe,ref))
    return small(image,width) if width else image


def fit_image(img,width,height):
    h,w=img.shape[:2]
    return output_image({"width":w,"height":h,"canvas":{"size":[width,height]}},img)


def mask_geometry(data):
    points=data.get("points",[])
    def pair(p,low,high):
        return isinstance(p,list) and len(p)==2 and all(type(v) in (int,float) and low<=v<=high for v in p)
    if not isinstance(points,list) or len(points)>256 or len(points) in (1,2) or not all(pair(p,0,1) for p in points):
        raise ValueError("The contour needs at least three points inside the frame")
    smooth=data.get("smooth",False)
    handles=data.get("handles",[])
    feather=data.get("feather",0)
    if type(smooth)!=bool or not isinstance(handles,list) or (handles and len(handles)!=len(points)) or any(
        h is not None and not (pair(h,-1,1) or isinstance(h,list) and len(h)==4
                               and pair(h[:2],-2,2) and pair(h[2:],-2,2)) for h in handles):
        raise ValueError("Check contour handles")
    if type(feather) not in (float,int) or not 0<=feather<=128:raise ValueError("Feather must be 0 to 128 pixels")
    result={"points":points}
    if smooth:result["smooth"]=True
    if any(h is not None for h in handles):result["handles"]=handles
    if feather:result["feather"]=feather
    return result


def patch_matte(w,h,patch,source_width):
    if not patch["points"]:return np.full((h,w),255,np.uint8)
    vertices=np.asarray(patch["points"])*[w-1,h-1]
    if patch.get("smooth"):
        tangents=(np.roll(vertices,-1,axis=0)-np.roll(vertices,1,axis=0))/6
        incoming=tangents.copy()
        for i,handle in enumerate(patch.get("handles",[])):
            if handle is not None:
                tangents[i]=np.asarray(handle[:2])*[w-1,h-1]
                incoming[i]=np.asarray(handle[-2:])*[w-1,h-1]
        segments=[]
        for i,p in enumerate(vertices):
            j=(i+1)%len(vertices)
            q=vertices[j]
            a,b=p+tangents[i],q-incoming[j]
            length=sum(np.linalg.norm(u-v) for u,v in ((p,a),(a,b),(b,q)))
            t=np.linspace(0,1,max(3,min(512,math.ceil(length/3))),endpoint=False)[:,None]
            segments.append((1-t)**3*p+3*t*(1-t)**2*a+3*t*t*(1-t)*b+t**3*q)
        vertices=np.concatenate(segments)
    mask=np.zeros((h,w),np.uint8)
    cv2.fillPoly(mask,[np.rint(vertices).astype(np.int32)],255,lineType=cv2.LINE_AA)
    radius=patch.get("feather",0)*w/source_width
    if radius>0:
        inside=(mask>=128).astype(np.uint8)
        dist=cv2.distanceTransform(inside,cv2.DIST_L2,cv2.DIST_MASK_PRECISE)
        t=np.clip((dist-.5)/radius,0,1)
        mask=np.rint(mask*t*t*(3-2*t)).astype(np.uint8)
    return 255-mask if patch.get("invert") else mask


def patch_source(patch,w,h):
    source=raw_path(content_dir(patch["image"]),patch["source_frame"]) if "source_frame" in patch else DATA/"images"/(patch["image"]+".png")
    return fit_image(image_read(source),w,h)


def apply_patch_image(under,patch,source_width=None,effects=None):
    opacity=patch["opacity"]
    if not opacity:return under
    h,w=under.shape[:2]
    art=patch_source(patch,w,h)
    if effects:art=apply_effects(art,effects,source_width)
    if effects:
        coverage=transformed_alpha(w,h,keyframes.entries(effects),source_width)
        if coverage is not None:
            art=np.rint(art.astype(np.float32)+under*(1-coverage[:,:,None])).clip(0,255).astype(np.uint8)
    points=patch["points"]
    if not points:return cv2.addWeighted(under,1-opacity,art,opacity,0)
    mask=patch_matte(w,h,patch,source_width or w)
    alpha=(mask.astype(np.float32)*(opacity/255))[:,:,None]
    return np.rint(under+(art.astype(np.float32)-under)*alpha).clip(0,255).astype(np.uint8)


def transformed_alpha(w,h,stack,source_width):
    alpha=None
    for row in stack:
        if row["kind"]!="crop":continue
        opts=row["options"]
        if alpha is None and opts.get("border")!="transparent":continue
        if alpha is None:alpha=np.ones((h,w),np.float32)
        if opts.get("border")=="black":
            alpha=1-apply_effects(1-alpha,{"crop":row["values"],"_options":{"crop":opts}},source_width)
        else:
            alpha=apply_effects(alpha,{"crop":row["values"],"_options":{"crop":opts}},source_width)
    return None if alpha is None else np.clip(alpha,0,1)


def put_image(path, shape=None):
    img = image_read(path)
    if shape and img.shape[:2] != shape:
        raise ValueError("The replacement must match the original frame size")
    return store_image(img)


def store_image(img):
    blob = encode(img, ".png")
    key = hashlib.sha256(blob).hexdigest()
    folder = DATA / "images"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / (key + ".png")).write_bytes(blob)
    return key


def region_series(meta, recipe, rect, anchor, track):
    """Mean RGB on review proxies, optionally follow reliable features outwards from the chosen frame."""
    x, y, w, h = rect
    if not (0 <= x < x+w <= 1 and 0 <= y < y+h <= 1 and 0 <= anchor < meta["count"]):
        raise ValueError("Invalid region or frame number")
    first = frame(meta, recipe, anchor, 300)
    height, width = first.shape[:2]
    size = np.array([max(1, round(w*width)), max(1, round(h*height))], dtype=int)
    start = np.array([x*width, y*height])
    values = [None] * meta["count"]

    def sample(img, origin):
        left, top = np.minimum(np.rint(origin).astype(int), [width-size[0], height-size[1]])
        tile = img[top:top+size[1], left:left+size[0]]
        return [round(v, 2) for v in cv2.mean(tile)[:3][::-1]]

    values[anchor] = sample(first, start)
    for direction in (-1, 1):
        origin = start.copy()
        old = cv2.cvtColor(first, cv2.COLOR_BGR2GRAY)
        for i in range(anchor+direction, -1 if direction < 0 else meta["count"], direction):
            img = frame(meta, recipe, i, 300)
            if track:
                gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
                mask = np.zeros_like(old)
                left, top = np.rint(origin).astype(int)
                mask[top:top+size[1], left:left+size[0]] = 255
                pts = cv2.goodFeaturesToTrack(old, 32, 0.01, 2, mask=mask)
                if pts is None or len(pts) < 3:
                    break
                nxt, ok, _ = cv2.calcOpticalFlowPyrLK(old, gray, pts, None)
                back, back_ok, _ = cv2.calcOpticalFlowPyrLK(gray, old, nxt, None)
                valid = ok.ravel().astype(bool) & back_ok.ravel().astype(bool)
                valid &= np.linalg.norm((pts-back).reshape(-1, 2), axis=1) < 1.2
                if valid.sum() < 3:
                    break
                origin += np.median((nxt-pts).reshape(-1, 2)[valid], axis=0)
                if np.any(origin < 0) or np.any(origin + size > [width, height]):
                    break
                old = gray
            values[i] = sample(img, origin)
    return values


def render(meta, recipe, target, *, crf=16):
    """Encode the planned exposures and return their count for assembly timing."""
    p = plan(meta, recipe, include_muted=True)
    off=set(meta.get("lane_off",[]))
    if meta["vfr"] and len(p["times"]) > 1 and not np.allclose(np.diff(p["times"]), p["duration"] / len(p["times"]), atol=0.001, rtol=0):
        raise ValueError("Choose a lower frame rate to create a regular grid for VFR export")
    rate = str(Fraction(p["rate"]).limit_denominator(100000))
    w, h = output_size(meta)
    cmd = [str(FF), "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-f", "rawvideo",
           "-pixel_format", "bgr24", "-video_size", f"{w}x{h}", "-framerate", rate, "-i", "pipe:0",
           "-i", str(content_dir(meta["id"]) / "original"), "-map", "0:v:0"]
    if meta["audio"]:
        runs = p["runs"]
        split = "[1:a:0]aresample=async=1:first_pts=0,apad=whole_dur=" + str(meta["duration"])
        audio = [split + f",asplit={len(runs)}" + "".join(f"[s{j}]" for j in range(len(runs)))]
        for j, run in enumerate(runs):
            audio.append(f"[s{j}]atrim=start={run['start']}:end={run['end']},asetpts=PTS-STARTPTS[a{j}]")
        joined="".join(f"[a{j}]" for j in range(len(runs))) + f"concat=n={len(runs)}:v=0:a=1"
        audio_off=set(meta.get("audio_off",off))
        silent=[j for j,pos in enumerate(p["positions"]) if pos in audio_off]
        if silent:
            intervals=[]
            for j in silent:
                if intervals and intervals[-1][1]==j:intervals[-1][1]=j+1
                else:intervals.append([j,j+1])
            stamps=[*p["times"],p["duration"]]
            expr="+".join(f"gte(t,{stamps[a]})*lt(t,{stamps[b]})" for a,b in intervals)
            joined+=",volume=0:enable='"+expr+"'"
        audio.append(joined+"[outa]")
        cmd += ["-filter_complex", ";".join(audio), "-map", "[outa]"]
    cmd += [
           "-vf", "scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int+full_chroma_inp",
           "-colorspace", "bt709", "-color_range", "tv", "-c:v", "libx264", "-crf", str(crf), "-pix_fmt", "yuv420p",
           "-c:a", "aac", "-t", str(p["duration"]), "-movflags", "+faststart", str(target)]
    with tempfile.TemporaryFile() as log:
        proc = subprocess.Popen(cmd, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0), stdin=subprocess.PIPE, stderr=log)
        assert proc.stdin is not None
        try:
            try:
                from contrast_studio.workspace import activity
                for n, index in enumerate(picture_refs(meta,p)):
                    activity.checkpoint(n + 1, len(p['indices']), 'Encode video')
                    proc.stdin.write(output_frame(meta, recipe, index).tobytes())
                proc.stdin.close()
            except BrokenPipeError:
                pass
            if proc.wait():
                log.seek(0)
                raise ValueError(log.read().decode(errors="replace")[-700:])
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
    return len(p["indices"])


def render_assembly(parts, target, *, crf=16):
    with tempfile.TemporaryDirectory(dir=target.parent) as temp:
        command = [str(FF), "-hide_banner", "-loglevel", "error", "-nostdin"]
        filters, streams = [], []
        elapsed = []
        first_frame = 0
        size=output_size(parts[0][0])
        audio = any(meta["audio"] for meta, _, _ in parts)
        for i, (meta, recipe, duration) in enumerate(parts):
            part = Path(temp) / f"{i}.mp4"
            if output_size(meta)!=size:meta={**meta,"canvas":{"size":size}}
            count = render(meta, recipe, part, crf=0)
            # At output N, each segment contributes exactly its elapsed exposures.
            # concat cannot infer a frame interval from a single timestamp.
            elapsed.append(f"clip(N-{first_frame},0,{count})*{duration/count:.15g}")
            first_frame += count
            command += ["-i", str(part)]
            filters.append(f"[{i}:v:0]setsar=1,setpts=PTS-STARTPTS[v{i}]")
            streams.append(f"[v{i}]")
            if audio:
                track = (f"[{i}:a:0]aformat=sample_rates=48000:channel_layouts=stereo,apad"
                         if meta["audio"] else "anullsrc=r=48000:cl=stereo")
                filters.append(f"{track},atrim=duration={duration},asetpts=PTS-STARTPTS[a{i}]")
                streams.append(f"[a{i}]")
        filters.append("".join(streams)+f"concat=n={len(parts)}:v=1:a={int(audio)}[joined]"+("[audio]" if audio else ""))
        filters.append("[joined]settb=AVTB,setpts='round((" + "+".join(elapsed) + ")/TB)'[video]")
        command += ["-filter_complex", ";".join(filters), "-map", "[video]"]
        if audio:
            command += ["-map", "[audio]", "-c:a", "aac"]
        # Reordered B frames shift packet durations across frame-rate changes.
        command += ["-fps_mode", "passthrough", "-enc_time_base:v", "1/1000000",
                    "-c:v", "libx264", "-bf", "0", "-crf", str(crf), "-pix_fmt", "yuv420p",
                    "-colorspace", "bt709", "-color_range", "tv", "-movflags", "+faststart", str(target)]
        result = subprocess.run(command, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), capture_output=True)
        if result.returncode:
            raise ValueError(result.stderr.decode(errors="replace")[-700:])
