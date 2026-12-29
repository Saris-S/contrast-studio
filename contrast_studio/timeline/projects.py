"""Linked clip projects, assembly tracks and non-destructive report previews."""
from copy import deepcopy
from uuid import NAMESPACE_URL, uuid4, uuid5
import hashlib
import json
from contrast_studio.media import engine as e
from contrast_studio.timeline import timing
from contrast_studio.timeline import keyframes


def assemblies(s):
    return s.get("assemblies", {})


def loop_enabled(s, key):
    """Looping is an explicit setting of the project that owns the timeline."""
    owner = s.get("takes", {}).get(key, {}).get("owner", key)
    return bool(s.get("timelines", {}).get(owner, {}).get("options", {}).get("loop", False))


def library_projects(s):
    # Assembly takes are private copies, never independent library entries.
    return [k for k,asset in s["slots"].items() if asset] + list(assemblies(s))


def folders(s):
    result={k:dict(name=name,projects=[]) for k,name in s.get("project_folders",{}).items()}
    locations=s.get("project_locations",{})
    for key in library_projects(s):
        target=locations.get(key)
        if target in result:result[target]["projects"].append(key)
    return result


def folder_id(s,value):
    if not isinstance(value,str) or (value and value not in s.get("project_folders",{})):
        raise ValueError("Folder not found. Refresh the project list.")
    return value


def organize(s,body):
    """Validate the entire library edit before changing any membership."""
    op=body.get("op")
    fields={"create":{"name","projects"},"update":{"folder","name","projects"},
            "move":{"folder","projects"},"delete":{"folder"}}
    if not isinstance(op,str) or op not in fields or set(body)-fields[op]-{"revision","op"}:
        raise ValueError("Check folder command.")
    target=uuid4().hex if op=="create" else folder_id(s,body.get("folder"))
    if not target and op!="move":
        raise ValueError("Choose a folder.")
    names=s.get("project_folders",{}).copy()
    locations=s.get("project_locations",{}).copy()
    if op=="create" or "name" in body:
        name=body.get("name")
        if not isinstance(name,str) or not 1<=len(name.strip())<=80:
            raise ValueError("Enter a folder name of 1 to 80 characters.")
        name=" ".join(name.split())
        if name.casefold()=="unfiled" or any(k!=target and v.casefold()==name.casefold() for k,v in names.items()):
            raise ValueError("This name is taken. Choose another one.")
        names[target]=name
    if op=="delete":
        del names[target]
        locations={k:f for k,f in locations.items() if f!=target}
    elif op=="move" or "projects" in body:
        keys=body.get("projects")
        available=set(library_projects(s))
        if not isinstance(keys,list) or (op=="move" and not keys) or any(
                not isinstance(k,str) or k not in available for k in keys):
            raise ValueError("Choose existing clip or sequence projects.")
        if op=="update":
            # Keep dormant entries across undo/redo of project creation.
            locations={k:f for k,f in locations.items() if f!=target or k not in available}
        for key in keys:
            if target:locations[key]=target
            else:locations.pop(key,None)
    changed=names!=s.get("project_folders",{}) or locations!=s.get("project_locations",{})
    if changed:
        s["project_folders"]=names
        s["project_locations"]=locations
    return target,changed


def segments(s, key):
    result = []
    graph = assemblies(s)
    def visit(k, path, lane):
        if k in path or len(path)>12 or len(result)>64:
            raise ValueError("Sequence contains a cycle or too many clips")
        if k in s.get("takes",{}) or s["slots"].get(k):
            result.append({"key":k,"lane":lane})
            return
        if k not in graph:
            raise ValueError("Project unavailable")
        for part in graph[k]["parts"]:
            for child in part.get("clips",[part["project"]]):
                visit(child,path+(k,),lane if path else part["lane"])
    visit(key,(),1)
    return result


def isolate_parts(s):
    """Freeze legacy references and newly inserted parts at their current edit."""
    if not any(s["slots"].values()):
        return
    graph=s.setdefault("assemblies",assemblies(s))
    takes=s.setdefault("takes",{})
    for owner,project in graph.items():
        for index,part in enumerate(project["parts"]):
            if "clips" in part:
                continue
            clips=[]
            for j,seg in enumerate(segments(s,part["project"])):
                source=seg["key"]
                if source in takes:
                    take=deepcopy(takes[source])
                    groups=deepcopy(s.get("groups",{}).get(source+"/"+take["asset"],[]))
                else:
                    asset=s["slots"][source]
                    rid=source+"/"+asset
                    take={"origin":source,"asset":asset,"recipe":deepcopy(s["recipes"][rid]),
                          "content":deepcopy(s.get("content_notes",{}).get(rid,[]))}
                    groups=deepcopy(s.get("groups",{}).get(rid,[]))
                ident=uuid5(NAMESPACE_URL,"contrast-studio/"+owner+"/"+part.get("instance",str(index))+"/"+str(j)+"/"+source).hex
                take["owner"]=owner
                takes.setdefault(ident,take)
                notes=s.get("frame_comments",{}).get(source+"/"+take["asset"])
                if notes:s["frame_comments"].setdefault(ident+"/"+take["asset"],deepcopy(notes))
                if groups:s.setdefault("groups",{}).setdefault(ident+"/"+take["asset"],groups)
                clips.append(ident)
            part["clips"]=clips
        # Saved braces from linked timelines used the occurrence of the source slot.
        origins={}
        for part in project["parts"]:
            for clip in part["clips"]:
                origins.setdefault(takes[clip]["origin"],[]).append(clip)
        for group in s.get("groups",{}).get("assembly/"+owner,[]):
            for chunk in group["chunks"]:
                matches=origins.get(chunk["slot"],[])
                if chunk["occurrence"]<len(matches):
                    chunk["slot"]=matches[chunk["occurrence"]];chunk["occurrence"]=0


