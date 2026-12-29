"""Local RGB matching on the visible exposures of a selected transition."""
import base64
from collections import defaultdict
from dataclasses import dataclass
from functools import lru_cache

from contrast_studio.media import engine as e

cv, np = e.cv2, e.np


@dataclass(frozen=True)
class Exposure:
    slot: str
    number: int
    picture: object
    duration: float

    @property
    def source(self):
        return self.picture[0] if isinstance(self.picture, tuple) else self.picture


def compare(reference, actual):
    """Measure channel gain on spatially distributed, trackable midtones."""
    h, w = actual.shape[:2]
    ref = cv.resize(reference, (w, h), interpolation=cv.INTER_AREA)
    gray = lambda img: cv.cvtColor(img, cv.COLOR_BGR2GRAY)
    optical = cv.DISOpticalFlow_create(cv.DISOPTICAL_FLOW_PRESET_FAST)
    ref_gray, actual_gray = gray(ref), gray(actual)
    if min(h,w)<16:
        return None, 0
    flow = optical.calc(actual_gray, ref_gray, None)
    backward = optical.calc(ref_gray, actual_gray, None)
    y,x = np.indices((h,w), np.float32)
    coords = np.dstack((x,y)) + flow
    align = lambda img: cv.remap(img, coords, None, cv.INTER_LINEAR, borderMode=cv.BORDER_REFLECT101)
    a = cv.GaussianBlur(align(ref), (0,0), 1.6).astype(float)
    b = cv.GaussianBlur(actual, (0,0), 1.6).astype(float)
    valid = (np.linalg.norm(flow + align(backward), axis=2)<1.25)
    valid &= (coords[:,:,0]>=2)&(coords[:,:,0]<w-2)&(coords[:,:,1]>=2)&(coords[:,:,1]<h-2)
    valid &= (np.minimum(a,b).min(2)>12)&(np.maximum(a,b).max(2)<240)
    ratio = np.log((a+.1)/(b+.1))
    if not valid.any():
        return None, 0
    center = np.median(ratio[valid], axis=0)
    valid &= np.max(abs(ratio-center),axis=2)<.10
    coverage = round(100*valid.mean())
    tiles = cv.resize(valid.astype(np.float32),(4,4),interpolation=cv.INTER_AREA)
    gradient=cv.morphologyEx(actual_gray,cv.MORPH_GRADIENT,np.ones((3,3),np.uint8))
    landmarks=cv.resize((valid&(gradient>5)).astype(np.float32),(4,4),interpolation=cv.INTER_AREA)
    if coverage<15 or (tiles>.15).sum()<6 or (landmarks>.02).sum()<4:
        return None, coverage
    return np.median(ratio[valid],axis=0)[::-1], coverage


def selection(parts, first, last, loop):
    clips, entries = {}, []
    for slot,m,r,offset,p in parts:
        clips[slot]=(m,r)
        ends=[*p["times"][1:],p["duration"]]
        for pos,pic,start,end in zip(p["positions"],e.picture_refs(m,p),p["times"],ends):
            entries.append(Exposure(slot,offset+pos+1,pic,end-start))
    count=sum(part[1]["count"] for part in parts)
    numbers=e.frame_interval(count,first,last)
    lookup={x.number:i for i,x in enumerate(entries)}
    inside=[lookup[n+1] for n in numbers if n+1 in lookup]
    if not inside or len(inside)==len(entries):
        raise ValueError("Choose a visible range and leave at least one adjacent reference frame.")
    n=len(entries)
    if not loop and (0 in inside or n-1 in inside):
        raise ValueError("To correct the first or last frame, open a sequence with adjacent clips.")
    left,right=(inside[0]-1)%n,(inside[-1]+1)%n
    return clips,entries,inside,left,right


