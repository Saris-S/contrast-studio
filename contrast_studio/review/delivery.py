"""Read-only delivery checks. Evidence is kept outside the undo log."""
from pathlib import Path
import re
import subprocess
import tempfile
import uuid

from contrast_studio.analysis import audit
from contrast_studio.workspace import decisions
from contrast_studio.workspace import passport
from contrast_studio.media import engine as e
from contrast_studio.review import evidence
from contrast_studio.timeline import projects
from contrast_studio.review import quality_control as qc
from contrast_studio.media.vision import cv2 as cv, np


def registry(key,clip=None):
    return e.DATA/"checks"/"exports"/(qc.digest([key,clip] if clip else key)+".json")


def latest(key,clip=None):
    file=registry(key,clip)
    return e.read(file) if file.is_file() else None


def stat(path):
    info=path.stat()
    return [info.st_size,info.st_mtime_ns]


def export_stamp(s,key,media):
    return qc.digest([media,projects.timeline(s,key).get("options",{}).get("crf",16)])


def receipt(s,key,path,media,clip):
    path=Path(path).resolve()
    return dict(path=str(path),project=key,clip=clip,revision=s["revision"],media=export_stamp(s,key,media),
                renderer=qc.RENDER,file=stat(path))


def reserve_render(key,clip):
    """Allocate under the workspace writer lock, shared by CLI and UI processes."""
    counter=registry(key,clip).with_suffix(".order")
    previous=e.read(counter) if counter.is_file() else (latest(key,clip) or {}).get("order",0)
    order=previous+1
    e.save(counter,order)
    return order


def remember(s,key,path,media,clip,order):
    """Publish only successful renders, in request order within this export scope."""
    result=dict(receipt(s,key,path,media,clip),order=order)
    last=latest(key,clip)
    if last and (last.get("order",0)>=order or last["revision"]>s["revision"]):
        return dict(result,registered=False)
    e.save(registry(key,clip),result)
    return dict(result,registered=True)


def attach_check(result):
    """Only attach to the exact saved render, never replace it with a diagnostic file."""
    key,clip=result["project"],result["clip"]
    last=latest(key,clip)
    if not last or any(last.get(k)!=result[k] for k in ("path","file","media","renderer")):
        return False
    last["verification"]=result["verification"]
    e.save(registry(key,clip),last)
    return True


def current_export(s,key,media,clip):
    last=latest(key,clip)
    if last:
        last["current"]=False
        try:
            last["current"]=(last["media"]==export_stamp(s,key,media) and last["renderer"]==qc.RENDER
                             and stat(Path(last["path"]))==last["file"])
        except OSError:pass
    return last


def export_state(file):
    if not file:return "missing"
    if not file["current"]:return "stale"
    if not file.get("verification"):return "unchecked"
    return "passed" if file["verification"]["ok"] else "failed"


def verdicts(events,base,file,clip,ready):
    scope="export" if file is not None or clip else "timeline"
    identity=[base,scope,clip,file and (file["path"],file["file"],file.get("order"))]
    # Keep old receipts readable and ignore report names when rechecking the same bytes.
    fingerprint=file and file.get("verification",{}).get("sha256")
    if fingerprint:identity.append(fingerprint)
    stamp=qc.digest(identity)
    ok=ready and (scope=="timeline" or export_state(file)=="passed")
    result=dict(target=scope,clip=clip,eligible=ok,stamp=stamp)
    for role in ("ai","human"):
        row=next((x for x in reversed(events) if x.get("signoff")==role and x.get("target")==scope
                  and x.get("clip")==clip),None)
        result[role]="missing" if not row else "current" if ok and stamp==row["stamp"] else "stale"
        if row:result[role+"Event"]=row["id"]
    return result