def resources(s):
    rows = dict(s.get("resources",{}))
    for keys in s["versions"].values():
        for key in keys:
            if key not in rows:
                rows[key] = {"kind":"video","name":e.read(e.content_dir(key)/"meta.json")["name"]}
    if s.get("reference"):
        rows.setdefault(s["reference"],{"kind":"art","name":"Reference image"})
    # Older uploads recorded the filename in the recipe before a catalog existed.
    marker="Full image loaded from file "
    recipes=[*s.get("recipes",{}).values(),*(take["recipe"] for take in s.get("takes",{}).values())]
    for recipe in recipes:
        for key,note in recipe.get("image_notes",{}).items():
            if note.startswith(marker):
                rows.setdefault(key,{"kind":"art","name":note[len(marker):].removesuffix(".")})
    return rows


def register_resource(s, key, name, kind, parent="", filters="", observation=""):
    catalog = resources(s)
    entry = {"kind": kind, "name": name}
    filters, observation = filters.strip(), observation.strip()
    if parent or filters or observation:
        if kind != "video" or catalog.get(parent, {}).get("kind") != "video":
            raise ValueError("Choose a source video from assets")
        if not filters or len(filters) > 1200 or len(observation) > 500:
            raise ValueError("Enter a filter chain up to 1200 characters and a result up to 500 characters")
        if key == parent:
            raise ValueError("The processed file is identical to the original")
        entry["processing"] = {"parent": parent, "filters": filters, "observation": observation}
        ancestor = parent
        while ancestor:
            if ancestor == key:
                raise ValueError("A version cannot be an ancestor of its own source")
            ancestor = catalog[ancestor].get("processing", {}).get("parent")
        previous = catalog.get(key, {})
        if previous.get("processing") and previous["processing"] != entry["processing"]:
            raise ValueError("This file is already registered with different provenance")
        entry = {**previous, **entry}
    elif key in catalog:
        return
    s.setdefault("resources", {})[key] = entry


def migrate_tracks(s):
    """Preserve the visual order and cell identities of old timelines and undo snapshots."""
    layouts = [s.get("timelines", {})]
    for entries in s.get("history", {}).values():
        for entry in entries:
            layouts.extend(entry["changes"].get("timelines", ()))
    for collection in layouts:
        for layout in collection.values():
            if layout.get("track_version") != 1:
                overlays = layout.pop("edit_lanes", ["edits"])
                layout["lanes"] = [*reversed(overlays), *layout["lanes"]]
                layout["track_version"] = 1
            bind_legacy_effects(layout)


def active_lanes(layout):
    return [lane for lane in layout["lanes"] if lane not in layout["mute"]
            and (not layout["solo"] or lane in layout["solo"])]


def bind_legacy_effects(layout):
    """Freeze the actual top patch at each old keyframe position, including undo snapshots."""
    for group in layout.get("effects",{}).values():
        if group["kind"]!="opacity":continue
        opts=group.setdefault("options",{})
        if opts.get("target")=="frame" or "lane" in opts or "lane_track" in opts:continue
        lanes=active_lanes(layout)
        hidden=set(layout.get("hidden_cells",[]))
        remaps={}
        for clock in layout.get("timing_groups",{}).values():
            if clock.get("enabled",True):
                remaps.setdefault((clock["clip"],clock["lane"]),{}).update(timing.mapping(clock))
        targets=[]
        for clip,first,last in group["chunks"]:
            for pos in range(first,last+1):
                dst=f"{clip}/{pos}"
                for lane in lanes:
                    donor=remaps.get((clip,lane),{}).get(pos,pos)
                    ref=f"{clip}/{donor}"
                    if (ref in layout.get("patches",{}).get(str(lane),{})
                            and f"{lane}:{dst}" not in hidden and f"{lane}:{ref}" not in hidden):
                        targets.append(lane)
                        break
                else:targets.append(None)
        opts["target"]="overlay"
        if len(set(targets))==1 and targets[0] is not None:opts["lane"]=targets[0]
        else:opts["lane_track"]=targets


def timeline(s,key):
    layout=s.get("timelines",{}).get(key)
    if layout is not None:
        if layout.get("track_version") != 1:migrate_tracks(s)
        return layout
    assigned={part["lane"] for part in segments(s,key)}
    lanes=sorted(lane for lane in assigned if type(lane) is int) or [1]
    other=sorted(lane for lane in assigned if isinstance(lane,str) and lane!="edits")
    return {"lanes":["edits",*other,*lanes],"next":max(lanes)+1,"mute":[],"solo":[],
            "placements":{},"groups":{},"track_version":1}


