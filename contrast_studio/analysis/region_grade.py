"""Operator CLI for locating brightness steps and previewing or applying tracked corrections."""
import argparse
from copy import deepcopy
import json

from contrast_studio.review import drawing_review as dr
from contrast_studio.clients import studio

e = studio.e
cv, np = e.cv2, e.np


def scan(parts, target, loop):
    """Compare motion-aligned mid/high tones across the visible cut in a grid."""
    frames = dr.window(parts,target,1,loop)
    at = next(i for i,f in enumerate(frames) if f["number"]==target)
    if at == 0:
        return []
    clips = {s:(m,r) for s,m,r,_,_ in parts}
    def proxy(f):
        ref=e.picture_ref(clips[f["slot"]][0],f["pos"],f["source"])
        return cv.cvtColor(e.small(e.output_frame(*clips[f["slot"]],ref),360),cv.COLOR_BGR2GRAY)
    current,prev = proxy(frames[at]),proxy(frames[at-1])
    h,w=current.shape
    prev=cv.resize(prev,(w,h))
    flow=cv.DISOpticalFlow_create(cv.DISOPTICAL_FLOW_PRESET_FAST)
    forward=flow.calc(current,prev,None)
    reverse=flow.calc(prev,current,None)
    yy,xx=np.indices((h,w),np.float32)
    coords=np.dstack((xx,yy))+forward
    def warp(img):
        return cv.remap(img,coords,None,cv.INTER_LINEAR,borderMode=cv.BORDER_REFLECT101)
    valid=(np.linalg.norm(forward+warp(reverse),axis=2)<1.2)
    valid &= (coords[:,:,0]>=1)&(coords[:,:,0]<w-1)&(coords[:,:,1]>=1)&(coords[:,:,1]<h-1)
    old=warp(cv.GaussianBlur(prev,(0,0),1)).astype(float)
    new=cv.GaussianBlur(current,(0,0),1).astype(float)
    cells=[]
    for y in range(8):
        for x in range(5):
            sl=np.s_[h*y//8:h*(y+1)//8,w*x//5:w*(x+1)//5]
            a,b=old[sl],new[sl]
            mask=valid[sl] & (a>=max(16,np.percentile(a,65))) & (b>8) & (np.maximum(a,b)<240)
            if mask.sum()<max(32, .08*a.size):
                continue
            ratio=np.median((b[mask]+.1)/(a[mask]+.1))
            cells.append({"rect":[x/5,y/8,.2,.125],"jump_pct":round(100*(float(ratio)-1),2),
                          "samples":int(mask.sum())})
    return sorted(cells,key=lambda v:-abs(v["jump_pct"]))


def propose(parts, target, count, rect, loop, feather):
    if not 1<=count<=10 or not 0<feather<=1:
        raise ValueError("Edit length must be 1 to 10 frames and feather must be 0 to 1.")
    frames=dr.window(parts,target,count+1,loop)
    at=next(i for i,f in enumerate(frames) if f["number"]==target)
    if at<1 or at+count>=len(frames):
        raise ValueError("Matching needs visible references on both sides.")
    frames=frames[at-1:at+count+1]
    rows=dr.measure(parts,frames,target,rect)["rows"]
    if any(row is None for row in rows):
        raise ValueError("Region lost. Refine the selection or shorten the range.")
    if min(min(r["light"],r["p90"]) for r in rows)<4:
        raise ValueError("Insufficient light to estimate exposure.")
    clips={s:(m,r) for s,m,r,_,_ in parts}
    times=np.cumsum([0.]+[f["time"] for f in frames[:-1]])
    updates=[]
    for i,(f,row) in enumerate(zip(frames[1:-1],rows[1:-1]),1):
        fraction=times[i]/times[-1]
        ratios=[((1-fraction)*rows[0][k]+fraction*rows[-1][k])/row[k] for k in ("light","p90")]
        # Bright detail can change contrast independently. Keep the mean between the anchors.
        bounds=sorted([rows[0]["light"]/row["light"],rows[-1]["light"]/row["light"]])
        gain=np.clip(np.sqrt(np.prod(ratios)),*bounds)
        gain=round(float(np.clip(gain,.92,1.08)),5)
        _,recipe=clips[f["slot"]]
        key=str(f["source"])
        image=None if f["base"] else recipe.get("art_frames",{}).get(key) or recipe["repairs"].get(key)
        mask=dict(rect=row["rect"],feather=feather,gain=gain,image=image or "base")
        updates.append((f,mask))
    # A recipe is keyed by source picture. Reject holds that would grade other exposures.
    for f,_ in updates:
        total=sum(src==f["source"] for s,m,r,_,p in parts if s==f["slot"] for src in p["indices"])
        if total!=1:
            raise ValueError("This image repeats on the timeline. Replace this exposure separately.")
    return frames,rows,updates


def run(args):
    s=studio.state()
    if args.apply and (args.revision!=s["revision"] or args.rect is None or args.target is None):
        raise ValueError("Saving requires the current revision, target frame and region.")
    parts=studio.assembly_parts(s,args.project)
    loop=studio.projects.loop_enabled(s,args.project)
    if not args.rect:
        targets=[args.target] if args.target else [off+p["positions"][0]+1 for _,_,_,off,p in parts if p["positions"]]
        return {"revision":s["revision"],"cuts":[{"target":n,"tiles":scan(parts,n,loop)} for n in targets]}
    if not args.target:
        raise ValueError("Specify the first timeline frame to repair.")
    frames,rows,updates=propose(parts,args.target,args.count,args.rect,loop,args.feather)
    preview=deepcopy(parts)
    for f,mask in updates:
        _,m,r,_,_=next(part for part in preview if part[0]==f["slot"])
        masks=r.setdefault("region_grades",{}).setdefault(str(f["source"]),[])
        if any(v["image"]==mask["image"] and np.allclose(v["rect"],mask["rect"],atol=.005) for v in masks):
            raise ValueError("This image already has a change in the same region.")
        masks.append(mask)
        e.validate(m,r)
    new=dr.measure(preview,frames,args.target,args.rect)["rows"]
    if any(r is None for r in new):
        raise ValueError("Region tracking failed after the trial edit.")
    def residual(samples,field):
        t=np.cumsum([0.]+[f["time"] for f in frames[:-1]])
        expected=np.interp(t,[0,t[-1]],[rows[0][field],rows[-1][field]])
        return float(np.mean(np.abs(np.array([v[field] for v in samples])[1:-1]/expected[1:-1]-1)))
    scores={field:[residual(rows,field),residual(new,field)] for field in ("light","p90")}
    if args.apply:
        if any(after>before+.001 for before,after in scores.values()) or sum(b-a for a,b in scores.values())>=0:
            raise ValueError("The preview did not improve regional brightness. No changes were applied.")
        for key,m,r,_,_ in preview:
            if any(f["slot"]==key for f,_ in updates):
                studio.item(s,key)[1]["region_grades"]=r["region_grades"]
        for f,mask in updates:
            m,_=studio.item(s,f["slot"])
            layer="edits" if f["replaced"] else "base"
            comments=s.setdefault("frame_comments",{}).setdefault(f["slot"]+"/"+m["id"],{}).setdefault(layer,{})
            key=str(f["pos"])
            comments[key]=(comments.get(key,"")+"\n"+args.note+f". Regional brightness {(mask['gain']-1)*100:+.1f}%.").strip()
        studio.commit(s,args.note)
    return {"revision":s["revision"],"before":[r["light"] for r in rows],"after":[r["light"] for r in new],
            "p90_before":[r["p90"] for r in rows],"p90_after":[r["p90"] for r in new],
            "frames":[{"number":f["number"],"gain":mask["gain"]} for f,mask in updates],"residual":scores}


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project")
    parser.add_argument("--target",type=int,help="1-based timeline position, defaults to all clip entrances for scan")
    parser.add_argument("--rect",type=float,nargs=4,metavar=("X","Y","W","H"))
    parser.add_argument("--count",type=int,default=2)
    parser.add_argument("--feather",type=float,default=.4)
    parser.add_argument("--apply",action="store_true")
    parser.add_argument("--revision",type=int)
    parser.add_argument("--note",default="Local brightness correction at transition")
    args=parser.parse_args()
    try:
        if args.apply:
            with studio.writer():
                result=run(args)
        else:
            result=run(args)
        print(json.dumps(result,ensure_ascii=False,indent=2))
    except ValueError as err:
        parser.exit(1,str(err)+"\n")
