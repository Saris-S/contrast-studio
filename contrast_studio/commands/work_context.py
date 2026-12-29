"""Small, read-only views of the workspace. Do not copy recipes or full batch steps here."""
from bisect import bisect_left

from contrast_studio.workspace import decisions
from contrast_studio.media import engine
from contrast_studio.timeline import frame_access
from contrast_studio.timeline import projects
from contrast_studio.review import quality_control as qc


def shorten(value,limit):
    return value if len(value)<=limit else value[:limit]+"…"


def compact(row,scope=None):
    if not row:return None
    item={k:row[k] for k in ("id","revision","title","outcome","stale_since","batch","action","signoff",
                              "target","clip","resolves","related","fields") if k in row}
    item["author"]=row.get("author") or "unknown"
    for name in ("note","revisit","alternatives","verification"):
        if row.get(name):
            item[name]=shorten(row[name],240)
            if item[name]!=row[name]:item.setdefault("truncated",[]).append(name)
    spans=row.get("spans") or []
    kept=[span for span in spans if decisions.overlaps(scope,[span])]
    item["spans"]=kept[:3]
    if len(spans)>len(item["spans"]):item["totalSpans"]=len(spans)
    return item


def manual(events):
    return [r for r in reversed(events) if r.get("media") and r.get("author")=="human"]


def history(state,key,scope,layout,offset,limit):
    rows=decisions.select(state,key,scope)
    recent=list(reversed(rows))
    records=[]
    for row in recent[offset:offset+limit]:
        entry=compact(row,scope)
        batch=state.get("batches",{}).get(key,{}).get(row.get("batch"))
        if batch:
            steps=[dict(index=i,title=step["title"]) for i,step in enumerate(batch["steps"])
                   if decisions.overlaps(scope,decisions.step_ranges(step,layout))]
            entry.update(enabled=batch["enabled"],steps=steps[:5],stepCount=len(steps))
        records.append(entry)
    return dict(total=len(rows),offset=offset,events=records,
                nextOffset=offset+limit if len(rows)>offset+limit else None,
                lastAccepted=compact(next((r for r in recent if r.get("outcome")=="accepted"),None),scope),
                lastRejected=compact(next((r for r in recent if r.get("outcome")=="rejected"),None),scope),
                lastManual=compact(next(iter(manual(rows)),None),scope))


def selection(body,addresses,loop):
    radius=body.get("radius",1)
    if type(radius)!=int or not 0<=radius<=5:raise ValueError("Set radius from 0 to 5")
    if "positions" in body:
        selected=body["positions"]
        if "first" in body or "last" in body or not isinstance(selected,list):
            raise ValueError("Choose either positions or the first and last boundaries")
    else:
        start=body.get("first")
        end=body.get("last",start)
        if type(start)!=int or type(end)!=int or start not in addresses or end not in addresses:
            raise ValueError("Provide first and last or timeline positions")
        if start>end and not loop:raise ValueError("A reverse range is only available for loops")
        selected=list(range(start,end+1)) if start<=end else [*range(start,len(addresses)+1),*range(1,end+1)]
    if not 1<=len(selected)<=64 or any(type(n)!=int or n not in addresses for n in selected) or len(set(selected))!=len(selected):
        raise ValueError("Provide 1 to 64 distinct timeline positions")
    visible=[n for n,a in addresses.items() if a["video_number"] is not None]
    neighbors={}
    for n in selected:
        index=bisect_left(visible,n)
        after=index+int(addresses[n]["video_number"] is not None)
        indices=[*range(index-radius,index),*range(after,after+radius)]
        neighbors[n]=list(dict.fromkeys(visible[i%len(visible)] for i in indices
            if visible and (loop or 0<=i<len(visible)) and visible[i%len(visible)]!=n))
    return selected,neighbors


