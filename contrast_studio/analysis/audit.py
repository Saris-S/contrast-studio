"""Shared inspection pass for CLI and the local editor. No project writes."""
from collections import defaultdict
from functools import lru_cache
from collections.abc import Iterator
from typing import Any, TypedDict

from contrast_studio.media import engine as e
from contrast_studio.media.vision import cv2 as cv, np
from contrast_studio.media import geometry
from contrast_studio.timeline import modifiers
from contrast_studio.analysis import noise_check
from contrast_studio.analysis import review_spots


class Exposure(TypedDict):
    """Output frame and the editable drawing responsible for its pixels."""
    number: int
    pos: int
    source: int
    slot: str
    meta: dict[str, Any]
    recipe: dict[str, Any]
    ref: int | tuple[int, str]
    output: int
    pts: float
    blank: bool
    seconds: float


def index(parts) -> Iterator[Exposure]:
    elapsed=0.
    output=0
    for slot,m,r,offset,p in parts:
        off=set(m.get("lane_off",()))
        for pos,src,ref,start,end in zip(p["positions"],p["indices"],e.picture_refs(m,p),
                                         p["times"],p["times"][1:]+[p["duration"]]):
            output+=1
            yield dict(number=offset+pos+1,pos=pos,source=src+1,slot=slot,meta=m,recipe=r,ref=ref,
                       output=output,pts=elapsed+start,blank=pos in off,seconds=end-start)
        elapsed+=p["duration"]


def picture(row):
    m=row["meta"]
    if row["blank"]:return np.zeros((*e.output_size(m)[::-1],3),np.uint8)
    return e.output_frame(m,row["recipe"],row["ref"])


def pair(parts,first,last):
    table={row["number"]:row for row in index(parts)}
    if first not in table or last not in table:raise ValueError("Select two visible timeline positions")
    return picture(table[first]),picture(table[last])


def sharpness(gray):
    return float(cv.Laplacian(gray,cv.CV_32F).var())


def extra_metrics(a,b,region=None):
    ma,mb=[cv.cvtColor(im,cv.COLOR_BGR2GRAY) for im in (a,b)]
    move=geometry.measure(a,b,region)
    move.pop("values",None)
    return dict(geometry=move,sharpness=round(sharpness(mb),2),
                detailRatio=round((1+sharpness(mb))/(1+sharpness(ma)),3),
                brightness=round(float(mb.mean()-ma.mean()),3),
                contrast=round(float(mb.std()-ma.std()),3),
                mad=round(float(cv.absdiff(a,b).mean()),3),
                noise=noise_check.changes(a,b).round(3).tolist())


def group(report):
    rows=report["rows"]
    reasons=defaultdict(list)
    for found in report["findings"]:
        reasons[found["index"]].append(found["kind"])
    for i,r in enumerate(rows):
        if r["seam"]:reasons[i].append("loop" if r["to"]<=r["from"] else "seam")
        flow=r["metrics"].get("dis")
        nearby=[other["metrics"]["dis"] for other in rows[max(0,i-4):i+5]
                if other is not r and other["metrics"].get("dis") is not None]
        if flow is not None and len(nearby)>=3 and flow>2.4*np.median(nearby)+report["width"]*.012:
            reasons[i].append("flow")
        if r["coverage"]<45:reasons[i].append("coverage")
        if r["detailRatio"]<.68:reasons[i].append("sharpness")
        if abs(r["brightness"])>2 or abs(r["contrast"])>2:reasons[i].append("tone")
        geom=r["geometry"]
        if geom["reliable"] and (abs(geom["scale"]-1)>.012 or abs(geom["angle"])>.7 or
                np.hypot(geom["dx"],geom["dy"])>report["analysisWidth"]*.015 or geom["perspectivePct"]>1.5):
            reasons[i].append("geometry")
        neighborhood=[other["mad"] for j,other in enumerate(rows[max(0,i-4):i+5],max(0,i-4)) if j!=i]
        typical=float(np.median(neighborhood)) if neighborhood else 0
        if r["mad"]==0 or r["mad"]<typical*.25:reasons[i].append("pause")
        if r["mad"]>max(2,typical*2.4):reasons[i].append("jump")
        r["reasons"]=reasons.get(i,[])
    report["issues"]=[{"index":i,"reasons":kinds} for i,kinds in reasons.items()]
    return report