def readiness(s,view,report,parts,clip=None):
    key=view["project"]
    frames=view["frames"]
    loop=view["loop"]
    pending={}
    issues={}
    for f in frames:
        a=f["assessment"]
        reason="unknown" if not a else "stale" if a["stale"] else a["quality"]
        if reason!="good":pending.setdefault(reason,[]).append(f["number"])
    pairs=list(zip(frames,frames[1:]))
    if loop and len(frames)>1:pairs.append((frames[-1],frames[0]))
    expected={(a["number"],b["number"]) for a,b in pairs}
    seen=set()
    saved={(r["from"],r["to"],r["kind"]):r["status"] for r in view["findings"]}
    for row in (report or {}).get("rows",[]):
        pair=row["from"],row["to"]
        seen.add(pair)
        for kind in dict.fromkeys(row["reasons"]):
            address=(*pair,kind)
            if address not in saved:issues[address]="unknown"
    for address,status in saved.items():
        if status in ("defect","recheck"):issues[address]=status
    unresolved=[{"from":a,"to":b,"kind":kind,"status":status} for (a,b,kind),status in issues.items()]
    topics=[name for name in qc.TOPICS if view["topics"].get(name,{}).get("stale",True)]
    missing=sorted(expected-seen)
    reviews=[{field:r.get(field) for field in ("id","title","note","spans","revision","author","alternatives",
                                               "verification","revisit","stale_since")}
             for r in decisions.open_reviews(s,key)]
    last=current_export(s,key,view["media"],clip)
    brief=passport.inspect(s,key,parts,projects.timeline(s,key).get("options",{}).get("loop",False))
    fields=brief["fields"]
    mismatch=brief["required"]
    if not frames:step="Add a clip to the timeline"
    elif mismatch:step="Check the brief fields «"+"», «".join(passport.FIELDS[k][0] for k in mismatch)+"»"
    elif report is None or expected!=seen:step="Run technical analysis on the entire sequence"
    elif pending:step="Review frame assessments"
    elif unresolved:step="Resolve transition findings"
    elif reviews:step="Resolve open issues in history"
    elif topics:step="Update motion conclusions"
    else:step=""
    ready=not step
    checks=dict(technical="missing" if report is None else "incomplete" if expected!=seen else
                "review" if unresolved else "passed",visual="incomplete" if not frames or topics or pending else "passed",
                requirements="mismatch" if mismatch else "unknown" if not fields else "review" if brief["mismatches"] else
                "matched" if fields.keys()&{"fps","size","loop","seconds","exports"} else "recorded",
                export=export_state(last))
    events=decisions.select(s,key)
    base=qc.digest([view["media"],view["sequence"],fields,qc.RENDER])
    timeline=verdicts(events,base,None,None,ready)
    exported=verdicts(events,base,last,clip,ready) if last or clip else None
    targets=[]
    for scope in fields.get("exports",{}).get("value",[]):
        ref=None if scope=="project" else scope
        file=last if ref==clip else current_export(s,key,view["media"],ref)
        sign=verdicts(events,base,file,ref,ready) if file else {}
        targets.append(dict(scope=scope,state=export_state(file),ai=sign.get("ai","missing"),human=sign.get("human","missing")))
    if ready:
        if not last or not last["current"]:step="Render the current version"
        elif not last.get("verification"):step="Verify the MP4"
        elif not last["verification"]["ok"]:step="Review MP4 deviations"
        elif exported and exported["ai"]=="current":step="File verification complete"
        else:step="Perform the final visual review"
        if clip is None and targets:
            pending_target=next((x for x in targets if x["ai"]!="current"),None)
            step="Verify the next file in the brief" if pending_target else "All files in the brief have been verified"
    return dict(project=key,clip=clip,revision=s["revision"],timelineReady=ready,next=step,loop=loop,openReviews=reviews,
                passport=brief,checks=checks,timeline=timeline,exportReview=exported,deliverables=targets,
                frames=len(frames),counts=view["counts"],pending=pending,topics=topics,
                blanks=[f["number"] for f in frames if f["blank"]],issues=unresolved,
                analysis=report is not None,pairs=len(expected),checked=len(expected&seen),missing=missing,
                exportInfo=last)


