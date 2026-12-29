"""Traces for the rendered sequence. Positions refer to the uncompressed timeline."""
from contrast_studio.media import engine as e
from contrast_studio.media.vision import cv2 as cv, np
from contrast_studio.analysis import texture

FIELDS=("light","chroma","flow","contrast","sharpness","texture")


def series(numbers,values,pairs):
    similarities={pair["to"]:pair["texture"]["similarity"] for pair in pairs}
    return [[number-1,*row,similarities.get(number)] for number,row in zip(numbers,values,strict=True)]


def measure(image,previous):
    small=e.small(image,240)
    gray=cv.cvtColor(small,cv.COLOR_BGR2GRAY)
    lab=cv.cvtColor(small,cv.COLOR_BGR2LAB)
    ab=np.array(cv.mean(lab)[1:3])
    values=[round(float(gray.mean()),2),None,None,round(float(gray.std()),2),
            round(float(cv.Laplacian(gray,cv.CV_32F).var()),2)]
    if previous is not None:
        old,colors=previous
        if old.shape!=gray.shape:old=cv.resize(old,gray.shape[::-1],interpolation=cv.INTER_AREA)
        flow=cv.calcOpticalFlowFarneback(old,gray,None,.5,3,15,3,5,1.2,0)
        values[1]=round(float(np.linalg.norm(ab-colors)),3)
        values[2]=round(float(np.percentile(cv.magnitude(flow[:,:,0],flow[:,:,1]),95))*image.shape[1]/gray.shape[1],2)
    return values,(gray,ab)


def traces(parts,loop):
    values=[]
    numbers=[]
    pairs=[]
    previous=first=last=initial=None
    detector=None
    for slot,meta,recipe,offset,plan in parts:
        for pos,ref in zip(plan["positions"],e.picture_refs(meta,plan)):
            image=e.output_frame(meta,recipe,ref)
            if detector is None:
                first=image
                detector=texture.Detector(image.shape[:2])
            if first is not None and image.shape!=first.shape:image=cv.resize(image,(first.shape[1],first.shape[0]))
            gray=cv.cvtColor(image,cv.COLOR_BGR2GRAY)
            current=detector.prepare(gray)
            number=offset+pos+1
            if numbers:pairs.append(dict(to=number,texture=detector.compare(last,current)))
            else:initial=current
            last=current
            row,previous=measure(image,previous)
            numbers.append(number)
            values.append(row)
    if loop and len(numbers)>1 and detector is not None:
        values[0]=measure(first,previous)[0]
        pairs.append(dict(to=numbers[0],texture=detector.compare(last,initial)))
    return series(numbers,values,pairs)
