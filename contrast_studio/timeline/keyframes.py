"""Position-based, non-destructive effects on the composited timeline."""
from bisect import bisect_right
from math import isfinite
from uuid import uuid4
from contrast_studio.media import geometry


# UI and API share field order, bounds, defaults and descriptions.
EFFECTS = {
    "curves": {"title": "Tone curves", "fields": [
        [channel+" / "+tone,0,255,base,""] for channel in ("RGB","Red","Green","Blue")
        for tone,base in (("Shadows",64),("Midtones",128),("Highlights",192))]},
    "denoise": {"title": "Noise reduction", "fields": [
        ["Previous", 0, 32, 3, ""], ["Reference", 0, 64, 6, ""],
        ["Strength", 0, 100, 100, "%"]]},
    "crop": {"title": "Transform", "fields": [
        ["Scale", 25, 800, 100, "%"],
        ["Position X", -100, 200, 50, "%"],
        ["Position Y", -100, 200, 50, "%"],
        ["Rotation", -180, 180, 0, "°"]]+geometry.EXTRA},
    "opacity": {"title": "Opacity", "fields": [["Visibility",0,100,100,"%"]]},
    "lightmap": {"title": "Color map", "fields": [["Map strength",0,200,100,"%"]]},
    "color": {"title": "Color", "fields": [
        ["Brightness", -100, 100, 0, "%"],
        ["Contrast", 0, 300, 100, "%"],
        ["Saturation", 0, 300, 100, "%"],
        ["Red", 0, 300, 100, "%"],
        ["Green", 0, 300, 100, "%"],
        ["Blue", 0, 300, 100, "%"]]},
}
EASING = {
    "linear": "Linear", "smooth": "Ease in and out",
    "in": "Ease in", "out": "Ease out",
    "expo": "Exponential ease in", "decay": "Exponential ease out",
    "hold": "Hold until key",
}


def ease(mode, t):
    if mode == "smooth": return t*t*(3-2*t)
    if mode == "in": return t*t
    if mode == "out": return t*(2-t)
    if mode == "expo": return (2**(8*t)-1)/255
    if mode == "decay": return 1-(2**(8*(1-t))-1)/255
    if mode == "hold": return 0
    return t


def sample(points, keys, position):
    """Outgoing easing belongs to the left key. Exact keys preserve their values."""
    i = bisect_right(points, position)-1
    if i < 0: return keys[0]["values"]
    a = keys[i]
    if position == points[i] or i == len(keys)-1: return a["values"]
    span = points[i+1]-points[i]
    offset = position-points[i]
    b = keys[i+1]
    if a["ease"] == "linear":
        return [v+(w-v)/span*offset for v,w in zip(a["values"],b["values"])]
    t = ease(a["ease"], offset/span)
    return [v+(w-v)*t for v,w in zip(a["values"],b["values"])]


def validate_values(kind, values):
    if not isinstance(kind,str) or kind not in EFFECTS:
        raise ValueError("Unknown effect type")
    fields = EFFECTS[kind]["fields"]
    legacy = kind=="crop" and isinstance(values,list) and len(values)==3
    if not isinstance(values,list) or (not legacy and len(values) != len(fields) and not (kind=="crop" and len(values)==4)):
        raise ValueError("Check the key parameter count")
    for (name,low,high,*_),v in zip(fields,values):
        if type(v) not in (float,int) or not low <= v <= high or not isfinite(v):
            raise ValueError(f"{name} is outside the allowed range")
    if legacy:
        radius = 5000/values[0]
        if any(min(c,100-c)+1e-7 < radius for c in values[1:]):
            raise ValueError("Crop box outside the frame")


def validate_keys(kind, keys, count):
    if type(count) != int or not 1 <= count <= 100000 or not isinstance(keys,list) or not 1 <= len(keys) <= count:
        raise ValueError("Check range length and keys")
    last = -1
    for k in keys:
        if (not isinstance(k,dict) or set(k)-{"at","ease","values","fields","eases"} or
                not {"at","ease","values"} <= set(k) or
                type(k["at"]) != int or not last < k["at"] < count or
                not isinstance(k["ease"],str) or k["ease"] not in EASING):
            raise ValueError("Keys must be ordered without duplicates")
        validate_values(kind,k["values"])
        fields=k.get("fields",list(range(len(k["values"]))))
        if (not isinstance(fields,list) or not fields or
                any(type(i)!=int or not 0<=i<len(k["values"]) for i in fields)
                or len(fields)!=len(set(fields)) or not k["at"] and len(fields)!=len(k["values"])):
            raise ValueError("Check key parameters")
        eases=k.get("eases",{})
        if not isinstance(eases,dict) or any(i not in map(str,fields) or not isinstance(v,str) or v not in EASING for i,v in eases.items()):
            raise ValueError("Check parameter interpolation")
        last = k["at"]
    if keys[0]["at"]:
        raise ValueError("A starting key is required")
    if any(len(k["values"])!=len(keys[0]["values"]) for k in keys):
        raise ValueError("Keys must contain the same parameters")


