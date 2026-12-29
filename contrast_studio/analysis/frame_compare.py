"""Spatial diagnostics on a pair of drawings. No project edits or disk cache."""
import base64

from contrast_studio.media import engine as e
from contrast_studio.analysis import motion_analysis
from contrast_studio.analysis import pixel_audit
from contrast_studio.timeline import projects

cv,np=e.cv2,e.np
MINT=(182,234,79)
ORANGE=(67,146,255)
BLUE=(255,169,74)
PINK=(207,101,255)


def read_pair(state,body,item,metadata,preview=None):
    points=body.get("points")
    if not isinstance(points,list) or not 2<=len(points)<=5:
        raise ValueError("Choose a pair of frames")
    resources=projects.resources(state)
    cache={}
    def read(point):
        key=point["key"]
        if key not in state["slots"] and key not in state.get("takes",{}):
            raise ValueError("Clip unavailable")
        i=int(point["i"])
        if "preview" in point:
            if not preview:raise ValueError("Preview unavailable")
            return preview(state,point)
        asset=point.get("asset")
        if asset:
            kind=resources.get(asset,{}).get("kind")
            if kind=="video":return e.frame(metadata(asset),e.BASE_RECIPE,i,0,True)
            if kind=="art":return e.image_read(e.DATA/"images"/(asset+".png"))
            raise ValueError("Image unavailable")
        if key not in cache:cache[key]=item(state,key)
        meta,recipe=cache[key]
        pos=int(point.get("pos",i))
        if not 0<=pos<meta["count"]:raise ValueError("Position outside clip")
        if point.get("raw"):return e.frame(meta,recipe,i,0,True)
        if point.get("layer") in ("base","edits"):
            return e.frame({**meta,"edits_off":point["layer"]=="base"},recipe,i)
        if body.get("timing"):
            plan=e.plan(meta,recipe,include_muted=True)
            i=dict(zip(plan["positions"],plan["indices"])).get(pos,pos)
        return e.output_frame(meta,recipe,e.picture_ref(meta,pos,i))
    if body.get("timing"):
        projects.edit_timeline(state,{**body["timing"],"op":"timing"},metadata)
    frames=[read(point) for point in points]
    times=[max(.001,min(10.,float(point.get("duration",1)))) for point in points]
    return analyse(frames,times,body.get("sensitivity","normal"),body.get("overlay") is True,body.get("thresholds",{}))


def encoded(img,ext=".jpg"):
    return base64.b64encode(e.encode(img,ext)).decode("ascii")


def tracking(frames,times):
    entries=[("pair",i,t,im.shape[1]) for i,(im,t) in enumerate(zip(frames,times))]
    return motion_analysis.analyse(entries,lambda _,i,w:e.small(frames[i],w),{"lk"},
                                   width=360,history=3,wrap=False,last_only=True)[0]


def arrow(img,x,y,dx,dy,color,scale):
    start=round(x),round(y)
    end=round(x+dx*scale),round(y+dy*scale)
    if start==end:return
    cv.arrowedLine(img,start,end,(8,14,20,255),4,cv.LINE_AA,tipLength=.3)
    cv.arrowedLine(img,start,end,(*color,255),2,cv.LINE_AA,tipLength=.3)


def registered_fields(a,b,scale=1.,factor=1.,radius=None):
    """Compare B against A at corresponding locations in A."""
    h,w=a.shape[:2]
    def gray(im):return cv.cvtColor(im,cv.COLOR_BGR2GRAY)
    ga,gb=gray(a),gray(b)
    detector=pixel_audit.Detector((h,w),5)
    coords,valid=detector.correspondence(gb,ga)
    aligned=cv.remap(b,coords,None,cv.INTER_LINEAR,borderMode=cv.BORDER_REFLECT101)
    def smooth(im):return cv.GaussianBlur(im,(0,0),1.25)
    old,new=smooth(a),smooth(aligned)
    light=gray(new).astype(np.int16)-gray(old)
    def chroma(im):
        return cv.cvtColor(im,cv.COLOR_BGR2LAB)[:,:,1:].astype(np.float32)
    color=np.linalg.norm(chroma(new)-chroma(old),axis=2)
    # Detect edges before warping so interpolating a colour image cannot erase a thin line.
    def edges(im):return cv.Canny(smooth(im),32,74,L2gradient=True)
    old=edges(ga)
    new=cv.remap(edges(gb),coords,None,cv.INTER_NEAREST,borderMode=cv.BORDER_REFLECT101)
    if radius is None:radius=max(1,round(2*factor*scale))
    kernel=cv.getStructuringElement(cv.MORPH_ELLIPSE,(2*radius+1,)*2)
    added=(new>0)&(cv.dilate(old,kernel)==0)
    removed=(old>0)&(cv.dilate(new,kernel)==0)
    return ga,coords-detector.grid,valid,aligned,light,color,added.astype(np.int8)-removed,radius


