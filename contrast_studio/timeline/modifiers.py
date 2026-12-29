"""Masks in output coordinates, tracked contours and signed colour correction maps."""
import hashlib
from bisect import bisect_right
import re
from collections import OrderedDict
from functools import lru_cache
from threading import RLock

from contrast_studio.media import engine as e

cv,np=e.cv2,e.np
BORDERS={"mirror":cv.BORDER_REFLECT_101,"edge":cv.BORDER_REPLICATE,"black":cv.BORDER_CONSTANT,"transparent":cv.BORDER_CONSTANT}
_drafts=OrderedDict()
_lock=RLock()


def unpack_shape(values):
    return dict(points=[values[i:i+2] for i in range(0,len(values),6)],
                handles=[values[i+2:i+6] for i in range(0,len(values),6)])


def validate_mask_keys(opts,result,count):
    from contrast_studio.timeline.keyframes import EASING
    for name in ("shape_keys","feather_keys"):
        if name not in opts:continue
        keys=opts[name]
        if not isinstance(keys,list) or not 1<=len(keys)<=count or name=="shape_keys" and result.get("track"):
            raise ValueError("Check mask keys")
        prev=-1
        for key in keys:
            if (not isinstance(key,dict) or set(key)!={"at","values","ease"} or type(key["at"])!=int
                    or not prev<key["at"]<count or prev<0 and key["at"]!=0
                    or not isinstance(key["ease"],str) or key["ease"] not in EASING
                    or not isinstance(key["values"],list)):
                raise ValueError("Check mask key order and interpolation")
            values=key["values"]
            if name=="shape_keys":
                if len(values)!=6*len(result["mask"]["points"]):raise ValueError("The contour point count changed")
                e.mask_geometry(unpack_shape(values))
            else:
                if len(values)!=1:raise ValueError("Invalid feather key")
                e.mask_geometry({"feather":values[0]})
            prev=key["at"]
        result[name]=keys
    if "shape_keys" in result:result["mask"].update(unpack_shape(result["shape_keys"][0]["values"]))
    if "feather_keys" in result:result["mask"]["feather"]=result["feather_keys"][0]["values"][0]


def mask_sample(keys,at):
    from contrast_studio.timeline.keyframes import sample
    i=max(0,bisect_right(keys,at,key=lambda k:k["at"])-1)
    span=keys[i:i+2]
    return sample([k["at"] for k in span],span,at)


def validate_options(kind,opts,count):
    if not isinstance(opts,dict):raise ValueError("Invalid modifier settings")
    result={}
    if kind=="denoise":
        if "lane" in opts or "lane_track" in opts:
            raise ValueError("Noise reduction applies to the edit or a masked region")
        method=opts.get("method","anchor")
        anchor=opts.get("anchor",0)
        if method not in ("previous","anchor","ffmpeg"):raise ValueError("Choose a noise reduction method")
        if type(anchor)!=int or not 0<=anchor<count:raise ValueError("Choose a reference frame inside the bracket")
        result.update(method=method,anchor=anchor)
        for flag,default in (("protect",True),("trend",True),("loop",False)):
            if type(opts.get(flag,default))!=bool:raise ValueError("Check noise reduction settings")
            result[flag]=opts.get(flag,default)
    if "lane" in opts:
        if type(opts["lane"]) not in (int,str):raise ValueError("Invalid track")
        result["lane"]=opts["lane"]
    if "lane_track" in opts:
        lanes=opts["lane_track"]
        if not isinstance(lanes,list) or len(lanes)!=count or any(v is not None and type(v) not in (int,str) for v in lanes):
            raise ValueError("Invalid track link")
        result["lane_track"]=lanes
    if kind=="opacity":
        target=opts.get("target","overlay")
        if target not in ("overlay","frame"):raise ValueError("Choose a blending region")
        result["target"]=target
    if kind=="crop":
        border=opts.get("border","edge")
        if border not in BORDERS:raise ValueError("Unknown edge mode")
        result["border"]=border
    if kind=="lightmap":
        ident=opts.get("map","")
        if not isinstance(ident,str) or not re.fullmatch("[a-f0-9]{64}",ident):
            raise ValueError("Calculate a color map first")
        result["map"]=ident
        result["label"]=str(opts.get("label",""))[:100]
    validate_contour(opts,result,count)
    extra=opts.get("extra_masks",[])
    if not isinstance(extra,list) or extra and "mask" not in result:
        raise ValueError("Additional masks require a first contour")
    for entry in extra:
        if not isinstance(entry,dict) or not entry.get("mask") or entry.get("mode") not in ("add","subtract","intersect"):
            raise ValueError("Check the contour and mask operation")
        contour={"mode":entry["mode"]}
        validate_contour(entry,contour,count)
        result.setdefault("extra_masks",[]).append(contour)
    return result


