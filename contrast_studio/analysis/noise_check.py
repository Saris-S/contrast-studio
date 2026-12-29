"""Audit a proposed project preset against the same composition with only local overrides."""
from contrast_studio.media import engine as e
from contrast_studio.timeline import projects
from contrast_studio.media import temporal

cv,np=e.cv2,e.np


def variant(state,project,preset):
    layout=projects.timeline(state,project)
    return {**state,"timelines":{**state.get("timelines",{}),project:{**layout,"denoise":preset}}}


def canvas(pic,size):
    return e.fit_image(pic,*size)


def changes(a,b):
    delta=cv.absdiff(a,b).max(axis=2)
    return np.array([cv.countNonZero(delta),cv.countNonZero(cv.threshold(delta,3,255,cv.THRESH_BINARY)[1])])*100/delta.size


def check(state,body,assemble):
    if state.get("media_revision",state["revision"])!=body["media"]:
        raise ValueError("The edit changed. Run the check again.")
    project=body["project"]
    preset=temporal.project_settings(body["preset"])
    off=assemble(variant(state,project,dict(preset,enabled=False)),project)
    on=assemble(variant(state,project,dict(preset,enabled=True)),project)
    rows=[]
    previous=None
    count=0
    local=0
    for (_,m,r,offset,p),(_,filtered,_,_,_) in zip(off,on):
        for pos,raw,processed in zip(p["positions"],e.picture_refs(m,p),e.picture_refs(filtered,p)):
            frames=[]
            for meta,ref in ((m,raw),(filtered,processed)):
                frames.append(e.output_frame(meta,r,ref))
            if "denoise" in m.get("effects",{}).get(str(pos),{}):local+=1
            count+=1
            number=offset+pos+1
            if previous:
                last,old_slot,pair=previous
                before,after=[changes(a,b).round(5).tolist() for a,b in zip(pair,frames)]
                rows.append({"from":last,"to":number,"seam":old_slot!=offset,"before":before,"after":after})
            previous=(number,offset,frames)
    if not rows:raise ValueError("Comparison needs two visible frames")
    means={k:np.mean([row[k] for row in rows],axis=0).round(5).tolist() for k in ("before","after")}
    return dict(frames=count,overrides=local,threshold=3,rows=rows,preset=preset,**means)