def review_frames(entries,inside,right,loop,clips,before,after):
    n=len(entries)
    windows=[[(center+k)%n for k in range(-min(4,n//2),min(5,n-n//2))
              if loop or 0<=center+k<n] for center in (inside[0],right)]
    frames={}
    for i in dict.fromkeys(j for win in windows for j in win):
        x=entries[i]
        m,r=clips[x.slot]
        def jpeg(recipe):
            raw=e.encode(e.output_frame(m,recipe,x.picture,420))
            return "data:image/jpeg;base64,"+base64.b64encode(raw).decode("ascii")
        old=before.get(x.slot,r)
        new=after.get(x.slot,r)
        frames[i]={"number":x.number,"time":x.duration,"before":jpeg(old),
                   "after":jpeg(new) if new is not old else None}
    return {"windows":windows,"frames":frames}


def saved_review(parts,first,last,loop,history):
    clips,entries,inside,left,right=selection(parts,first,last,loop)
    for event in reversed(history):
        before={}
        for slot,(m,r) in clips.items():
            pairs=event["changes"]
            if "takes" in pairs and slot in pairs["takes"][0] and slot in pairs["takes"][1]:
                old,new=[v[slot]["recipe"] for v in pairs["takes"]]
            else:
                key=slot+"/"+m["id"]
                pair=pairs.get("recipes")
                if not pair or any(key not in v for v in pair):continue
                old,new=[v[key] for v in pair]
            for field in ("grades","match_rgb","region_grades","tone_curves"):
                a,b=old.get(field,{}),new.get(field,{})
                current=r.get(field,{})
                keys=[k for k in a.keys()|b.keys() if a.get(k)!=b.get(k) and b.get(k)==current.get(k)]
                if not keys:continue
                prior=current.copy()
                for k in keys:
                    if k in a:prior[k]=a[k]
                    else:prior.pop(k,None)
                before.setdefault(slot,dict(r))[field]=prior
        def affected(x):
            if x.slot not in before:return False
            m,r=clips[x.slot]
            def gains(recipe):
                if e.base_picture(x.picture) or m.get("edits_off"):
                    recipe=e.picture_recipe({**m,"edits_off":True},recipe)
                value=e.color_gains(m,recipe,x.source)
                return [1,1,1] if value is None else value
            if not np.allclose(gains(r),gains(before[x.slot])):
                return True
            def masks(recipe):
                if e.base_picture(x.picture) or m.get("edits_off"):
                    recipe=e.picture_recipe({**m,"edits_off":True},recipe)
                key=str(x.source)
                image=recipe.get("art_frames",{}).get(key) or recipe["repairs"].get(key) or "base"
                return [mask for mask in recipe.get("region_grades",{}).get(key,[]) if mask["image"]==image]
            return (masks(r)!=masks(before[x.slot]) or
                    r.get("tone_curves",{}).get(str(x.source))!=before[x.slot].get("tone_curves",{}).get(str(x.source)))
        if any(affected(entries[i]) for i in inside):
            return {**review_frames(entries,inside,right,loop,clips,before,{}),
                    "title":event["title"],"count":len(inside),"anchors":[entries[left].number,entries[right].number]}
    raise ValueError("No saved color correction for this range.")


def propose(parts, first, last, loop=True):
    clips,entries,inside,left,right=selection(parts,first,last,loop)

    @lru_cache(maxsize=24)
    def proxy(i):
        x=entries[i]
        m,r=clips[x.slot]
        return e.output_frame(m,r,x.picture,240)

    length=len(inside)
    # Track each end against its own reference. Across the lunge interpolate
    # in playback time instead of tracking the reference through a new pose.
    reach=min(8,max(1,length//2))
    probes=sorted({0,reach//2,reach-1,length-reach,length-1-reach//2,length-1})
    times=np.cumsum([0.]+[entries[i].duration for i in inside[:-1]])
    samples, evidence=[],[]
    for j in probes:
        side=left if j<length/2 else right
        value,coverage=compare(proxy(side),proxy(inside[j]))
        if length==1:
            other,other_coverage=compare(proxy(right),proxy(inside[j]))
            coverage=min(coverage,other_coverage)
            value=(value+other)/2 if value is not None and other is not None else None
        evidence.append({"frame":entries[inside[j]].number,"coverage":coverage,
                         "rgb":None if value is None else np.exp(value).round(4).tolist()})
        if value is not None:samples.append((j,value))
    issue=""
    if not samples or samples[0][0]!=0 or samples[-1][0]!=length-1:
        issue="Too few matching regions at the boundary. Move the bracket to a closer pose."
    changes={}
    if not issue:
        targets=defaultdict(list)
        sample_times=[times[j] for j,_ in samples]
        for j,i in enumerate(inside):
            x=entries[i]
            log=[np.interp(times[j],sample_times,[v[c] for _,v in samples]) for c in range(3)]
            targets[x.slot,x.source].append(np.exp(log))
        selected=set(inside)
        outside={(x.slot,x.source) for i,x in enumerate(entries) if i not in selected}
        for (slot,src),values in targets.items():
            gain=np.clip(np.median(values,axis=0),.90,1.10)
            old=clips[slot][1].get("match_rgb",{}).get(str(src),[1,1,1])
            rgb=np.clip(gain*old,.25,4).round(5).tolist()
            if rgb==old:continue
            if (slot,src) in outside:
                issue="This image repeats outside the bracket. Extend the selection or choose another range."
                changes.clear()
                break
            changes.setdefault(slot,{})[str(src)]=rgb
        if not changes and not issue:issue="The measured correction is zero."
    after={slot:{**clips[slot][1],"match_rgb":{**clips[slot][1].get("match_rgb",{}),**values}}
           for slot,values in changes.items()}
    return changes,{"anchors":[entries[left].number,entries[right].number],"samples":evidence,
                    "issue":issue,"count":len(inside),**review_frames(entries,inside,right,loop,clips,{},after)}
