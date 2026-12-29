"""Local Contrast Studio command interface. Project positions are 1-based, native edit refs are zero-based."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
from typing import Any
import sys
import uuid

from contrast_studio.media import engine as e
from contrast_studio.review import evidence
from contrast_studio.analysis import audit
from contrast_studio.timeline import frame_access
from contrast_studio.workspace import decisions
from contrast_studio.review import delivery
from contrast_studio.timeline import markers
from contrast_studio.workspace import passport
from contrast_studio.commands import work_context
from contrast_studio.workspace import activity
from contrast_studio.review import drawing_review
from contrast_studio.timeline import edit_groups
from contrast_studio.analysis import frame_compare
from contrast_studio.media import geometry
from contrast_studio.analysis import noise_check
from contrast_studio.analysis import pixel_audit
from contrast_studio.analysis import curves_report
from contrast_studio.analysis import cut_analysis
from contrast_studio.analysis import region_grade
from contrast_studio.review import quality_control as qc
from contrast_studio.timeline import projects
from contrast_studio.clients import studio as st


def describe(s,key):
    parts=st.assembly_parts(s,key)
    return dict(revision=s["revision"],project=key,layout=projects.timeline(s,key),
                mediaRevision=s.get("media_revision", s["revision"]),
                canvas=parts[0][1].get("canvas") if parts else None,
                outputs=[{k:row[k] for k in ("output","number","slot","source","pts","seconds","blank")}
                         for row in audit.index(parts)],
                groups=edit_groups.summaries(s).get(key,{}),
                clips=[dict(clip=slot+"/"+m["id"],name=m["name"],prefix=m.get("prefix"),offset=offset,count=m["count"],
                            positions=[offset+i+1 for i in p["positions"]],sources=[i+1 for i in p["indices"]],
                            blanks=[offset+i+1 for i in p["positions"] if i in m.get("lane_off",())],
                            duration=p["duration"]) for slot,m,r,offset,p in parts])


def run_analysis(s,key,loop,region=None,*,clip=None):
    parts=st.assembly_parts(s,key)
    if clip is not None:st.export_parts(parts,clip)
    report=audit.analyze(parts,loop,region)
    report["context"]=dict(project=key,revision=s["revision"],loop=loop)
    stamps=[]
    if report["frames"]>1:
        size=report["width"],report["height"]
        details=[]
        traces=[]
        pictures={}
        def frames():
            previous=first=None
            for record in audit.index(parts):
                activity.checkpoint(len(traces) + 1, report['frames'], 'Texture, color and detail')
                number=record["number"]
                pictures[number]=dict(slot=record["slot"],pos=record["pos"],source=record["source"]-1)
                raw=audit.picture(record)
                stamps.append(qc.pixel_stamp(raw))
                image=noise_check.canvas(raw,size)
                details.append(cut_analysis.detail_proxy(e.small(image,144)))
                trace,previous=curves_report.measure(image,previous)
                if not traces:first=image
                traces.append(trace)
                yield record["number"],image
            if loop and first is not None:traces[0]=curves_report.measure(first,previous)[0]
        pixels=pixel_audit.analyse(frames(),loop)
        report["traces"]=curves_report.series(pictures,traces,pixels["pairs"])
        report["pixelAudit"]={k:v for k,v in pixels.items() if k!="pairs"}
        report["pixelAudit"]["pictures"]=pictures
        detail=cut_analysis.technical_quality(e.np.stack(details))
        report["pixelThreshold"]=pixels["threshold"]
        for i,(r,p) in enumerate(zip(report["rows"],pixels["pairs"])):
            j=i if loop else i+1
            r["trace"]=dict(zip(curves_report.FIELDS,report["traces"][j][1:]))
            r["detail"]={k:detail[j][k] for k in ("label","reason")}
            if r["seam"]:r["sectors"]=region_grade.scan(parts,r["to"],loop)
            if r["detail"]["label"] not in ("normal","unknown"):
                if not r["reasons"]:report["issues"].append(dict(index=i,reasons=r["reasons"]))
                r["reasons"].append("detail")
            r["pixel"]=p
            if p["to"] in pixels["shortlist"] and p["regions"]:
                r["regions"]["pixel"]=p["regions"][0]
                if not r["reasons"]:report["issues"].append(dict(index=i,reasons=r["reasons"]))
                r["reasons"].append("pixel")
            sample=p["texture"]
            if sample["signals"]:
                r["regions"]["texture"]=dict(box=sample["box"],score=sample["score"])
                if not r["reasons"]:report["issues"].append(dict(index=i,reasons=r["reasons"]))
                r["reasons"].append("texture")
                report["findings"].append(dict(index=i,kind="texture",priority=sample["score"]))
        report["findings"].sort(key=lambda item:-item["priority"])
        saved=projects.timeline(s,key).get("denoise")
        preset=saved or dict(enabled=False,values=[f[3] for f in e.keyframes.EFFECTS["denoise"]["fields"]],options={"method":"anchor"})
        comparison=noise_check.check(s,dict(project=key,media=s.get("media_revision",s["revision"]),
                                            preset=preset),st.assembly_parts)
        report["denoise"]={k:v for k,v in comparison.items() if k!="rows"}
        report["denoise"]["origin"]="saved" if saved else "default"
        report["denoise"]["seams"]=[r for r in comparison["rows"] if r["seam"]]
    if report["frames"]==1:
        stamps=[qc.pixel_stamp(audit.picture(next(audit.index(parts))))]
    if region is None:
        e.save(qc.cache_file(key,loop,qc.media_stamp(parts)),report)
    report["quality"]=qc.overview(s,key,parts,loop,stamps=stamps)
    if region is None:
        report["quality"]["readiness"]=delivery.readiness(s,report["quality"],report,parts,clip)
    return report


def match(s,key,body):
    first,last=int(body["first"]),int(body["last"])
    if first==last:raise ValueError("Choose a different reference frame")
    if body.get("effect"):
        layout=projects.timeline(s,key)
        group=layout["effects"][body["effect"]]
        if group["kind"]!="crop":raise ValueError("Expected a transform")
        layout["effects"][body["effect"]]={**group,"enabled":False}
        try:
            a,b=audit.pair(st.assembly_parts(s,key),first,last)
        finally:
            layout["effects"][body["effect"]]=group
    else:
        a,b=audit.pair(st.assembly_parts(s,key),first,last)
    result: dict[str, Any] = geometry.measure(a,b,body.get("region"),body.get("perspective",False))
    if "regions" in body:
        result["regions"]=[dict(id=roi.get("id"),**geometry.measure(a,b,roi)) for roi in body["regions"]]
    return result


def apply_group(s,key,body,out=None,preview=False):
    if body.get("revision")!=s["revision"]:raise ValueError("The project changed. Run inspect again")
    from contrast_studio.labs import sam_candidates
    body=sam_candidates.expand(s,key,body)
    draft,title,ident=edit_groups.prepare(s,key,body,st.metadata,st.edit_frames)
    event: dict[str, Any] = decisions.batch(draft,key,ident,title,body)
    manual=work_context.manual(decisions.select(s,key,event["spans"]))
    after=st.assembly_parts(draft,key)
    if not any(p["positions"] for *_,p in after):raise ValueError("No visible frames")
    group=draft["batches"][key][ident]
    toggle=body.get("op")=="toggle_batch"
    if not toggle or preview or out:
        before=st.assembly_parts(s,key)
        check=audit.verify(before,after,body.get("expected"),out,body.get("loop",False))
        check["manualChanges"]=dict(count=len(manual),recent=[work_context.compact(r,event["spans"]) for r in manual[:5]])
        if out:save(out/"verify.json",check)
        if preview:return check
        if check["boundaries"]["required"] and check["boundaries"]["unchecked"]:
            raise ValueError("Repair boundaries unchecked at positions "+str(check["boundaries"]["unchecked"]))
        if check["warnings"] and body.get("strict",True):
            raise ValueError("Verification found unexpected changes. Inspect verify.json and refine the expected result")
        if not toggle:
            group["check"]={k:check[k] for k in ("before","after","removed","added","warnings","boundaries")}
            group["check"]["changed"]=len(check["changes"])
    draft.setdefault("project_log",[]).append(dict(project=key,text=title,time=datetime.now(timezone.utc).isoformat(timespec="seconds")))
    event["check"]=None if toggle else group.get("check")
    st.commit(draft,title,event=event)
    return draft


def save(path,data):
    path.write_text(json.dumps(data,ensure_ascii=False,indent=2,allow_nan=False),encoding="utf-8")


def decision_scope(s,key,body):
    if "positions" in body:
        positions=body["positions"]
        if "first" in body or "last" in body or not isinstance(positions,list) or not positions:
            raise ValueError("Provide a list of output positions or range boundaries")
        addresses={row["number"]:row for row in frame_access.addresses(st.assembly_parts(s,key),projects.timeline(s,key))}
        spans=[]
        seen=set()
        for number in positions:
            if type(number)!=int or number not in addresses or number in seen:
                raise ValueError("Position missing or duplicated")
            seen.add(number)
            row=addresses[number]
            clip,pos=row["clip"],row["pos"]
            if spans and spans[-1][0]==clip and spans[-1][2]+1==pos:
                spans[-1][2]=pos
            else:
                spans.append([clip,pos,pos])
        return spans
    if "first" not in body:
        if "last" in body:raise ValueError("Provide the start of the range")
        projects.segments(s,key)
        return []
    parts=st.assembly_parts(s,key)
    count=sum(m["count"] for _,m,*_ in parts)
    first,last=body["first"],body.get("last",body["first"])
    e.frame_interval(count,first,last)
    spans=[]
    for lo,hi in ([(first,last)] if first<=last else [(first,count),(1,last)]):
        for slot,m,_,offset,_ in parts:
            a,b=max(0,lo-1-offset),min(m["count"]-1,hi-1-offset)
            if a<=b:spans.append([slot+"/"+m["id"],a,b])
    return spans


def prepare(s, body):
    """Create one independent clip or a sequence in the supplied order, atomically."""
    if body.get("revision") != s["revision"]:
        raise ValueError("Read the library revision before importing")
    if set(body) - {"revision", "name", "folder", "clips", "canvas", "loop", "passport", "crf", "sequence"}:
        raise ValueError("Check the project fields")
    folder = projects.folder_id(s, body.get("folder", ""))
    name = body.get("name", "")
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 80:
        raise ValueError("Enter a project name of up to 80 characters")
    name = name.strip()
    sources = body.get("clips")
    if not isinstance(sources, list) or not 1 <= len(sources) <= 64:
        raise ValueError("Provide 1 to 64 clips in playback order")
    sequence = body.get("sequence", len(sources) > 1)
    if not isinstance(sequence, bool) or not sequence and len(sources) > 1:
        raise ValueError("Multiple clips require a sequence")
    clips = []
    created = None
    for source in sources:
        activity.checkpoint(len(clips) + 1, len(sources), 'Import clips')
        if isinstance(source, str):
            source = {"path": source}
        if not isinstance(source, dict) or set(source) - {"path", "asset", "lane", "name"}:
            raise ValueError("Check the clip fields")
        if ("path" in source) == ("asset" in source):
            raise ValueError("Each clip needs one file path or library asset")
        lane = source.get("lane", 1)
        if type(lane) is not int or not 1 <= lane <= 64 or (not sequence and lane != 1):
            raise ValueError("Choose a valid track number")
        if "path" in source:
            path = Path(source["path"]).expanduser().resolve(strict=True)
            asset = e.ingest(path)
            projects.register_resource(s, asset, path.name, "video")
        else:
            asset = source["asset"]
            if not isinstance(asset, str) or projects.resources(s).get(asset, {}).get("kind") != "video":
                raise ValueError("Choose an imported video")
        meta = st.metadata(asset)
        title = source.get("name") or Path(meta["name"]).stem
        if not isinstance(title, str):
            raise ValueError("Enter a clip name")
        created = projects.change(s, dict(op="create", name=title if sequence else name,
                                          asset=asset, folder=folder))
        clips.append(dict(project=created[0], asset=asset, lane=lane, size=[meta["width"], meta["height"]],
                          frames=meta["count"], seconds=meta["duration"], vfr=meta["vfr"]))
    if created is None:
        raise ValueError("Provide 1 to 64 clips in playback order")
    key, message = created
    if sequence:
        key, message = projects.change(s, dict(op="create", name=name, folder=folder))
        for clip in clips:
            projects.change(s, dict(op="append", key=key, project=clip["project"], lane=clip["lane"]))
        projects.isolate_parts(s)
    projects.edit_timeline(s, dict(op="project_options", key=key, crf=body.get("crf", 16),
                                  loop=body.get("loop", False), canvas=body.get("canvas")), st.metadata)
    parts = st.assembly_parts(s, key)
    for clip, part in zip(clips, parts):
        clip["clip"] = part[0] + "/" + part[1]["id"]
    if "passport" in body:
        passport.update(s, key, body["passport"], parts)
    st.commit(s, message, event=decisions.event(key, message, kind="operation"))
    return dict(project=key, revision=s["revision"], clips=clips,
                fitRequired=len({tuple(c["size"]) for c in clips}) > 1 and not body.get("canvas"))


def resume(summary):
    """Keep enough context to choose the next action without dumping the timeline."""
    compact=work_context.compact
    result={k:summary[k] for k in ("project","name","revision","stage","timelineReady","next","loop",
                                  "canvas","frames","counts","topics","checked","pairs","clip","checks","timeline",
                                  "exportReview","deliverables","activity")}
    result["passport"]=passport.compact(summary["passport"])
    for k in ("lastEdit","lastDecision","lastManual","lastRejected"):result[k]=compact(summary[k])
    result["openReviews"]=[compact(r) for r in summary["openReviews"][:5]]
    result["openReviewCount"]=len(summary["openReviews"])
    reads=[]
    if result["passport"]["truncated"]:reads.append("passport")
    if (result["openReviewCount"]>len(result["openReviews"]) or
            any(not r or r.get("truncated") or r.get("totalSpans") for r in result["openReviews"])):
        reads.append("status")
    result["readBeforeDeciding"]=reads
    result["pending"]={k:dict(count=len(v),first=v[:10]) for k,v in summary["pending"].items()}
    for k in ("issues","blanks","missing"):
        result[k]=dict(count=len(summary[k]),first=summary[k][:5])
    file=summary["exportInfo"]
    result["exportInfo"]=file and dict(path=file["path"],current=file["current"],
                                        verified=file["current"] and file.get("verification",{}).get("ok"))
    return result


def export(action,s,key,body,out,loop):
    if body.get("revision",s["revision"])!=s["revision"]:raise ValueError("The edit changed")
    clip=body.get("clip")
    full=st.assembly_parts(s,key)
    selected=st.export_parts(full,clip)
    media=qc.media_stamp(full)
    scope=dict(clip=clip)
    before=None
    if action=="verify-export":
        path=body.get("path") or (delivery.latest(key,clip) or {}).get("path")
        if not path:raise ValueError("Specify path or render first")
    else:
        if out is None:raise ValueError("Choose a render folder")
        with st.writer():
            order=delivery.reserve_render(key,clip)
        if action=="deliver":
            if not qc.cache_file(key,loop,media).is_file():run_analysis(s,key,loop)
            before=execute("readiness",s,key,scope,loop=loop)
        path=st.render_project(s,key,out,clip=clip)
        with st.writer():
            saved=delivery.remember(s,key,path,media,clip,order)
        if action=="render":return saved
    result: dict[str, Any] = delivery.verify(s,key,selected,path,media,clip,out)
    with st.writer():
        result["attached"]=delivery.attach_check(result)
    verification=result["verification"]
    if result["attached"] and verification["ok"]:
        # Use the input snapshot. A newer render may already have won the registry slot.
        original=execute("readiness",s,key,scope,loop=loop)
        file=original["exportInfo"]
        if file and file["current"] and file.get("verification",{}).get("report")==verification["report"]:
            result["reviewFile"]=delivery.issue_review(original,"export",Path(verification["report"]).parent)
    if before is not None:
        result["readyBeforeRender"]=before["timelineReady"]
        current=st.state()
        result["projectChanged"]=qc.media_stamp(st.assembly_parts(current,key))!=media
        result["readiness"]=execute("readiness",current,key,scope,loop=loop)
    return result


def execute(action,s,key,body,out: Path | None=None,loop=None) -> dict[str, Any]:
    if action=="prepare":return prepare(s,body)
    if action=="folders" and key:
        raise ValueError("Folders are library-wide. Omit -p.")
    if action=="folders" and body:
        if body.get("revision")!=s["revision"]:
            raise ValueError("Library changed. Refresh the project list.")
        folder,changed=projects.organize(s,body)
        # Library organization is independent of every project's editing history.
        if changed:st.commit(s,history=False)
        return dict(revision=s["revision"],folder=folder,changed=changed,folders=projects.folders(s))
    if action in ("resume","folders") and not key:
        return dict(library=str(e.DATA),revision=s["revision"],folders=projects.folders(s),
                    projects={k:v["name"] for k,v in projects.assemblies(s).items()},
                    clips={k:s.get("clip_names",{}).get(k,k) for k,v in s["slots"].items() if v})
    if action=="inspect" and not key:
        return dict(revision=s["revision"],slots={k:s.get("clip_names",{}).get(k,k) for k,v in s["slots"].items() if v},
                    projects={k:v["name"] for k,v in projects.assemblies(s).items()},resources=projects.resources(s),
                    effects=projects.keyframes.EFFECTS,folders=projects.folders(s))
    if action=="compare" and body.get("points"):
        return frame_compare.read_pair(s,body,st.item,st.metadata,st.compare_preview)
    if not key:raise ValueError("Specify a project with -p")
    if key in s.get("takes",{}):raise ValueError("Specify the project that owns the clip")
    if loop is None:loop=projects.timeline(s,key).get("options",{}).get("loop",False)
    if action == "materials":
        return evidence.materials(key, body)
    if action == "findings":
        return evidence.findings(s, key, st.assembly_parts(s, key), loop, body)
    if action == "frames" and "export" in body.get("views", []):
        if body["views"] != ["export"] or body.get("address", "output") != "output" or out is None:
            raise ValueError("Choose only the MP4 view and use output frame numbers")
        parts = st.assembly_parts(s, key)
        st.export_parts(parts, body.get("clip"))
        return delivery.inspect_export(s, key, parts, body, out)
    if action=="context":
        return work_context.describe(s,key,st.assembly_parts(s,key),body,loop)
    if action == "marker-export":
        if not out or body.get("revision") != s["revision"]:
            raise ValueError("Choose a folder and confirm the current revision")
        view = markers.Track(s, key, st.assembly_parts(s, key)).view()
        if view["problems"]:
            raise ValueError("Resolve invalid markers before exporting")
        destination = out / ("markers-" + key[:8] + "-" + uuid.uuid4().hex[:8] + ".json")
        e.save(destination, {"format": "contrast.markers.v1", **view})
        return dict(path=str(destination), count=len(view["events"]))
    if action == "markers":
        if set(body) - {"upsert", "remove", "note", "revision", "project"}:
            raise ValueError("Check the marker request fields")
        track = markers.Track(s, key, st.assembly_parts(s, key))
        if markers.editing(body):
            track.update(body, st.commit)
        return dict(track.view())
    if action=="passport":
        parts=st.assembly_parts(s,key)
        if "fields" in body:
            if body.get("revision")!=s["revision"]:raise ValueError("The brief may have changed. Read it again")
            changed=passport.update(s,key,body["fields"],parts)
            if changed:
                title="Brief / "+", ".join(passport.FIELDS[n][0] for n in changed)
                st.commit(s,title,event=decisions.event(key,title,kind="operation",fields=changed))
        actual_loop=projects.timeline(s,key).get("options",{}).get("loop",False)
        return dict(project=key,revision=s["revision"],clips=passport.options(parts),
                    **passport.inspect(s,key,parts,actual_loop))
    if action in ("quality","readiness","status","resume","complete","accept"):
        parts=st.assembly_parts(s,key)
        if action=="quality" and "updates" in body:return qc.record(s,key,parts,loop,body,st.commit)
        st.export_parts(parts,body.get("clip"))
        result=qc.overview(s,key,parts,loop)
        path=qc.cache_file(key,loop,result["media"])
        report=e.read(path) if path.is_file() else None
        summary=delivery.readiness(s,result,report,parts,body.get("clip"))
        summary["canvas"]=parts[0][1]["canvas"] if parts else None
        if action in ("complete","accept"):
            if body.get("revision")!=s["revision"]:raise ValueError("Project revision changed")
            if loop!=summary["passport"]["actual"]["loop"]:raise ValueError("Check the project loop setting")
            row=delivery.signoff(summary,body,"ai" if action=="complete" else "human")
            st.commit(s,row["title"],history=False,event=row)
            return dict(revision=s["revision"],entry=row)
        if action=="readiness":return summary
        if action in ("status","resume"):
            events=decisions.select(s,key)
            summary["name"]=projects.assemblies(s).get(key,{}).get("name") or s.get("clip_names",{}).get(key,key)
            summary["lastEdit"]=next((r for r in reversed(events) if r.get("media")),None)
            summary["lastDecision"]=next((r for r in reversed(events) if r.get("outcome")),None)
            summary["lastRejected"]=next((r for r in reversed(events) if r.get("outcome")=="rejected"),None)
            summary["lastManual"]=next(iter(work_context.manual(events)),None)
            summary["activity"]=activity.status(key,recovery=True)
            summary["stage"]="export" if summary["timelineReady"] else "review" if report else "analysis"
            result: dict=dict(resume(summary) if action=="resume" else summary,library=str(e.DATA))
            if key in s.get("marker_tracks", {}):
                view = markers.Track(s, key, parts).view()
                result["markers"] = dict(count=len(view["events"]), problems=view["problems"][:5])
            return result
        result["readiness"]=summary
        if body.get("cached") and report:
            report["context"]["revision"]=s["revision"]
            result["report"]=report
        return result
    if action=="assess":
        if body.get("revision")!=s["revision"]:raise ValueError("Project revision changed")
        slot=body.get("slot",key)
        if slot not in {p["key"] for p in projects.segments(s,key)}:raise ValueError("Check the clip")
        st.assess(s,slot,body)
        return dict(revision=s["revision"])
    if action=="inspect":return describe(s,key)
    if action=="frames":return frame_access.inspect_frames(s,key,st.assembly_parts(s,key),body,out,st.preview_frame)
    if action in ("note","undo","redo"):
        if body.get("revision")!=s["revision"]:raise ValueError("Project revision changed")
        if action=="note":
            row=decisions.note(key,body,decision_scope(s,key,body))
            if body.get("resolves"):
                prev=next((x for x in decisions.open_reviews(s,key) if x["id"]==body["resolves"]),None)
                if not prev or row["outcome"]=="review":raise ValueError("Choose an open issue and a final decision")
                row.update(resolves=prev["id"],spans=prev["spans"])
            st.commit(s,row["title"],history=False,event=row)
        else:
            st.replay(s,action,key)
        return dict(revision=s["revision"],entry=s["decisions"][-1])
    if action=="report":
        scope=decision_scope(s,key,body)
        rows=decisions.select(s,key,scope)
        if "event" in body:
            entry=next((r for r in rows if r["id"]==body["event"]),None)
            if not entry:raise ValueError("Entry not found in the selected project or range")
            return dict(project=key,revision=s["revision"],entry=entry)
        groups=edit_groups.summaries(s).get(key,{})
        if scope:
            ids={r.get("batch") for r in rows}
            groups={k:g for k,g in groups.items() if k in ids or any(
                decisions.overlaps(scope,decisions.step_ranges(step,projects.timeline(s,key))) for step in g["steps"])}
        return dict(project=key,revision=s["revision"],scope=scope,groups=groups,decisions=rows,
                    journal=[r for r in s.get("project_log",[]) if r["project"]==key and not r.get("event")])
    if action in ("edit","batch","verify"):
        if action=="edit":body={**body,"commands":[body["command"]]}
        result=apply_group(s,key,dict(body,loop=loop),out,action=="verify")
        if action=="verify":return result
        return dict(revision=result["revision"],groups=edit_groups.summaries(result)[key])
    if action in ("render","verify-export","deliver"):
        return export(action,s,key,body,out,loop)
    if action=="geometry":return match(s,key,body)
    parts=st.assembly_parts(s,key)
    if action=="compare":return frame_compare.analyse(audit.pair(parts,body["first"],body["last"]))
    if action=="track":
        frames=drawing_review.window(parts,body["target"],body.get("radius",3),loop)
        if "region" not in body:
            return {"frames": frames}
        return drawing_review.measure(parts,frames,body["target"],body["region"]["rect"])
    if action in ("contact-sheet","pass"):
        if out is None:raise ValueError("Choose a contact sheet folder")
        audit.sheets(parts,out,loop,region=body.get("region"))
        save(out/"manifest.json",describe(s,key))
        if action=="contact-sheet":return dict(folder=str(out))
    report=run_analysis(s,key,loop,body.get("region"),clip=body.get("clip"))
    if out:
        save(out/"analysis.json",report)
        audit.sheets(parts,out,loop,report)
        result=dict(project=key,folder=str(out),frames=report["frames"],revision=s["revision"])
        if action=="pass" and body.get("region") is None:
            result["reviewFile"]=delivery.issue_review(report["quality"]["readiness"],"timeline",out)
        return result
    return report


def main():
    from contrast_studio import api
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["catalog", *api.ACTIONS])
    parser.add_argument("-p", "--project")
    parser.add_argument("--out", type=Path)
    parser.add_argument("--input", type=Path, help="UTF-8 JSON request")
    parser.add_argument("--loop", action=argparse.BooleanOptionalAction, default=None, help="Override the project loop check")
    args = parser.parse_args()
    body = json.loads(args.input.read_text(encoding="utf-8-sig")) if args.input else {}
    data = api.catalog() if args.action == "catalog" else api.call(args.action, args.project, body, args.out, args.loop)
    print(json.dumps(data, ensure_ascii=False, allow_nan=False))


if __name__=="__main__":
    configure=getattr(sys.stdout,"reconfigure",None)
    if callable(configure):configure(encoding="utf-8")
    try:main()
    except (ValueError,TypeError,KeyError,OSError) as exc:
        print(json.dumps({"error":str(exc)},ensure_ascii=False))
        sys.exit(1)
