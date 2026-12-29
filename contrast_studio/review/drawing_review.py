"""Read-only inspection of a drawing in its edited playback context."""
from functools import lru_cache

from contrast_studio.media import engine as e

cv, np = e.cv2, e.np


def window(parts, target, radius, loop):
    if not 1 <= radius <= 12:
        raise ValueError("Replay radius must be 1 to 12 frames.")
    frames = []
    for slot, meta, recipe, offset, plan in parts:
        ends = [*plan["times"][1:], plan["duration"]]
        for pos, ref, start, end in zip(plan["positions"], e.picture_refs(meta, plan), plan["times"], ends):
            base = e.base_picture(ref) or bool(meta.get("edits_off"))
            source = ref[0] if isinstance(ref, tuple) else ref
            overlay = not base and (source != pos or any(str(source) in recipe.get(k, {}) for k in ("art_frames", "repairs")))
            frames.append(dict(slot=slot, pos=pos, source=source, base=base, replaced=overlay or bool(meta.get("patch_stack",{}).get(str(pos))),
                               number=offset + pos + 1, time=end-start))
    at = next((i for i, f in enumerate(frames) if f["number"] == target), None)
    if at is None:
        raise ValueError("This frame is hidden. Choose a visible frame on the timeline.")
    n = len(frames)
    if loop:
        left = min(radius, (n-1)//2)
        right = min(radius, n-1-left)
        return [frames[i % n] for i in range(at-left, at+right+1)]
    return frames[max(0, at-radius):at+radius+1]


def displacement(old, new, box):
    x, y, w, h = box
    mask = np.zeros_like(old)
    mask[y:y+h, x:x+w] = 255
    points = cv.goodFeaturesToTrack(old, 90, .01, 3, mask=mask)
    if points is None or len(points) < 4:
        return None
    nxt, ok, _ = cv.calcOpticalFlowPyrLK(old, new, points, None)
    back, back_ok, _ = cv.calcOpticalFlowPyrLK(new, old, nxt, None)
    valid = (ok.ravel() != 0) & (back_ok.ravel() != 0)
    valid &= np.linalg.norm((points-back)[:, 0], axis=1) < 1
    if valid.sum() < 4:
        return None
    transform, inliers = cv.estimateAffinePartial2D(points[valid], nxt[valid], ransacReprojThreshold=2)
    if transform is None:
        return None
    support = int(inliers.sum())
    if support < 4 or support < len(points)*.35:
        return None
    scale = np.linalg.norm(transform[:,0])
    if not .72 <= scale <= 1.4:
        return None
    center = transform @ np.array([x+w/2, y+h/2, 1])
    size = np.array([w,h])*scale
    return center-size/2, size, round(100*support/len(points))


def template_box(old, new, box):
    """Recover rapid zoom or translation only with a distinct local correlation peak."""
    x,y,w,h = box
    patch = old[y:y+h,x:x+w]
    if patch.std() < 5:
        return None
    height,width = new.shape
    pad = max(24, int(.5*max(w,h)))
    left,top = max(0,x-pad),max(0,y-pad)
    search = new[top:min(height,y+h+pad),left:min(width,x+w+pad)]
    best = None
    for scale in (.75,.85,.93,1.,1.08,1.18,1.32):
        size = np.rint(np.array([w,h])*scale).astype(int)
        if size.min()<10 or size[0]>search.shape[1] or size[1]>search.shape[0]:
            continue
        candidate = cv.resize(patch,tuple(size),interpolation=cv.INTER_LINEAR)
        scores = cv.matchTemplate(search,candidate,cv.TM_CCOEFF_NORMED)
        _,peak,_,(xx,yy) = cv.minMaxLoc(scores)
        if peak < .78 or (best and peak <= best[0]):
            continue
        rx,ry = max(3,size[0]//5),max(3,size[1]//5)
        scores[max(0,yy-ry):yy+ry+1,max(0,xx-rx):xx+rx+1] = -1
        if peak-scores.max() >= .06:
            best = peak, np.array([left+xx,top+yy]), size
    return None if best is None else (best[1],best[2],round(100*best[0]))


def measure(parts, frames, target, rect):
    if len(rect) != 4 or not all(np.isfinite(rect)):
        raise ValueError("Invalid region coordinates.")
    x,y,w,h = rect
    if min(x,y) < 0 or min(w,h) <= 0 or max(x+w,y+h) > 1.000001:
        raise ValueError("Select a region inside the frame.")
    clips = {slot:(m,r) for slot,m,r,_,_ in parts}
    anchor = next(i for i,f in enumerate(frames) if f["number"] == target)
    meta = clips[frames[anchor]["slot"]][0]
    full_w,full_h=e.output_size(meta)
    width = min(640, full_w)
    height = max(1, round(width*full_h/full_w))
    scale = np.array([width,height])
    size = np.rint(scale*[w,h]).astype(int)
    if min(size) < 10:
        raise ValueError("Enlarge the region to at least 10 pixels on the analysis image.")
    start = np.minimum(np.rint(scale*[x,y]), scale-size)

    @lru_cache(maxsize=3)
    def gray(i):
        f = frames[i]
        m,r = clips[f["slot"]]
        picture = e.picture_ref(m,f.get("pos",f["source"]),f["source"])
        img = e.output_frame(m,r,picture)
        return cv.cvtColor(cv.resize(img,(width,height),interpolation=cv.INTER_AREA), cv.COLOR_BGR2GRAY)

    rows = [None] * len(frames)
    def record(i, origin, extent, quality, method):
        left,top = np.rint(origin).astype(int)
        patch = gray(i)[top:top+extent[1],left:left+extent[0]]
        shift = (origin-start)+(extent-size)/2
        rows[i] = dict(rect=[*(origin/scale).tolist(),*(extent/scale).tolist()],
                       dx=round(float(shift[0]*full_w/width),1),
                       dy=round(float(shift[1]*full_h/height),1),
                       light=round(float(patch.mean()),2), p90=round(float(np.percentile(patch,90)),2),
                       sharp=round(float(cv.Laplacian(patch,cv.CV_32F)[1:-1,1:-1].var()),2), support=quality, method=method)
    record(anchor,start,size,None,"anchor")
    for direction in (-1,1):
        origin,extent = start.copy(),size.copy()
        for i in range(anchor+direction, -1 if direction < 0 else len(frames), direction):
            box = (*np.rint(origin).astype(int),*extent)
            old,new = gray(i-direction),gray(i)
            tracked = displacement(old,new,box)
            method = "LK"
            if tracked is None:
                tracked = template_box(old,new,box)
                method = "NCC"
            if tracked is None:
                break
            origin,extent,quality = tracked
            extent = np.rint(extent).astype(int)
            if extent.min() < 10 or np.any(origin < 0) or np.any(origin+extent > scale):
                break
            record(i,origin,extent,quality,method)
    return {"rows":rows, "proxyWidth":width}
