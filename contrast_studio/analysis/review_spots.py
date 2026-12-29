"""Machine-readable review candidates in output pixel coordinates. No semantic guesses."""
from functools import lru_cache

from contrast_studio.media import engine as e
from contrast_studio.analysis import frame_compare
from contrast_studio.analysis import motion_analysis

cv,np=e.cv2,e.np


def strongest(field,valid,limit,scale):
    selected=(field>limit)&valid
    if selected.sum()<16:return None
    joined=cv.morphologyEx(selected.astype(np.uint8),cv.MORPH_CLOSE,np.ones((5,5),np.uint8))
    count,labels,stats,_=cv.connectedComponentsWithStats(joined)
    pixels=np.bincount(labels[selected],minlength=count)
    totals=np.bincount(labels[selected],weights=field[selected],minlength=count)
    scores=np.where(pixels>=16,totals/np.sqrt(np.maximum(1,pixels)),0)
    scores[0]=0
    k=int(scores.argmax())
    if not scores[k]:return None
    box=[round(float(v)/scale) for v in stats[k,:4]]
    return dict(box=box,pixels=int(pixels[k]),value=round(float(totals[k]/pixels[k]),2),
                score=float(scores[k]))


def motion_spot(row,w,h):
    vectors=row.get("vectors",[])
    if not vectors:return None
    xy=np.array(vectors)*np.tile([w,h],3)
    x,y,u,v,dx,dy=xy[0]
    distance=float(np.hypot(u-dx,v-dy))
    if distance<max(2,w/180):return None
    near=np.linalg.norm(xy[:,:2]-[x,y],axis=1)<.12*w
    extent=max(12,round(w*.065))
    l,t=max(0,round(x)-extent),max(0,round(y)-extent)
    r,b=min(w,round(x)+extent),min(h,round(y)+extent)
    return dict(box=[l,t,r-l,b-t],value=round(distance,2),score=distance,
                origin=[round(x),round(y)],predicted=[round(float(u),2),round(float(v),2)],
                measured=[round(float(dx),2),round(float(dy),2)],nearby=int(near.sum()))


def shortlist(rows,loop):
    found=[]
    for kind in ("motion","brighter","darker","chroma","edges","residual","delta"):
        strengths=[row["regions"].get(kind,{}).get("score",0) for row in rows]
        candidates=[]
        for i,row in enumerate(rows):
            if not strengths[i]:continue
            neighbors={(i+j)%len(rows) for j in range(-4,5) if loop or 0<=i+j<len(rows)}-{i}
            typical=float(np.median([strengths[j] for j in neighbors])) if neighbors else 0
            floor={"motion":3,"edges":4,"chroma":15}.get(kind,20)
            priority=strengths[i]/(typical+floor)
            if priority>=1.15:candidates.append((priority,i))
        picks=[]
        for score,i in sorted(candidates,reverse=True):
            if any(abs(i-j)<=2 or loop and len(rows)-abs(i-j)<=2 for j in picks):continue
            picks.append(i)
            found.append(dict(index=i,kind=kind,priority=round(score,2)))
            if len(picks)==4:break
    return sorted(found,key=lambda f:-f["priority"])


def analyse(parts,loop=False,extra=None):
    entries=[]
    for slot,m,r,offset,p in parts:
        ends=p["times"][1:]+[p["duration"]]
        for pos,ref,start,end in zip(p["positions"],e.picture_refs(m,p),p["times"],ends):
            entries.append((offset+pos+1,slot,pos,m,r,ref,end-start))
    if len(entries)<2:return {"frames":len(entries),"rows":[],"findings":[]}
    w,h=e.output_size(entries[0][3])
    scale=min(1.,360/w)
    shape=round(w*scale),round(h*scale)
    if min(shape)<16:raise ValueError("Frame too small for motion analysis")
    @lru_cache(maxsize=10)
    def read(i):
        _,_,_,m,r,ref,_=entries[i]
        return cv.resize(e.output_frame(m,r,ref),shape,interpolation=cv.INTER_AREA)
    sequence=[("render",i,entry[-1],w) for i,entry in enumerate(entries)]
    rows=[]
    from contrast_studio.workspace import activity
    def observe(i):
        activity.checkpoint(i + 1, len(entries), 'Motion and image continuity')
        a,b=read((i-1)%len(entries)),read(i)
        _,_,valid,aligned,light,color,edges,_=frame_compare.registered_fields(a,b,scale)
        fields=(("brighter",light,4),("darker",-light,4),("chroma",color,3),
                ("edges",np.abs(edges),0),("residual",cv.absdiff(a,aligned).max(axis=2),8),
                ("delta",cv.absdiff(a,b).max(axis=2),8))
        regions={}
        for name,field,threshold in fields:
            item=strongest(field,np.ones_like(valid) if name=="delta" else valid,threshold,scale)
            if item:regions[name]=item
        rows.append({"from":entries[i-1][0],"to":entries[i][0],"coverage":round(100*float(valid.mean()),1),
                     "seam":i==0 or entries[i-1][1]!=entries[i][1],
                     "regions":regions,"neighbors":list(dict.fromkeys(entries[j%len(entries)][0]
                         for j in range(i-2,i+3) if loop or 0<=j<len(entries)))})
        if extra:rows[-1].update(extra(a,b))
    motion=motion_analysis.analyse(sequence,lambda _,j,width:read(j),{"lk","dis","importance","cv"},
                                   width=360,history=3,wrap=loop,observe=observe)
    for row,metrics in zip(rows,motion if loop else motion[1:]):
        spot=motion_spot(metrics,w,h)
        if spot:row["regions"]["motion"]=spot
        row["metrics"]={k:metrics[k] for k in ("importance","cv","dis","lk","points") if k in metrics}
    return dict(frames=len(entries),width=w,height=h,analysisWidth=shape[0],loop=loop,
                rows=rows,findings=shortlist(rows,loop))