def _numeric_lane(keys, i):
    return [dict(at=k["at"],values=[k["values"][i]],ease=k.get("eases",{}).get(str(i),k["ease"]))
            for k in keys if "fields" not in k or i in k["fields"]]


def sampler(keys):
    """Old whole-pose keys retain the original arithmetic, including rounding."""
    points = [k["at"] for k in keys]
    if not any("fields" in k or "eases" in k for k in keys):
        return lambda at:sample(points,keys,at)
    channels=[]
    for i in range(len(keys[0]["values"])):
        lane=_numeric_lane(keys,i)
        channels.append(([k["at"] for k in lane],lane))
    return lambda at:[sample(p,lane,at)[0] for p,lane in channels]


def _simplify_channel(lane, tolerance):
    """Split at the largest sampled error, always testing against the original."""
    if len(lane)<3:
        return lane
    points=[k["at"] for k in lane]
    keep={0,len(lane)-1}
    pending=[(0,len(lane)-1)]
    while pending:
        left,right=pending.pop()
        if right-left<2:
            continue
        a,b=points[left],points[right]
        ends=[lane[left],lane[right]]
        worst,split=tolerance,None
        for at in range(a+1,b):
            error=abs(sample([a,b],ends,at)[0]-sample(points,lane,at)[0])
            if error>worst:
                worst=error
                split=max(left+1,min(right-1,bisect_right(points,at)-1))
        if split is not None:
            # Bound recursion cost on long alternating sequences.
            if right-left>64 and min(right-split,split-left)<(right-left)//4:
                split=(left+right)//2
            keep.add(split)
            pending.extend(((left,split),(split,right)))
    return [lane[i] for i in sorted(keep)]


def simplify(kind, keys, count, field=None, tolerance=0):
    """A positive error budget is explicit and applies to one parameter only."""
    validate_keys(kind,keys,count)
    width=len(keys[0]["values"])
    if field is not None and (type(field)!=int or not 0<=field<width):
        raise ValueError("Choose an effect parameter")
    if type(tolerance) not in (int,float) or not isfinite(tolerance) or tolerance<0 or (tolerance and field is None):
        raise ValueError("Set a tolerance for one parameter")
    reduced=keys
    before=after=0
    for i in (range(width) if field is None else [field]):
        lane=_numeric_lane(reduced,i)
        kept=_simplify_channel(lane,tolerance)
        before+=len(lane)
        after+=len(kept)
        if len(kept)==len(lane):
            continue
        removed={k["at"] for k in lane}-{k["at"] for k in kept}
        result=[]
        for k in reduced:
            if k["at"] not in removed:
                result.append(k)
                continue
            fields=[j for j in k.get("fields",range(width)) if j!=i]
            if fields:
                row=dict(k,fields=fields)
                if "eases" in k:
                    row["eases"]={j:v for j,v in k["eases"].items() if j!=str(i)}
                result.append(row)
        reduced=result
    error=0
    if before!=after:
        old,new=sampler(keys),sampler(reduced)
        error=max(abs(a-b) for at in range(count) for a,b in zip(old(at),new(at)))
        if error>tolerance:
            raise ValueError("Key deviation exceeds tolerance")
    return dict(keys=reduced,before=before,after=after,error=error)


def samples(kind, keys, count):
    validate_keys(kind,keys,count)
    read=sampler(keys)
    return [read(i) for i in range(count)]


def ordered(layout):
    catalog=layout.get("effects",{})
    legacy=("opacity","crop","color","lightmap","denoise","curves")
    return sorted(catalog,key=lambda k:(catalog[k]["kind"]=="denoise",
                  catalog[k].get("order",legacy.index(catalog[k]["kind"]))))


def set_order(layout,ids):
    for i,ident in enumerate(ids):
        layout["effects"][ident]["order"]=i


def move_scope(layout, slots, group):
    """Compare entire targets, including changes of base lane within the interval."""
    opts=group.get("options",{})
    target=opts.get("lane_track",opts.get("lane"))
    if group["kind"]=="denoise":return [None,"output"]
    if group["kind"]!="opacity" or target is None:return [target,"pixels"]
    phases=set()
    at=0
    for clip,first,last in group.get("chunks",[]):
        base=slots.get(clip,(0,None))[1]
        for pos in range(first,last+1):
            lane=target[at] if isinstance(target,list) else target
            at+=1
            if lane is None:continue
            assigned=layout.get("placements",{}).get(f"{clip}/{pos}",base)
            phases.add("pixels" if lane==assigned else "alpha")
    return [target,"mixed" if len(phases)>1 else next(iter(phases),"alpha")]


