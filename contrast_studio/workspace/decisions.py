"""An append-only project journal. No snapshots, never rewound by undo or redo."""
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timezone
from uuid import uuid4


# The HTTP handler runs on a separate thread. Never take authorship from form data.
actor = ContextVar("editor_actor", default="ai")


@contextmanager
def manual_session():
    token=actor.set("human")
    try:
        yield
    finally:
        actor.reset(token)


def ranges(command, layout):
    spans=[]
    def add(clip,a,b):
        spans.append([clip,a,b])
    for ref in command.get("frames",[]):
        if isinstance(ref,str) and "/" in ref:
            clip,idx=ref.split(":")[-1].rsplit("/",1)
            if idx.isdecimal():add(clip,int(idx),int(idx))
    timing=layout.get("timing_groups",{}).get(command.get("id"))
    if timing:add(timing["clip"],timing["first"],timing["pin"]-1)
    group=layout.get("effects",{}).get(command.get("id"),{})
    spans.extend(command.get("chunks",[]))
    spans.extend(chunk for chunk in group.get("chunks",[]) if chunk not in spans)
    if "clip" in command:
        if command.get("op")=="comment":add(command["clip"],command["i"],command["i"])
        elif "first" in command and "last" in command:
            if command.get("op") in ("cut","restore"):
                add(command["clip"],command["first"]-1,command["last"]-1)
            else:
                add(command["clip"],command["first"],command["pin"]-1 if "pin" in command else command["last"])
    return spans


def step_ranges(step,layout):
    return step["spans"] if "spans" in step else ranges(step["command"],layout)


def event(project,title,**details):
    return dict(id=uuid4().hex,project=project,title=title,
                time=datetime.now(timezone.utc).isoformat(timespec="seconds"),**details)


def batch(state,project,ident,title,body):
    group=state["batches"][project][ident]
    spans=[span for step in group["steps"] for span in step_ranges(step,state.get("timelines",{}).get(project,{}))]
    toggle=body.get("op")=="toggle_batch"
    return event(project,title,kind="operation" if toggle else "decision",batch=ident,
                 spans=spans,note="" if toggle else group["note"],
                 operations=[] if toggle else [step["title"] for step in group["steps"]],
                 check=None if toggle else group.get("check"))


def open_reviews(state,project):
    entries=select(state,project)
    closed={r["resolves"] for r in entries if r.get("resolves")}
    return [r for r in entries if r.get("outcome")=="review" and r["id"] not in closed]


def note(project,body,spans):
    fields={}
    for name,limit in (("title",120),("note",3000),("alternatives",2000),("verification",2000),("revisit",600)):
        value=body.get(name,"")
        if not isinstance(value,str) or len(value)>limit:
            raise ValueError(f"Field {name} must contain at most {limit} characters")
        fields[name]=value.strip()
    if not fields["title"] or not fields["note"]:
        raise ValueError("Provide a decision title and reason")
    outcome=body.get("outcome","accepted")
    if outcome not in ("accepted","rejected","review"):
        raise ValueError("Check the decision status")
    return event(project,kind="decision",spans=spans,outcome=outcome,**fields)


def overlaps(a,b):
    if not a or not b:return True
    return any(x==y and lo<=end and start<=hi for x,lo,hi in a for y,start,end in b)


def append(state,row,media):
    events=state.setdefault("decisions",[])
    row.update(revision=state["revision"],media=media,author=actor.get())
    if media:
        for older in events:
            if (older["project"]==row["project"] and (older.get("check") or older.get("verification")) and not older.get("stale_since")
                    and overlaps(row.get("spans"),older.get("spans"))):
                older["stale_since"]=row["revision"]
    events.append(row)


def select(state,project,scope=None):
    return [row for row in state.get("decisions",[]) if row["project"]==project and
            overlaps(scope,row.get("spans"))]
