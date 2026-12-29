"""Project intent. Store only stated targets, derive the facts again on every read."""
from math import isfinite
import re

from contrast_studio.workspace import decisions


SOURCES={"user":"Specified by user","agreed":"Agreed with user",
         "ai":"AI decision","assumption":"Assumption"}
FIELDS={
    "goal":("Goal","What to edit and who it is for"),
    "intent":("Intent","Motion style and details to preserve"),
    "constraints":("Constraints","Changes to avoid"),
    "features":("Source characteristics","Verified observations about the source material"),
    "transitions":("Transitions","Required joins, loop start and end"),
    "audio":("Audio","What to do with the soundtrack"),
    "delivery":("Deliverables","Versions, format and destination"),
    "size":("Canvas","Width and height in pixels, for example 720×1080"),
    "fps":("Frame rate, fps","Frames per second, for example 24. Use VFR for variable frame rate"),
    "seconds":("Sequence length, s","Planned duration of the entire timeline in seconds with a half-frame tolerance"),
    "loop":("Loop","Whether to check the end-to-start transition"),
    "exports":("MP4 files","Choose instances for delivery. Without a selection the deliverables are unspecified"),
}


def read(state,key):
    return state.get("passports",{}).get(key,{})


def options(parts):
    return {slot+"/"+m["id"]:f'{i}. {m["name"]}' for i,(slot,m,*_) in enumerate(parts,1)}


def normalize(name,value,clips):
    if name=="exports":
        if (isinstance(value,list) and value and all(isinstance(v,str) and (v=="project" or v in clips) for v in value)
                and len(set(value))==len(value)):
            return sorted(value)
    elif name=="loop":
        if type(value) is bool:return value
    elif name=="size":
        match=re.fullmatch(r"\s*([1-9]\d{0,4})\s*[x×X]\s*([1-9]\d{0,4})\s*",str(value))
        if match:return "×".join(match.groups())
    elif name in ("fps","seconds"):
        if name=="fps" and str(value).strip().lower()=="vfr":return "VFR"
        try:
            number=float(str(value).strip().replace(",","."))
            if isfinite(number) and number>0:return number
        except ValueError:pass
    elif isinstance(value,str) and 0<len(value.strip())<=1200:
        return value.strip()
    raise ValueError(f'Check field «{FIELDS[name][0]}». {FIELDS[name][1]}')


def update(state,key,patch,parts):
    if not isinstance(patch,dict) or not patch or patch.keys()-FIELDS.keys():
        raise ValueError("Specify the brief fields to update")
    previous=read(state,key)
    current=previous.copy()
    clips=options(parts)
    author=decisions.actor.get()
    for name,row in patch.items():
        if row is None:
            current.pop(name,None)
            continue
        if not isinstance(row,dict) or not isinstance(row.get("source"),str) or row["source"] not in SOURCES:
            raise ValueError("Specify the source for field «"+FIELDS[name][0]+"»")
        value=normalize(name,row.get("value"),clips)
        old=previous.get(name,{})
        if (value,row["source"])!=(old.get("value"),old.get("source")):
            current[name]=dict(value=value,source=row["source"],author=author)
    changed=[name for name in patch if current.get(name)!=previous.get(name)]
    if changed:
        state.setdefault("passports",{})[key]=current
    return changed


def facts(parts,loop):
    times=[end-start for *_,p in parts for start,end in zip(p["times"],[*p["times"][1:],p["duration"]])]
    duration=sum(times)
    fps=None
    if times and duration>0:
        avg=duration/len(times)
        # Rounded millisecond timestamps can alternate by a tick at a constant rate.
        fps=round(1/avg,4) if max(times)-min(times)<=.001001 else "VFR"
    size=parts[0][1]["canvas"]["size"] if parts else None
    return dict(size="×".join(map(str,size)) if size else None,fps=fps,seconds=round(duration,6),
                frames=len(times),loop=loop)


def inspect(state,key,parts,loop):
    fields=read(state,key)
    actual=facts(parts,loop)
    clips=options(parts)
    mismatches=[]
    for name,row in fields.items():
        value=row["value"]
        if name=="exports":
            match=all(v=="project" or v in clips for v in value)
        elif name=="seconds":
            match=abs(value-actual[name])<=actual[name]/max(1,actual["frames"])/2+1e-6
        elif name=="fps" and isinstance(value,float) and isinstance(actual[name],float):
            match=abs(value-actual[name])<=.001
        elif name in actual:
            match=value==actual[name]
        else:
            continue
        if not match:mismatches.append(name)
    return dict(fields=fields,actual=actual,mismatches=mismatches,
                required=[k for k in mismatches if fields[k]["source"]!="assumption"])


def compact(data):
    fields=data["fields"].copy()
    truncated=[]
    for name,row in fields.items():
        if name=="constraints" or row.get("source") not in ("ai","assumption"):continue
        value=row["value"]
        if isinstance(value,str) and len(value)>200:
            fields[name]={**row,"value":value[:200]+"…"}
            truncated.append(name)
    return {**data,"fields":fields,"truncated":truncated}
