"""Technical cut estimates on colour/edge proxies. No semantic or artistic verdicts."""
from bisect import bisect_left
from functools import lru_cache
import json
import time
from contrast_studio.media import engine as e

np, cv = e.np, e.cv2


@lru_cache(maxsize=8)
def features(content, appearance):
    m = e.read(e.content_dir(content) / "meta.json")
    r = {**e.BASE_RECIPE, **json.loads(appearance)}
    return picture_reader(m,r)


def detail_proxy(img):
    lab = cv.cvtColor(img,cv.COLOR_BGR2LAB)
    gray = lab[:,:,0]
    edge = cv.convertScaleAbs(cv.Laplacian(gray,cv.CV_16S,ksize=3),alpha=.5)
    proxy = cv.resize(np.dstack((lab,edge)),(32,40),interpolation=cv.INTER_AREA)
    return proxy.astype(np.float32)


def picture_reader(m,r):
    @lru_cache(maxsize=256)
    def picture(i):
        img = e.output_frame(m,r,i,144)
        return detail_proxy(img)
    return picture


def clip(meta, recipe):
    if "_temporal" in meta or meta.get("canvas"):return picture_reader(meta,recipe)
    recipe=e.picture_recipe(meta,recipe)
    appearance = json.dumps({k:recipe.get(k,{}) for k in e.PICTURE_FIELDS},sort_keys=True)
    return features(meta["id"],appearance)


def energy(delta):
    # Pool within small regions so a change in an eye is visible even with a stationary background.
    local = np.abs(delta) @ WEIGHTS
    tiles = local.reshape(10,4,8,4).mean(axis=(1,3)).ravel()
    return float(.4*local.mean()+.6*np.partition(tiles,-4)[-4:].mean())


WEIGHTS = np.array([.43,.15,.15,.27], dtype=np.float32)


def seam(p,a,b,q):
    jump = b-a
    baseline = .5*(energy(a-p)+energy(q-b))
    distance = energy(jump)
    mismatch = .5*(energy(jump-(a-p))+energy(jump-(q-b)))
    # Floors make a sub-compression-level change mild even in an otherwise static shot.
    score = max(distance/(3.5+.9*baseline), mismatch/(5+.85*baseline), distance/19)
    return score


def colour(score):
    return "green" if score<=1 else "yellow" if score<1.85 else "red"


def technical_quality(pictures):
    edges=pictures[:,:,:,3].mean(axis=(1,2))
    light=pictures[:,:,:,0].mean(axis=(1,2))
    result=[]
    for i in range(len(edges)):
        neighbors=[j for j in range(max(0,i-4),min(len(edges),i+5)) if j!=i]
        if not neighbors:
            result.append({"label":"unknown","grade":"unknown","reason":"No neighboring frames to compare."})
            continue
        typical=float(np.median(edges[neighbors]))
        ratio=(float(edges[i])+1)/(typical+1)
        offset=float(light[i]-np.median(light[neighbors]))
        soft=typical>2 and ratio<.76
        flash=abs(offset)>14
        reason=f"Edge contrast relative to neighbors {ratio:.2f}×. Brightness deviation {offset:+.1f} out of 255."
        label="soft_flash" if soft and flash else "soft" if soft else "flash" if flash else "normal"
        severe=(soft and ratio<.48) or abs(offset)>35
        grade="bad" if severe else "uncertain" if soft or flash else "good"
        result.append({"label":label,"grade":grade,"reason":reason})
    return result