def place_timing_sources(s,key,layout):
    """Reserve ordinary cells immediately above the track whose timing is modified."""
    groups=layout.get("timing_groups",{})
    if not groups:return
    lanes=layout["lanes"]
    by_lane={}
    for group in groups.values():
        by_lane.setdefault(group["lane"],[]).append(group)
    parts={part["key"]:part["lane"] for part in segments(s,key)}
    placements=layout["placements"]
    replacements=layout.get("replacement_lanes",{})
    patches=layout.get("patches",{})

    def occupied(lane,group):
        clip=group["clip"]
        slot,_=clip.split("/",1)
        if slot not in parts:return False
        recipe=s.get("takes",{}).get(slot,{}).get("recipe") or s.get("recipes",{}).get(clip,{})
        legacy=set().union(*(recipe.get(field,{}) for field in ("holds","art_frames","repairs")))
        cells=patches.get(str(lane),{})
        for i in range(group["first"],group["last"]+1):
            ref=clip+"/"+str(i)
            if placements.get(ref,parts[slot])==lane or ref in cells:
                return True
            if replacements.get(ref,"edits")==lane and str(i) in legacy:
                return True
        return False

    for target in tuple(lanes):
        if target not in by_lane:continue
        index=lanes.index(target)
        registered=by_lane[target]
        source=lanes[index-1] if index else None
        if source is None or any(occupied(source,group) for group in registered):
            source=layout["next"]
            layout["next"]+=1
            lanes.insert(index,source)
        for group in registered:
            group["source_lane"]=source


def migrate_timing_sources(s):
    for key,layout in s.get("timelines",{}).items():
        if s["slots"].get(key) or key in assemblies(s):
            place_timing_sources(s,key,layout)


def layer_inputs(s,slot,metadata,below=None,omit_patch=None):
    """Resolve the same track routing for the renderer, frame reads and edit validation."""
    take=s.get("takes",{}).get(slot)
    key=take["asset"] if take else s["slots"][slot]
    if not key:raise ValueError("Import a clip first")
    meta=metadata(key)
    recipe=take["recipe"] if take else s["recipes"][slot+"/"+key]
    if take:meta={**meta,"assembly_part":True}
    owner=take["owner"] if take else slot
    layout=timeline(s,owner)
    base=next((part["lane"] for part in assemblies(s).get(owner,{}).get("parts",[]) if slot in part.get("clips",[])),1)
    lanes=layout["lanes"]
    order={lane:i for i,lane in enumerate(lanes)}
    cut=order[below] if below in order else None
    visible=set(active_lanes(layout))
    if cut is not None:visible.intersection_update(lanes[cut:])
    prefix=slot+"/"+key+"/"
    effects=keyframes.resolve(layout,prefix[:-1])
    if effects and below is None:meta={**meta,"effects":effects}
    assigned=[layout["placements"].get(prefix+str(i),base) for i in range(meta["count"])]
    hidden=set(layout.get("hidden_cells",[]))
    remaps={}
    for group in layout.get("timing_groups",{}).values():
        lane=group["lane"]
        if group.get("enabled",True) and lane in visible and group["clip"]+"/"==prefix:
            remaps.setdefault(lane,{}).update(timing.mapping(group))
    base_off={i for i,lane in enumerate(assigned) if lane not in visible or prefix+str(i) in hidden}
    placement=layout.get("replacement_lanes",{})
    hidden_edits=set()
    for i in range(meta["count"]):
        ref=prefix+str(i)
        lane=placement.get(ref,"edits")
        if (lane not in visible or assigned[i] not in order or str(lane)+":"+ref in hidden
            or i not in base_off and order[lane]>order[assigned[i]]):
            hidden_edits.add(i)
    if len(hidden_edits)==meta["count"]:meta={**meta,"edits_off":True}
    elif hidden_edits:meta={**meta,"hidden_edits":sorted(hidden_edits)}
    overlays=set()
    if not meta.get("edits_off") and (base_off or placement or remaps or recipe.get("holds")
            or recipe.get("drop") or recipe.get("repairs") or recipe.get("art_frames")):
        plan=e.plan(meta,recipe)
        overlays={pos for pos,src in zip(plan["positions"],plan["indices"]) if pos not in hidden_edits
                  and (pos!=src or str(src) in recipe["repairs"] or str(src) in recipe.get("art_frames",{}))}
    off=base_off-overlays
    timing_base={}
    for lane,remap in remaps.items():
        for dest,src in remap.items():
            if assigned[dest]==assigned[src]==lane and dest not in base_off and dest not in overlays and src not in base_off:
                timing_base[str(dest)]=src
    if timing_base:meta={**meta,"timing_base":timing_base}
    if base_off:
        meta={**meta,"audio_off":sorted(base_off)}
    stack,patch_lanes={},{}
    for lane in reversed(lanes):
        if str(lane)==omit_patch:continue
        if lane not in visible or cut is not None and order[lane]==cut:continue
        original=layout.get("patches",{}).get(str(lane),{})
        cells=original
        if lane in remaps:
            cells=original.copy()
            for dest,src in remaps[lane].items():
                donor,target=prefix+str(src),prefix+str(dest)
                if donor in original and str(lane)+":"+donor not in hidden:
                    cells[target]=original[donor]
                else:
                    cells.pop(target,None)
        for ref,patch in cells.items():
            if ref.startswith(prefix) and str(lane)+":"+ref not in hidden:
                pos=ref[len(prefix):]
                i=int(pos)
                if assigned[i] not in order and not patch.get("independent"):continue
                if i in overlays and order[lane]>order[placement.get(ref,"edits")]:continue
                if i not in base_off and order[lane]>order[assigned[i]]:continue
                stack.setdefault(pos,[]).append({k:v for k,v in patch.items() if k!="note"})
                patch_lanes.setdefault(pos,[]).append(lane)
    inputs=[placement.get(prefix+str(i),"edits") if i in overlays else lane for i,lane in enumerate(assigned)]
    meta={**meta,"input_lanes":inputs,"patch_lanes":patch_lanes}
    if stack:
        blank={pos for pos in off if str(pos) in stack}
        meta={**meta,"patch_stack":stack,"patch_blank":sorted(blank)}
        off-=blank
    if off:meta={**meta,"lane_off":sorted(off)}
    # Use the first source even when it is hidden or exporting a later take alone.
    canvas=layout.get("options",{}).get("canvas",{})
    if "width" in meta and "height" in meta and not canvas.get("size"):
        first=segments(s,owner)[0]["key"] if take else slot
        asset=s.get("takes",{}).get(first,{}).get("asset") or s["slots"].get(first)
        canvas={**canvas,"size":list(e.output_size(metadata(asset)))}
    meta["canvas"]=canvas
    return meta,recipe,layout


