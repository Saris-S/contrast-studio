"""Opt-in, one-way sync between occurrences of the same video asset."""
from copy import deepcopy
from uuid import uuid4

from contrast_studio.media import engine as e
from contrast_studio.timeline import keyframes


def _copy_layout(source,layout,src,dst,source_base,target_base,full,recipe):
    lanes=layout["lanes"]
    def lane_id(lane):
        if lane is None:return None
        if source is layout and source_base==target_base:return lane
        origin=source["lanes"]
        if lane not in origin or source_base not in origin or target_base not in lanes:
            raise ValueError("Source track removed")
        n=lanes.index(target_base)+origin.index(lane)-origin.index(source_base)
        if not 0<=n<len(lanes):raise ValueError("Add a track beside the clip to transfer the layer")
        return lanes[n]
    def at(ref,clip):
        return ref.rpartition(":")[-1].startswith(clip+"/")
    def replace(ref):
        prefix,sep,cell=ref.partition(":")
        if not sep:return dst+ref[len(src):]
        lane=next(i for i in source["lanes"] if str(i)==prefix)
        return str(lane_id(lane))+":"+dst+cell[len(src):]
    for field in ("placements","replacement_lanes"):
        if not full and field=="placements":continue
        cells=layout.setdefault(field,{})
        incoming={replace(k):lane_id(v) for k,v in source.get(field,{}).items() if at(k,src)}
        for k in list(cells):
            if at(k,dst):del cells[k]
        cells.update(incoming)
    if "edits" in source["lanes"]:
        # Older projects leave replacement cells on their default track implicitly.
        for field in ("repairs","art_frames","holds") if full else ("repairs","art_frames"):
            for pos in recipe.get(field,{}):
                ref=dst+"/"+pos
                if ref not in layout["replacement_lanes"]:
                    target=lane_id("edits")
                    if target!="edits":layout["replacement_lanes"][ref]=target
    if full:
        hidden=[ref for ref in layout.get("hidden_cells",[]) if not at(ref,dst)]
        hidden.extend(replace(ref) for ref in source.get("hidden_cells",[]) if at(ref,src))
        layout["hidden_cells"]=sorted(hidden)
        timing=layout.setdefault("timing_groups",{})
        for ident,g in list(timing.items()):
            if g["clip"]==dst:del timing[ident]
        for g in list(source.get("timing_groups",{}).values()):
            if g["clip"]==src:
                timing[uuid4().hex]={**deepcopy(g),"clip":dst,"lane":lane_id(g["lane"])}
    for cells in layout.get("patches",{}).values():
        for ref in list(cells):
            if at(ref,dst):del cells[ref]
    for lane in source["lanes"]:
        cells=source.get("patches",{}).get(str(lane),{})
        incoming={replace(ref):deepcopy(value) for ref,value in cells.items() if at(ref,src)}
        if incoming:layout.setdefault("patches",{}).setdefault(str(lane_id(lane)),{}).update(incoming)
    # Never split an effect spanning a seam or change its anchors.
    def local(g,clip):
        return all(chunk[0]==clip for chunk in g["chunks"])
    effects=layout.setdefault("effects",{})
    incoming=[deepcopy(source["effects"][i]) for i in keyframes.ordered(source) if local(source["effects"][i],src)]
    for i,g in list(effects.items()):
        if local(g,dst):del effects[i]
    ids=keyframes.ordered(layout)
    for effect in incoming:
        for chunk in effect["chunks"]:chunk[0]=dst
        opts=effect.setdefault("options",{})
        if "lane" in opts:opts["lane"]=lane_id(opts["lane"])
        if "lane_track" in opts:opts["lane_track"]=[lane_id(l) for l in opts["lane_track"]]
        ids.append(uuid4().hex)
        effects[ids[-1]]=effect
    keyframes.set_order(layout,ids)


def update(state,layout,parts,body):
    from contrast_studio.timeline import projects
    slots={part["key"]:part["lane"] for part in parts}
    takes=state.get("takes",{})
    src=body.get("source")
    targets=body.get("targets")
    if not isinstance(targets,list) or not targets or not all(isinstance(t,str) and t in slots and t in takes for t in targets):
        raise ValueError("Select instances in a sequence")
    links=layout.setdefault("instance_links",{})
    if body["op"]=="unlink_instances":
        for dst in targets:links.pop(dst,None)
        return "Link removed, edits preserved"
    if src in slots and src in takes:
        source=layout
        asset=takes[src]["asset"]
        recipe=takes[src]["recipe"]
    elif state["slots"].get(src):
        source=projects.timeline(state,src)
        asset=state["slots"][src]
        recipe=state["recipes"][src+"/"+asset]
    else:raise ValueError("Source missing")
    if src in targets or src in links or any(takes[t]["asset"]!=asset or t in links.values() for t in targets):
        raise ValueError("Choose an independent source and instances of the same asset. Chained links are unsupported.")
    if any(links.get(t,src)!=src for t in targets):
        raise ValueError("Unlink this instance from its other source first")
    for dst in set(targets):
        links[dst]=src
    if body["op"]=="link_instances":return "Instances linked without changing frames"
    full=body.get("full") is True
    changes={}
    for dst in set(targets):
        target=deepcopy(recipe if full else takes[dst]["recipe"])
        if not full:
            for field in (*e.PICTURE_FIELDS,"image_notes","image_sources","picture_origins"):
                if field in recipe:target[field]=deepcopy(recipe[field])
                else:target.pop(field,None)
        changes[dst]=target
        _copy_layout(source,layout,src+"/"+asset,dst+"/"+asset,slots.get(src,1),slots[dst],full,recipe)
    for dst,recipe in changes.items():takes[dst]["recipe"]=recipe
    return "Updated linked instances ("+str(len(changes))+")"+(" including timing" if full else " preserving timing")