class CutAnalysis:
    def __init__(self, m, r, partner=None, loop=True, following=None):
        self.meta, self.recipe = m, r
        self.picture = clip(m,r)
        plan = e.plan(m,r)
        self.ids = plan["positions"]
        self.sources = dict(zip(self.ids,e.picture_refs(m,plan)))
        self.locked = set(r["protect"])
        self.partner = None
        self.loop = loop
        self.previous = self.adjacent(partner, end=True)
        self.following = self.adjacent(following, end=False)
        if self.previous and self.following:
            self.partner = (*self.previous, *self.following)

    @staticmethod
    def adjacent(source, end):
        if not source:
            return None
        meta, recipe = source
        ids = e.picture_refs(meta, e.plan(meta, recipe))
        if not ids:
            return None
        picture = clip(meta, recipe)
        return (picture(ids[max(0, len(ids)-2)]), picture(ids[-1])) if end else (
            picture(ids[0]), picture(ids[min(1, len(ids)-1)]))

    def open_seam(self,ids,k):
        def pic(j):
            if self.previous and j<0:return self.previous[max(0,j+2)]
            if self.following and j>=len(ids):return self.following[min(1,j-len(ids))]
            return self.picture(ids[min(len(ids)-1,max(0,j))])
        return seam(*(pic(j) for j in (k-2,k-1,k,k+1)))

    def join(self, left, right):
        """Remove visible positions [left,right], respecting self-loop and partner at exposed ends."""
        ids = self.ids
        n = len(ids)
        if right-left+1 > n-2:
            return float("inf")
        if not self.loop:
            kept=[self.sources[v] for j,v in enumerate(ids) if not left<=j<=right]
            return self.open_seam(kept,left)
        def pic(position):
            return self.picture(self.sources[ids[position % n]])
        # Repeated context on a one-frame side must also skip the removed interval.
        a,b = (left-1)%n,(right+1)%n
        p,q = (a-1)%n,(b+1)%n
        if left<=p<=right: p=a
        if left<=q<=right: q=b
        scores=[seam(pic(p),pic(a),pic(b),pic(q))]
        if self.partner:
            p0,p1,p2,p3=self.partner
            if left==0: scores.append(seam(p0,p1,pic(b),pic(q)))
            if right==n-1: scores.append(seam(pic(p),pic(a),p2,p3))
        return max(scores)

    def report(self,include_blocks=True):
        ids=self.ids
        active_pos={i:k for k,i in enumerate(ids)}
        records=[{"visible":False,"level":None,"score":None,"quality":None,"locked":False,"reason":""}
                 for _ in range(self.meta["count"])]
        if not ids:return {"frames":records,"blocks":[]}
        edited=np.stack([self.picture(self.sources[i]) for i in ids])
        quality=technical_quality(edited)
        for k,i in enumerate(ids):
            img=edited[k]
            a,b=edited[(k-1)%len(ids)],edited[(k+1)%len(ids)]
            if not self.loop and k==0:a=self.previous[1] if self.previous else img
            if not self.loop and k==len(ids)-1:b=self.following[0] if self.following else img
            identical=len(ids)>=3 and np.array_equal(a,img) and np.array_equal(img,b)
            score=0.0 if identical else self.join(k,k)
            # A single excursion can matter despite two similar endpoints.
            excursion=energy(img-.5*(a+b))/(4+.35*energy(b-a))
            score=max(score,excursion)
            level=colour(score)
            reason=("Join context required." if not np.isfinite(score) else
                    "The image deviates from the intermediate pose." if excursion>=score and level!="green" else
                    "Skipping changes the size or direction of the step." if level!="green" else
                    "Small difference between neighbors after skipping.")
            records[i]={"level":level,"score":round(score,2) if np.isfinite(score) else None,
                        "reason":reason,"visible":True,"locked":i in self.locked,"quality":quality[k]}
        if not include_blocks:
            return {"frames":records,"blocks":[]}
        # Disjoint proposals. Test the complete cut and bound excursions over its interior.
        blocks=[]
        left=0
        while left<len(ids)-1:
            end=left-1
            for j in range(left,len(ids)):
                if ids[j] in self.locked or records[ids[j]]["level"]!="green" or energy(edited[j]-edited[left])>4:
                    break
                if self.cut_score(left,j,ids[left]+1,ids[j]+1)>1:break
                end=j
            if end>left:
                blocks.append({"first":ids[left]+1,"last":ids[end]+1})
            left=max(left+1,end+1)
        if len(blocks)>1 and blocks[0]["first"]==ids[0]+1 and blocks[-1]["last"]==ids[-1]+1:
            first,last=blocks[-1]["first"],blocks[0]["last"]
            arc=set(e.frame_interval(self.meta["count"],first,last))
            boundary=self.evaluate_cut(arc,last)
            if boundary and boundary[0]<=1 and all(energy(edited[active_pos[i]]-edited[active_pos[first-1]])<=4 for i in arc & active_pos.keys()):
                blocks=[{"first":first,"last":last},*blocks[1:-1]]
        return {"frames":records,"blocks":blocks}

    def cut_score(self,a,b,first,last):
        if not self.recipe["fps"] and not self.recipe["drop"] and not self.recipe.get("holds"):
            return self.join(a,b)
        cut=set(self.recipe.get("cut",[])) | set(range(first-1,last))
        trial={**self.recipe,"cut":sorted(cut),"drop":sorted(set(self.recipe["drop"])-cut)}
        try:
            plan=e.plan(self.meta,trial)
            ids=e.picture_refs(self.meta,plan)
        except ValueError:
            return float("inf")
        if len(ids)<2:return float("inf")
        k=bisect_left(plan.get("positions",ids),last)
        n=len(ids)
        if not self.loop:return self.open_seam(ids,k)
        p,a,b,q=(self.picture(ids[j%n]) for j in (k-2,k-1,k,k+1))
        scores=[seam(p,a,b,q)]
        if self.partner:
            p0,p1,p2,p3=self.partner
            if k==0:scores.append(seam(p0,p1,b,q))
            if k==n:scores.append(seam(p,a,p2,p3))
        return max(scores)

    def evaluate_cut(self,selected,last):
        removed=set(self.recipe.get("cut",[])) | selected
        if selected & self.locked:return None
        if self.recipe["fps"] or self.recipe["drop"] or self.recipe.get("holds"):
            trial={**self.recipe,"cut":sorted(removed),"drop":sorted(set(self.recipe["drop"])-removed)}
            try:
                plan=e.plan(self.meta,trial)
                ids=e.picture_refs(self.meta,plan)
                positions=plan.get("positions",ids)
            except ValueError:
                return None
        else:
            positions=[i for i in self.ids if i not in selected]
            ids=[self.sources[i] for i in positions]
        if len(ids)<2:return None
        k=bisect_left(positions,last)
        n=len(ids)
        if not self.loop:
            scores=[self.open_seam(ids,k)]
            if positions[0]!=self.ids[0]:scores.append(self.open_seam(ids,0))
            if positions[-1]!=self.ids[-1]:scores.append(self.open_seam(ids,n))
            return max(scores),[positions[max(0,k-1)]+1,positions[min(k,n-1)]+1]
        p,a,b,q=(self.picture(ids[j%n]) for j in (k-2,k-1,k,k+1))
        scores=[seam(p,a,b,q)]
        if self.partner:
            p0,p1,p2,p3=self.partner
            if ids[0]!=self.sources[self.ids[0]]:
                scores.append(seam(p0,p1,self.picture(ids[0]),self.picture(ids[1])))
            if ids[-1]!=self.sources[self.ids[-1]]:
                scores.append(seam(self.picture(ids[-2]),self.picture(ids[-1]),p2,p3))
        return max(scores),[positions[(k-1)%n]+1,positions[k%n]+1]

    def search(self,first,last,max_percent=50,max_offset=10):
        """Grow a directed arc around the source loop, testing minimal expansions first."""
        start=time.perf_counter()
        if type(max_percent) is not int or not 0<=max_percent<=100:
            raise ValueError("CV threshold must be an integer from 0 to 100%")
        if type(max_offset) is not int or max_offset<0:
            raise ValueError("Offset must be a nonnegative whole number of frames")
        n=self.meta["count"]
        initial=set(e.frame_interval(n,first,last))
        low,high=self.recipe.get("range",[0,n-1])
        active=set(range(low,high+1))-set(self.recipe.get("cut",[]))
        if not initial & active:
            raise ValueError("The selected interval has already been cut")
        stamps=self.meta["times"]+[self.meta["duration"]]
        found=[]; checked=0
        max_extra=min(n-len(initial)-2,2*max_offset)
        for extra in range(max_extra+1):
            for left in range(max(0,extra-max_offset),min(extra,max_offset)+1):
                right=extra-left
                f=(first-1-left)%n+1
                l=(last-1+right)%n+1
                selected=set(e.frame_interval(n,f,l))
                if selected & self.locked or len(active-selected)<2:continue
                checked+=1
                result=self.evaluate_cut(selected,l)
                if result and np.isfinite(result[0]) and min(100,result[0]*50)<=max_percent:
                    seconds=sum(stamps[i+1]-stamps[i] for i in selected & active)
                    found.append({"first":f,"last":l,"score":round(result[0],3),"join":result[1],
                                  "percent":round(min(100,result[0]*50),1),
                                  "extra_left":left,"extra_right":right,"seconds":round(seconds,3)})
            if len(found)>=3:break
        found.sort(key=lambda c:(c["extra_left"]+c["extra_right"],c["score"]))
        return {"candidates":found[:3],"checked":checked,"milliseconds":round((time.perf_counter()-start)*1000)}