def cell_image(s,slot,m,r,pos,lane):
    """Read the drawing before track modifiers, even from a hidden cell."""
    owner=s.get("takes",{}).get(slot,{}).get("owner",slot)
    layout=timeline(s,owner)
    ref=f"{slot}/{m['id']}/{pos}"
    patch=layout.get("patches",{}).get(lane,{}).get(ref)
    if patch:return e.patch_source(patch,m["width"],m["height"])
    base=next((part["lane"] for part in segments(s,owner) if part["key"]==slot),1)
    if str(layout["placements"].get(ref,base))==lane:
        return e.frame({**m,"edits_off":True},r,pos)
    if str(layout.get("replacement_lanes",{}).get(ref,"edits"))==lane:
        plan=e.plan({k:v for k,v in m.items() if k not in ("edits_off","hidden_edits","timing_base")},r,include_muted=True)
        src=dict(zip(plan["positions"],plan["indices"])).get(pos,pos)
        if pos!=src or any(str(src) in r.get(field,{}) for field in ("repairs","art_frames","foreign_frames")):
            return e.frame({**m,"edits_off":False},r,src)
    raise ValueError("No image on this track at this position")


def validate_noise_range(s,chunks,metadata):
    visible={}
    sizes=set()
    count=0
    for clip,a,b in chunks:
        if clip not in visible:
            m,r,_=layer_inputs(s,clip.split("/")[0],metadata)
            sizes.add((m["width"],m["height"]))
            visible[clip]=set(e.plan(m,r,include_muted=True)["positions"]).difference(m.get("lane_off",()))
        count+=sum(i in visible[clip] for i in range(a,b+1))
    if len(sizes)>1:raise ValueError("Noise reduction requires frames of the same size")
    if count<2:raise ValueError("Noise reduction needs at least two visible frames")


