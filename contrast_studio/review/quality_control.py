"""Review the actual exposures, keeping drawing reviews separate from project decisions."""
import hashlib
import json

from contrast_studio.analysis import audit
from contrast_studio.media import composition
from contrast_studio.workspace import decisions
from contrast_studio.media import engine as e
from contrast_studio.review import frame_reviews
from contrast_studio.fingerprints import source_digest


STATUSES={"defect":"Confirmed defect","allowed":"Acceptable change","intent":"Creative intent",
          "fixed":"Fixed","recheck":"Needs recheck"}
TOPICS={"anatomy":"Anatomy","drawing":"Image stability","movement":"Natural motion",
        "transitions":"Transition smoothness","art":"Visual consistency","summary":"AI conclusion"}
GRADES={"good":"No issues","uncertain":"Need attention","bad":"Defects"}
METHODS={
    "Image":{"light":["Light and contrast","tone","brighter","darker","pixel"],
                  "chroma":["Chroma","chroma"],"texture":["Texture and grain","texture"],
                  "sharpness":["Sharpness","sharpness","detail"],"edges":["Edges","edges"]},
    "Motion":{"flow":["Optical flow","flow"],"motion":["Motion prediction","motion"],
                "geometry":["Geometry","geometry","coverage"],"pace":["Pauses and jumps","pause","jump"]},
    "Comparison":{"delta":["RGB difference","delta"],"residual":["RGB residual","residual"]},
    "Edit":{"seam":["Clip joins","seam"],"loop":["Loop seam","loop"],
              "importance":["Frame importance","importance"]}}
KINDS={reason for group in METHODS.values() for _,*reasons in group.values() for reason in reasons}


def digest(data):
    return hashlib.sha256(json.dumps(data,sort_keys=True,separators=(",",":")).encode()).hexdigest()


def version(files):
    # Frozen builds contain the same fingerprints as the sources reviewed during development.
    paths = [f"contrast_studio/{name}.py" for name in files.split()]
    manifest = e.ROOT / "source-digests.json"
    if manifest.is_file():
        hashes = e.read(manifest)
        return digest([hashes[path] for path in paths])
    return digest([source_digest(e.ROOT / path) for path in paths])


RENDER = version(
    "media/engine media/temporal timeline/keyframes timeline/modifiers "
    "media/composition media/geometry timeline/projects clients/studio"
)
ANALYSIS = version(
    "analysis/audit analysis/review_spots analysis/frame_compare analysis/pixel_audit "
    "analysis/curves_report commands/workflow review/quality_control analysis/cut_analysis "
    "analysis/noise_check analysis/motion_analysis analysis/region_grade analysis/texture commands/inspections"
)


def pixel_stamp(image):
    return digest([image.shape,hashlib.sha256(image.tobytes()).hexdigest()])


def pixel_file(key,frames):
    signature=digest([key,RENDER,[(address(f),f["stamp"]) for f in frames]])
    return e.DATA/"checks"/"pixels"/(signature+".json")


def exposure(s,row,catalog):
    m,r,ref=row["meta"],row["recipe"],row["ref"]
    src,layer=ref if isinstance(ref,tuple) else (ref,"")
    base=bool(m.get("edits_off") or layer.startswith("base"))
    identity=frame_reviews.picture_id(s,m["id"],r,src,base)
    gains=e.color_gains(m,r,src)
    tone=[None if gains is None else list(map(float,gains)),r.get("region_grades",{}).get(str(src)),r.get("tone_curves",{}).get(str(src))]
    framing=m.get("canvas") if e.output_size(m)!=(m["width"],m["height"]) else None
    stamp=digest([identity,ref,tone,row["blank"]]+([framing] if framing else []))
    original=catalog.get(identity)
    changed=bool("|" in layer or any(tone) or row["blank"] or framing)
    if not original:
        original=catalog.get(m["id"]+"/"+str(src))
        changed=True
    return dict(number=row["number"],clip=row["slot"]+"/"+m["id"],pos=row["pos"],stamp=stamp,
                output=row["output"],pts=row["pts"],blank=row["blank"],source=row["source"],
                seconds=row["seconds"],assessment={**original,"stale":changed} if original else None)


def address(frame):
    return frame["clip"]+"/"+str(frame["pos"])


def transition(prev,frame,field="stamp"):
    return digest([address(prev),prev[field],prev["seconds"],frame[field],frame["seconds"]])


def media_stamp(parts):
    """Resolved dependencies only. The workspace revision still guards writes."""
    return digest([[slot,offset,composition.edit_hash(meta,recipe),meta.get("canvas"),
                    p["positions"],p["indices"],p["times"],p["duration"]]
                   for slot,meta,recipe,offset,p in parts])


def cache_file(key,loop,media):
    signature=digest([ANALYSIS,RENDER,key,media,loop])
    return e.DATA/"checks"/"latest"/(signature+".json")


