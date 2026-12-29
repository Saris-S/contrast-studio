"""Final temporal pass on visible render positions. No writes to the project or source assets."""
from collections import OrderedDict
from hashlib import sha256
import json
import subprocess
import tempfile
from threading import RLock

from contrast_studio.media import engine as e
from contrast_studio.timeline import modifiers

cv,np=e.cv2,e.np
_drafts=OrderedDict()
_caches=OrderedDict()
_lock=RLock()
_draft_lock=RLock()
PROJECT_ID="@project"


def project_settings(data):
    """A project has one constant preset. The reference is resolved per clip at playback."""
    if not isinstance(data,dict) or type(data.get("enabled"))!=bool:
        raise ValueError("Specify project noise reduction state")
    values=data.get("values")
    e.keyframes.validate_values("denoise",values)
    options=data.get("options",{})
    if not isinstance(options,dict) or any(options.get(k) for k in ("track","shape_keys","feather_keys")):
        raise ValueError("Use a local range for a tracked mask")
    options=modifiers.validate_options("denoise",{**options,"anchor":0,"loop":False},1)
    if any(any(k in item for k in ("track","shape_keys","feather_keys")) for item in options.get("extra_masks",[])):
        raise ValueError("Use a local range for a tracked mask")
    if type(data.get("protect_seams",True))!=bool:raise ValueError("Check join protection")
    return dict(enabled=data["enabled"],values=values,options=options,protect_seams=data.get("protect_seams",True))


def register(state,body,metadata):
    """Keep long draft contours and key lists out of frame URLs."""
    from contrast_studio.timeline import projects
    if state.get("media_revision",state["revision"])!=body["media"]:
        raise ValueError("The edit changed. Reopen settings.")
    token=sha256(json.dumps(body,sort_keys=True).encode()).hexdigest()
    project=body["project"]
    if body.get("project_scope"):
        group=project_settings(dict(enabled=True,values=body["keys"][0]["values"],options=body["options"],
                                    protect_seams=body.get("protect_seams",True)))
        ident=PROJECT_ID
    else:
        draft={**state,"timelines":dict(state.get("timelines",{}))}
        old=set(projects.timeline(state,project).get("effects",{}))
        projects.edit_timeline(draft,{**body,"key":project,"op":"effect","kind":"denoise","enabled":True},metadata)
        layout=draft["timelines"][project]
        saved=body.get("id") or next(iter(set(layout["effects"])-old))
        group=layout["effects"][saved]
        ident=body.get("id") or token
    with _draft_lock:
        _drafts[token]=(project,ident,group)
        _drafts.move_to_end(token)
        while len(_drafts)>32:_drafts.popitem(last=False)
    return token


def restore(state,token):
    from contrast_studio.timeline import projects
    with _draft_lock:
        if token not in _drafts:raise ValueError("Settings outdated. Reopen the bracket")
        project,ident,group=_drafts[token]
    layout=projects.timeline(state,project)
    if ident==PROJECT_ID:layout["denoise"]=group
    else:layout.setdefault("effects",{})[ident]=group
    state.setdefault("timelines",{})[project]=layout


def spatial(meta):
    clean={}
    for pos,fx in meta.get("effects",{}).items():
        if "denoise" not in fx:clean[pos]=fx
        else:
            rows=[r for r in e.keyframes.entries(fx) if r["kind"]!="denoise"]
            if rows:clean[pos]=e.keyframes.bundle(rows)
    return {**meta,"effects":clean}