def edit_timeline(s,b,metadata,*,preview=False):
    key=b["key"]
    parts=segments(s,key)
    layout=deepcopy(timeline(s,key))
    lanes=layout["lanes"]
    placements=layout["placements"]
    groups=layout["groups"]
    op=b["op"]
    if op=="project_options":
        crf=b.get("crf")
        loop=b.get("loop")
        if type(crf) is not int or crf not in (12,16,20) or type(loop) is not bool:
            raise ValueError("Check MP4 quality and the loop setting.")
        canvas=b.get("canvas",layout.get("options",{}).get("canvas"))
        layout["options"]={"crf":crf,"loop":loop}
        if canvas is not None:
            if not isinstance(canvas,dict) or set(canvas)-{"size","fit"} or canvas.get("fit","contain") not in ("contain","cover"):
                raise ValueError("Choose Fit or Fill for the canvas")
            size=canvas.get("size")
            if size is not None and (not isinstance(size,list) or len(size)!=2 or
                    any(type(v)!=int or not 16<=v<=8192 or v%2 for v in size)):
                raise ValueError("Canvas dimensions must be even numbers from 16 to 8192")
            layout["options"]["canvas"]=canvas
        s.setdefault("timelines",{})[key]=layout
        return key,"Project export and review settings changed"
    if op=="project_noise":
        from contrast_studio.media.temporal import project_settings
        preset=project_settings(b.get("preset"))
        layout["denoise"]=preset
        s.setdefault("timelines",{})[key]=layout
        status="on" if preset["enabled"] else "off"
        a,bound,power=preset["values"]
        method=preset["options"]["method"]
        label={"previous":f"threshold {a}","anchor":f"thresholds {a} / {bound}","ffmpeg":"ATADenoise"}[method]
        return key,f"Project noise reduction {status}, {label}, strength {power}%"
    if op in ("link_instances","unlink_instances","sync_instances"):
        from contrast_studio.timeline import instances
        title=instances.update(s,layout,parts,b)
        place_timing_sources(s,key,layout)
        s.setdefault("timelines",{})[key]=layout
        return key,title
    lane=b.get("lane")
    slots={}
    for part in parts:
        slot=part["key"]
        asset=s.get("takes",{}).get(slot,{}).get("asset") or s["slots"][slot]
        slots[f"{slot}/{asset}"]=(metadata(asset)["count"],part["lane"])
    patches=layout.get("patches",{})
    matching_lane={str(lane):lane for lane in lanes}
    def lane_of(ref):
        prefix,sep,base_ref=ref.partition(":")
        if not sep:base_ref=ref
        clip,number=base_ref.rsplit("/",1)
        if clip not in slots or not number.isdecimal() or str(int(number))!=number or int(number)>=slots[clip][0]:
            raise ValueError("Frame missing from project")
        if sep:
            if prefix not in matching_lane:raise ValueError("Track missing")
            return matching_lane[prefix]
        return placements.get(base_ref,slots[clip][1])
    if lane is not None:
        lane=matching_lane.get(str(lane))
    refs=set(b.get("frames",[]))
    if any(lane_of(ref) not in lanes for ref in refs):raise ValueError("Frame removed from track")
    related=[gid for gid,group in groups.items() if refs.intersection(group)]
    def apply_effect(data):
        title=keyframes.edit(layout,slots,data,preview=preview)
        if data.get("kind")=="crop" and data["op"]=="effect" and len(data["keys"][0]["values"])>4:
            count=sum(b-a+1 for _,a,b in data["chunks"])
            values=iter(keyframes.samples("crop",data["keys"],count))
            for clip,a,b in data["chunks"]:
                info=metadata(clip.split("/")[1])
                for i in range(a,b+1):
                    keyframes.geometry.quad(next(values),info["width"],info["height"])
        if data["op"]=="effect" and data.get("kind")=="denoise":
            validate_noise_range(s,data["chunks"],metadata)
        elif data["op"]=="toggle_effect":
            group=layout["effects"][data["id"]]
            if group["enabled"] and group["kind"]=="denoise":
                validate_noise_range(s,group["chunks"],metadata)
        return title
    if op in ("move","group","ungroup","hide_cells","show_cells"):
        if not refs:raise ValueError("Choose frames on the tracks")
    if op=="effect_stack":
        rows,chunks=b.get("rows"),b.get("chunks")
        if not isinstance(rows,list) or len(rows)>128 or not isinstance(chunks,list) or not chunks:
            raise ValueError("Invalid modifier set")
        effects=layout.setdefault("effects",{})
        members={i for i,g in effects.items() if g["chunks"]==chunks}
        removed=b.get("removed",[])
        if not isinstance(removed,list) or any(not isinstance(i,str) or i not in members for i in removed):
            raise ValueError("Effect missing from range")
        for i in removed:
            apply_effect(dict(op="remove_effect",id=i))
        ids=[]
        for row in rows:
            if not isinstance(row,dict):raise ValueError("Invalid modifier")
            ident=row.get("id")
            if ident is not None and (not isinstance(ident,str) or ident not in members or ident in removed
                                      or ident in ids or row.get("kind")!=effects[ident]["kind"]):
                raise ValueError("Group contents changed. Reopen the group.")
            if not isinstance(row.get("enabled",True),bool):raise ValueError("Invalid effect state")
            if ident is None or any(row.get(k)!=effects[ident].get(k) for k in ("enabled","keys","options")):
                previous=set(effects)
                apply_effect({**row,"op":"effect","chunks":chunks})
                if ident is None:ident=next(iter(set(effects)-previous))
            ids.append(ident)
        if not members.issubset(set(ids)|set(removed)):
            raise ValueError("Group contents changed. Reopen the group.")
        # Reorder only within each rendering stage. Keep unrelated effects in their slots.
        order=keyframes.ordered(layout)
        scopes={}
        for ident in ids:
            scope=repr(keyframes.move_scope(layout,slots,effects[ident]))
            scopes.setdefault(scope,[]).append(ident)
        for group in scopes.values():
            indices=[j for j,i in enumerate(order) if i in group]
            for j,i in zip(indices,group):order[j]=i
        keyframes.set_order(layout,order)
        s.setdefault("timelines",{})[key]=layout
        if preview:return key,ids
        return key,"Range modifiers changed, group size "+str(len(rows))
    if op=="paste_effects":
        rows=b.get("rows")
        if not isinstance(rows,list) or not 1<=len(rows)<=128:raise ValueError("Choose modifiers")
        for row in rows:
            if not isinstance(row,dict):raise ValueError("Invalid paste settings")
            apply_effect({**row,"op":"effect","id":None,"chunks":b.get("chunks")})
        s.setdefault("timelines",{})[key]=layout
        return key,"Modifiers pasted "+str(len(rows))
    if op in ("effect","toggle_effect","remove_effect","move_effect"):
        title=apply_effect(b)
        s.setdefault("timelines",{})[key]=layout
        return key,title
    if op=="add":
        lanes.insert(0 if b.get("above") else len(lanes),layout["next"])
        layout["next"]+=1
    elif op=="add_edit":
        number=layout.get("next_edit",2)
        lanes.insert(0,"edit"+str(number))
        layout["next_edit"]=number+1
    elif op in ("patch","remove_patch"):
        if lane not in lanes or len(refs)!=1:
            raise ValueError("Choose one track cell")
        ref=next(iter(refs))
        if ":" in ref:raise ValueError("Frame position required")
        cells=patches.setdefault(str(lane),{})
        layout["patches"]=patches
        if op=="remove_patch":cells.pop(ref,None)
        else:
            image=b.get("image","")
            kind=resources(s).get(image,{}).get("kind")
            if kind not in ("art","video"):raise ValueError("Choose an image or video from assets")
            source_frame=b.get("source_frame")
            if kind=="video" and (type(source_frame)!=int or not 0<=source_frame<metadata(image)["count"]):
                raise ValueError("Choose a source video frame")
            geometry=e.mask_geometry(b)
            opacity=b.get("opacity",1)
            if type(opacity) not in (int,float) or not 0<=opacity<=1:raise ValueError("Opacity out of range")
            cells[ref]={"image":image,"opacity":opacity,"independent":True,**geometry}
            if geometry["points"] and b.get("invert") is True:cells[ref]["invert"]=True
            if kind=="video":cells[ref]["source_frame"]=source_frame
            note=b.get("note","")
            if not isinstance(note,str) or len(note)>2000:raise ValueError("Comment cannot exceed 2000 characters")
            if note.strip():cells[ref]["note"]=note.strip()
    elif op in ("mute","solo"):
        if lane not in lanes:raise ValueError("Track missing")
        flags=layout[op]
        if lane in flags:flags.remove(lane)
        else:flags.append(lane)
    elif op in ("timing","remove_timing","set_timing_enabled"):
        catalog=layout.setdefault("timing_groups",{})
        ident=b.get("id")
        if ident is not None and ident not in catalog:
            raise ValueError("Timing group unavailable.")
        if op!="timing" and ident is None:
            raise ValueError("Select a timing group.")
        if op=="remove_timing":
            del catalog[ident]
        elif op=="set_timing_enabled":
            enabled=b.get("enabled")
            if type(enabled) is not bool:raise ValueError("Specify timing group state.")
            if enabled:catalog[ident].pop("enabled",None)
            else:catalog[ident]["enabled"]=False
        else:
            clip=b.get("clip")
            if lane not in lanes or clip not in slots:
                raise ValueError("Choose a range on one track in one clip.")
            count,base=slots[clip]
            ident=ident or uuid4().hex
            timing.save(catalog,ident,{**b,"lane":lane},count)
            group=catalog[ident]
            cells=patches.get(str(lane),{})
            hidden=set(layout.get("hidden_cells",[]))
            slot,asset=clip.split("/",1)
            recipe=s.get("takes",{}).get(slot,{}).get("recipe") or s["recipes"][clip]
            planned=e.plan(metadata(asset),recipe)
            exposed=set(planned["positions"])
            for i in range(group["first"],group["pin"]):
                ref=clip+"/"+str(i)
                base_visible=placements.get(ref,base)==lane and ref not in hidden
                patch_visible=ref in cells and str(lane)+":"+ref not in hidden
                if i not in exposed or not (base_visible or patch_visible):
                    raise ValueError("The timing range contains an empty or hidden frame. Pin earlier.")
    elif op=="delete":
        if lane not in lanes:raise ValueError("Track missing")
        lanes.remove(lane)
        patches.pop(str(lane),None)
        for ident,group in list(layout.get("timing_groups",{}).items()):
            if group["lane"]==lane:del layout["timing_groups"][ident]
        layout["hidden_cells"]=[ref for ref in layout.get("hidden_cells",[]) if not ref.startswith(str(lane)+":")]
        for flag in ("mute","solo"):
            if lane in layout[flag]:layout[flag].remove(lane)
        for gid,group in list(groups.items()):
            rest=[ref for ref in group if ref.split(":")[-1].rsplit("/",1)[0] in slots and lane_of(ref)!=lane]
            if len(rest)>1:groups[gid]=rest
            else:del groups[gid]
    elif op=="move":
        for gid in related:refs.update(ref for ref in groups[gid] if ref.split(":")[-1].rsplit("/",1)[0] in slots)
        delta=b["delta"]
        if type(delta)!=int or not delta:raise ValueError("Choose a destination track")
        for ref in (ref for ref in refs if ":" not in ref):
            target=lanes.index(lane_of(ref))+delta
            if not 0<=target<len(lanes):raise ValueError("Group reached the edge of the track list")
            placements[ref]=lanes[target]
        edit_refs={ref for ref in refs if ":" in ref}
        if edit_refs:move_edit_cells(s,layout,edit_refs,delta,metadata)
    elif op in ("group","ungroup"):
        for gid in related:
            rest=sorted(set(groups[gid])-refs)
            if len(rest)>1:groups[gid]=rest
            else:del groups[gid]
        if op=="group":
            if len(refs)<2:raise ValueError("A group needs at least two frames")
            groups[uuid4().hex]=sorted(refs)
    elif op in ("hide_cells","show_cells"):
        hidden=set(layout.get("hidden_cells",[]))
        layout["hidden_cells"]=sorted(hidden|refs if op=="hide_cells" else hidden-refs)
    else:raise ValueError("Unknown track action")
    place_timing_sources(s,key,layout)
    s.setdefault("timelines",{})[key]=layout
    return key,{"timing":"Range timing changed","remove_timing":"Timing group removed",
                "set_timing_enabled":"Timing enabled" if b.get("enabled") else "Timing disabled",
                "add_edit":"Edits track added","patch":"Frame edit configured","remove_patch":"Frame edit removed","add":"Track added","delete":"Track removed","mute":"Track mute changed","solo":"Track solo changed","move":"Frames moved between tracks","group":"Frames grouped","ungroup":"Frames ungrouped","hide_cells":"Selected cells hidden","show_cells":"Selected cells shown"}[op]