def edit(layout, slots, body, *, preview=False):
    catalog = layout.setdefault("effects",{})
    ident = body.get("id")
    if ident and ident not in catalog:
        raise ValueError("Effect already removed")
    existing = catalog.get(ident)
    op = body["op"]
    ids=ordered(layout)
    if op=="move_effect":
        other=body.get("other")
        if not existing or other not in ids or other==ident:raise ValueError("Choose an adjacent effect")
        if (existing["kind"]=="denoise")!=(catalog[other]["kind"]=="denoise"):
            raise ValueError("Noise reduction runs after compositing")
        if move_scope(layout,slots,existing)!=move_scope(layout,slots,catalog[other]):
            raise ValueError("Reordering requires the same target and processing stage")
        i,j=ids.index(ident),ids.index(other)
        ids.insert(j,ids.pop(i))
        set_order(layout,ids)
        return "Modifier order changed"
    if op != "effect":
        if not existing: raise ValueError("Choose an effect bracket")
        title = EFFECTS[existing["kind"]]["title"]
        if op == "remove_effect":
            del catalog[ident]
            return f"{title}, bracket removed"
        existing["enabled"] = not existing["enabled"]
        return f"{title}, {"on" if existing['enabled'] else "off"}"
    chunks = body.get("chunks")
    if not isinstance(chunks,list) or not 1 <= len(chunks) <= len(slots)+1:
        raise ValueError("Select a timeline range")
    kind, keys = body.get("kind"), body.get("keys")
    occupied = set()
    count = 0
    for chunk in chunks:
        if not isinstance(chunk,list) or len(chunk) != 3:
            raise ValueError("Invalid range")
        clip,a,b = chunk
        if (not isinstance(clip,str) or clip not in slots or type(a) != int or type(b) != int
                or not 0 <= a <= b < slots[clip][0]):
            raise ValueError("Range outside clip")
        for i in range(a,b+1):
            if (clip,i) in occupied:
                raise ValueError("One bracket covers the same frame twice")
            occupied.add((clip,i))
        count += b-a+1
    validate_keys(kind,keys,count)
    options=body.get("options",{})
    if kind=="denoise":
        if count<2:raise ValueError("Select at least two frames for noise reduction")
    if options or kind in ("lightmap","denoise"):
        from contrast_studio.timeline.modifiers import validate_options, persist_map
        options=validate_options(kind,options,count)
        if "lane" in options and options["lane"] not in layout.get("lanes",[]):
            raise ValueError("Track removed. Choose another track.")
        if "lane_track" in options and (not existing or options["lane_track"]!=existing.get("options",{}).get("lane_track")):
            raise ValueError("Choose a track for this effect")
        if kind=="lightmap" and not preview:persist_map(options["map"])
    if not ident:
        ident=uuid4().hex
        ids.append(ident)
    enabled=body.get("enabled",existing["enabled"] if existing else True) is not False
    catalog[ident] = dict(kind=kind,keys=keys,chunks=chunks,enabled=enabled,options=options)
    set_order(layout,sorted(ids,key=lambda k:catalog[k]["kind"]=="denoise"))
    if kind=="opacity" and options.get("target")!="frame" and "lane" not in options and "lane_track" not in options:
        from contrast_studio.timeline import projects
        projects.bind_legacy_effects(layout)
    positions={k["at"] for k in keys}
    for contour in [options,*options.get("extra_masks",[])]:
        for field in ("shape_keys","feather_keys"):
            positions.update(k["at"] for k in contour.get(field,[]))
    return f'{EFFECTS[kind]["title"]}, frames {count}, keys {len(positions)}'


def entries(effects):
    if "_stack" in effects:return effects["_stack"]
    return [{"kind":k,"values":effects[k],"options":effects.get("_options",{}).get(k,{})}
            for k in ("opacity","crop","color","lightmap","denoise","curves") if k in effects]


def bundle(stack):
    if not stack:return {}
    # Keep indexed access for single-effect inspectors and older recipes.
    result={"_stack":stack}
    for entry in stack:
        kind=entry["kind"]
        result[kind]=entry["values"]
        result.setdefault("_options",{})[kind]=entry["options"]
    return result


def preview(effects,ident,kind,values=None,options=None,order=None):
    stack=entries(effects).copy()
    index=next((i for i,row in enumerate(stack) if ident and row.get("id")==ident),len(stack))
    if index<len(stack):stack.pop(index)
    elif order is not None:
        index=next((i for i,row in enumerate(stack) if row.get("order",0)>order),len(stack))
    if values is not None:
        stack.insert(index,dict(id=ident,kind=kind,values=values,options=options or {}))
    return bundle(stack)


def resolve(layout, clip):
    """Follow each occurrence through reordering. Position refers to output, even on holds."""
    result = {}
    for ident in ordered(layout):
        g=layout["effects"][ident]
        if not g["enabled"]: continue
        offset = 0
        read = sampler(g["keys"])
        for source,a,b in g["chunks"]:
            if source == clip:
                for pos in range(a,b+1):
                    at=offset+pos-a
                    from contrast_studio.timeline.modifiers import at_frame
                    result.setdefault(str(pos),[]).append(dict(id=ident,kind=g["kind"],order=g.get("order",0),
                        values=read(at),options=at_frame(g.get("options",{}),at)))
                    if g["kind"]=="denoise":result[str(pos)][-1]["at"]=at
            offset += b-a+1
    return {pos:bundle(stack) for pos,stack in result.items()}