def comparison_limits(values,factor,scale):
    limits=dict(residual=8*factor,light=4*factor,chroma=3*factor,flow=.35*factor,
                prediction=0,edges=max(1,round(2*factor*scale)))
    maxima=dict(residual=255,light=255,chroma=361,flow=100,prediction=100,edges=32)
    if not isinstance(values,dict):raise ValueError("Use numeric comparison thresholds")
    for kind,value in values.items():
        if (kind not in maxima or type(value) not in (int,float) or not 0<=value<=maxima[kind]
                or kind in ("edges","light","residual") and value!=int(value)):
            raise ValueError("Invalid comparison threshold")
        limits[kind]=int(value) if kind=="edges" else value
    return limits


def analyse(frames,times=None,sensitivity="normal",overlay=False,thresholds=None):
    """Register B to A. Distances use A pixels. Only tested pixels count in area statistics."""
    factor={"fine":.5,"normal":1.,"strong":2.}.get(sensitivity)
    if not factor:raise ValueError("Unknown sensitivity level")
    a,b=frames[-2:]
    height,width=a.shape[:2]
    if min(height,width)<16:raise ValueError("Image too small")
    scale=min(1.,960/width,1440/height)
    w,h=round(width*scale),round(height*scale)
    if min(w,h)<16:raise ValueError("Image too narrow")
    def resize(image):
        return cv.resize(image,(w,h),interpolation=cv.INTER_AREA)
    limits=comparison_limits({} if thresholds is None else thresholds,factor,scale)
    a,b=resize(a),resize(b)
    ga,flow,valid,aligned,light,color,edge_changes,radius=registered_fields(a,b,radius=limits["edges"])
    base=np.zeros((h,w,4),np.uint8) if overlay else cv.cvtColor(cv.convertScaleAbs(ga,alpha=.64,beta=9),cv.COLOR_GRAY2BGR)
    n=int(valid.sum())
    maps={}
    def save(name,img,**data):
        if overlay:
            # OpenCV antialiases BGRA over transparent black. PNG stores straight alpha.
            alpha=img[:,:,3]
            edge=(alpha>0)&(alpha<255)
            if edge.any():
                img[edge,:3]=np.minimum(255,np.rint(img[edge,:3]*255.0/alpha[edge,None]))
        maps[name]=dict(image=encoded(img,".png" if overlay else ".jpg"),**data)
    def field(name,delta,threshold,positive,negative=None):
        out=base.copy()
        changed=valid&(np.abs(delta)>threshold)
        out[changed,:3]=positive
        if overlay:out[changed,3]=255
        if negative is not None:out[changed&(delta<0),:3]=negative
        positive_count=int(np.sum(changed&(delta>0)))
        count=int(changed.sum())
        save(name,out,threshold=threshold,pixels=count,positive=positive_count,
             percent=round(100*count/n,3) if n else None)
    field("residual",cv.absdiff(a,aligned).max(axis=2),limits["residual"],ORANGE)
    field("light",light,limits["light"],ORANGE,BLUE)
    field("chroma",color,limits["chroma"],PINK)
    field("edges",edge_changes,0,MINT,ORANGE)
    maps["edges"]["radius"]=radius
    lengths=cv.magnitude(flow[:,:,0],flow[:,:,1])
    out=base.copy()
    step=max(14,round(w/19))
    vectors=[]
    for y in range(step//2,h,step):
        for x in range(step//2,w,step):
            if valid[y,x] and lengths[y,x]>limits["flow"]*scale:
                vectors.append((x,y,*flow[y,x]))
    p95=float(np.percentile(lengths[valid],95)) if n else 0
    gain=min(10,max(.2,step*.78/max(.1,p95)))
    for v in vectors:arrow(out,*v,MINT,gain)
    save("flow",out,p95=round(p95/scale,2),gain=round(gain,2),count=len(vectors),threshold=limits["flow"])
    if len(frames)>2:
        history=tracking(frames,times or [1]*len(frames))
        if history.get("vectors"):
            out=base.copy()
            vectors=np.array(history["vectors"])*np.tile([w,h],3)
            peak=np.max(np.linalg.norm(vectors[:,2:].reshape(-1,2),axis=1))
            gain=min(12,max(.25,w*.13/max(peak,.1)))
            errors=np.linalg.norm(vectors[:,2:4]-vectors[:,4:6],axis=1)/scale
            shown=vectors[errors>=limits["prediction"]]
            for x,y,u,v,dx,dy in shown:
                arrow(out,x,y,u,v,ORANGE,gain)
                arrow(out,x,y,dx,dy,MINT,gain)
                cv.circle(out,(round(x),round(y)),3,(242,245,251,255),-1)
            save("prediction",out,lk=history["lk"],points=history["points"],
                 gain=round(gain,2),history=len(frames)-2,count=len(shown),threshold=limits["prediction"])
    return dict(maps=maps,coverage=round(100*n/(h*w),2),tested=n,scale=scale,
                invalid=encoded((~valid).astype(np.uint8)*255,".png"))
