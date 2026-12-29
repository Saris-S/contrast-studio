"""Addresses for the operator and the timeline. Column numbers are one-based in the API."""
import json
from contrast_studio.media import composition
from contrast_studio.media import engine as e
from contrast_studio.timeline import projects
from contrast_studio.timeline import timing


def exposures(layout,clip):
    """Use the highest active timing track, including its compensation tail."""
    result={}
    active=projects.active_lanes(layout)
    for lane in layout["lanes"]:
        if lane not in active:continue
        for group in layout.get("timing_groups",{}).values():
            if group["clip"]!=clip or group["lane"]!=lane or not group.get("enabled",True):continue
            outputs={i:[] for i in range(group["first"],group["pin"])}
            remap=timing.mapping(group)
            for pos in outputs:
                outputs[remap.get(pos,pos)].append(pos)
            for src,positions in outputs.items():
                result.setdefault(str(src),dict(lane=lane,positions=positions))
    return result


def addresses(parts,layout):
    elapsed=0.
    written=0
    for slot,m,r,offset,p in parts:
        clip=slot+"/"+m["id"]
        mapping=exposures(layout,clip)
        off=set(m.get("lane_off",()))
        visible={pos:(i,source,stop-start) for i,(pos,source,start,stop) in enumerate(zip(
            p["positions"],p["indices"],p["times"],[*p["times"][1:],p["duration"]]))}
        for pos in range(m["count"]):
            timed=mapping.get(str(pos),{})
            outputs=timed.get("positions",[pos])
            reason="cut" if pos not in visible else "hidden" if pos in off else None
            index=visible[pos][0] if pos in visible else None
            yield dict(number=offset+pos+1,clip=clip,slot=slot,pos=pos,ref=clip+"/"+str(pos),
                       video_number=written+index+1 if index is not None else None,
                       pts=elapsed+p["times"][index] if index is not None else None,
                       outputs=[offset+x+1 for x in outputs if x in visible and x not in off],
                       timing_lane=timed.get("lane"),output_reason=reason,blank=reason=="hidden",
                       drawing_omitted=not outputs,source=visible[pos][1]+1 if pos in visible else None,
                       seconds=visible[pos][2] if pos in visible else 0)
        written+=len(p["positions"])
        elapsed+=p["duration"]


def inspect_frames(s,key,parts,body,out,render):
    """Metadata-only by default. Write images only on explicit request."""
    layout=projects.timeline(s,key)
    addresses_by_number={row["number"]:row for row in addresses(parts,layout)}
    clips={slot:(m,r) for slot,m,r,_,_ in parts}
    mode=body.get("address","output")
    if mode not in ("output","drawing"):raise ValueError("Address must be output or drawing")
    fields=set(body.get("fields",["effects","layers"]))
    views=body.get("views",[])
    width=body.get("width",0)
    if type(width)!=int or not 0<=width<=8192:raise ValueError("Check image width")
    if views and not out:raise ValueError("Specify --out for images")
    if fields-{"effects","layers","recipe"} or set(views)-{"raw","result","cell","layer","contribution","without"}:
        raise ValueError("Unknown view or field")
    rows=[]
    from contrast_studio.workspace import activity
    positions = body.get('positions', list(addresses_by_number))
    for index, number in enumerate(positions):
        activity.checkpoint(index + 1, len(positions), 'Read frames')
        if type(number)!=int or number not in addresses_by_number:raise ValueError("Position missing from timeline")
        selected=addresses_by_number[number]
        targets=selected["outputs"] if mode=="drawing" else [number]
        for target in targets or [None]:
            addr=addresses_by_number[target] if target else selected
            pos,slot=addr["pos"],addr["slot"]
            m,r=clips[slot]
            lane=body.get("lane")
            if lane is not None and lane not in layout["lanes"]:raise ValueError("Track not found")
            reason=addr["output_reason"] if target else "timing" if selected["drawing_omitted"] else "hidden_or_cut"
            row: dict = dict(addr,requested=number,requested_ref=selected["ref"],output=target,reason=reason,lane=lane,
                     outputs=selected["outputs"],drawing_omitted=selected["drawing_omitted"])
            if target is None:row.update(source=selected["pos"]+1,seconds=0,video_number=None,pts=None)
            rows.append(row)
            effects=m.get("effects",{}).get(str(pos),{}).get("_stack",[])
            if "effects" in fields:row["effects"]=effects if not reason else []
            if "layers" in fields:
                row["layers"]=composition.describe(json.dumps(composition.geometry(m,pos),sort_keys=True)) if not reason else {}
            if "recipe" in fields:
                row["recipe"]={k:r[k][str(addr["source"]-1)] for k in e.PICTURE_FIELDS
                               if addr["source"] and str(addr["source"]-1) in r.get(k,{})}
            for view in views:
                q=dict(view="result",slot=slot,pos=pos,i=(addr["source"] or pos+1)-1,w=width)
                if view=="raw":
                    q.update(view="raw",raw="1",i=selected["pos"] if mode=="drawing" else pos)
                elif view=="cell":
                    if lane is None:raise ValueError("Choose a track")
                    q.update(view=view,lane=str(lane),pos=selected["pos"])
                elif reason and not (view=="result" and reason=="hidden"):continue
                elif view=="without":
                    effect=next((x for x in effects if x["id"]==body.get("effect")),None)
                    if not effect:raise ValueError("No active effect at position "+str(target))
                    q.update(draft_effect=effect["kind"],effect_id=effect["id"])
                    if effect["id"]=="@project":q["project_scope"]="1"
                elif view in ("layer","contribution"):
                    if lane is None:raise ValueError("Choose a track")
                    q.update(view=view,lane=str(lane))
                image=render(s,q)
                path=out/f"{number}-{target or 0}-{view}.png"
                path.write_bytes(e.encode(image,".png"))
                row.setdefault("images",{})[view]=str(path)
    return dict(revision=s["revision"],project=key,address=mode,frames=rows)
