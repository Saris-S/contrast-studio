"""Full-resolution light and texture checks for a rendered video or visible edit sequence."""
import argparse
from pathlib import Path
from time import perf_counter

from contrast_studio.media import engine as e
from contrast_studio.analysis import texture

cv, np = e.cv2, e.np
VERSION = 2


class Detector:
    def __init__(self, shape, percent, min_pixels=None):
        h,w=shape
        self.percent=percent
        self.min_pixels=min_pixels if min_pixels is not None else max(16,round(w*h*.0001))
        self.sigma=max(.65,w/360)
        self.fb=max(.8,1.2*w/360)
        # Pool only within a few pixels; a feature may cross any screen coordinate.
        self.radius=max(1,round(w/240))
        y,x=np.indices(shape,np.float32)
        self.grid=np.dstack((x,y))
        self.flow=cv.DISOpticalFlow_create(cv.DISOPTICAL_FLOW_PRESET_FAST)

    def correspondence(self, old, new):
        """Map pixels in new to old and check the round trip in both directions."""
        h,w=new.shape
        if np.array_equal(old,new):
            return self.grid,np.ones(new.shape,bool)
        if min(w,h)<16:
            return self.grid,np.zeros(new.shape,bool)
        forward=self.flow.calc(new,old,None)
        backward=self.flow.calc(old,new,None)
        coords=self.grid+forward
        def warp(im):
            return cv.remap(im,coords,None,cv.INTER_LINEAR,borderMode=cv.BORDER_REFLECT101)
        back=forward+warp(backward)
        valid=np.sum(back*back,axis=2)<self.fb**2
        x,y=coords[:,:,0],coords[:,:,1]
        valid &= (x>=1)&(x<w-1)&(y>=1)&(y<h-1)
        return coords,valid

    def aligned_luminance(self, old, new):
        if np.array_equal(old,new):
            return None,None,(new>=16)&(new<240)
        if min(new.shape)<16:
            return None,None,np.zeros(new.shape,bool)
        coords,valid=self.correspondence(old,new)
        def warp(im):
            return cv.remap(im,coords,None,cv.INTER_LINEAR,borderMode=cv.BORDER_REFLECT101)
        ref=warp(cv.GaussianBlur(old,(0,0),self.sigma)).astype(np.float32)
        cur=cv.GaussianBlur(new,(0,0),self.sigma).astype(np.float32)
        valid &= (ref>=16)&(cur>=8)&(np.maximum(ref,cur)<240)
        return ref,cur,valid

    def compare(self, old, new):
        ref,cur,valid=self.aligned_luminance(old,new)
        if ref is None:
            return round(100*float(valid.mean()),2),[]
        delta=cur-ref
        change=100*delta/(ref+.1)
        kernel=(2*self.radius+1,)*2
        weight=cv.blur(valid.astype(np.float32),kernel)
        smoothed=cv.blur(change*valid,kernel)/np.maximum(weight,.001)
        supported=valid & (weight>=.65)
        regions:list[dict]=[]
        for sign in (1,-1):
            selected=supported & (sign*smoothed>=self.percent) & (sign*delta>=1)
            n,labels,stats,_=cv.connectedComponentsWithStats(selected.astype(np.uint8),connectivity=8)
            sums=np.bincount(labels.ravel(),weights=smoothed.ravel(),minlength=n)
            for label in np.flatnonzero(stats[1:,cv.CC_STAT_AREA]>=self.min_pixels)+1:
                x,y,bw,bh,area=map(int,stats[label])
                regions.append({"box":[x,y,bw,bh],"pixels":area,"change":round(float(sums[label]/area),2)})
        regions.sort(key=lambda r:-r["pixels"]*abs(r["change"]))
        return round(100*float(valid.mean()),2),regions