def validate_contour(opts,result,count):
    if opts.get("mask"):
        mask=e.mask_geometry(opts["mask"])
        if not mask["points"]:raise ValueError("Close the mask contour")
        result["mask"]=mask
        result["invert"]=opts.get("invert") is True
        tracks=opts.get("track",{})
        if not isinstance(tracks,dict):raise ValueError("Check mask tracking")
        for offset,points in tracks.items():
            if (not isinstance(offset,str) or not offset.isdecimal() or not 0<=int(offset)<count
                    or not isinstance(points,list) or len(points)!=len(mask["points"])):
                raise ValueError("Invalid mask position")
            e.mask_geometry({"points":points})
        if tracks:result["track"]=tracks
        validate_mask_keys(opts,result,count)
    elif "shape_keys" in opts or "feather_keys" in opts:
        raise ValueError("Keys require a mask contour")


def at_frame(options,at):
    opts={k:v for k,v in options.items() if k not in ("track","label","lane_track","shape_keys","feather_keys")}
    if options.get("extra_masks"):
        opts["extra_masks"]=[at_frame(item,at) for item in options["extra_masks"]]
    if "lane_track" in options:opts["lane"]=options["lane_track"][at]
    track=options.get("track",{})
    points=track.get(str(at))
    if track and not points:
        points=track[min(track,key=lambda i:(abs(int(i)-at),int(i)))]
    if points:opts["mask"]={**opts["mask"],"points":points}
    if options.get("shape_keys"):
        opts["mask"]={**opts["mask"],**unpack_shape(mask_sample(options["shape_keys"],at))}
    if options.get("feather_keys"):
        opts["mask"]={**opts["mask"],"feather":mask_sample(options["feather_keys"],at)[0]}
    return opts


def matte(w,h,opts,source_width):
    mask=e.patch_matte(w,h,opts["mask"],source_width)
    if opts.get("invert"):mask=255-mask
    for child in opts.get("extra_masks",[]):
        region=e.patch_matte(w,h,child["mask"],source_width)
        if child.get("invert"):region=255-region
        if child["mode"]=="add":mask=cv.max(mask,region)
        elif child["mode"]=="intersect":mask=cv.min(mask,region)
        else:mask=cv.min(mask,255-region)
    return mask


def blend(original,result,opts,source_width,amount=1.):
    if not amount:return original
    if "mask" not in opts:
        if amount==1:return result
        return cv.addWeighted(original,1-amount,result,amount,0)
    h,w=original.shape[:2]
    mask=matte(w,h,opts,source_width)
    if original.ndim==2:return original+(result-original)*(mask.astype(np.float32)*(amount/255))
    alpha=mask.astype(np.float32)[:,:,None]*(amount/255)
    return np.rint(original+(result.astype(np.float32)-original)*alpha).clip(0,255).astype(np.uint8)