def effect_summary(effect):
    options=effect.get("options",{})
    data={name:effect[name] for name in ("id","kind","order") if name in effect}
    data.update({k:options[k] for k in ("lane","target","method","anchor","loop","protect") if k in options})
    data["masks"]=int(bool(options.get("mask")))+len(options.get("extra_masks",[]))
    if effect["kind"]=="denoise":data["values"]=effect.get("values")
    return data


def describe(state,key,parts,body,loop):
    offset,limit=body.get("offset",0),body.get("limit",8)
    if type(offset)!=int or offset<0 or type(limit)!=int or not 1<=limit<=30:
        raise ValueError("Use a nonnegative offset and a limit of 1 to 30")
    layout=projects.timeline(state,key)
    addresses={f["number"]:f for f in frame_access.addresses(parts,layout)}
    selected,neighbors=selection(body,addresses,loop)
    numbers=list(dict.fromkeys([*selected,*(n for group in neighbors.values() for n in group)]))
    scope=[[addresses[n]["clip"],addresses[n]["pos"],addresses[n]["pos"]] for n in numbers]
    rows=frame_access.inspect_frames(state,key,parts,dict(positions=numbers),None,None)["frames"]
    view=qc.overview(state,key,parts,loop)
    assessments={r["number"]:r["assessment"] for r in view["frames"]}
    sources={slot:m for slot,m,*_ in parts}
    detail={}
    for row in rows:
        number=row["number"]
        item={k:row[k] for k in ("clip","pos","video_number","source","outputs","reason","timing_lane","layers")}
        item["seconds"]=round(row["seconds"],6)
        meta=sources[row["slot"]]
        if row["source"] and meta.get("prefix"):item["drawing"]=meta["prefix"]+str(row["source"])
        overlays=meta.get("patch_stack",{}).get(str(row["pos"]),[])
        if overlays and not row["reason"]:
            lanes=meta.get("patch_lanes",{}).get(str(row["pos"]),[])
            item["overlays"]=[dict(lane=lanes[i] if i<len(lanes) else None,
                                  **{k:patch[k] for k in ("image","opacity","source_frame") if k in patch})
                              for i,patch in enumerate(overlays)]
        item["effects"]=[effect_summary(f) for f in row["effects"]]
        assessment=assessments.get(number)
        if assessment:
            item["assessment"]=dict(quality=assessment["quality"],stale=assessment["stale"],
                                    reason=shorten(assessment.get("reason",""),180))
        comments=state.get("frame_comments",{}).get(row["clip"],{})
        notes={layer:shorten(values[str(row["pos"])],180) for layer,values in comments.items() if str(row["pos"]) in values}
        if notes:item["comments"]=notes
        detail[number]=item
    effects={}
    for ident,g in layout.get("effects",{}).items():
        if not decisions.overlaps(scope,g["chunks"]):continue
        effects[ident]=dict(kind=g["kind"],enabled=g["enabled"],keyCount=len(g["keys"]),
                            chunks=[c for c in g["chunks"] if decisions.overlaps(scope,[c])],totalChunks=len(g["chunks"]))
    timing={i:{k:g.get(k) for k in ("clip","lane","first","last","pin","enabled")} for i,g in layout.get("timing_groups",{}).items()
            if decisions.overlaps(scope,[[g["clip"],g["first"],g["pin"]-1]])}
    findings=[dict(**{k:r[k] for k in ("from","to","kind","status")},reason=shorten(r["reason"],180))
              for r in view["findings"] if r["from"] in selected or r["to"] in selected]
    cached=qc.cache_file(key,loop,view["media"])
    issues=None
    if cached.is_file():
        issues=[{k:r[k] for k in ("from","to","reasons")} for r in engine.read(cached)["rows"]
                if r["reasons"] and (r["from"] in selected or r["to"] in selected)]
    return dict(project=key,revision=state["revision"],positions=selected,neighbors=neighbors,frames=detail,loop=loop,
                activeLanes=projects.active_lanes(layout),effects=effects,timing=timing,findings=findings,signals=issues,
                history=history(state,key,scope,layout,offset,limit))