def review_materials(summary,target,folder):
    """Fingerprint the actual files prepared for this review, independently of workspace edits."""
    if target=="export":
        file=summary["exportInfo"]
        return e.digest(Path(file["path"]))
    sheets=[folder/name for name,_ in audit.sheet_pages(summary["frames"])]
    if any(not path.is_file() for path in sheets):
        raise ValueError("Incomplete contact sheets. Run pass again")
    materials=[folder/"manifest.json",*sheets,*sorted(folder.glob("seam-*.png")),*sorted(folder.glob("check-*.png"))]
    return qc.digest([(path.name,e.digest(path)) for path in materials])


def issue_review(summary,target,folder):
    """Only material-producing commands issue a receipt. A subsequent resume never replaces it."""
    check=summary["timeline" if target=="timeline" else "exportReview"]
    if target=="export":
        fingerprint=summary["exportInfo"]["verification"]["sha256"]
    else:
        fingerprint=review_materials(summary,target,folder)
    proof=dict(project=summary["project"],revision=summary["revision"],target=target,
               clip=check["clip"],stamp=check["stamp"],materials=fingerprint)
    path=folder/("review-"+qc.digest(proof)[:24]+".json")
    e.save(path,proof)
    return str(path.resolve())


def check_review(summary,check,body):
    value=body.get("reviewFile")
    command="pass" if check["target"]=="timeline" else "deliver or verify-export"
    if not isinstance(value,str) or not value.strip():
        raise ValueError("Supply the reviewFile from "+command+", issued before the review")
    path=Path(value).resolve()
    proof = evidence.read_receipt(path)
    if (proof.get("project")!=summary["project"] or proof.get("target")!=check["target"]
            or proof.get("clip")!=check["clip"] or proof.get("stamp")!=check["stamp"]):
        raise ValueError("A different version or scope was reviewed. Repeat "+command+" and review")
    if proof.get("materials")!=review_materials(summary,check["target"],path.parent):
        raise ValueError("Review materials changed. Repeat "+command+" and review")
    return dict(reviewFile=str(path),reviewRevision=proof["revision"])


def signoff(summary,body,role):
    if role!=decisions.actor.get():raise ValueError("Only a user in the editor can accept a delivery")
    target=body.get("target")
    if target not in ("timeline","export") or (target=="timeline" and summary["clip"]):
        raise ValueError("Choose the entire timeline or a specific export")
    check=summary["timeline" if target=="timeline" else "exportReview"]
    if not check or not check["eligible"]:raise ValueError(summary["next"])
    if body.get("stamp")!=check["stamp"]:raise ValueError("Version changed. Review it again")
    note=body.get("note")
    if not isinstance(note,str) or not 1<=len(note.strip())<=2000:
        raise ValueError("Record your visual review result")
    # The user accepts the version displayed by the editor. The CLI works from previously issued files.
    evidence=check_review(summary,check,body) if role=="ai" else {}
    title=("Accepted by user" if role=="human" else "Completed by AI")+(" / MP4" if target=="export" else " / Timeline")
    return decisions.event(summary["project"],title,kind="decision",signoff=role,note=note.strip(),
                           target=target,clip=check["clip"],stamp=check["stamp"],**evidence)


def texture(gray):
    return float(cv.absdiff(gray,cv.GaussianBlur(gray,(3,3),0)).mean())


