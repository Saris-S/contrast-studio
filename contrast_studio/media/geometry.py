"""Inverse image coordinates. Corner order TL, TR, BR, BL. All offsets are canvas percentages."""
import math
from contrast_studio.media.vision import cv2 as cv, np

EXTRA = [
    ["Width",10,500,100,"%"],["Height",10,500,100,"%"],
    ["Pivot X",-100,200,50,"%"],["Pivot Y",-100,200,50,"%"],
    ["Skew X",-60,60,0,"°"],["Skew Y",-60,60,0,"°"],
    *[[side,0,95,0,"%"] for side in ("Left","Top","Right","Bottom")],
    *[[corner+" "+axis,-100,100,0,"%"] for corner in ("TL","TR","BR","BL") for axis in ("X","Y")]]
DEFAULT = [100,50,50,0]+[f[3] for f in EXTRA]
UNIT = np.array([[0,0],[1,0],[1,1],[0,1]],np.float32)


def quad(values,w,h):
    z,x,y,angle,sx,sy,px,py,kx,ky,l,t,r,b,*offsets = values+DEFAULT[len(values):]
    size = np.array([w,h])
    points = UNIT*[100-l-r,100-t-b]+[l,t]
    points = (points-50)*size/[sx,sy]*(100/z)
    points = points @ np.array([[1,math.tan(math.radians(ky))],[math.tan(math.radians(kx)),1]])
    pivot = (np.array([px,py])-50)*size/100
    c,s = math.cos(math.radians(angle)),math.sin(math.radians(angle))
    points = (points-pivot) @ np.array([[c,s],[-s,c]]) + pivot
    points += (np.array([x,y])+np.reshape(offsets,(4,2)))*size/100
    points = points.astype(np.float32)
    if l+r>=100 or t+b>=100 or not cv.isContourConvex(points) or cv.contourArea(points,oriented=True)<w*h*.00001:
        raise ValueError("Box corners cross or the region is too small")
    return points


def warp(img,values,border):
    h,w=img.shape[:2]
    opts=cv.INTER_CUBIC | cv.WARP_INVERSE_MAP
    if values[4:]==DEFAULT[4:] or len(values)<=4:
        zoom,x,y=values[:3]
        angle=math.radians(values[3]) if len(values)>3 else 0
        scale=100/zoom
        a,b=math.cos(angle)*scale,math.sin(angle)*scale
        matrix=np.array([[a,-b,w*x/100-.5-((w-1)*a-(h-1)*b)/2],
                         [b,a,h*y/100-.5-((w-1)*b+(h-1)*a)/2]],dtype=np.float64)
        return cv.warpAffine(img,matrix,(w,h),flags=opts,borderMode=border)
    src=quad(values,w,h)-.5
    matrix=cv.getPerspectiveTransform(UNIT*np.array([w,h],np.float32)-.5,src)
    return cv.warpPerspective(img,matrix,(w,h),flags=opts,borderMode=border)


def region_mask(shape,region):
    h,w=shape[:2]
    mask=np.full((h,w),255,np.uint8)
    if region is None:return mask
    if (not isinstance(region,dict) or not {"rect","points"}.intersection(region)
            or set(region)-{"id","rect","points","invert"} or type(region.get("invert",False))!=bool):
        raise ValueError("Provide rect or points for the region. Check field names")
    if "rect" in region:
        if not isinstance(region["rect"],(tuple,list)) or len(region["rect"])!=4 or not all(
                type(v) in (int,float) and math.isfinite(v) for v in region["rect"]):
            raise ValueError("A rectangle needs four numbers")
        x,y,a,b=region["rect"]
        if min(x,y)<0 or min(a,b)<=0 or x+a>1.00001 or y+b>1.00001:
            raise ValueError("Region must lie inside the frame")
        mask[:]=0
        mask[round(y*h):round((y+b)*h),round(x*w):round((x+a)*w)]=255
    if "points" in region:
        pts=np.asarray(region["points"],np.float64)
        if pts.ndim!=2 or pts.shape[1]!=2 or not 3<=len(pts)<=512 or not np.all((pts>=0)&(pts<=1)):
            raise ValueError("Check region contour")
        polygon=np.zeros_like(mask)
        cv.fillPoly(polygon,[np.rint(pts*[w,h]).astype(np.int32)],255)
        mask &= polygon
    if region.get("invert"):mask=255-mask
    if not mask.any():raise ValueError("Empty region")
    return mask


def measure(a,b,region=None,perspective=False,*,support=None):
    """Match reference A into source B, with forward/backward rejection and spatial support checks."""
    h,w=a.shape[:2]
    if b.shape[:2]!=(h,w):b=cv.resize(b,(w,h))
    a,b=[cv.cvtColor(im,cv.COLOR_BGR2GRAY) for im in (a,b)]
    mask=region_mask(a.shape,region) if support is None else support
    pts=cv.goodFeaturesToTrack(a,450,.008,max(4,w/70),mask=mask)
    failed=dict(reliable=False,reason="Not enough stable points")
    if pts is None or len(pts)<8:return failed
    q,status,_=cv.calcOpticalFlowPyrLK(a,b,pts,None)
    back,status2,_=cv.calcOpticalFlowPyrLK(b,a,q,None)
    keep=(status & status2).ravel().astype(bool)&(np.linalg.norm(back-pts,axis=2).ravel()<1.25)
    p,q=pts[keep,0],q[keep,0]
    if len(p)<8:return failed
    affine,inliers=cv.estimateAffinePartial2D(p,q,method=cv.RANSAC,ransacReprojThreshold=1.6)
    if affine is None:return failed
    good=inliers.ravel().astype(bool)
    u,v=affine[0,0],affine[1,0]
    dx,dy=affine@np.array([(w-1)/2,(h-1)/2,1])-[(w-1)/2,(h-1)/2]
    factor=math.hypot(u,v)
    if not .25<factor<4:return failed
    angle=math.degrees(math.atan2(v,u))
    values=[100/factor,50+100*dx/w,50+100*dy/h,angle]+DEFAULT[4:]
    coverage=cv.contourArea(cv.convexHull(p[good]))/cv.countNonZero(mask)
    support=int(good.sum())
    reliable=support>=8 and support>=len(p)*.5 and coverage>.08
    model="similarity"
    residual=np.linalg.norm(q-cv.transform(p[:,None],affine)[:,0],axis=1)
    deviation=0.
    if reliable and support>=20 and coverage>.24:
        matrix,ins=cv.findHomography(p,q,cv.RANSAC,1.6)
        if matrix is not None and ins.sum()>=support*.9:
            bounds=UNIT*np.array([w,h],np.float32)-.5
            corners=cv.perspectiveTransform(bounds[:,None],matrix)[:,0]
            offsets=(corners-cv.transform(bounds[:,None],affine)[:,0])/[w,h]*100
            deviation=float(np.max(np.abs(offsets)))
            if perspective and deviation<15 and cv.isContourConvex(corners):
                values[14:]=offsets.ravel().tolist()
                model="perspective"
    return dict(reliable=reliable,points=support,tracked=len(p),coverage=round(100*coverage,2),
                dx=round(float(dx),3),dy=round(float(dy),3),scale=round(factor,6),angle=round(angle,4),
                perspectivePct=round(deviation,3),residual90=round(float(np.percentile(residual,90)),3),
                model=model,values=values if reliable else None)