def move_edit_cells(s,layout,refs,delta,metadata):
    lanes=layout["lanes"]
    lane_by_text={str(lane):lane for lane in lanes}
    replacements=layout.setdefault("replacement_lanes",{})
    patches=layout.setdefault("patches",{})
    hidden=set(layout.get("hidden_cells",[]))
    grouped={ref for members in layout["groups"].values() for ref in members}
    sources={}
    def occupied(lane,ref):
        if ref in patches.get(str(lane),{}):return True
        if replacements.get(ref,"edits")!=lane:return False
        slot,asset,number=ref.split("/")
        rid=slot+"/"+asset
        recipe=s["takes"][slot]["recipe"] if slot in s.get("takes",{}) else s["recipes"][rid]
        if rid not in sources:
            plan=e.plan(metadata(asset),recipe)
            sources[rid]=dict(zip(plan["positions"],plan["indices"]))
        pos=int(number)
        src=sources[rid].get(pos,pos)
        return (src!=pos or number in recipe.get("holds",{}) or str(src) in recipe.get("art_frames",{})
                or str(src) in recipe["repairs"] or bool(s.get("frame_comments",{}).get(rid,{}).get("edits",{}).get(number)))
    moves=[]
    for source in refs:
        lane,ref=source.split(":",1)
        index=lanes.index(lane_by_text[lane])
        target=index+delta
        if not 0<=target<len(lanes):raise ValueError("Selection reached the edge of the track list")
        dest=str(lanes[target])+":"+ref
        if dest not in refs and (occupied(lanes[target],ref) or dest in grouped):
            raise ValueError("Destination occupied at frame "+str(int(ref.rsplit("/",1)[1])+1)+". Choose a free track.")
        moves.append((index,target,ref))
    # Overlapping ranges vacate their leading edge first, preserving every selected cell.
    renamed={}
    for index,target,ref in sorted(moves,reverse=delta>0):
        a,b=lanes[index],lanes[target]
        old,new=str(a)+":"+ref,str(b)+":"+ref
        renamed[old]=new
        source=patches.get(str(a),{}).pop(ref,None)
        if source is not None:patches.setdefault(str(b),{})[ref]=source
        legacy=replacements.get(ref,"edits")
        if source is None and legacy==a:
            if b=="edits":replacements.pop(ref,None)
            else:replacements[ref]=b
        was_hidden=old in hidden
        hidden.discard(old)
        if new in hidden:hidden.add(old)
        if was_hidden:hidden.add(new)
        else:hidden.discard(new)
    layout["hidden_cells"]=sorted(hidden)
    for gid,members in layout["groups"].items():
        layout["groups"][gid]=[renamed.get(member,member) for member in members]