class AssemblyAnalysis(CutAnalysis):
    """Use source-grid positions for selections and rendered exposures for comparisons."""
    def __init__(self,parts,loop=False):
        self.parts=parts
        self.ids,self.sources,self.locked=[],{},set()
        self.proxies={}
        self.loop,self.partner=loop,None
        self.previous=self.following=None
        times,excluded=[],[]
        duration=0
        for key,m,r,offset,p in parts:
            self.proxies[key]=clip(m,r)
            stamps=[*p["times"],p["duration"]]
            lengths={pos:stamps[j+1]-stamps[j] for j,pos in enumerate(p["positions"])}
            for pos in range(m["count"]):
                times.append(duration)
                duration+=lengths.get(pos,0)
                if pos not in lengths:excluded.append(offset+pos)
            for pos,src in zip(p["positions"],e.picture_refs(m,p)):
                self.ids.append(offset+pos)
                self.sources[offset+pos]=(key,src)
            self.locked.update(offset+i for i in r["protect"])
        self.meta={"count":len(times),"times":times,"duration":duration}
        self.recipe={"cut":excluded,"fps":0,"drop":[]}

    def picture(self,ref):
        key,src=ref
        return self.proxies[key](src)

    def cut_score(self,a,b,first,last):
        result=self.evaluate_cut(set(range(first-1,last)),last)
        return result[0] if result else float("inf")

    def evaluate_cut(self,selected,last):
        if selected & self.locked:return None
        kept=[]
        for key,m,r,offset,p in self.parts:
            if r["fps"] or r["drop"] or any(isinstance(v,str) for v in r.get("holds",{}).values()):
                removed={i-offset for i in selected if offset<=i<offset+m["count"]}
                if removed:
                    try:p=e.plan(m,{**r,"cut":sorted(set(r.get("cut",[]))|removed),"drop":sorted(set(r["drop"])-removed)})
                    except ValueError:return None
            kept.extend((offset+i,(key,src)) for i,src in zip(p["positions"],e.picture_refs(m,p)) if offset+i not in selected)
        if len(kept)<2:return None
        k=bisect_left([i for i,_ in kept],last)
        def at(j):
            return j % len(kept) if self.loop else min(len(kept)-1, max(0, j))
        refs=[kept[at(j)] for j in range(k-2,k+2)]
        return seam(*(self.picture(ref) for _,ref in refs)),[refs[1][0]+1,refs[2][0]+1]
