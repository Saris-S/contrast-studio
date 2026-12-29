"""Layer routing shared by the renderer, timeline and contribution preview."""
import hashlib
import json
from functools import lru_cache

from contrast_studio.media import engine as e
import cv2 as cv
import numpy as np

from contrast_studio.timeline import modifiers


def edit_hash(meta,recipe):
    # Keep existing analysis cache keys for timelines without routed effects.
    parts=[meta["id"],recipe]
    if meta.get("lane_off"):parts.append(meta["lane_off"])
    if meta.get("edits_off"):parts.append("edits_off")
    if meta.get("patch_stack"):parts.append((meta["patch_stack"],meta["patch_blank"]))
    fields=("hidden_edits","timing_base","effects")
    if meta.get("effects"):
        fields+=("input_lanes","patch_lanes")
    parts.extend({k:meta[k]} for k in fields if meta.get(k))
    return hashlib.sha256(json.dumps(parts,sort_keys=True).encode()).hexdigest()


def sources(meta,pos):
    base=meta["input_lanes"][pos] if "input_lanes" in meta else 1
    return [base,*meta.get("patch_lanes",{}).get(str(pos),[])]


def route(effects,lanes):
    passes=[[] for _ in range(len(lanes)+1)]
    for entry in e.keyframes.entries(effects):
        kind,opts=entry["kind"],entry["options"]
        if "lane" in opts:
            if opts["lane"] not in lanes:continue
            target=lanes.index(opts["lane"])
        elif kind=="opacity" and opts.get("target")!="frame":
            if len(lanes)<2:continue
            target=len(lanes)-1
        else:target=-1
        passes[target].append(entry)
    return passes


def single(entry):
    kind=entry["kind"]
    return {kind:entry["values"],"_options":{kind:entry["options"]}}


def render(image,patches,effects,lanes,width):
    passes=route(effects,lanes or list(range(len(patches)+1)))
    for index,stack in enumerate(passes):
        under=None
        if 0<index<len(passes)-1:
            under=image
            patch=patches[index-1]
            filters=[row for row in stack if row["kind"]!="opacity"]
            if filters:
                image=e.apply_patch_image(under,patch,width,e.keyframes.bundle(filters))
            else:image=e.apply_patch_image(under,patch,width)
        for row in stack:
            if row["kind"]=="opacity":
                background=np.zeros_like(image) if under is None else under
                image=modifiers.blend(image,background,row["options"],width,1-row["values"][0]/100)
            elif under is None:image=e.apply_effects(image,single(row),width)
    return image


def weights(w,h,lanes,patches,effects,blank):
    passes=route(effects,lanes)
    fields={}
    masks=set()
    def apply(field,row,lane):
        opts=row["options"]
        if row["kind"]=="crop":
            if np.isscalar(field) and opts.get("border") not in ("black","transparent"):return field
            plane=np.broadcast_to(field,(h,w)).astype(np.float32)
            return np.clip(e.apply_effects(plane,single(row),w),0,1)
        if row["kind"]!="opacity":return field
        loss=1-row["values"][0]/100
        if loss and opts.get("mask"):
            masks.add(lane)
            return field*(1-modifiers.matte(w,h,opts,w).astype(np.float32)/255*loss)
        return field*(1-loss)
    remaining=1.
    for n in reversed(range(len(lanes))):
        lane=lanes[n]
        alpha=1.
        for row in passes[n]:
            if not n or row["kind"]=="opacity":alpha=apply(alpha,row,lane)
        if n:
            patch=patches[n-1]
            coverage=e.transformed_alpha(w,h,passes[n],w)
            if coverage is not None:alpha=alpha*coverage
            alpha=alpha*patch["opacity"]
            if patch["points"]:
                masks.add(lane)
                alpha=alpha*(e.patch_matte(w,h,patch,w).astype(np.float32)/255)
        elif blank:alpha=0
        fields[lane]=remaining*alpha
        remaining=remaining*(1-alpha)
    for row in passes[-1]:
        for lane,value in fields.items():fields[lane]=apply(value,row,None)
    return fields,masks


def geometry(meta,pos):
    patches=meta.get("patch_stack",{}).get(str(pos),[])
    return (meta["width"],meta["height"],sources(meta,pos),
            [{k:v for k,v in patch.items() if k not in ("image","source_frame")} for patch in patches],
            meta.get("effects",{}).get(str(pos),{}),pos in meta.get("patch_blank",()))


@lru_cache(maxsize=2048)
def describe(data):
    fields,masks=weights(*json.loads(data))
    result={}
    previous=None
    for lane,field in fields.items():
        share=float(np.mean(field,dtype=np.float64))
        entry=result[lane]={"share":share}
        if share<=0:
            entry["coveredBy"]=previous
            continue
        if previous is not None:
            entry["above"]=previous
            result[previous].update(below=lane,mix="mask" if previous in masks else "blend")
        previous=lane
    return result


def visibility(meta,plan):
    return {str(pos):describe(json.dumps(geometry(meta,pos),sort_keys=True))
            for pos in plan["positions"] if pos not in meta.get("lane_off",())}


def preview(meta,recipe,pos,lane,highlight,*,isolated=False):
    plan=e.plan(meta,recipe)
    src=dict(zip(plan["positions"],plan["indices"])).get(pos)
    if src is None or pos in meta.get("lane_off",()):raise ValueError("No visible frame")
    w,h,lanes,patches,effects,blank=geometry(meta,pos)
    fields,_=weights(w,h,lanes,patches,effects,blank)
    index=next((i for i,k in enumerate(lanes) if str(k)==lane),None)
    if index is None:
        if isolated:raise ValueError("No active image on the selected track")
        return np.zeros((h,w,3),np.uint8)
    weight=np.broadcast_to(fields[lanes[index]],(h,w)).astype(np.float32)
    if not highlight:
        if not isolated and not weight.any():return np.zeros((h,w,3),np.uint8)
        if index:
            patch=meta["patch_stack"][str(pos)][index-1]
            image=e.patch_source(patch,w,h)
        else:
            base={**meta,"patch_stack":{},"effects":{}}
            image=e.frame(base,recipe,e.picture_ref(base,pos,src))
        passes=route(effects,lanes)
        for row in passes[index]+([] if isolated else passes[-1]):
            if row["kind"]!="opacity":image=e.apply_effects(image,single(row),w)
        if isolated:return image
        return np.rint(image*weight[:,:,None]).astype(np.uint8)
    image=e.frame(meta,recipe,e.picture_ref(meta,pos,src))
    area=(weight>.5).astype(np.uint8)
    outline=cv.morphologyEx(area,cv.MORPH_GRADIENT,np.ones((3,3),np.uint8))
    tint=np.maximum(outline,.34*weight)[:,:,None]
    return np.rint(image*(1-tint)+[48,175,255]*tint).astype(np.uint8)