def build_map(base,reference,radius):
    if type(radius) not in (float,int) or not 2<=radius<=128:
        raise ValueError("Map radius must be 2 to 128 pixels")
    if base.shape!=reference.shape:raise ValueError("Choose frames of the same size")
    h,w=base.shape[:2]
    a,b=[cv.cvtColor(img,cv.COLOR_BGR2GRAY) for img in (base,reference)]
    flow=cv.DISOpticalFlow_create(cv.DISOPTICAL_FLOW_PRESET_MEDIUM)
    f=flow.calc(a,b,None)
    back=flow.calc(b,a,None)
    xy=np.dstack(np.indices((h,w),np.float32)[::-1])+f
    aligned=cv.remap(reference,xy,None,cv.INTER_LINEAR,borderMode=cv.BORDER_REFLECT_101)
    error=np.linalg.norm(f+cv.remap(back,xy,None,cv.INTER_LINEAR),axis=2)
    delta=aligned.astype(np.float32)-base
    # Reject occlusions and edges with strong drawing changes before smoothing.
    weight=(error<1.5)*np.clip(1-np.max(np.abs(delta),axis=2)/64,0,1)
    valid=float((weight>.1).mean())
    if valid<.3:raise ValueError("Not enough matches. Choose a more similar pose.")
    support=cv.GaussianBlur(weight,(0,0),radius)
    smooth=cv.GaussianBlur(delta*weight[:,:,None],(0,0),radius)
    field=(smooth/np.maximum(support[:,:,None],.22)).clip(-32,32)
    ok,png=cv.imencode(".png",np.rint(field*256+32768).astype(np.uint16))
    if not ok:raise ValueError("Map encoding failed")
    ident=hashlib.sha256(png).hexdigest()
    with _lock:
        _drafts[ident]=png.tobytes()
        if len(_drafts)>8:_drafts.popitem(last=False)
    return {"map":ident,"coverage":round(valid*100)}


def _file(ident):
    if not re.fullmatch("[a-f0-9]{64}",ident):raise ValueError("Invalid map key")
    return e.DATA/"color_maps"/(ident+".png")


def persist_map(ident):
    path=_file(ident)
    with _lock:
        if path.is_file():return
        if ident not in _drafts:raise ValueError("Recalculate the map")
        path.parent.mkdir(parents=True,exist_ok=True)
        path.write_bytes(_drafts[ident])


@lru_cache(maxsize=4)
def _read_map(ident):
    with _lock:
        data=_drafts.get(ident)
        if data is None:data=_file(ident).read_bytes()
    pixels=cv.imdecode(np.frombuffer(data,np.uint8),cv.IMREAD_UNCHANGED)
    return (pixels.astype(np.float32)-32768)/256


def apply_map(img,ident,strength):
    delta=_read_map(ident)
    if delta.shape!=img.shape:delta=cv.resize(delta,img.shape[1::-1],interpolation=cv.INTER_LINEAR)
    return np.rint(img+delta*(strength/100)).clip(0,255).astype(np.uint8)


def track_step(old,new,mask):
    """Track only reliable features inside the contour and reject bad extrapolation."""
    h,w=old.shape
    if new.shape!=old.shape:return None
    matte=e.patch_matte(w,h,{**mask,"feather":0},w)
    points=cv.goodFeaturesToTrack(old,140,.01,4,mask=matte)
    if points is None or len(points)<4:return None
    dst,ok,_=cv.calcOpticalFlowPyrLK(old,new,points,None)
    back,valid,_=cv.calcOpticalFlowPyrLK(new,old,dst,None)
    good=(ok[:,0]>0)&(valid[:,0]>0)&(np.linalg.norm(back[:,0]-points[:,0],axis=1)<1)
    if good.sum()<4:return None
    matrix,inliers=cv.estimateAffinePartial2D(points[good],dst[good],ransacReprojThreshold=2)
    if matrix is None or inliers.sum()<max(4,.4*len(points)):return None
    if not .75<np.linalg.norm(matrix[:,0])<1.33:return None
    size=np.array([w-1,h-1])
    coords=(np.asarray(mask["points"])*size@matrix[:,:2].T+matrix[:,2])/size
    if coords.min()<-.02 or coords.max()>1.02:return None
    return np.clip(coords,0,1).round(6).tolist()


def track(frames,at,mask,read):
    mask=e.mask_geometry(mask)
    if not mask["points"] or not 0<=at<len(frames) or not frames[at]:
        raise ValueError("Choose a contour and a visible reference frame")
    def gray(i):
        image=read(frames[i])
        return cv.cvtColor(e.small(image,640),cv.COLOR_BGR2GRAY)
    anchor=gray(at)
    track={str(at):mask["points"]}
    stops=[]
    for step in (1,-1):
        prev,points=anchor,mask["points"]
        for i in range(at+step,len(frames) if step==1 else -1,step):
            if not frames[i]:continue
            current=gray(i)
            points=track_step(prev,current,{**mask,"points":points})
            if points is None:
                stops.append(i)
                break
            track[str(i)]=points
            prev=current
    return {"track":track,"stops":stops}
