"""Incoming motion on the effective playback timeline. Coordinates use canvas pixels."""
from functools import lru_cache
from contrast_studio.media import engine as e

cv, np = e.cv2, e.np


def analyse(entries, image, methods, width=240, history=3, wrap=True, last_only=False, observe=None):
    if not methods or methods - {"lk", "dis", "cv","importance"}:
        raise ValueError("Choose an analysis method")
    if width not in (144, 240, 360) or not 1 <= history <= 5:
        raise ValueError("Invalid analysis settings")
    if not entries:
        return []
    # The output canvas has one aspect ratio even when source sizes differ.
    base = image(entries[0][0], entries[0][1], width)
    height = max(16,round(base.shape[0]*width/base.shape[1]))
    @lru_cache(maxsize=32)
    def color(key, index):
        return cv.resize(image(key, index, width), (width, height), interpolation=cv.INTER_AREA)
    @lru_cache(maxsize=32)
    def gray(key, index):
        return cv.cvtColor(color(key, index), cv.COLOR_BGR2GRAY)
    @lru_cache(maxsize=32)
    def feature(key,index):
        from contrast_studio.analysis.cut_analysis import cv as vision
        lab = vision.cvtColor(color(key,index),vision.COLOR_BGR2LAB)
        edge = cv.convertScaleAbs(cv.Laplacian(lab[:,:,0],cv.CV_16S,ksize=3),alpha=.5)
        return cv.resize(np.dstack((lab,edge)),(32,40),interpolation=cv.INTER_AREA).astype(np.float32)
    n = len(entries)
    dis = cv.DISOpticalFlow_create(cv.DISOPTICAL_FLOW_PRESET_FAST) if "dis" in methods else None
    def entry(i):
        return entries[i % n]
    def pic(i):
        return gray(*entry(i)[:2])
    def follow(src, dst, points):
        if np.array_equal(src,dst):
            return points.copy(), np.ones(len(points), dtype=bool)
        moved, ok, _ = cv.calcOpticalFlowPyrLK(src,dst,points,None)
        back, ok_back, _ = cv.calcOpticalFlowPyrLK(dst,src,moved,None)
        valid = ok.ravel().astype(bool) & ok_back.ravel().astype(bool)
        valid &= np.linalg.norm(back-points,axis=2).ravel() <= 1
        xy = moved[:,0]
        valid &= (xy[:,0]>=0)&(xy[:,0]<width)&(xy[:,1]>=0)&(xy[:,1]<height)
        return moved, valid
    rows = []
    for i in range(n-1 if last_only else 0,n):
        row = {}
        rows.append(row)
        if not wrap and i == 0:
            continue
        prev, actual = pic(i-1), pic(i)
        if observe is not None:observe(i)
        factor = entry(i)[3] / width
        if "cv" in methods and (wrap or 1 < i < n-1):
            from contrast_studio.analysis.cut_analysis import seam
            f = [feature(*entry(j)[:2]) for j in (i-2,i-1,i,i+1)]
            row["cv"] = min(100,round(50*seam(*f)))
        if "importance" in methods and (wrap or 1<i<n-2):
            from contrast_studio.analysis.cut_analysis import seam,energy
            p,a,img,b,q=[feature(*entry(j)[:2]) for j in range(i-2,i+3)]
            score=0 if np.array_equal(a,img) and np.array_equal(img,b) else seam(p,a,b,q)
            row["importance"]=min(100,round(50*max(score,energy(img-(a+b)*.5)/(4+.35*energy(b-a)))))
        if dis is not None:
            flow = dis.calc(prev,actual,None)
            lengths = np.linalg.norm(flow,axis=2)
            # Pool local patches to retain a moving paw against a stationary forest.
            tiles = cv.resize(lengths,(12,16),interpolation=cv.INTER_AREA)
            row["dis"] = round(float(np.percentile(tiles,95))*factor,2)
            step = max(12,width//12)
            row["field"] = [[round(x/width,4),round(y/height,4),round(float(dx)/width,4),round(float(dy)/height,4)]
                for y in range(step//2,height,step) for x in range(step//2,width,step)
                for dx,dy in [flow[y,x]] if dx*dx+dy*dy>.16]
        if "lk" not in methods:
            continue
        steps = min(history,n-2) if wrap else min(history,i-1)
        if steps < 1:
            continue
        points = cv.goodFeaturesToTrack(prev,140,.008,max(3,width//64))
        if points is None:
            continue
        end, valid = follow(prev,actual,points)
        back = points
        velocities = []
        for j in range(steps):
            older, ok = follow(pic(i-1-j),pic(i-2-j),back)
            valid &= ok
            velocities.append((back-older)/entry(i-2-j)[2])
            back = older
        row["points"] = int(valid.sum())
        row["coverage"] = round(float(valid.mean())*100)
        if valid.sum()<5:
            continue
        expected = np.median(velocities,axis=0)[valid,0]*entry(i-1)[2]
        real = (end-points)[valid,0]
        origin = points[valid,0]
        delta = np.linalg.norm(real-expected,axis=1)
        row["lk"] = round(float(np.percentile(delta,90))*factor,2)
        use = np.argsort(-delta)[:12]
        row["vectors"] = [np.round(np.concatenate((origin[k],expected[k],real[k]))/
                          np.tile([width,height],3),4).tolist() for k in use]
    return rows