def stalled_area(before,after,decoded_before,decoded_after):
    """Find coherent lost movement even when most of the picture is static."""
    change=cv.absdiff(before,after)
    if cv.minMaxLoc(change)[1]<20:return None
    motion=cv.absdiff(decoded_before,decoded_after)
    # A quiet decoded patch alone is fine. Require real expected motion and
    # a mismatch with the new reference at those same pixels.
    lost=((change>=20)&(motion<=4)&(cv.absdiff(after,decoded_after)>=14)).astype(np.uint8)
    side=min(16,*change.shape)
    count=cv.boxFilter(lost,cv.CV_32F,(side,side),normalize=False,borderType=cv.BORDER_CONSTANT)
    _,peak,_,(x,y)=cv.minMaxLoc(count)
    if peak<max(12,side*side*.2):return None
    x=max(0,min(change.shape[1]-side,x-side//2))
    y=max(0,min(change.shape[0]-side,y-side//2))
    if motion[y:y+side,x:x+side].mean()>3:return None
    return [x,y,side,side]


def compare(expected,actual,previous):
    a,b=(cv.cvtColor(im,cv.COLOR_BGR2GRAY) for im in (expected,actual))
    def distance(x,y):return float(cv.absdiff(x,y).mean())
    delta=distance(a,b)
    shift=np.subtract(cv.mean(actual)[:3],cv.mean(expected)[:3])[::-1]
    contrast=float(b.std()-a.std())
    original_texture=texture(a)
    grain=texture(b)-original_texture
    reasons=[]
    if delta>5 or cv.absdiff(expected,actual).mean()>9:reasons.append("image")
    if np.max(np.abs(shift))>3:reasons.append("color")
    if abs(contrast)>3:reasons.append("contrast")
    if abs(grain)>max(.7,original_texture*.35):reasons.append("texture")
    area=None
    if previous is not None:
        old,decoded=previous
        if distance(a,old)>1 and distance(b,decoded)<.08:reasons.append("repeat")
        elif distance(b,old)+.5<delta:reasons.append("previous")
        else:
            area=stalled_area(old,a,decoded,b)
            if area:reasons.append("localFreeze")
    return dict(lumaMAE=round(delta,4),rgbShift=shift.round(4).tolist(),contrast=round(contrast,4),
                texture=round(grain,4),reasons=reasons,area=area),(a,b)


def read_decoded(path, size, visit, positions=None):
    """Stream display-order frames through the same color conversion for verification and inspection."""
    width, height = size
    length = width * height * 3
    filters = []
    limit = []
    if positions:
        filters.append("select=" + "+".join(f"eq(n\\,{n - 1})" for n in positions))
        limit = ["-frames:v", str(len(positions))]
    filters.extend(["showinfo", f"scale={width}:{height}", "format=bgr24"])
    command = [str(e.FF), "-hide_banner", "-nostdin", "-xerror", "-protocol_whitelist", "file",
               "-format_whitelist", "mov", "-i", str(path), "-map", "0:v:0", "-an",
               "-vf", ",".join(filters), *limit, "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1"]
    count = 0
    with tempfile.TemporaryFile() as log:
        with subprocess.Popen(command, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                              stdout=subprocess.PIPE, stderr=log) as proc:
            assert proc.stdout is not None
            try:
                while data := proc.stdout.read(length):
                    if len(data) != length:
                        raise ValueError("Incomplete decoded frame")
                    visit(count, np.frombuffer(data, np.uint8).reshape(height, width, 3))
                    count += 1
            finally:
                proc.stdout.close()
            if proc.wait():
                log.seek(0)
                raise ValueError("MP4 decoding failed. " + log.read().decode(errors="replace")[-500:])
        log.seek(0)
        stamps = []
        for raw in log:
            line = raw.decode(errors="replace")
            match = re.search(r"\bn:\s*(\d+).*?\bpts_time:([-\d.eE+]+).*?\bs:(\d+)x(\d+)", line)
            if not match:
                continue
            duration = re.search(r"\bduration_time:([-\d.eE+]+)", line)
            if int(match[1]) != len(stamps):
                raise ValueError("FFmpeg output numbering is inconsistent")
            stamps.append((float(match[2]), float(duration[1]) if duration else 0,
                           (int(match[3]), int(match[4]))))
    if not stamps or len(stamps) != count:
        raise ValueError("Some frames have no timestamp")
    return stamps


def decode(path, rows, size):
    from contrast_studio.workspace import activity
    metrics = []
    previous = None

    def examine(index, actual):
        nonlocal previous
        activity.checkpoint(index + 1, len(rows), "Verify decoded frames")
        if index >= len(rows):
            metrics.append(dict(reasons=["extra"]))
            return
        info, previous = compare(audit.picture(rows[index]), actual, previous)
        metrics.append(info)

    return metrics, read_decoded(path, size, examine)


def export_images(state, project, parts, clip, positions, width, fingerprint=None):
    """Only decode the checked render of the requested project and clip."""
    file = current_export(state, project, qc.media_stamp(parts), clip)
    if not file or not file["current"] or not file.get("verification"):
        raise ValueError("Verify the current MP4 first")
    check = file["verification"]
    if (not isinstance(positions, list) or not 1 <= len(positions) <= 8 or
            any(type(n) is not int or not 1 <= n <= check["frames"] for n in positions) or
            type(width) is not int or not 0 <= width <= 4096):
        raise ValueError("Use 1 to 8 frames and width 0 to 4096")
    path = Path(file["path"])
    if fingerprint is not None and check["sha256"] != fingerprint or e.digest(path) != check["sha256"]:
        raise ValueError("The MP4 changed. Verify it again")
    requested = sorted(set(positions))
    images = {}

    def capture(index, actual):
        images[requested[index]] = e.small(actual, width) if width else actual

    stamps = read_decoded(path, check["size"], capture, requested)
    if len(stamps) != len(requested) or stat(path) != file["file"]:
        raise ValueError("The MP4 changed. Verify it again")
    timing = dict(zip(requested, stamps))
    return check["sha256"], [(images[n], timing[n][0]) for n in positions]


def inspect_export(state, project, parts, body, folder):
    clip = body.get("clip")
    positions = body.get("positions")
    digest, images = export_images(state, project, parts, clip, positions, body.get("width", 720), body.get("sha256"))
    frames = []
    for position, (image, pts) in zip(positions, images):
        path = folder / f"mp4-{position:06d}.png"
        path.write_bytes(e.encode(image, ".png"))
        frames.append(dict(output=position, pts=pts, images=dict(export=str(path))))
    return dict(project=project, revision=state["revision"], clip=clip, sha256=digest, frames=frames)


def verify(s,key,parts,path,media,clip,out=None,*,report_dir=None):
    path=Path(path).resolve()
    if not path.is_file() or path.suffix.lower()!=".mp4":raise ValueError("Choose a rendered MP4 file")
    result=receipt(s,key,path,media,clip)
    rows=list(audit.index(parts))
    if not rows:raise ValueError("No output frames")
    size=e.output_size(rows[0]["meta"])
    metrics,stamps=decode(path,rows,size)
    fingerprint=e.digest(path)
    if stat(path)!=result["file"]:raise ValueError("File changed during verification")
    for j,item in enumerate(metrics):
        pts,duration,actual=stamps[j]
        item.update(output=j+1,pts=pts,seconds=duration,size=list(actual))
        if actual!=size:item["reasons"].append("size")
        if j>=len(rows):continue
        row=rows[j]
        item.update(position=row["number"],expectedPts=row["pts"],expectedSeconds=row["seconds"])
        tolerance=min(.002,row["seconds"]*.2)
        if abs(pts-row["pts"])>tolerance or (j and pts<=stamps[j-1][0]):item["reasons"].append("pts")
        if duration<=0 or abs(duration-row["seconds"])>tolerance:item["reasons"].append("duration")
    for row in rows[len(metrics):]:
        metrics.append(dict(output=row["output"],position=row["number"],reasons=["missing"]))
    flags=[{k:v for k,v in m.items() if k in ("output","position","reasons","area")} for m in metrics if m["reasons"]]
    seconds=stamps[-1][0]+stamps[-1][1]
    expected=rows[-1]["pts"]+rows[-1]["seconds"]
    folder=report_dir or (out or path.parent)/"review"/path.stem
    report=folder/("export-"+str(s["revision"])+"-"+uuid.uuid4().hex[:8]+".json")
    summary=dict(ok=not flags and abs(seconds-expected)<=.002,frames=len(stamps),expectedFrames=len(rows),
                 seconds=seconds,expectedSeconds=expected,size=list(size),flags=flags,report=str(report),sha256=fingerprint)
    e.save(report,dict(result,verification=summary,measurements=metrics))
    result["verification"]=summary
    return result