def analyze(parts,loop=False,region=None):
    return group(review_spots.analyse(parts,loop,lambda a,b:extra_metrics(a,b,region)))


def page(path,images,cols=5,width=240):
    tiles=[]
    for label,img in images:
        h,w=img.shape[:2]
        tile=cv.resize(img,(width,max(1,round(width*h/w))),interpolation=cv.INTER_AREA if w>width else cv.INTER_LINEAR)
        tile=cv.copyMakeBorder(tile,26,0,0,0,cv.BORDER_CONSTANT,value=(29,24,22))
        cv.putText(tile,label,(5,18),cv.FONT_HERSHEY_SIMPLEX,.46,(230,230,230),1,cv.LINE_AA)
        tiles.append(tile)
    if not tiles:return
    height=max(t.shape[0] for t in tiles)
    board=np.zeros((((len(tiles)+cols-1)//cols)*height,cols*width,3),np.uint8)
    for i,tile in enumerate(tiles):
        y,x=divmod(i,cols)
        board[y*height:y*height+len(tile),x*width:(x+1)*width]=tile
    path.write_bytes(e.encode(board,".png"))


def sheet_pages(count):
    per_page=20
    for first in range(0,count,per_page):
        yield f"sheet-{first+1:04}.png",range(first,min(first+per_page,count))


def sheets(parts,out,loop,report=None,region=None):
    rows=list(index(parts))
    if not rows:raise ValueError("No visible frames")
    size=e.output_size(rows[0]["meta"])
    @lru_cache(maxsize=12)
    def read(i):
        return picture(rows[i])
    from contrast_studio.workspace import activity
    def tiles(indices,box=None):
        for i in indices:
            if not loop and not 0<=i<len(rows):continue
            i%=len(rows)
            activity.checkpoint(i + 1, len(rows), 'Contact sheets')
            row=rows[i]
            im=read(i)
            if box:
                x,y,w,h=box
                side=max(96,w,h)
                cx,cy=x+w//2,y+h//2
                im=im[max(0,cy-side):cy+side,max(0,cx-side):cx+side]
            yield f'#{row["number"]} / {row["meta"].get("prefix","src ")}{row["source"]}',im
    if report is None:
        box=cv.boundingRect(geometry.region_mask(size[::-1],region)) if region else None
        for name,indices in sheet_pages(len(rows)):
            page(out/name,tiles(indices,box))
        for i,row in enumerate(rows):
            if (i==0 and loop) or (i and row["slot"]!=rows[i-1]["slot"]):
                page(out/f'seam-{row["number"]:04}.png',tiles(range(i-5,i+5)))
    else:
        lookup={r["number"]:i for i,r in enumerate(rows)}
        for issue in report["issues"]:
            r=report["rows"][issue["index"]]
            i=lookup[r["to"]]
            boxes=[r["regions"][k]["box"] for k in issue["reasons"] if k in r["regions"]]
            for j,box in enumerate(boxes or [None]):
                page(out/f'check-{r["to"]:04}-{j}.png',tiles(range(i-3,i+4),box),7,228)


def allowed_mask(row,region):
    m=row["meta"]
    w,h=m["width"],m["height"]
    if isinstance(region,dict) and set(region)=={"effect"}:
        stack=m.get("effects",{}).get(str(row["pos"]),{}).get("_stack",[])
        matches=[fx["options"] for fx in stack if fx.get("options",{}).get("mask")
                 and region["effect"] in ("auto",fx["id"])]
        if len(matches)!=1:
            raise ValueError(f'Position {row["number"]} needs one active effect mask. Specify its ID')
        return e.output_image(m,modifiers.matte(w,h,matches[0],w))
    if not region:raise ValueError("Empty verification region")
    return geometry.region_mask(e.output_size(m)[::-1],region)


def verify(before,after,expected=None,out=None,loop=False):
    if expected is None:expected={}
    if not isinstance(expected,dict) or set(expected)-{"frames","seconds","visible","positions","region","regions","requireBoundary"}:
        raise ValueError("Check the expected fields")
    require=expected.get("requireBoundary","regions" in expected)
    if type(require)!=bool:raise ValueError("requireBoundary must be true or false")
    old,new=[list(index(parts)) for parts in (before,after)]
    if not new:raise ValueError("The project has no frames left")
    targets={str(row["number"]):row for row in new}
    regions=expected.get("regions",{})
    if not isinstance(regions,dict) or set(regions)-targets.keys() or ("regions" in expected and not regions):
        raise ValueError("Check region positions")
    for key,region in regions.items():allowed_mask(targets[key],region)
    if "region" in expected:
        candidates=[r for r in new if "positions" not in expected or r["number"] in expected["positions"]]
        if not candidates:raise ValueError("No output frames available for this region")
        for r in candidates:
            allowed_mask(r,expected["region"])
            if "effect" not in expected["region"]:break
    def summary(rows):
        size=list(e.output_size(rows[0]["meta"])) if rows else None
        return dict(frames=len(rows),seconds=round(sum(r["seconds"] for r in rows),6),size=size)
    result: dict=dict(before=summary(old),after=summary(new),changes=[],transitions=[],warnings=[])
    warn=result["warnings"]
    for field,tolerance in (("frames",0),("seconds",.0001)):
        target=expected.get(field,result["before"][field])
        if abs(target-result["after"][field])>tolerance:warn.append({"unexpected":field,"expected":target})
    for rows in (old,new):
        counts=defaultdict(int)
        for r in rows:
            n=r["number"]
            r["id"]=(n,counts[n])
            counts[n]+=1
    table={r["id"]:r for r in old}
    visible=sum(not r["blank"] for r in new)
    result["visible"]=visible
    if "visible" in expected and visible!=expected["visible"]:
        warn.append(dict(unexpected="visible",expected=expected["visible"]))
    oldprev={r["id"]:old[i-1] for i,r in enumerate(old) if i or loop}
    changed=set()
    @lru_cache(maxsize=16)
    def get(n,after):
        return picture(new[n] if after else table[n])
    def jump(a,b):
        b=noise_check.canvas(b,(a.shape[1],a.shape[0]))
        return round(float(cv.absdiff(a,b).mean()),3)
    from contrast_studio.workspace import activity
    for i,r in enumerate(new):
        activity.checkpoint(i + 1, len(new), 'Compare edits')
        n=r["number"]
        b=get(i,True)
        source=get(r["id"],False) if r["id"] in table else None
        # A change of canvas alone can leave no pixel differences after fitting.
        a=noise_check.canvas(source,(b.shape[1],b.shape[0])) if source is not None else None
        if a is None:
            changed.add(n)
        elif not np.array_equal(a,b):
            changed.add(n)
            diff=cv.absdiff(a,b).max(axis=2)
            region=expected.get("regions",{}).get(str(n),expected.get("region"))
            mask=allowed_mask(r,region) if region else geometry.region_mask(b.shape,None)
            outside=int(np.count_nonzero(diff[mask==0])) if region else None
            if outside:warn.append(dict(frame=n,outside=outside))
            box=cv.boundingRect(diff)
            if "positions" in expected and n not in expected["positions"]:
                warn.append(dict(frame=n,loss="outside_time"))
            roi=cv.boundingRect(mask) if region and mask.any() else box
            x0,y0,rw,rh=roi
            sharp=[sharpness(cv.cvtColor(img[y0:y0+rh,x0:x0+rw],cv.COLOR_BGR2GRAY)) for img in (a,b)]
            if sharp[1]<sharp[0]*.8:warn.append(dict(frame=n,loss="detail"))
            surrounding=geometry.measure(a,b,support=(mask==0).astype(np.uint8)*255) if region and (mask==0).any() else None
            if surrounding:surrounding.pop("values",None)
            if surrounding and surrounding["reliable"] and (np.hypot(surrounding["dx"],surrounding["dy"])>1 or abs(surrounding["scale"]-1)>.003):
                warn.append(dict(frame=n,loss="surroundings"))
            result["changes"].append(dict(frame=n,box=box,pixels=int(np.count_nonzero(diff)),outside=outside,
                                          boundary="unchecked" if outside is None else "outside" if outside else "inside",
                                          sharpness=sharp,surrounding=surrounding))
        if i or loop:
            prev=new[i-1]
            prev_n=prev["number"]
            original=oldprev.get(r["id"])
            seam=prev["slot"]!=r["slot"] or not i
            if seam or n in changed or prev_n in changed or not original or original["number"]!=prev_n:
                before_jump=jump(get(original["id"],False),source) if original and source is not None else None
                after_jump=jump(get((i-1)%len(new),True),b)
                record={"from":prev_n,"to":n,"seam":seam,"before":before_jump,"after":after_jump}
                if seam and original and source is not None:
                    prior=geometry.measure(get(original["id"],False),source)
                    current=geometry.measure(get((i-1)%len(new),True),b)
                    for m in (prior,current):m.pop("values",None)
                    record.update(geometryBefore=prior,geometryAfter=current)
                    if prior["reliable"] and (not current["reliable"] or
                            abs(current["scale"]-1)>abs(prior["scale"]-1)+.005 or
                            abs(current["angle"])>abs(prior["angle"])+.4 or
                            np.hypot(current["dx"],current["dy"])>np.hypot(prior["dx"],prior["dy"])+2):
                        warn.append(dict(frame=n,loss="seam_geometry"))
                result["transitions"].append(record)
                if before_jump is not None and after_jump>max(before_jump*1.35,before_jump+.5):
                    warn.append(dict(frame=n,loss="seam" if seam else "jump"))
    ids={r["id"] for r in new}
    omitted=set(table)-ids
    result["removed"]=sorted(n for n,_ in omitted)
    result["added"]=sorted(n for n,_ in ids-table.keys())
    checked={row["frame"] for row in result["changes"] if row["boundary"]!="unchecked"}
    unchecked=sorted((changed|set(result["removed"]))-checked)
    result["boundaries"]=dict(checked=len(checked),unchecked=unchecked,required=require)
    if require:
        warn.extend(dict(frame=n,loss="unchecked") for n in unchecked)
    if "positions" in expected:
        for n in result["removed"]+result["added"]:
            if n not in expected["positions"]:warn.append(dict(frame=n,loss="outside_time"))
    if out:
        def strip(ids):
            for second in (False,True):
                for i in ids:
                    n=new[i]["number"]
                    ident=new[i]["id"]
                    pic=get(i,True) if second else get(ident,False) if ident in table else np.zeros_like(get(i,True))
                    yield ("After" if second else "Before")+f" #{n}",pic
        for i,r in enumerate(old):
            if r["id"] not in omitted or i and old[i-1]["id"] in omitted:continue
            start=max(0,i-3)
            j=next((k for k,t in enumerate(new) if t["number"]>=r["number"]),len(new))
            before_rows=old[start:start+7]
            after_rows=new[max(0,j-3):max(0,j-3)+7]
            def cuts():
                for label,rows in [("Before",before_rows),("After",after_rows)]:
                    for t in rows:yield label+" #"+str(t["number"]),picture(t)
                    for _ in range(7-len(rows)):yield "",np.zeros_like(picture(r))
            page(out/f"cut-{i+1:04}.png",cuts(),7)
        indices=[i for i,r in enumerate(new) if r["number"] in changed]
        while indices:
            start=max(0,indices[0]-2)
            end=min(start+7,len(new))
            page(out/f"verify-{start+1:04}.png",strip(range(start,end)),end-start)
            indices=[i for i in indices if i>=end-1 and i>indices[0]]
    return result