def report_groups(s):
    return dict(s.get("report_groups", {}))


def recipe_events(s):
    """Capture only changed fields so unrelated later work survives a preview toggle."""
    events={}
    for order,event in enumerate(s.get("history",{}).get("undo",[])):
        pair=event["changes"].get("recipes")
        if not pair:continue
        for key,recipe in pair[1].items():
            old=pair[0].get(key)
            if old is None or old==recipe:continue
            changes=[]
            for field in old.keys()|recipe.keys():
                a,b=old.get(field),recipe.get(field)
                if a==b:continue
                if field in ("grades","repairs","holds","art_frames","match_rgb","region_grades","tone_curves"):
                    a,b=a or {},b or {}
                    changes.extend([field,k,a.get(k),b.get(k)] for k in sorted(a.keys()|b.keys()) if a.get(k)!=b.get(k))
                elif field in ("drop","cut","protect"):
                    a,b=set(a or []),set(b or [])
                    changes.extend([field,k,k in a,k in b] for k in sorted(a^b))
                else:
                    changes.append([field,None,a,b])
            slot,source=key.split("/",1)
            fingerprint=json.dumps([order,key,changes],sort_keys=True).encode()
            ident=hashlib.sha256(fingerprint).hexdigest()[:20]
            fields=list(dict.fromkeys(c[0] for c in changes))
            labels={"range":"boundaries","repairs":"images","grades":"color","match_rgb":"transition color","region_grades":"regional brightness","tone_curves":"tone curves","cut":"visibility","holds":"replacement","drop":"frame reduction","protect":"pinning"}
            events[ident]={"slot":slot,"source":source,"changes":changes,"order":order,
                           "name":event["title"]+" / "+", ".join(labels.get(f,f) for f in fields)}
    return events