def shortlist(rows,w,h,loop):
    """Rank local excursions against nearby transitions in the same screen sector."""
    grids=np.zeros((len(rows),8,8),np.float32)
    for grid,row in zip(grids,rows):
        for region in row["regions"]:
            x,y,bw,bh=region["box"]
            col=min(7,int(8*(x+bw/2)/w))
            line=min(7,int(8*(y+bh/2)/h))
            grid[line,col]+=region["pixels"]*abs(region["change"])
    ranked=[]
    for i,row in enumerate(rows):
        if not row["regions"]:
            continue
        neighbors={(i+d)%len(rows) for d in (-3,-2,-1,1,2,3) if loop or 0<=i+d<len(rows)}-{i}
        baseline=np.median(grids[sorted(neighbors)],axis=0) if neighbors else 0
        score=float(np.max((grids[i]-baseline)/(w*h*.001+baseline)))
        if score>0:
            ranked.append((score,i))
    picked:list[int]=[]
    for score,i in sorted(ranked,reverse=True):
        distances=[abs(i-j) for j in picked]
        if loop:
            distances=[min(d,len(rows)-d) for d in distances]
        if all(d>3 for d in distances):
            picked.append(i)
        if len(picked)==10:
            break
    return [rows[i]["to"] for i in picked]


def analyse(frames,loop=False,percent=5.,min_pixels=None):
    if not .1<=percent<=100 or (min_pixels is not None and min_pixels<1):
        raise ValueError("Check the brightness threshold and minimum area.")
    start=perf_counter()
    frames=iter(frames)
    try:
        number,img=next(frames)
    except StopIteration:
        raise ValueError("No visible frames.") from None
    gray=cv.cvtColor(img,cv.COLOR_BGR2GRAY)
    h,w=gray.shape
    detector=Detector(gray.shape,percent,min_pixels)
    grain=texture.Detector(gray.shape)
    previous=(number,gray,grain.prepare(gray))
    first=previous if loop else None
    rows=[]
    def pair(a,b):
        coverage,regions=detector.compare(a[1],b[1])
        return {"from":a[0],"to":b[0],"coverage":coverage,"regions":regions,
                "texture":grain.compare(a[2],b[2])}
    for number,img in frames:
        gray=cv.cvtColor(img,cv.COLOR_BGR2GRAY)
        if gray.shape!=(h,w):
            raise ValueError("Frame sizes differ. Check the final MP4 on a common canvas.")
        current=(number,gray,grain.prepare(gray))
        rows.append(pair(previous,current))
        previous=current
    count=len(rows)+1
    if first is not None and count>1:
        rows.insert(0,pair(previous,first))
    return {"version":VERSION,"width":w,"height":h,"count":count,"loop":loop,"threshold":percent,
            "min_pixels":detector.min_pixels,"shortlist":shortlist(rows,w,h,loop),
            "texture":grain.summarize(rows,loop),
            "seconds":round(perf_counter()-start,2),"pairs":rows}


def video(path,loop=False,percent=5.,min_pixels=None):
    cap=cv.VideoCapture(str(path))
    try:
        if not cap.isOpened():
            raise ValueError("Could not open video.")
        expected=int(cap.get(cv.CAP_PROP_FRAME_COUNT))
        def frames():
            i=0
            while True:
                ok,img=cap.read()
                if not ok:
                    break
                i+=1
                yield i,img
            if expected>0 and i!=expected:
                raise ValueError(f"Read {i} frames of {expected}.")
        return analyse(frames(),loop,percent,min_pixels)
    finally:
        cap.release()


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("video",type=Path)
    parser.add_argument("--out",type=Path,required=True)
    parser.add_argument("--loop",action="store_true")
    parser.add_argument("--percent",type=float,default=5.)
    parser.add_argument("--min-pixels",type=int)
    args=parser.parse_args()
    if args.out.suffix.lower()!=".json" or args.out.resolve()==args.video.resolve():
        parser.error("Choose a separate .json file for the report")
    cv.setNumThreads(2)
    result=video(args.video,args.loop,args.percent,args.min_pixels)
    e.save(args.out,result)
    print(f"{result['count']} frames, {len(result['pairs'])} transitions, {result['seconds']} s")