def attach(meta,recipe,layout,clip,lookup):
    """Snapshot all linked clip inputs before temporal processing, including holds and masks."""
    from contrast_studio.media.composition import edit_hash
    groups={}
    clips={clip:(meta,recipe)}
    # Earlier passes can feed a later one through a neighbouring clip.
    for ident in reversed(e.keyframes.ordered(layout)):
        g=layout["effects"][ident]
        if g["kind"]!="denoise" or not g["enabled"] or not any(c in clips for c,a,b in g["chunks"]):continue
        for other,_,_ in g["chunks"]:
            if other not in clips:clips[other]=lookup(other.split("/")[0])
        groups[ident]=g["chunks"]
    sources={}
    for k,(m,r) in clips.items():
        p=e.plan(m,r)
        clean=spatial(m)
        sources[k]=(clean,r,dict(zip(p["positions"],p["indices"])),edit_hash(clean,r))
    context={}
    preset=layout.get("denoise",{})
    if preset.get("enabled"):
        clean,r,indices,signature=sources[clip]
        if len(indices)>1:
            # Use unfiltered source frames for context, including under local overrides.
            # Local stacks override the preset, including at zero strength.
            digest=sha256(json.dumps([PROJECT_ID,signature,preset,list(indices.items())],sort_keys=True).encode()).hexdigest()
            effects=dict(meta.get("effects",{}))
            meta={**meta,"effects":effects}
            sequence=[]
            for index,(pos,src) in enumerate(indices.items()):
                values=preset["values"]
                if preset["protect_seams"]:
                    remaining=min(index,len(indices)-1-index)
                    fade=min(4,max(1,(len(indices)-1)//2))
                    if remaining<fade:values=[*values[:2],values[2]*remaining/fade]
                row=dict(id=PROJECT_ID,kind="denoise",at=pos,options=preset["options"],
                         values=values,sequence=digest)
                sequence.append((clean,r,pos,src,row))
                local=effects.get(str(pos),{})
                if "denoise" not in local or any(x.get("id")==PROJECT_ID for x in e.keyframes.entries(local)):
                    effects[str(pos)]=e.keyframes.bundle([*e.keyframes.entries(clean["effects"].get(str(pos),{})),row])
            context[PROJECT_ID]=(digest,sequence)
    for ident,chunks in reversed(groups.items()):
        sequence=[]
        signatures=[]
        for k,start,end in chunks:
            m,r,indices,signature=sources[k]
            signatures.append((k,start,end,signature))
            for pos in range(start,end+1):
                if pos not in indices:continue
                effects=clips[k][0]["effects"].get(str(pos),{})
                row=next((x for x in e.keyframes.entries(effects) if x.get("id")==ident),None)
                if row is not None:sequence.append((m,r,pos,indices[pos],row))
        digest=sha256(json.dumps([signatures,layout["effects"][ident]],sort_keys=True).encode()).hexdigest()
        context[ident]=(digest,sequence)
        # Snapshot just the previous output at each covered position. Its own
        # sequence already contains the earlier passes and their cache keys.
        if len(sequence)>=2:
            for k,_,_ in chunks:
                m,r,indices,signature=sources[k]
                effects=dict(m.get("effects",{}))
                for source,_,pos,_,row in sequence:
                    if source is m:
                        effects[str(pos)]=e.keyframes.bundle([{**row,"sequence":digest}])
                staged={**m,"effects":effects,"_temporal":{**m.get("_temporal",{}),ident:context[ident]}}
                sources[k]=(staged,r,indices,sha256((signature+digest).encode()).hexdigest())
        for fx in meta["effects"].values():
            for row in e.keyframes.entries(fx):
                if row.get("id")==ident:row["sequence"]=digest
    return {**meta,"_temporal":context}


def close(a,b,threshold):
    return cv.inRange(cv.absdiff(a,b),(0,0,0),(round(threshold),)*3)


def hold(current,previous,output,reference,values):
    near=close(current,output if reference is None else previous,values[0])
    if reference is not None:near &= close(current,reference,values[1])
    return cv.copyTo(output,near,current.copy())


def trend_guard(window):
    # Require consistent signed change in a local mean, not isolated single-pixel noise.
    def mean(im):return cv.blur(im.astype(np.float32),(5,5))
    a,b,c=map(mean,window)
    delta=b-a
    other=c-b
    return np.any(((delta>.35)&(other>.35))|((delta<-.35)&(other<-.35)),axis=2)


def motion_guard(previous,current,following):
    # Protect edges near groups of changed pixels. Dilation covers narrow moving limbs.
    hot=cv.bitwise_not(close(previous,current,6)&close(current,following,6))
    moving=cv.blur(hot,(7,7))>=32
    return cv.dilate(moving.astype(np.uint8),np.ones((7,7),np.uint8))>0


def ffmpeg_window(images):
    h,w=images[0].shape[:2]
    cmd=[str(e.FF),"-v","error","-f","rawvideo","-pix_fmt","bgr24","-s",f"{w}x{h}",
         "-i","pipe:0","-vf","format=gbrp,atadenoise=s=9,format=bgr24","-f","rawvideo","-pix_fmt","bgr24","pipe:1"]
    proc=subprocess.run(cmd,creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),input=b"".join(im.tobytes() for im in images),capture_output=True,timeout=60)
    if proc.returncode or len(proc.stdout)!=len(images)*w*h*3:
        raise ValueError("FFmpeg ATADenoise failed")
    return np.frombuffer(proc.stdout,np.uint8).reshape((-1,h,w,3))


class Sequence:
    """Lazy sequential computation with exact random access for preview, analysis and export."""
    def __init__(self,items):
        self.items=items
        self.indices={row["at"]:i for i,(*_,row) in enumerate(items)}
        opts=items[0][-1]["options"]
        self.loop=opts["loop"]
        self.reference=min(self.indices,key=lambda at:abs(at-opts["anchor"]))
        self.inputs=OrderedDict()
        self.output=tempfile.TemporaryFile()
        self.index=0
        self.prev=None
        self.block=None
        self.block_start=-1
        self.shape=(items[0][0]["height"],items[0][0]["width"],3)

    def picture(self,i):
        n=len(self.items)
        i=i%n if self.loop else max(0,min(i,n-1))
        if i not in self.inputs:
            m,r,pos,src,_=self.items[i]
            im=e.frame(m,r,e.picture_ref(m,pos,src))
            if im.shape!=self.shape:raise ValueError("Noise reduction requires frames of equal size")
            self.inputs[i]=im
            if len(self.inputs)>16:self.inputs.popitem(last=False)
        self.inputs.move_to_end(i)
        return self.inputs[i]

    def ffmpeg(self,i):
        if self.block is None or i>=self.block_start+len(self.block):
            end=min(i+12,len(self.items))
            window=[self.picture(j) for j in range(i-4,end+4)]
            self.block=ffmpeg_window(window)[4:-4]
            self.block_start=i
        return self.block[i-self.block_start]

    def step(self,i):
        row=self.items[i][-1]
        opts,values=row["options"],row["values"]
        cur=self.picture(i)
        if not values[2]:return cur
        previous=self.picture(i-1)
        if opts["method"]=="ffmpeg":
            candidate=self.ffmpeg(i).copy()
        else:
            if not i and not self.loop:return cur
            anchor=self.picture(self.indices[self.reference]) if opts["method"]=="anchor" else None
            candidate=hold(cur,previous,self.prev if i else previous,anchor,values)
        if opts["protect"]:
            blocked=motion_guard(previous,cur,self.picture(i+1))
            candidate[blocked]=cur[blocked]
        if opts["trend"] and len(self.items)>=3:
            # At the ends, use the nearest complete triple instead of repeating an endpoint.
            span=min(2,(len(self.items)-1)//2)
            center=i if self.loop else max(span,min(i,len(self.items)-1-span))
            blocked=trend_guard([self.picture(j) for j in (center-span,center,center+span)])
            candidate[blocked]=cur[blocked]
        return modifiers.blend(cur,candidate,opts,cur.shape[1],values[2]/100)

    def read(self,at):
        i=self.indices[at]
        size=int(np.prod(self.shape))
        if i<self.index:
            self.output.seek(size*i)
            return np.frombuffer(self.output.read(size),np.uint8).reshape(self.shape).copy()
        self.output.seek(self.index*size)
        while self.index<=i:
            self.prev=self.step(self.index)
            self.output.write(memoryview(self.prev))
            self.index+=1
        result=self.prev.copy()
        if self.index==len(self.items):
            self.inputs.clear()
            self.prev=self.block=None
        return result


def render(meta,effects):
    for row in reversed(e.keyframes.entries(effects)):
        if row["kind"]!="denoise":continue
        ident=row["id"]
        if ident not in meta.get("_temporal",{}):
            raise ValueError("Open a project range for noise reduction")
        digest,items=meta["_temporal"][ident]
        if len(items)<2 or not any(x[-1]["at"]==row["at"] for x in items):continue
        with _lock:
            # A nested read must not evict an in-flight sequence.
            seq=_caches.pop(digest,None) or Sequence(items)
            try:result=seq.read(row["at"])
            except BaseException:
                seq.output.close()
                raise
            _caches[digest]=seq
            while len(_caches)>3:
                _,old=_caches.popitem(last=False)
                old.output.close()
            return result
    return None