def preview(s, disabled):
    if not disabled:
        return s
    if "batch:" in disabled:
        from contrast_studio.timeline import edit_groups
        s=deepcopy(s)
        for token in disabled.split(","):
            if not token.startswith("batch:"):continue
            _,project,ident=token.split(":")
            group=s["batches"][project][ident]
            edit_groups.toggle(s,project,ident,not group["enabled"])
    s = dict(s,recipes=deepcopy(s["recipes"]))
    groups = report_groups(s)
    events={}
    for group in disabled.split(","):
        if group.startswith("batch:"):continue
        if group not in groups:
            raise ValueError("Unknown report block")
        g = groups[group]
        if s["slots"].get(g["slot"])!=g["source"]:
            continue
        recipe = s["recipes"][g["slot"]+"/"+g["source"]]
        if "events" in g:
            events.update(g["events"])
            continue
        field = g["field"]
        if field in ("repairs","grades","holds","art_frames"):
            for i in g["indices"]:
                recipe.get(field,{}).pop(str(i),None)
        elif field in ("cut","drop"):
            recipe[field]=[i for i in recipe.get(field,[]) if i not in g["indices"]]
        elif field=="range":
            recipe.pop("range",None)
    for ev in sorted(events.values(),key=lambda x:-x["order"]):
        r=s["recipes"][ev["slot"]+"/"+ev["source"]]
        for field,k,old,new in ev["changes"]:
            if k is None:
                if r.get(field)==new:
                    if old is None:r.pop(field,None)
                    else:r[field]=old
            elif field in ("grades","repairs","holds","art_frames","match_rgb","region_grades","tone_curves"):
                d=r.setdefault(field,{})
                if d.get(k)==new:
                    if old is None:d.pop(k,None)
                    else:d[k]=old
            else:
                items=set(r.get(field,[]))
                if (k in items)==new:
                    if old:items.add(k)
                    else:items.discard(k)
                    r[field]=sorted(items)
    return s


def change(s,b):
    op = b["op"]
    key = b.get("key","")
    name = str(b.get("name","")).strip()[:80]
    graph = s.setdefault("assemblies",deepcopy(assemblies(s)))
    if op=="create":
        if not name:
            raise ValueError("Enter a project name")
        folder=folder_id(s,b.get("folder",""))
        key = uuid4().hex
        asset = b.get("asset")
        if asset:
            if resources(s).get(asset,{}).get("kind")!="video":
                raise ValueError("Choose a video")
            s["slots"][key]=asset
            s["versions"][key]=[asset]
            s["recipes"][key+"/"+asset]=deepcopy(e.BASE_RECIPE)
            s.setdefault("clip_names",{})[key]=name
        else:
            graph[key]={"name":name,"parts":[]}
        if folder:s.setdefault("project_locations",{})[key]=folder
        return key,"Created project «"+name+"»"
    if op=="report":
        if key not in s["slots"] or not name:
            raise ValueError("Choose a clip project and name the block")
        source=s["slots"][key]
        if b.get("events"):
            available=recipe_events(s)
            selected={i:available[i] for i in b["events"] if i in available}
            if len(selected)!=len(b["events"]) or any(ev["slot"]!=key or ev["source"]!=source for ev in selected.values()):
                raise ValueError("History changed. Choose actions again")
            s.setdefault("report_groups",{})[uuid4().hex]={"slot":key,"source":source,"name":name,"events":selected}
            return key,"Created report block «"+name+"»"
        field=b["field"]
        if field not in ("range","cut","drop","holds","grades","repairs"):
            raise ValueError("Unknown edit type")
        recipe=s["recipes"][key+"/"+source]
        if not recipe.get(field):
            raise ValueError("No edits of this type in this clip")
        indices=[] if field=="range" else [int(i) for i in recipe[field]]
        s.setdefault("report_groups",{})[uuid4().hex]={"slot":key,"source":source,"name":name,"field":field,"indices":indices}
        return key,"Created report block «"+name+"»"
    if key not in graph:
        raise ValueError("Choose a sequence")
    parts=graph[key]["parts"]
    if op=="append":
        value=str(b["lane"])
        lane=next((lane for lane in timeline(s,key)["lanes"] if str(lane)==value),None)
        if lane is None and key not in s.get("timelines",{}) and value.isdecimal() and int(value)>0:
            lane=int(value)
        if lane is None:
            raise ValueError("Choose an existing track")
        parts.append({"project":b["project"],"lane":lane,"instance":uuid4().hex})
    elif op in ("remove","earlier","later"):
        i=int(b["index"])
        if not 0<=i<len(parts):
            raise ValueError("Clip not found")
        if op=="remove":
            removed=parts.pop(i)
            gone=set(removed.get("clips",[]))
            links=s.get("timelines",{}).get(key,{}).get("instance_links",{})
            for target,source in list(links.items()):
                if target in gone or source in gone:del links[target]
        else:
            j=i+(-1 if op=="earlier" else 1)
            if not 0<=j<len(parts):
                raise ValueError("Sequence boundary reached")
            parts[i],parts[j]=parts[j],parts[i]
    else:
        raise ValueError("Unknown action")
    for project in graph:
        segments(s,project)
    return key,{"append":"Clip added","remove":"Clip removed","earlier":"Clip moved earlier","later":"Clip moved later"}[op]+" / "+graph[key]["name"]
