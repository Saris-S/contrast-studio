"""Local review server and batch entry points. Run with python -B application.py serve --help."""
from collections import OrderedDict
from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime, timezone
from itertools import groupby
import functools
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import threading
from urllib.parse import parse_qs, urlsplit
import uuid

from contrast_studio.media import engine as e
from contrast_studio.timeline import projects
from contrast_studio.analysis import motion_analysis
from contrast_studio.analysis import transition_color
from contrast_studio.timeline import modifiers
from contrast_studio.media import composition
from contrast_studio.timeline import frame_access
from contrast_studio.workspace import decisions
from contrast_studio.workspace import passport
from contrast_studio.workspace import activity
from contrast_studio.analysis import pixel_audit
from contrast_studio.media import temporal
from contrast_studio.analysis import noise_check
from contrast_studio.timeline import edit_groups
from contrast_studio.review import frame_reviews
from contrast_studio.analysis.cut_analysis import CutAnalysis, AssemblyAnalysis

LOCK = threading.RLock()


def _lock_file(stream, acquire):
    stream.seek(0)
    if sys.platform == "win32":
        import msvcrt
        msvcrt.locking(stream.fileno(), msvcrt.LK_LOCK if acquire else msvcrt.LK_UNLCK, 1)
    else:
        import fcntl
        fcntl.flock(stream, fcntl.LOCK_EX if acquire else fcntl.LOCK_UN)


@contextmanager
def writer():
    e.DATA.mkdir(parents=True, exist_ok=True)
    with LOCK, (e.DATA / "write.lock").open("a+b") as stream:
        _lock_file(stream, True)
        try:
            yield
        finally:
            _lock_file(stream, False)


def state():
    path = e.DATA / "workspace.json"
    s: dict=e.read(path) if path.exists() else {
        "revision": 0, "slots": {}, "reference": None, "recipes": {}, "versions": {}}
    projects.isolate_parts(s)
    projects.migrate_tracks(s)
    projects.migrate_timing_sources(s)
    for entries in s.get("history",{}).values():
        for entry in entries:
            if "owner" not in entry:entry["owner"]=edit_owner(s,entry["changes"])
    return s


# Keep serialized preview data only. Drafts must never share mutable project state.
_preview_lock=threading.Lock()


@functools.lru_cache(maxsize=1)
def _preview_data(path,stamp):
    data=state()
    for field in ("history","decisions","project_log","journal","assessments"):
        data.pop(field,None)
    return data["revision"],json.dumps(data,ensure_ascii=False,separators=(",",":"))


def preview_data():
    path=e.DATA/"workspace.json"
    with _preview_lock:
        try:
            info=path.stat()
        except FileNotFoundError:
            return 0,json.dumps(state())
        return _preview_data(path,(info.st_ino,info.st_mtime_ns,info.st_size))


def preview_state(disabled=""):
    if disabled:return projects.preview(state(),disabled)
    return json.loads(preview_data()[1])


@functools.lru_cache(maxsize=24)
def metadata(key):
    return e.read(e.content_dir(key) / "meta.json")


