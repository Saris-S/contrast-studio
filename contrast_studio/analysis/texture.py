"""Temporal consistency of fine detail on quiet blocks of the full-resolution output."""
from contrast_studio.media.vision import cv2 as cv, np


MIN_BLOCKS=12
MIN_ENERGY=.16
DROP=.20
GAIN_DB=4.


class Detector:
    def __init__(self,shape):
        h,w=shape
        self.side=min(60,max(12,min(h,w)//8))
        self.cols=w//self.side
        self.rows=h//self.side
        self.total=self.rows*self.cols
        self.required=max(MIN_BLOCKS,round(self.total*.04))
        self.x=(w%self.side)//2
        self.y=(h%self.side)//2

    def prepare(self,gray):
        if self.total<self.required:return None
        def blocks(image):
            s=self.side
            area=image[self.y:self.y+self.rows*s,self.x:self.x+self.cols*s]
            return area.reshape(self.rows,s,self.cols,s).transpose(0,2,1,3).reshape(self.total,s*s)
        # Warping or downsampling the fine residual would alter the grain we measure.
        luma=gray.astype(np.float32)
        fine=blocks(luma-cv.GaussianBlur(luma,(0,0),.9))
        low=blocks(cv.GaussianBlur(luma,(0,0),2.))
        return fine,low,np.mean(fine*fine,axis=1),np.std(low,axis=1)

    def compare(self,previous,current):
        result=dict(similarity=None,gainDb=None,blocks=0,energyBlocks=0,baseline=None,
                    signals=[],score=0.,box=None)
        if previous is None:return result
        a,low_a,ea,spread=previous
        b,low_b,eb,_=current
        quiet=(np.std(low_b-low_a,axis=1)<1.5)&(spread<18)
        both=quiet&(ea>MIN_ENERGY)&(eb>MIN_ENERGY)
        # If detail disappears completely, cosine is undefined but its energy still changes.
        either=quiet&(np.maximum(ea,eb)>MIN_ENERGY)
        blocks,usable=int(both.sum()),int(either.sum())
        result.update(blocks=blocks,energyBlocks=usable)
        if usable<self.required:return result
        gain=10*np.log10((eb+.01)/(ea+.01))
        level=float(np.median(gain[either]))
        result["gainDb"]=round(level,2)
        distance=np.where(either,abs(gain-level),np.inf)
        if blocks>=self.required:
            similarity=np.mean(a*b,axis=1)/np.sqrt((ea+1e-6)*(eb+1e-6))
            median=float(np.median(similarity[both]))
            result["similarity"]=round(median,4)
            if abs(level)<GAIN_DB:
                distance=np.where(both,abs(similarity-median),np.inf)
        y,x=divmod(int(np.argmin(distance)),self.cols)
        s=self.side
        result["box"]=[self.x+x*s,self.y+y*s,s,s]
        return result

    def summarize(self,pairs,loop):
        missing=0
        candidates=[]
        for i,row in enumerate(pairs):
            sample=row["texture"]
            value=sample["similarity"]
            if value is None:
                missing+=1
            else:
                neighbors={(i+d)%len(pairs) for d in range(-4,5) if loop or 0<=i+d<len(pairs)}-{i}
                values=[pairs[j]["texture"]["similarity"] for j in neighbors]
                valid=[v for v in values if v is not None]
                if len(valid)>=3:
                    ref=float(np.median(valid))
                    sample["baseline"]=round(ref,4)
                    mad=float(np.median(np.abs(np.asarray(valid)-ref)))
                    score=(ref-value)/max(DROP,4*mad)
                else:
                    score=(1-value)/.5
                if score>=1:
                    sample["signals"].append("pattern")
                    sample["score"]=round(score,3)
            gain=sample["gainDb"]
            if gain is not None and abs(gain)>=GAIN_DB:
                sample["signals"].append("loss" if gain<0 else "increase")
                sample["score"]=max(sample["score"],round(abs(gain)/GAIN_DB,3))
            if sample["signals"]:candidates.append(row)
        candidates.sort(key=lambda r:-r["texture"]["score"])
        return dict(blockSize=self.side,totalBlocks=self.total,requiredBlocks=self.required,
                    measured=len(pairs)-missing,insufficient=missing,
                    shortlist=[row["to"] for row in candidates])