def overview(s,key,parts,loop,*,capture=False,stamps=None):
    catalog=frame_reviews.catalog(s)
    rows=list(audit.index(parts))
    frames=[exposure(s,row,catalog) for row in rows]
    path=pixel_file(key,frames)
    if stamps is not None:
        pixels=stamps
        e.save(path,pixels)
    elif path.is_file():pixels=e.read(path)
    elif capture:
        pixels=[pixel_stamp(audit.picture(r)) for r in rows]
        e.save(path,pixels)
    else:pixels=[]
    saved=s.get("quality_checks",{}).get(key,{})
    for i,f in enumerate(frames):
        old=saved.get("frames",{}).get(address(f),{})
        f["recipeStamp"]=f["stamp"]
        if i<len(pixels):f["stamp"]=pixels[i]
        elif old.get("recipeStamp")==f["recipeStamp"] and old.get("renderer")==RENDER:
            f["stamp"]=old["stamp"]
    by_addr={address(f):f for f in frames}
    visuals=digest([(address(f),f["stamp"]) for f in frames])
    sequence=digest([visuals,[f["seconds"] for f in frames],loop])
    counts=dict.fromkeys([*GRADES,"unknown","stale"],0)
    pairs={}
    for i,f in enumerate(frames):
        addr=address(f)
        review=saved.get("frames",{}).get(addr)
        if review:
            current=f["stamp"] if "recipeStamp" in review else f["recipeStamp"]
            f["assessment"]={**review,"stale":review["stamp"]!=current}
        grade=f["assessment"]
        counts["unknown" if not grade else "stale" if grade["stale"] else grade["quality"]]+=1
        if i or loop and len(frames)>1:
            prev=frames[i-1]
            pairs[addr]=(prev,transition(prev,f))
    findings=[]
    for row in saved.get("findings",{}).values():
        target=row["target"]
        if target not in by_addr:continue
        prev,stamp=pairs.get(target,(None,None))
        if not prev:continue
        if not row.get("pixels"):
            stamp=transition(prev,by_addr[target],"recipeStamp")
        stale=stamp!=row["stamp"]
        findings.append({**row,"to":by_addr[target]["number"],"from":prev["number"] if prev else None,
                         "stale":stale,"status":"recheck" if stale else row["status"]})
    topics={k:{**v,"stale":v["stamp"]!=(visuals if k in ("anatomy","drawing","art") else sequence)}
            for k,v in saved.get("topics",{}).items()}
    return dict(project=key,revision=s["revision"],media=media_stamp(parts),loop=loop,frames=frames,counts=counts,topics=topics,visuals=visuals,
                findings=findings,sequence=sequence,methods=METHODS,statuses=STATUSES,labels=TOPICS,grades=GRADES)


def record(s,key,parts,loop,body,commit):
    if body.get("revision")!=s["revision"]:raise ValueError("The edit changed. Refresh the review.")
    view=overview(s,key,parts,loop,capture=True)
    frames=view["frames"]
    by_number={f["number"]:i for i,f in enumerate(frames)}
    if not frames:raise ValueError("No visible frames")
    updates=body.get("updates")
    if not isinstance(updates,list) or not updates:raise ValueError("No assessments to record")
    spans=[]
    changes: list[tuple[str,str,dict]]=[]
    titles=[]
    for entry in updates:
        reason=entry.get("reason")
        if not isinstance(reason,str) or not reason.strip():raise ValueError("Describe the observation")
        data=dict(reason=reason.strip(),author=decisions.actor.get())
        topic=entry.get("topic")
        if topic:
            if topic not in TOPICS:raise ValueError("Unknown review section")
            changes.append(("topics",topic,dict(data,stamp=view["visuals" if topic in ("anatomy","drawing","art") else "sequence"])))
            titles.append(TOPICS[topic])
            continue
        n=entry.get("to")
        if type(n)!=int or n not in by_number:raise ValueError("Choose a visible timeline position")
        i=by_number[n]
        frame=frames[i]
        addr=address(frame)
        spans.append([frame["clip"],frame["pos"],frame["pos"]])
        if "quality" in entry:
            if entry["quality"] not in GRADES:raise ValueError("Check frame rating")
            changes.append(("frames",addr,dict(data,stamp=frame["stamp"],recipeStamp=frame["recipeStamp"],
                                               renderer=RENDER,quality=entry["quality"])))
            titles.append("Frame assessment")
            continue
        kind,status=entry.get("kind"),entry.get("status")
        if kind not in KINDS or status not in STATUSES:raise ValueError("Check method and status")
        prev=frames[i-1]
        if len(frames)<2 or not (i or loop) or prev["number"]!=entry.get("from"):
            raise ValueError("Choose adjacent visible frames")
        spans.append([prev["clip"],prev["pos"],prev["pos"]])
        stamp=transition(prev,frame)
        changes.append(("findings",addr+"/"+kind,dict(data,target=addr,stamp=stamp,pixels=True,kind=kind,status=status)))
        titles.append(STATUSES[status])
    saved=s.setdefault("quality_checks",{}).setdefault(key,{})
    for section,ident,value in changes:saved.setdefault(section,{})[ident]=value
    title=titles[0] if len(titles)==1 else "Quality review / "+str(len(titles))
    event=decisions.event(key,title,kind="decision",spans=spans,
                          note="\n".join(dict.fromkeys(row["reason"] for _,_,row in changes)))
    commit(s,title,event=event)
    return overview(s,key,parts,loop)