def check_slot(slot):
    if not isinstance(slot, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", slot):
        raise ValueError("Choose a clip project")
    return slot


def item(s, slot, below=None, omit_patch=None, *, neighbors=True) -> tuple[dict,dict]:
    if slot not in s.get("takes",{}):check_slot(slot)
    meta,recipe,layout=projects.layer_inputs(s,slot,metadata,below,omit_patch)
    prefix=slot+"/"+meta["id"]+"/"
    effects=meta.get("effects",{})
    if neighbors and below is None and (layout.get("denoise",{}).get("enabled") or
                                       any("denoise" in fx for fx in effects.values())):
        meta=temporal.attach(meta,recipe,layout,prefix[:-1],
            lambda other:item(s,other,omit_patch=omit_patch,neighbors=False))
    return meta,recipe


def select(s, slot, key):
    check_slot(slot)
    metadata(key)
    s["slots"][slot] = key
    s["recipes"].setdefault(slot + "/" + key, deepcopy(e.BASE_RECIPE))
    if key not in s["versions"].setdefault(slot, []):
        s["versions"][slot].append(key)


EDIT_FIELDS = ("slots", "versions", "recipes", "reference", "assessments", "content_notes","groups","frame_comments",
               "assemblies","clip_names","resources","report_groups","takes","timelines","batches","quality_checks","passports","marker_tracks")

def edit_owner(s,changes):
    owners=set()
    for field,(old,new) in changes.items():
        if field not in ("takes","groups","recipes","assessments","content_notes","assemblies","slots","clip_names","versions","report_groups","timelines","frame_comments","batches","quality_checks","passports","marker_tracks"):
            return None
        for key in old.keys()|new.keys():
            if old.get(key)==new.get(key):continue
            owner=key.split("/",1)[0]
            if field=="takes":owner=(new.get(key) or old[key])["owner"]
            elif key.startswith("assembly/"):owner=key.split("/",1)[1]
            elif field=="report_groups":owner=(new.get(key) or old[key])["slot"]
            owners.add(s.get("takes",{}).get(owner,{}).get("owner",owner))
    return next(iter(owners)) if len(owners)==1 else None


def commit(s, reason="", note=None, history=True, keep_new_resources=False, *, event=None):
    previous = state()
    projects.isolate_parts(s)
    projects.migrate_timing_sources(s)
    changes = {k:[previous.get(k,{}),s.get(k,{})] for k in EDIT_FIELDS if previous.get(k,{})!=s.get(k,{})}
    if history and changes:
        log=s.setdefault("history",{"undo":[],"redo":[]})
        if "assemblies" in changes:
            changes["assemblies"][0]=projects.assemblies(previous)
        for field in ("takes","batches","quality_checks","timelines","frame_comments","passports","marker_tracks"):
            if field not in changes:continue
            old,new=changes[field]
            changed={k for k in old.keys()|new.keys() if old.get(k)!=new.get(k)}
            changes[field]=[{k:data[k] for k in changed if k in data} for data in (old,new)]
        undo_changes={k:v for k,v in changes.items() if not (keep_new_resources and k=="resources")}
        owner=edit_owner(s,undo_changes)
        if event is None and owner:
            event=decisions.event(owner,reason or "Edit change",kind="operation")
        log["undo"].append({"changes":deepcopy(undo_changes),"title":reason or "Edit change","owner":owner,
                            "event":event["id"] if event else None})
        log["redo"]=[entry for entry in log["redo"] if owner and entry.get("owner") and entry["owner"]!=owner]
    journal = s.setdefault("journal", [])
    stamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
    for key,take in s.get("takes",{}).items():
        old=previous.get("takes",{}).get(key)
        if old and old["recipe"]!=take["recipe"]:
            s.setdefault("project_log",[]).append({"project":take["owner"],"time":stamp,
                "text":reason or "Clip edit changed"})
    def record(slot, text, frame=None):
        if slot in s.get("takes",{}):
            s.setdefault("project_log",[]).append({"project":s["takes"][slot]["owner"],"time":stamp,"text":text})
            return
        journal.append({"time": stamp, "slot": slot, "source": s["slots"][slot],
                        "text": text, "reason": reason, "frame": frame})
    for slot in s["slots"]:
        key = s["slots"][slot]
        if not key:
            continue
        if key != previous["slots"].get(slot):
            record(slot, "Source changed." if previous["slots"].get(slot) else "Source clip added.")
        if s["reference"] != previous["reference"]:
            record(slot, "Shared comparison image updated.")
        rid = slot + "/" + key
        old, new = previous["recipes"].get(rid, e.BASE_RECIPE), s["recipes"][rid]
        for field, label in (("cut","Hidden frames"), ("holds","Frame replacement"), ("drop","Frame exclusion"), ("protect","Pinned poses"), ("repairs","Image replacement"), ("grades","Color correction"),("art_frames","Image on frame"),("region_grades","Local brightness correction"),("tone_curves","FFmpeg tone curves")):
            if old.get(field,[]) == new.get(field,[]):
                continue
            before, after = old.get(field,[]), new.get(field,[])
            if isinstance(before, dict) or isinstance(after, dict):
                before, after = dict(before), dict(after)
                changed = [int(k) for k in before.keys() | after.keys() if before.get(k) != after.get(k)]
            else:
                changed = list(set(before) ^ set(after))
            if not changed:
                continue
            numbers = ", ".join(str(i+1) for i in sorted(changed))
            record(slot, f"{label}. Updated frame settings {numbers}.", min(changed))
        if old["speed"] != new["speed"]:
            record(slot, f"Playback speed changed from {old['speed']:g}× to {new['speed']:g}×.")
        if old["fps"] != new["fps"]:
            target = f"{new['fps']:g} images/s" if new["fps"] else "source frame rate"
            record(slot, f"Selected playback rate {target}.")
        bounds = [0, metadata(key)["count"]-1]
        if old.get("range", bounds) != new.get("range", bounds):
            a,b = new.get("range",bounds)
            record(slot, f"Clip boundaries moved to frames {a+1}-{b+1}.", a)
    if note:
        record(*note)
    s["revision"] += 1
    media_fields=changes.keys()-{"groups","frame_comments","batches","quality_checks","assessments","content_notes","passports","marker_tracks"}
    # A new or deleted assembly has no default timeline on one side of the change.
    # Only timeline-only edits can still turn out to be presentation changes.
    if media_fields=={"timelines"}:
        before,after=changes["timelines"]
        changed=[k for k in before.keys()|after.keys() if before.get(k)!=after.get(k)]
        passive={"groups","instance_links"}
        if all({f:v for f,v in projects.timeline(previous,k).items() if f not in passive}==
               {f:v for f,v in projects.timeline(s,k).items() if f not in passive} for k in changed):
            media_fields.discard("timelines")
    s["media_revision"] = (s["revision"] if media_fields
                           else previous.get("media_revision",previous["revision"]))
    if event:
        for record_entry in s.get("project_log",[])[len(previous.get("project_log",[])):]:
            if record_entry.get("project")==event["project"]:
                record_entry["event"]=event["id"]
        decisions.append(s,event,bool(media_fields))
    activity.checkpoint()
    if (e.DATA / 'workspace.json').is_file():
        e.save(e.DATA / 'workspace.previous.json', previous)
    e.save(e.DATA / "workspace.json", s)


def replay(s,direction,owner=None):
    log=s.get("history",{})
    if not log.get(direction):
        raise ValueError("Nothing to undo or redo")
    index=next((i for i in reversed(range(len(log[direction]))) if owner is None or log[direction][i].get("owner")==owner),None)
    if index is None:raise ValueError("Nothing to undo or redo in this project")
    entry=log[direction].pop(index)
    for field,pair in entry["changes"].items():
        target=pair[int(direction=="redo")]
        if isinstance(pair[0],dict) and isinstance(pair[1],dict):
            current=s.setdefault(field,{})
            for k in pair[0].keys()|pair[1].keys():
                if pair[0].get(k)==pair[1].get(k):continue
                if k in target:current[k]=deepcopy(target[k])
                else:current.pop(k,None)
        else:s[field]=deepcopy(target)
    log["redo" if direction=="undo" else "undo"].append(entry)
    for field in ("assemblies","clip_names","report_groups","timelines"):
        if field not in entry["changes"]:continue
        before,after=entry["changes"][field]
        for k in before.keys()|after.keys():
            if before.get(k)==after.get(k):continue
            project=(after.get(k) or before.get(k)).get("slot") if field=="report_groups" else k
            s.setdefault("project_log",[]).append({"project":project,"text":("Undo / " if direction=="undo" else "Redo / ")+entry["title"],
                "time":datetime.now(timezone.utc).isoformat(timespec="seconds")})
    title=("Undo / " if direction=="undo" else "Redo / ")+entry["title"]
    prior=next((x for x in s.get("decisions",[]) if x["id"]==entry.get("event")),{})
    event=decisions.event(entry.get("owner"),title,kind="operation",action=direction,
                          related=entry.get("event"),spans=prior.get("spans",[]))
    commit(s,title,history=False,event=event)


def assign_picture(s,slot,body):
    m,r=item(s,slot)
    pos=body["i"]
    if type(pos)!=int or not 0<=pos<m["count"]:raise ValueError("Check frame position")
    target=str(pos)
    source_slot=body.get("source_slot")
    asset=body.get("asset")
    frame=body.get("frame")
    origin=None
    identity=None
    if source_slot:
        sm,sr=item(s,source_slot)
        if type(frame)!=int or not 0<=frame<sm["count"]:raise ValueError("Check source frame")
        source_plan=e.plan(sm,sr,include_muted=True)
        exposures=dict(zip(source_plan["positions"],source_plan["indices"]))
        held=sr.get("holds",{}).get(str(frame))
        source=exposures.get(frame,held if type(held) is int else frame)
        if source_slot==slot and frame==pos:
            for field in ("holds","art_frames","foreign_frames","repairs"):r.get(field,{}).pop(target,None)
            e.plan(m,r)
            return
        bare=(sm.get("edits_off") or frame in sm.get("hidden_edits",[])) and (str(source) in sr["repairs"] or str(source) in sr.get("art_frames",{}))
        if source_slot==slot and not sm.get("patch_stack",{}).get(str(frame)) and not bare and (not r["fps"] or pos in exposures) and source!=pos:
            r.setdefault("holds",{})[target]=source
            for field in ("art_frames","foreign_frames"):r.get(field,{}).pop(target,None)
            e.plan(m,r)
            return
        # A donor is placed below the destination's effects. Never bake them twice.
        img=e.frame(sm,sr,e.picture_ref({**sm,"effects":{}},frame,source))
        origin=[s.get("takes",{}).get(source_slot,{}).get("origin",source_slot),source]
        identity=frame_reviews.picture_id(s,sm["id"],sr,source,bool(sm.get("edits_off") or frame in sm.get("hidden_edits",[])))
    else:
        resource=projects.resources(s).get(asset,{})
        kind=resource.get("kind")
        if kind=="video" and type(frame)==int:
            img=e.frame(metadata(asset),e.BASE_RECIPE,frame,original=True)
            origin=[asset,frame]
            identity=asset+"/"+str(frame)
        elif kind=="art":
            img=e.image_read(e.DATA/"images"/(asset+".png"))
            s.setdefault("resources",{}).setdefault(asset,resource)
        else:raise ValueError("Choose a video or image from assets")
    img=e.fit_image(img,m["width"],m["height"])
    rendered=e.store_image(img)
    r.get("holds",{}).pop(target,None)
    r.get("foreign_frames",{}).pop(target,None)
    r.setdefault("art_frames",{})[target]=rendered
    if origin:
        r.setdefault("foreign_frames",{})[target]=origin
        r.setdefault("picture_origins",{})[target]=[rendered,identity]
    elif asset:r.setdefault("image_sources",{})[rendered]=asset
    e.plan(m,r)


def edit_frames(s,slot,first,last,mode,source=None):
    m,r=item(s,slot)
    if mode not in ("cut","drop","restore","previous","next","replace"):
        raise ValueError("Check selection and mode")
    selected=set(e.frame_interval(m["count"],first,last))
    reset=selected-(set(r.get("cut",[]))|set(r["drop"])) if mode=="restore" else selected
    if mode in ("restore","previous","next","replace") and "art_frames" in r:
        r["art_frames"]={k:v for k,v in r["art_frames"].items() if int(k) not in reset}
        if "foreign_frames" in r:r["foreign_frames"]={k:v for k,v in r["foreign_frames"].items() if int(k) not in reset}
    holds = {k:v for k,v in r.get("holds",{}).items() if mode in ("cut","drop") or int(k) not in reset}
    if mode in ("previous","next","replace"):
        start,end=r.get("range",[0,m["count"]-1])
        if min(selected)<start or max(selected)>end:
            raise ValueError("Replacement position outside clip")
        if mode=="replace":
            if type(source) is not int or not 1<=source<=m["count"]:
                raise ValueError("Select a source frame from this clip")
            donor=source-1
        else:
            plan=e.plan(m,r)
            direction=-1 if mode=="previous" else 1
            edge=first-1 if direction==-1 else last-1
            neighbors=[((pos-edge)*direction % m["count"],src)
                       for pos,src in zip(plan["positions"],plan["indices"]) if pos not in selected]
            if not neighbors:
                raise ValueError("At least one visible frame is required outside the selection")
            donor=min(neighbors)[1]
        holds.update({str(i):donor for i in sorted(selected) if i!=donor})
    if holds:
        r["holds"] = holds
    else:
        r.pop("holds",None)
    for field in ("drop","cut"):
        frames=set(r.get(field,[]))-selected
        if field==mode: frames.update(selected)
        if frames or field in r:r[field]=sorted(frames)
    return e.plan(m,r)


def set_group(s,slot,first,last,remove=False):
    m,_=item(s,slot)
    e.frame_interval(m["count"],first,last)
    groups=s.setdefault("groups",{}).setdefault(slot+"/"+m["id"],[])
    span={"first":first,"last":last}
    if remove:
        if span in groups:groups.remove(span)
    elif span not in groups:
        groups.append(span)


def assembly_group(s,body,save=True):
    key=body["project"]
    if key not in projects.assemblies(s):
        raise ValueError("Choose a sequence")
    groups=s.setdefault("groups",{}).setdefault("assembly/"+key,[])
    op=body["op"]
    if op=="add":
        positions=[]
        occurrences={}
        for part in projects.segments(s,key):
            slot=part["key"]
            m,r=item(s,slot)
            occurrence=occurrences.get(slot,0)
            occurrences[slot]=occurrence+1
            grid=range(m["count"]) if body.get("source_grid") else e.plan(m,r)["positions"]
            positions.extend((slot,m["id"],occurrence,i) for i in grid)
        chunks=[]
        for j in e.frame_interval(len(positions),body["first"],body["last"]):
            slot,source,occurrence,i=positions[j]
            if not chunks or (slot,occurrence)!=(chunks[-1]["slot"],chunks[-1]["occurrence"]) or i<chunks[-1]["positions"][-1]:
                chunks.append({"slot":slot,"source":source,"occurrence":occurrence,"positions":[]})
            chunks[-1]["positions"].append(i)
        if any(g["chunks"]==chunks for g in groups):return
        groups.append({"id":uuid.uuid4().hex,"chunks":chunks})
    else:
        group=next((g for g in groups if g["id"]==body.get("id")),None)
        if not group:raise ValueError("Bracket missing")
        if op=="remove":
            groups.remove(group)
        elif op in ("hide","restore"):
            for chunk in group["chunks"]:
                m,r=item(s,chunk["slot"])
                if m["id"]!=chunk["source"]:raise ValueError("Bracket source changed")
                cut=set(r.get("cut",[]))
                if op=="hide":cut.update(chunk["positions"])
                else:cut.difference_update(chunk["positions"])
                r["cut"]=sorted(cut)
            for slot in {c["slot"] for c in group["chunks"]}:e.plan(*item(s,slot))
            if not any(p["positions"] for _,_,_,_,p in assembly_parts(s,key)):
                raise ValueError("Keep at least one visible frame in the project")
        else:raise ValueError("Unknown bracket action")
    label={"add":"Bracket created","remove":"Bracket removed","hide":"Bracketed frames hidden","restore":"Bracketed frames restored"}[op]
    s.setdefault("project_log",[]).append({"project":key,"text":label,"time":datetime.now(timezone.utc).isoformat(timespec="seconds")})
    if save:commit(s,label)


def change_visibility(s,slot,first,last,mode,keep_group=False,source=None):
    plan=edit_frames(s,slot,first,last,mode,source)
    if not plan["positions"] and slot in s.get("takes",{}):
        owner=s["takes"][slot]["owner"]
        if not any(p["positions"] for _,_,_,_,p in assembly_parts(s,owner)):
            raise ValueError("Keep at least one visible frame in the project")
    if keep_group:set_group(s,slot,first,last)
    return {"cut":"Hide frames","previous":"Replace with previous frame","next":"Replace with next frame",
              "replace":f"Replace with source frame {source}","drop":"Skip frames and preserve duration","restore":"Restore frames"}[mode]


def hide(s,slot,first,last,mode,keep_group=False,source=None):
    commit(s,change_visibility(s,slot,first,last,mode,keep_group,source))


def clip_neighbors(s, slot):
    take = s.get("takes", {}).get(slot)
    if not take:
        return None
    sequence = [key for key, _, _, _, plan in assembly_parts(s, take["owner"])
                if key == slot or plan["positions"]]
    if slot not in sequence or len(sequence) < 2:
        return None
    i = sequence.index(slot)
    wrap = projects.loop_enabled(s, slot)
    return (sequence[i - 1] if i or wrap else None,
            sequence[(i + 1) % len(sequence)] if i + 1 < len(sequence) or wrap else None)


def analyzer(s, slot, loop=None):
    if loop is None:
        loop = projects.loop_enabled(s, slot)
    if slot in projects.assemblies(s):
        return AssemblyAnalysis(assembly_parts(s, slot), loop=loop)
    left, right = clip_neighbors(s, slot) or (None, None)
    return CutAnalysis(*item(s, slot), partner=item(s, left) if left else None,
                       following=item(s, right) if right else None,
                       loop=slot not in s.get("takes", {}) and loop)


def assembly_parts(s,project):
    parts=[]
    offset=0
    for seg in projects.segments(s,project):
        key=seg["key"]
        m,r=item(s,key)
        m = {**m, "prefix": f"C{len(parts) + 1}."}
        parts.append((key,m,r,offset,e.plan(m,r,include_muted=True)))
        offset+=int(m["count"])
    return parts


@functools.lru_cache(maxsize=3)
def color_proposal(project, first, last, revision):
    s=state()
    if revision!=s["revision"]:
        raise ValueError("The edit changed. Match colors again.")
    parts=assembly_parts(s,project)
    loop=projects.loop_enabled(s,project)
    return transition_color.propose(parts,first,last,loop)

def curve_scope(s,project,first,last):
    parts=assembly_parts(s,project)
    selected=set(e.frame_interval(sum(m["count"] for _,m,_,_,_ in parts),first,last))
    inside,outside=[],set()
    for slot,m,r,offset,p in parts:
        for pos,ref in zip(p["positions"],e.picture_refs(m,p)):
            source=ref[0] if isinstance(ref,tuple) else ref
            if offset+pos in selected:
                inside.append((slot,source,offset+pos+1,pos,e.base_picture(ref) or bool(m.get("edits_off"))))
            else:
                outside.add((slot,source))
    if not inside:
        raise ValueError("No visible frames in the selected range.")
    if any((slot,source) in outside for slot,source,*_ in inside):
        raise ValueError("This image repeats outside the selection. Include all its exposures.")
    return inside


def edit_assembly(s,project,first,last,mode):
    parts=assembly_parts(s,project)
    count=sum(m["count"] for _,m,_,_,_ in parts)
    selected=set(e.frame_interval(count,first,last))
    if mode not in ("cut","restore","previous","next"):raise ValueError("Unknown action")
    donor=None
    image=None
    if mode in ("previous","next"):
        visible=[(offset+pos,key,src) for key,m,r,offset,p in parts for pos,src in zip(p["positions"],e.picture_refs(m,p)) if offset+pos not in selected]
        if not visible:raise ValueError("Replacement needs a visible frame outside the selection")
        _,source,src=min(visible,key=lambda v:(first-1-v[0])%count if mode=="previous" else (v[0]-last+1)%count)
        donor=source,src,item(s,source)
    for key,m,r,offset,p in parts:
        targets=sorted(i-offset for i in selected if offset<=i<offset+m["count"])
        if not targets:continue
        if mode in ("previous","next"):
            lo,hi=r.get("range",[0,m["count"]-1])
            targets=[i for i in targets if lo<=i<=hi]
        if set(targets)&set(r["protect"]) and mode!="restore":raise ValueError("Selection includes protected frames")
        for _,group in groupby(enumerate(targets),lambda pair:pair[1]-pair[0]):
            block=[i for _,i in group]
            if donor is None:
                edit_frames(s,key,block[0]+1,block[-1]+1,mode)
                continue
            source,src,pair=donor
            if key==source and not isinstance(src,tuple):
                edit_frames(s,key,block[0]+1,block[-1]+1,"replace",src+1)
            else:
                edit_frames(s,key,block[0]+1,block[-1]+1,"restore")
                if image is None:image=e.frame(*pair,src)
                canvas=image if image.shape[:2]==(m["height"],m["width"]) else e.cv2.resize(image,(m["width"],m["height"]))
                asset=e.store_image(canvas)
                number=src[0] if isinstance(src,tuple) else src
                identity=frame_reviews.picture_id(s,pair[0]["id"],pair[1],number,bool(e.base_picture(src) or pair[0].get("edits_off")))
                for i in block:
                    r.setdefault("art_frames",{})[str(i)]=asset
                    r.setdefault("foreign_frames",{})[str(i)]=[s["takes"][source]["origin"],number]
                    r.setdefault("picture_origins",{})[str(i)]=[asset,identity]
                e.plan(m,r)
    result=assembly_parts(s,project)
    if not any(p["positions"] for _,_,_,_,p in result):raise ValueError("Keep at least one visible frame in the project")
    return result

def assembly_candidate_motion(s,project,result,methods,width,history):
    for c in result["candidates"]:
        trial={**s,"takes":{k:{**v,"recipe":deepcopy(v["recipe"])} for k,v in s["takes"].items()}}
        parts=edit_assembly(trial,project,c["first"],c["last"],"cut")
        seq=[];positions=[];sources={}
        for key,m,r,offset,p in parts:
            sources[key]=(m,r)
            for j,(pos,src) in enumerate(zip(p["positions"],e.picture_refs(m,p))):
                end=p["times"][j+1] if j+1<len(p["times"]) else p["duration"]
                seq.append((key,src,end-p["times"][j],e.output_size(m)[0]))
                positions.append(offset+pos+1)
        k=positions.index(c["join"][1])
        window=[seq[(k+d)%len(seq)] for d in range(-history-1,history+2)]
        def image(key,i,w):
            meta,recipe=sources[key]
            return e.output_frame(meta,recipe,i,w)
        mid=history+1
        rows=[motion_analysis.analyse(window,image,methods,width,history,False)[mid]]
        if "lk" in methods:
            reverse=[(key,i,window[max(0,n-1)][2],w) for n,(key,i,dt,w) in reversed(list(enumerate(window)))]
            rows.append(motion_analysis.analyse(reverse,image,{"lk"},width,history,False)[len(window)-mid])
        c["motion"]={method:max((row[method] for row in rows if row.get(method) is not None),default=None) for method in methods}
    if methods:
        result["candidates"].sort(key=lambda c:(c["extra_left"]+c["extra_right"],c["motion"].get("lk") if c["motion"].get("lk") is not None else float("inf"),c["score"]))
    return result


def candidate_motion(s,slot,result,methods,width,history):
    m,r=item(s,slot)
    original=e.plan(m,r)["positions"]
    sources={slot:(m,r)}
    def entries(k,meta,plan):
        ends=[*plan["times"][1:],plan["duration"]]
        return [(k,i,b-a,e.output_size(meta)[0]) for i,a,b in zip(e.picture_refs(meta,plan),plan["times"],ends)]
    @functools.lru_cache(maxsize=48)
    def image(k,i,w):
        meta,recipe=sources[k]
        return e.output_frame(meta,recipe,i,w)
    for c in result["candidates"]:
        trial=deepcopy(s)
        plan=edit_frames(trial,slot,c["first"],c["last"],"cut")
        seq=entries(slot,m,plan)
        if len(seq)<2:continue
        positions=plan["positions"]
        j=next((idx for idx,pos in enumerate(positions) if pos+1==c["join"][1]),0)
        boundaries=[j]
        neighbors=clip_neighbors(s,slot)
        if neighbors:
            context=[]
            for key in neighbors:
                if not key:
                    context.append([])
                    continue
                pm,pr=sources[key]=item(s,key)
                context.append(entries(key,pm,e.plan(pm,pr)))
            prefix,suffix=context
            boundaries=[len(prefix)+j] if j else []
            if prefix and positions[0]!=original[0]:boundaries.append(len(prefix))
            if suffix and positions[-1]!=original[-1]:boundaries.append(len(prefix)+len(seq))
            seq=prefix+seq+suffix
        errors=[]
        for j in boundaries:
            wrap = projects.loop_enabled(s, slot)
            def index(n):
                return n % len(seq) if wrap else min(len(seq) - 1, max(0, n))
            window=[seq[index(j+d)] for d in range(-history-1,history+2)]
            mid=history+1
            rows=motion_analysis.analyse(window,image,methods,width,history,False)
            errors.append(rows[mid])
            if "lk" in methods:
                rev=[(k,i,window[max(0,n-1)][2],w) for n,(k,i,dt,w) in reversed(list(enumerate(window)))]
                errors.append(motion_analysis.analyse(rev,image,{"lk"},width,history,False)[len(window)-mid])
        c["motion"]={k:max((row[k] for row in errors if row.get(k) is not None),default=None) for k in methods}
    if "lk" in methods:
        result["candidates"].sort(key=lambda c:(c["extra_left"]+c["extra_right"],c.get("motion",{}).get("lk") if c.get("motion",{}).get("lk") is not None else float("inf"),c["score"]))
    return result


def review_context(meta, recipe):
    return composition.edit_hash(meta, recipe)


def assess(s,slot,data):
    m,r=item(s,slot)
    if data.get("source")!=m["id"]: raise ValueError("Assessment belongs to another source")
    key=slot+"/"+m["id"]
    pins=set(r["protect"])
    for entry in data.get("frames",[]):
        if "pin" in entry:
            n=entry["frame"]
            if type(entry["pin"])!=bool or type(n)!=int or not 1<=n<=m["count"]:
                raise ValueError("Check the frame number and protection flag")
            if entry["pin"]:pins.add(n-1)
            else:pins.discard(n-1)
    if pins!=set(r["protect"]):
        r["protect"]=sorted(pins)
        e.plan(m,r)
    basis=review_context(m,r)
    qualities=("good","uncertain","bad")
    reviews=s.setdefault("assessments",{}).setdefault(key,{})
    plan=e.plan(m,r,include_muted=True)
    sources=dict(zip(plan["positions"],plan["indices"]))
    overlay_sources=plan.get("edit_donors",{})
    for entry in data.get("frames",[]):
        n=entry["frame"]
        if type(n)!=int or not 1<=n<=m["count"] or entry["quality"] not in ("good","uncertain","bad"):
            raise ValueError("Check frame number and image quality")
        if entry.get("expected") not in (None,"red","yellow","green") or not isinstance(entry.get("reason"),str) or not entry["reason"].strip():
            raise ValueError("Provide an observation and a valid importance rating")
        if entry.get("reference_quality") not in (*qualities,None):raise ValueError("Check the control quality rating")
        layer=entry.get("layer","visible")
        if layer not in ("visible","base","edits"):raise ValueError("Unknown assessment track")
        base=layer=="base" or layer=="visible" and (m.get("edits_off") or n-1 in m.get("hidden_edits",[]))
        source=sources.get(n-1,n-1)
        if base:source=n-1
        elif layer=="edits":source=overlay_sources.get(str(n-1),source)
        identity=frame_reviews.picture_id(s,m["id"],r,source,base)
        reviews[identity]={**entry,"picture_id":identity,"basis":basis,
                           "reviewed_at":datetime.now(timezone.utc).isoformat()}
    for entry in data.get("content",[]):
        if not 1<=entry["first"]<=entry["last"]<=m["count"] or not entry["text"].strip():
            raise ValueError("Invalid content review range")
        s.setdefault("content_notes",{}).setdefault(key,[]).append(entry)
    commit(s,"Visual review",note=(slot,"Visual review recorded.",None))


def snapshot(s):
    # Decisions survive undo, redo and history branches.
    result = {k: s[k] for k in ("revision", "reference")}
    result["media_revision"] = s.get("media_revision",s["revision"])
    result["slots"] = {}
    result["effect_schema"] = {"types":projects.keyframes.EFFECTS,"easing":projects.keyframes.EASING}
    file_history={}
    for event in s.get("history",{}).get("undo",[]):
        for field in ("recipes","takes"):
            edits=event["changes"].get(field)
            if not edits:continue
            old,new=edits
            for key,record in new.items():
                previous=old.get(key,{})
                before=previous.get("recipe",previous).get("repairs",{})
                after=record.get("recipe",record).get("repairs",{})
                for i,asset in after.items():
                    if before.get(i)!=asset and event.get("title"):file_history.setdefault(asset,event["title"])
    result["file_history"]=file_history
    result["history"]={k:len(s.get("history",{}).get(k,[])) for k in ("undo","redo")}
    result["project_history"]={}
    for direction,entries in s.get("history",{}).items():
        for entry in entries:
            owner=entry.get("owner")
            if owner:
                counts=result["project_history"].setdefault(owner,{"undo":0,"redo":0})
                counts[direction]+=1
    result["journal"] = s.get("journal", [])
    result["decisions"]=s.get("decisions",[])
    result["passports"]=s.get("passports",{})
    result["folders"]=projects.folders(s)
    result["markerProjects"]=list(s.get("marker_tracks",{}))
    result["passportSchema"]=dict(fields=passport.FIELDS,sources=passport.SOURCES)
    result["batches"] = edit_groups.summaries(s)
    result["versions"] = {slot: [{"id": k, "name": metadata(k)["name"]} for k in keys] for slot,keys in s["versions"].items()}
    result.update(timelines=s.get("timelines",{}),assemblies=projects.assemblies(s),clip_names=s.get("clip_names",{}),resources=projects.resources(s),
                  report_groups=projects.report_groups(s),project_log=s.get("project_log",[]))
    for key,resource in list(result["resources"].items()):
        if resource["kind"]=="video":
            meta=metadata(key)
            result["resources"][key]={**resource,**{f:meta[f] for f in ("width","height","count","duration")}}
    result["assembly_groups"]={k:s.get("groups",{}).get("assembly/"+k,[]) for k in result["assemblies"]}
    result["edit_events"]={key:{k:v for k,v in ev.items() if k!="changes"} for key,ev in projects.recipe_events(s).items()}
    takes=s.get("takes",{})
    catalog=frame_reviews.catalog(s)
    for slot in [*s["slots"],*takes]:
        if s["slots"].get(slot) or slot in takes:
            m, r = item(s, slot)
            key=slot+"/"+m["id"]
            take=takes.get(slot,{})
            basis=review_context(m,r)
            def reviews(base):
                rows={}
                for i in range(m["count"]):
                    v=catalog.get(frame_reviews.picture_id(s,m["id"],r,i,base))
                    if v:rows[str(i)]={**v,"stale":False,"same_context":v.get("basis")==basis}
                return rows
            plan=e.plan(m,r)
            if "width" in m and "height" in m:
                w,h=e.output_size(m)
                x,y,rw,rh=e.canvas_rect(m)
                m["viewport"]=[x/w,y/h,rw/w,rh/h]
            result["slots"][slot] = {"meta": {k:v for k,v in m.items() if k!="_temporal"}, "recipe": r, "plan": e.plan(m,r,include_muted=True) if m.get("lane_off") else plan,
                                     "exposures":frame_access.exposures(projects.timeline(s,take.get("owner",slot)),key),
                                     "visibility":composition.visibility(m,plan),
                                     "edit_hash":composition.edit_hash(m,r),
                                     "groups":s.get("groups",{}).get(key,[]),
                                     "assessments":reviews(False),"base_assessments":reviews(True),
                                     "comments":s.get("frame_comments",{}).get(key,{}),
                                     "content":take.get("content",s.get("content_notes",{}).get(key,[])),
                                     "owner":take.get("owner"),"origin":take.get("origin",slot)}
    result["move_scopes"]={}
    for project,layout in result["timelines"].items():
        if not layout.get("effects"):continue
        slots={}
        for part in projects.segments(s,project):
            slot=part["key"]
            if slot not in result["slots"]:continue
            m=result["slots"][slot]["meta"]
            slots[slot+"/"+m["id"]]=(m["count"],part["lane"])
        result["move_scopes"][project]={ident:projects.keyframes.move_scope(layout,slots,g)
                                        for ident,g in layout["effects"].items()}
    return result


def sheet(m, r, start, count, crop=None):
    if not 0 <= start < m["count"] or not 1 <= count <= 24:
        raise ValueError("A sheet must contain 1 to 24 frames")
    end = min(m["count"], start + count)
    cols = min(4 if not crop else 3, end - start)
    cells = []
    for i in range(start, end):
        img = e.output_frame(m, r, i, 0 if crop else 240)
        if crop:
            x, y, w, h = crop
            if w <= 0 or h <= 0 or x < 0 or y < 0 or x+w > img.shape[1] or y+h > img.shape[0]:
                raise ValueError("Region extends beyond the image")
            img = img[y:y+h, x:x+w]
        img = e.small(img, 480 if crop else 240)
        cv = e.cv2
        cell = cv.copyMakeBorder(img, 0, 26, 0, 0, cv.BORDER_CONSTANT, value=(27, 25, 23))
        cv.putText(cell, f"#{i+1:03}   {m['times'][i]:.3f} s", (6, img.shape[0]+19), cv.FONT_HERSHEY_SIMPLEX, .48, (229, 233, 239), 1, cv.LINE_AA)
        cells.append(cell)
    while len(cells) % cols:
        cells.append(e.np.zeros_like(cells[0]))
    return e.np.vstack([e.np.hstack(cells[i:i+cols]) for i in range(0, len(cells), cols)])


def seams(s, selected=None, loop=None):
    rows = []
    pairs = set()
    for project in ([selected] if selected else projects.library_projects(s)):
        keys = [part["key"] for part in projects.segments(s, project)]
        pairs.update(zip(keys, keys[1:]))
        if keys and (projects.loop_enabled(s, project) if loop is None else loop):
            pairs.add((keys[-1], keys[0]))
    for a, b in sorted(pairs):
        ma, ra = item(s, a)
        mb, rb = item(s, b)
        left_plan,right_plan=e.plan(ma,ra),e.plan(mb,rb)
        left,right=left_plan["indices"],right_plan["indices"]
        if not left or not right:continue
        images = [e.output_frame(ma,ra,i,144) for i in e.picture_refs(ma,left_plan)[-3:]]+[e.output_frame(mb,rb,i,144) for i in e.picture_refs(mb,right_plan)[:3]]
        wa,ha=e.output_size(ma)
        wb,hb=e.output_size(mb)
        cut = min(3, len(left))-1
        seq = [e.measure(x, y) for x, y in zip(images, images[1:])]
        neighbors = [x["mad"] for i, x in enumerate(seq) if i != cut]
        rows.append({"from": a, "to": b, "last": left[-1], "first": right[0], **seq[cut],
                     "nearby_mad": round(float(e.np.median(neighbors)), 3) if neighbors else None,
                     "same_aspect": wa*hb==wb*ha})
    return rows


def seam_sheet(s, a, b):
    """One row per side of a cut; all indices refer to untouched source numbering."""
    rows = []
    for slot, tail in ((a, True), (b, False)):
        m, r = item(s, slot)
        plan=e.plan(m,r)
        cuts=list(zip(plan["indices"],e.picture_refs(m,plan)))
        chosen = cuts[-3:] if tail else cuts[:3]
        row = e.np.full((296, 3*208, 3), 24, dtype="uint8")
        for col,(idx,ref) in enumerate(chosen):
            img = e.output_frame(m,r,ref,300)
            h,w = img.shape[:2]
            scale = min(202/w, 260/h)
            pic = e.cv2.resize(img, (max(1,round(w*scale)), max(1,round(h*scale))), interpolation=e.cv2.INTER_AREA)
            ph,pw = pic.shape[:2]
            x = col*208 + (208-pw)//2
            row[(260-ph)//2:(260-ph)//2+ph, x:x+pw] = pic
            e.cv2.putText(row, f"{slot} #{idx+1}  {m['times'][idx]:.2f}s", (col*208+8,282),
                          e.cv2.FONT_HERSHEY_SIMPLEX, .5, (226,230,235), 1, e.cv2.LINE_AA)
        rows.append(row)
    return e.np.vstack(rows)


AUDIT_LOCK = threading.Lock()


def mask_for_transition(s,project,target,loop=None):
    parts=assembly_parts(s,project)
    if loop is None:loop=projects.loop_enabled(s,project)
    entries=[(offset+pos+1,m,r,ref) for slot,m,r,offset,p in parts
             for pos,ref in zip(p["positions"],e.picture_refs(m,p))]
    at=next((i for i,row in enumerate(entries) if row[0]==target),None)
    if at is None:
        raise ValueError("Frame hidden or missing.")
    def gray(row):
        return e.cv2.cvtColor(e.output_frame(*row[1:]),e.cv2.COLOR_BGR2GRAY)
    current=gray(entries[at])
    if (not loop and at==0) or len(entries)==1:
        valid=e.np.zeros(current.shape,bool)
    else:
        previous=gray(entries[at-1])
        if previous.shape!=current.shape:raise ValueError("Frame sizes differ.")
        _,_,valid=pixel_audit.Detector(current.shape,5).aligned_luminance(previous,current)
    overlay=e.np.zeros((*current.shape,4),e.np.uint8)
    overlay[~valid]=(218,74,238,125)
    return e.encode(overlay,".png")


def project_pixel_audit(s, project, percent,loop=None):
    parts=assembly_parts(s,project)
    if loop is None:loop=projects.loop_enabled(s,project)
    signature=[(slot,m["id"],m.get("edits_off",False),p["positions"],e.picture_refs(m,p),
                {k:r.get(k,{}) for k in e.PICTURE_FIELDS}) for slot,m,r,_,p in parts]
    key=hashlib.sha256(json.dumps([pixel_audit.VERSION,project,s.get("media_revision",s["revision"]),loop,percent,signature],sort_keys=True).encode()).hexdigest()
    path=e.DATA/"audits"/(key+".json")
    with AUDIT_LOCK:
        if path.is_file():
            return e.read(path)
        pictures={}
        def frames():
            for slot,m,r,offset,p in parts:
                for pos,ref in zip(p["positions"],e.picture_refs(m,p)):
                    number=offset+pos+1
                    source=ref[0] if isinstance(ref,tuple) else ref
                    pictures[number]={"slot":slot,"pos":pos,"source":source,
                                      "base":bool(m.get("edits_off")) or e.base_picture(ref)}
                    yield number,e.output_frame(m,r,ref)
        result=pixel_audit.analyse(frames(),loop,percent)
        result["pictures"]=pictures
        e.save(path,result)
        return result


def export_parts(parts,clip):
    if clip is None:return parts
    selected=[p for p in parts if p[0]+"/"+p[1]["id"]==clip]
    if len(selected)!=1:raise ValueError("Use clip from inspect to choose one instance of this sequence")
    if not selected[0][-1]["positions"]:raise ValueError("Selected instance has no output frames")
    return selected


def render_project(s, project, folder, *, clip=None):
    crf=projects.timeline(s,project).get('options',{}).get('crf',16)
    full=assembly_parts(s,project)
    selected=export_parts(full,clip)
    parts=[(m,r,p["duration"]) for _,m,r,_,p in selected if p["positions"]]
    if not parts:
        raise ValueError("No frames to render in this project.")
    name=projects.assemblies(s).get(project,{}).get("name") or s.get("clip_names",{}).get(project) or Path(parts[0][0]["name"]).stem
    stem=re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(" .")[:96] or "Contrast Studio"
    if clip:
        index=next(i for i,part in enumerate(full,1) if part[0]==selected[0][0])
        stem+=f"-{index:02}-"+Path(parts[0][0]["name"]).stem[:42]
        stem=re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", stem)
    destination=folder / f"{stem}-{uuid.uuid4().hex[:8]}.mp4"
    with tempfile.TemporaryDirectory(dir=folder,prefix=".contrast-render-") as temp:
        video=Path(temp) / "render.mp4"
        if len(parts)==1:
            e.render(parts[0][0],parts[0][1],video,crf=crf)
        else:
            e.render_assembly(parts,video,crf=crf)
        activity.checkpoint()
        video.rename(destination)
    return destination


def batch(s, folder):
    folder.mkdir(parents=True, exist_ok=True)
    summary = snapshot(s)
    summary["seams"] = seams(s)
    for row in summary["seams"]:
        a,b = row["from"], row["to"]
        (folder / f"seam-{a}-{b}.jpg").write_bytes(e.encode(seam_sheet(s,a,b)))
    for slot, data in summary["slots"].items():
        m, r = item(s, slot)
        ranked = sorted(range(1, m["count"]), key=lambda i: m["scores"][i]["mad"], reverse=True)
        data["largest_source_changes"] = ranked[:12]
        for start in range(0, m["count"], 12):
            (folder / f"{slot}-{start:03}.jpg").write_bytes(e.encode(sheet(m, r, start, 12)))
    e.save(folder / "report.json", summary)


def modifier_analysis(s,body,tracking):
    if s.get("media_revision",s["revision"])!=body["media"]:
        raise ValueError("The edit changed. Reopen settings.")
    parts={slot:(meta,r,dict(zip(p["positions"],p["indices"])))
           for slot,meta,r,_,p in assembly_parts(s,body["project"])}
    def read(frame):
        slot,pos=frame
        meta,r,indices=parts[slot]
        if pos not in indices:raise ValueError("Choose a visible frame")
        kind=body["kind"]
        effects=dict(meta.get("effects",{}))
        effects[str(pos)]=projects.keyframes.preview(effects.get(str(pos),{}),body.get("effect_id"),kind)
        ref=e.picture_ref({**meta,"effects":effects},pos,indices[pos])
        return e.frame(meta,r,ref)
    if tracking:
        return modifiers.track(body["frames"],body["at"],body["mask"],read)
    result = modifiers.build_map(read(body["base"]), read(body["reference"]), body["radius"])
    modifiers.persist_map(result['map'])
    return result


_stack_previews=OrderedDict()


def register_stack(s,body):
    """Validate a draft with the same commands as Apply. Cache only the resulting effects."""
    project=body["project"]
    media=s.get("media_revision",s["revision"])
    if media!=body["media"]:raise ValueError("The edit changed. Reopen the group.")
    draft={**s,"timelines":dict(s.get("timelines",{}))}
    command={**body["stack"],"chunks":body["chunks"],"op":"effect_stack","key":project}
    _,ids=projects.edit_timeline(draft,command,metadata,preview=True)
    active=command["active"]
    ident=ids[active] if type(active)==int and 0<=active<len(ids) else None
    effects=draft["timelines"][project]["effects"]
    token=hashlib.sha256(json.dumps([media,command],sort_keys=True).encode()).hexdigest()
    with _preview_lock:
        _stack_previews[token]=(media,project,effects,ident)
        _stack_previews.move_to_end(token)
        while len(_stack_previews)>32:_stack_previews.popitem(last=False)
    return token


def stack_preview_state(s,token,before):
    with _preview_lock:
        saved=_stack_previews.get(token)
    if not saved or saved[0]!=s.get("media_revision",s["revision"]):
        raise ValueError("Group preview outdated. Reopen the group.")
    _,project,effects,ident=saved
    effects=deepcopy(effects)
    if before and ident:effects[ident]["enabled"]=False
    layout={**projects.timeline(s,project),"effects":effects}
    return {**s,"timelines":{**s.get("timelines",{}),project:layout}}


def preview_frame(s,q):
    """Use the same compositor for the preview and the OpenCV comparison."""
    if q.get("view") == "export":
        from contrast_studio.review import delivery
        project = s.get("takes", {}).get(q["slot"], {}).get("owner", q["slot"])
        parts = assembly_parts(s, project)
        clip = q.get("exportClip") or None
        export_parts(parts, clip)
        _, frames = delivery.export_images(s, project, parts, clip, [int(q["output"])],
                                           int(q.get("w", 0)), q["sha256"])
        return frames[0][0]
    if "stack_preview" in q:
        s=stack_preview_state(s,q["stack_preview"],q.get("before")=="1")
    if "draft_patch" in q:
        patch=json.loads(q["draft_patch"])
        if not isinstance(patch,dict):raise ValueError("Invalid mask settings")
        slot=q["slot"]
        owner=s.get("takes",{}).get(slot,{}).get("owner",slot)
        s=deepcopy(s)
        projects.edit_timeline(s,{**patch,"key":owner,"op":"patch"},metadata)
    if "noise_preview" in q:
        temporal.restore(s,q["noise_preview"])
    if q.get("draft_effect")=="denoise":
        s=deepcopy(s)
        slot=q["slot"]
        owner=s.get("takes",{}).get(slot,{}).get("owner",slot)
        layout=projects.timeline(s,owner)
        if q.get("project_scope")=="1":layout.pop("denoise",None)
        elif q.get("effect_id") in layout.get("effects",{}):
            layout["effects"][q["effect_id"]]["enabled"]=False
    below=q.get("below")
    if below and below.isdecimal():below=int(below)
    omit=q.get("omit_patch")
    m,r=item(s,q["slot"],below=below,omit_patch=omit)
    hidden_positions=m.get("lane_off",())
    i = int(q.get("i", 0))
    view=q.get("view")
    if view in ("layer","contribution","cell"):
        pos=int(q["pos"])
        if not 0<=pos<m["count"]:raise ValueError("Position outside clip")
        if view=="cell":
            image=projects.cell_image(s,q["slot"],m,r,pos,str(q["lane"]))
        else:
            image=composition.preview(m,r,pos,str(q["lane"]),False,isolated=view=="layer")
        if view=="contribution":image=e.output_image(m,image)
        return e.small(image,int(q["w"])) if int(q.get("w",0)) else image
    if q.get("donor")=="1":m={**m,"effects":{}}
    if "draft_effect" in q and q["draft_effect"]!="denoise":
        pos=str(int(q.get("pos",i)))
        kind=q["draft_effect"]
        effects=dict(m.get("effects",{}))
        values=None
        options={}
        if "values" in q:
            values=json.loads(q["values"])
            projects.keyframes.validate_values(kind,values)
            options=modifiers.validate_options(kind,json.loads(q.get("options","{}")),1)
        order=int(q["effect_order"]) if "effect_order" in q else None
        effects[pos]=projects.keyframes.preview(effects.get(pos,{}),q.get("effect_id"),kind,values,options,order)
        m={**m,"effects":effects}
    if "draft_curve" in q:
        curve=json.loads(q["draft_curve"])
        e.curve_key(curve)
        r={**r,"tone_curves":{**r.get("tone_curves",{}),str(i):curve}}
    if "_temporal" in m and ("draft_curve" in q or "draft_effect" in q and q["draft_effect"]!="denoise"):
        slot=q["slot"]
        owner=s.get("takes",{}).get(slot,{}).get("owner",slot)
        m=temporal.attach({k:v for k,v in m.items() if k!="_temporal"},r,
            projects.timeline(s,owner),slot+"/"+m["id"],lambda other:item(s,other,neighbors=False))
    if q.get("layer")=="edits":m={**m,"edits_off":False}
    if q.get("layer")=="base":m={**m,"edits_off":True}
    width = int(q.get("w", 0))
    if q.get("below") or q.get("timing"):
        pos=int(q.get("pos",i))
        plan=e.plan(m,r,include_muted=True)
        i=dict(zip(plan["positions"],plan["indices"])).get(pos,pos)
    ref=i if q.get("raw")=="1" or q.get("layer") in ("base","edits") else e.picture_ref(m,int(q.get("pos",i)),i)
    native=q.get("raw")=="1" or q.get("layer") in ("base","edits") or q.get("donor")=="1"
    img = e.frame(m,r,ref,width,q.get("raw")=="1") if native else e.output_frame(m,r,ref,width)
    if native and not width and q.get("on_canvas")=="1":img=e.output_image(m,img)
    if (q.get("below") or omit or q.get("view")=="result") and int(q.get("pos",i)) in hidden_positions:
        img=e.np.zeros_like(img)
    return img


def compare_preview(state,point):
    query=point["preview"]
    allowed={"draft_effect","effect_id","effect_order","values","options","noise_preview","project_scope","omit_patch","draft_patch","stack_preview","before"}
    if isinstance(query, dict) and query.get("view") == "export":
        allowed = {"view", "output", "sha256", "exportClip"}
    if isinstance(query,dict) and query.get("view") in ("layer","contribution","cell"):
        allowed={"view","lane"}
        if "lane" not in query:raise ValueError("Choose a track")
    if not isinstance(query,dict) or not all(k in allowed and isinstance(v,str) for k,v in query.items()):
        raise ValueError("Invalid edit comparison settings")
    q=dict(query,slot=point["key"],i=point["i"],pos=point["pos"])
    if "noise_preview" in q or q.get("draft_effect")=="denoise":
        state=deepcopy(state)
    return preview_frame(state,q)


def change_project(s, body, timeline, explanation=""):
    """Apply the same validated operation from all editor transports."""
    if timeline and body["op"]=="patch" and body.get("source_slot"):
        donor_meta,donor_recipe=item(s,body["source_slot"])
        frame=body.get("source_frame")
        if type(frame)!=int or not 0<=frame<donor_meta["count"]:
            raise ValueError("Check source frame")
        donor_plan=e.plan(donor_meta,donor_recipe,include_muted=True)
        indices=dict(zip(donor_plan["positions"],donor_plan["indices"]))
        ref=e.picture_ref({**donor_meta,"effects":{}},frame,indices.get(frame,frame))
        art=e.frame(donor_meta,donor_recipe,ref)
        if e.np.array_equal(art,e.frame(donor_meta,donor_recipe,frame,original=True)):
            body["image"]=donor_meta["id"]
        else:
            body["image"]=e.store_image(art)
            name=donor_meta["name"]+" / frame "+str(frame+1)
            projects.register_resource(s,body["image"],name,"art")
    spans=decisions.ranges(body,projects.timeline(s,body["key"])) if timeline else []
    project,title=projects.edit_timeline(s,body,metadata) if timeline else projects.change(s,body)
    s.setdefault("project_log",[]).append({"project":project,"text":title,
        "time":datetime.now(timezone.utc).isoformat(timespec="seconds")})
    commit(s,title,keep_new_resources=timeline,
           event=decisions.event(project,title,kind="operation",spans=spans, note=explanation[:3000]))
    return dict(project=project, revision=s["revision"], title=title)


class StudioServer(ThreadingHTTPServer):
    secret: str | None = None
    desktop = False
    # A browser reload can reconnect all timeline and script requests at once.
    request_queue_size=64


class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def reply(self, blob, mime, status=200, *, script_nonce=None):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(blob)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Referrer-Policy", "no-referrer")
        scripts = f"'nonce-{script_nonce}'" if script_nonce else "'none'"
        self.send_header("Content-Security-Policy", f"default-src 'self'; script-src {scripts}; style-src 'self' 'unsafe-inline'; "
                         "img-src 'self' blob: data:; media-src 'self' blob:; frame-ancestors 'none'; "
                         "object-src 'none'; base-uri 'none'; form-action 'self'")
        self.end_headers()
        self.wfile.write(blob)

    def editor(self, *, check_script=None):
        from contrast_studio.clients import editor_document
        content, nonce = editor_document.render(check_script=check_script)
        return self.reply(content, "text/html; charset=utf-8", script_nonce=nonce)

    def obj(self, data):
        from contrast_studio.workspace import localization
        if not self.path.startswith("/api/v1"):
            data = localization.presentation(data)
        self.reply(json.dumps(data, ensure_ascii=False).encode(), "application/json; charset=utf-8")

    def route(self, post):
        host = self.headers.get("Host", "")
        if not isinstance(self.server,ThreadingHTTPServer):raise RuntimeError("Missing HTTP server")
        if host not in (f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}"):
            raise ValueError("Invalid address")
        url = urlsplit(self.path)
        q = {k: v[-1] for k, v in parse_qs(url.query).items()}
        from contrast_studio.clients import http_adapter
        if not http_adapter.allow(self, url, q):
            return
        if not post and url.path in ("/api/settings", "/api/v1"):
            return http_adapter.settings_route(self, url.path, False)
        if post:
            if self.headers.get("X-Contrast-Studio") != "1" or self.headers.get("Origin", "http://"+host) != "http://"+host:
                raise ValueError("Local request rejected")
            if url.path in ("/api/settings", "/api/v1", "/api/authorize"):
                return http_adapter.settings_route(self, url.path, True)
            if url.path == "/api/resource":
                return http_adapter.upload(self, q)
            if url.path=="/api/frame-compare":
                size=int(self.headers.get("Content-Length",0))
                if not 0<size<=1048576:raise ValueError("Invalid comparison settings")
                body=json.loads(self.rfile.read(size))
                s=preview_state(q.get("without",""))
                if body.get("revision")!=s["revision"]:raise ValueError("The edit changed. Reopen comparison.")
                from contrast_studio import api
                return self.obj(api.invoke("compare", s, body.get("project"), body))
            if url.path=="/api/effect-samples":
                size=int(self.headers.get("Content-Length",0))
                if not 0<size<=1048576:raise ValueError("Invalid bracket size")
                draft=json.loads(self.rfile.read(size))
                from contrast_studio import api
                result = api.invoke("key-samples", {}, None, draft)
                if "simplify" in draft:
                    return self.obj(result)
                if not isinstance(result, dict):
                    raise ValueError("Invalid bracket size")
                samples = result["samples"]
                if "stack" in draft:
                    return self.obj({"samples":samples,"token":register_stack(preview_state(),draft)})
                if draft["kind"]=="denoise" and draft.get("chunks"):
                    return self.obj({"samples":samples,"token":temporal.register(state(),draft,metadata)})
                return self.obj(samples)
            if url.path=="/api/patch-preview":
                size=int(self.headers.get("Content-Length",0))
                if not 0<size<=1048576:raise ValueError("Invalid mask size")
                body=json.loads(self.rfile.read(size))
                s=preview_state(q.get("without",""))
                if body.get("revision")!=s["revision"]:raise ValueError("The edit changed. Reopen the mask.")
                img=preview_frame(s,dict(slot=body["slot"],i=body["i"],pos=body["pos"],view="result",
                                         draft_patch=json.dumps(body["patch"])))
                return self.reply(e.encode(img,".png"),"image/png")
            raise ValueError("Unknown request")
        if url.path == "/" and not post:
            return self.editor()
        if url.path in ("/api/activity","/api/revision"):
            revision=preview_data()[0]
            if url.path=="/api/revision":return self.obj(revision)
            return self.obj(dict(revision=revision,**activity.status(q.get("project",""))))
        disabled=q.get("without","")
        if url.path in ("/api/frame","/api/contribution","/api/asset-thumb"):
            s=preview_state(disabled)
        else:
            s=projects.preview(state(),disabled)
        if url.path == "/api/state":
            return self.obj(snapshot(s))
        if "rev" in q and int(q["rev"]) != s["revision"]:
            raise ValueError("Version changed. Refresh the editor")
        if "media_rev" in q and int(q["media_rev"]) != s.get("media_revision",s["revision"]):
            raise ValueError("The edit changed. Refresh the editor")
        if url.path=="/api/frame" and "timing" in q:
            draft=json.loads(q["timing"])
            projects.edit_timeline(s,{**draft,"op":"timing"},metadata)
        if url.path in http_adapter.INSPECTION_PATHS:
            return http_adapter.inspection(self, url.path, q, s)
        if url.path=="/api/asset-thumb":
            key=q["id"]
            kind=projects.resources(s).get(key,{}).get("kind")
            if kind=="video":img=e.frame(metadata(key),e.BASE_RECIPE,int(q.get("i",0)),120,True)
            elif kind=="art":img=e.small(e.image_read(e.DATA/"images"/(key+".png")),120)
            else:raise ValueError("Asset missing")
            return self.reply(e.encode(img),"image/jpeg")
        if url.path == "/api/asset-frame":
            key=q["id"]
            if projects.resources(s).get(key,{}).get("kind")!="video":raise ValueError("Video missing")
            img=e.frame(metadata(key),e.BASE_RECIPE,int(q["i"]),0 if q.get("full")=="1" else 760,True)
            return self.reply(e.encode(img,".png"),"image/png")
        if url.path == "/api/art":
            key=q.get("id","")
            if projects.resources(s).get(key,{}).get("kind")!="art":
                raise ValueError("Image missing")
            return self.reply((e.DATA/"images"/(key+".png")).read_bytes(),"image/png")
        if url.path=="/api/contribution":
            m,r=item(s,q["slot"])
            img=composition.preview(m,r,int(q["pos"]),q["lane"],q.get("mode")=="mask")
            return self.reply(e.encode(e.output_image(m,img),".png"),"image/png")
        if url.path!="/api/frame":
            return self.reply(b"Not found", "text/plain", 404)
        img=preview_frame(s,q)
        width=int(q.get("w",0))
        if not width or "draft_effect" in q and width>96:
            return self.reply(e.encode(img, ".png"), "image/png")
        self.reply(e.encode(img), "image/jpeg")

    def handle_request(self, post):
        try:
            self.route(post)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass
        except Exception as err:
            try:
                from contrast_studio.workspace import localization
                self.reply(json.dumps({"error": localization.message(str(err))}, ensure_ascii=False).encode(), "application/json; charset=utf-8", 400)
            except OSError:
                pass

    def do_GET(self):
        self.handle_request(False)

    def do_POST(self):
        self.handle_request(True)


def main():
    from contrast_studio.clients.launcher import serve
    serve(sys.argv[1:])


if __name__ == "__main__":
    main()
