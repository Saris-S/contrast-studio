"""Regression cases for intent, scope, review identity and recovery."""
import json
import os
from pathlib import Path
from time import time

from contrast_studio.workspace import decisions
from tests import test_workflow
from contrast_studio.clients import studio as st
from contrast_studio.commands import workflow as w


class Handoff(test_workflow.CommandFixture):
    def write(self,action,**fields):
        return self.execute(action,dict(revision=st.state()["revision"],**fields))

    def ready(self):
        report=w.run_analysis(st.state(),"primary",False)
        updates=[dict(to=n,quality="good",reason="Test picture") for n in range(1,9)]
        updates.extend(dict(topic=k,reason="Test sequence") for k in w.qc.TOPICS)
        updates.extend(dict(f,status="allowed",reason="Synthetic motion") for f in report["quality"]["readiness"]["issues"])
        self.write("quality",updates=updates)
        self.assertTrue(self.execute("resume",{})["timelineReady"])

    def test_requirements_never_inferred_and_do_not_change_render(self):
        old=self.execute("resume",{})
        self.assertEqual(old["checks"]["requirements"],"unknown")
        self.assertEqual(old["passport"]["actual"]["fps"],8)
        self.assertEqual(old["passport"]["fields"],{})
        media=st.state()["media_revision"]
        with decisions.manual_session():
            data=self.write("passport",fields=dict(size=dict(source="user",value="720x1080"),
                fps=dict(source="assumption",value=24),loop=dict(source="user",value=False)))
        self.assertEqual(data["required"],["size"])
        self.assertEqual(data["fields"]["size"]["author"],"human")
        self.assertEqual(st.state()["media_revision"],media)
        self.assertEqual(self.execute("resume",{})["checks"]["requirements"],"mismatch")
        self.assertEqual(self.execute("inspect",{})["canvas"],old["canvas"])
        with self.assertRaises(ValueError):self.execute("passport",dict(revision=old["revision"],fields={"size":None}))
        self.write("passport",fields={"size":None})
        self.assertEqual(self.execute("resume",{})["checks"]["requirements"],"review")
        self.write("undo")
        self.assertIn("size",self.execute("passport",{})["fields"])
        self.write("redo")
        self.assertNotIn("size",st.snapshot(st.state())["passports"]["primary"])

    def test_resume_preserves_requirements_and_names_missing_context(self):
        long_text="a"*350+" / preserve the last frame"
        self.write("passport",fields=dict(constraints=dict(value=long_text,source="ai"),
            intent=dict(value=long_text,source="agreed"),delivery=dict(value=long_text,source="user"),
            features=dict(value=long_text,source="ai")))
        for i in range(6):
            self.write("note",title=str(i),outcome="review",note=long_text,positions=[1])
        summary=self.execute("resume",{})
        fields=summary["passport"]["fields"]
        for key in ("constraints","intent","delivery"):self.assertEqual(fields[key]["value"],long_text)
        self.assertEqual(summary["passport"]["truncated"],["features"])
        self.assertEqual(summary["readBeforeDeciding"],["passport","status"])
        self.assertEqual(len(summary["openReviews"]),5)
        self.assertEqual(summary["openReviewCount"],6)
        all_data=self.execute("status",{})
        self.assertEqual(all_data["passport"]["fields"],self.execute("passport",{})["fields"])
        self.assertEqual(len(all_data["openReviews"]),6)
        self.assertEqual(all_data["openReviews"][-1]["note"],long_text)

    def test_one_long_question_has_a_continuation_even_when_count_fits(self):
        self.assertFalse(self.execute("resume",{})["readBeforeDeciding"])
        self.write("note",title="Review",note="a"*260,outcome="review")
        summary=self.execute("resume",{})
        self.assertEqual(summary["readBeforeDeciding"],["status"])
        self.assertIn("note",summary["openReviews"][0]["truncated"])

    def test_open_review_keeps_alternatives_and_verification(self):
        long_text="a"*300+" / check loop"
        self.write("note",title="Review",note="Inspect seam",outcome="review",
                   alternatives="Keep original",verification=long_text)
        summary=self.execute("resume",{})
        self.assertEqual(summary["readBeforeDeciding"],["status"])
        self.assertEqual(summary["openReviews"][0]["truncated"],["verification"])
        self.assertEqual(summary["openReviews"][0]["alternatives"],"Keep original")
        self.assertEqual(self.execute("status",{})["openReviews"][0]["verification"],long_text)

    def test_validation_is_atomic(self):
        rev=st.state()["revision"]
        for field,value in (("fps",0),("seconds","NaN"),("loop","true"),("size","bad"),("intent",None),
                            ("exports",["not-a-clip"]),("unknown","x")):
            with self.subTest(field=field),self.assertRaises(ValueError):
                self.write("passport",fields={"goal":dict(source="ai",value="Test"),field:dict(source="user",value=value)})
        with self.assertRaises(ValueError):self.write("passport",fields=dict(goal=dict(source="unknown",value="a")))
        self.assertEqual(st.state()["revision"],rev)
        self.assertFalse(self.execute("passport",{})["fields"])

    def test_context_addresses_only_visible_neighbors_and_keeps_rejected_choice(self):
        self.write("batch",strict=False,name="Cut",note="Synthetic",commands=[dict(op="cut",clip=self.clip,first=3,last=5)])
        entry=self.write("note",positions=[6],title="Alternative",outcome="rejected",note="Flash",author="human",
                         revisit="Changed lighting",alternatives="Softer light")["entry"]
        self.assertEqual(entry["author"],"ai")
        self.write("note",positions=[8],title="Other",note="Outside")
        result=self.execute("context",dict(positions=[2]))
        self.assertEqual(result["neighbors"][2],[1,6])
        self.assertEqual(result["frames"][6]["video_number"],3)
        self.assertEqual(result["history"]["total"],1)
        self.assertEqual(result["history"]["events"][0]["revisit"],"Changed lighting")
        self.assertEqual(self.execute("report",dict(event=entry["id"]))["entry"],entry)
        self.assertEqual(self.execute("context",dict(first=4))["neighbors"][4],[2,6])
        self.assertEqual(w.execute("context",st.state(),"primary",dict(first=1),loop=True)["neighbors"][1],[8,2])
        for bad in ({},{"first":0},{"positions":[True]},{"positions":[1,1]},{"positions":[2],"limit":0}):
            with self.assertRaises(ValueError):self.execute("context",bad)

    def test_history_is_paged_and_manual_changes_are_visible_before_write(self):
        with decisions.manual_session():self.execute("batch",self.body)
        manual=self.execute("resume",{})["lastManual"]
        for i in range(12):
            self.write("note",positions=[2],title="A",note="x"*3000)
        page=self.execute("context",dict(positions=[2],limit=3))
        self.assertEqual(page["history"]["lastManual"]["id"],manual["id"])
        self.assertEqual(page["history"]["nextOffset"],3)
        self.assertLess(len(json.dumps(page)),7000)
        self.assertIsNone(self.execute("context",dict(first=8))["history"]["lastManual"])
        new=dict(name="New",strict=False,note="Verify",commands=[dict(op="comment",clip=self.clip,i=1,text="check")])
        self.assertEqual(self.write("verify",**new)["manualChanges"]["recent"][0]["id"],manual["id"])

    def test_signoff_is_explicit_scoped_and_invalidated(self):
        self.ready()
        review=self.execute("pass",{})["reviewFile"]
        self.write("note",title="Test",note="Accepted decision",outcome="accepted")
        before=self.execute("resume",{})
        self.assertEqual(before["timeline"]["human"],"missing")
        stamp=before["timeline"]["stamp"]
        with self.assertRaises(ValueError):self.write("accept",target="timeline",stamp=stamp,note="no")
        with self.assertRaises(ValueError):self.write("complete",target="export",stamp=stamp,note="no export")
        self.write("complete",target="timeline",stamp=stamp,reviewFile=review,note="Reviewed test")
        with decisions.manual_session():self.write("accept",target="timeline",stamp=stamp,note="Test approval")
        after=self.execute("resume",{})
        self.assertEqual(after["timeline"]["ai"],"current")
        self.assertEqual(after["timeline"]["human"],"current")
        self.write("passport",fields=dict(intent=dict(value="New goal",source="user")))
        changed=self.execute("resume",{})
        self.assertTrue(changed["timelineReady"])
        self.assertEqual(changed["timeline"]["human"],"stale")
        self.assertEqual(changed["timeline"]["ai"],"stale")
        with self.assertRaises(ValueError):self.write("complete",target="timeline",stamp=stamp,reviewFile=review,note="Old")
        with self.assertRaises(ValueError):self.write("complete",target="timeline",stamp=changed["timeline"]["stamp"],reviewFile=review,note="Updated stamp")
        self.write("passport",fields=dict(size=dict(value="720×1080",source="agreed")))
        self.assertFalse(self.execute("resume",{})["timelineReady"])

    def test_each_export_needs_its_own_visual_review(self):
        self.ready()
        self.write("passport",fields=dict(exports=dict(value=["project",self.clip],source="user")))
        review=self.execute("deliver",{})["reviewFile"]
        before=self.execute("resume",{})
        self.assertEqual(before["checks"]["export"],"passed")
        stamp=before["exportReview"]["stamp"]
        self.write("complete",target="export",stamp=stamp,reviewFile=review,note="Decoded and reviewed test")
        report=self.execute("resume",{})
        self.assertEqual({row["scope"]:row["ai"] for row in report["deliverables"]},{"project":"current",self.clip:"missing"})
        self.assertEqual(report["timeline"]["ai"],"missing")
        self.execute("deliver",{})
        after=self.execute("resume",{})
        self.assertEqual(after["exportReview"]["ai"],"stale")
        with self.assertRaises(ValueError):self.write("complete",target="export",stamp=stamp,reviewFile=review,note="Wrong MP4")
        with self.assertRaises(ValueError):self.write("complete",target="export",stamp=after["exportReview"]["stamp"],reviewFile=review,note="Wrong MP4")
        clip_review=self.execute("deliver",dict(clip=self.clip))["reviewFile"]
        with self.assertRaises(ValueError):self.write("complete",target="export",stamp=after["exportReview"]["stamp"],reviewFile=clip_review,note="Wrong scope")

    def test_interrupted_job_is_uncertain_not_running_or_successful(self):
        path=w.activity.location("primary").with_suffix("")/"orphan.json"
        old=time()-300
        w.e.save(path,dict(action="render",status="running",time=old))
        os.utime(path,(old,old))
        result=self.execute("resume",{})
        self.assertEqual(result["activity"]["interrupted"]["status"],"unknown")
        self.assertEqual(result["activity"]["tasks"],[])
        self.assertIsNone(result["exportInfo"])
        with w.activity.observe("primary","verify",{}):pass
        self.assertIsNone(self.execute("resume",{})["activity"]["interrupted"])

    def test_receipt_requires_complete_materials_and_same_project(self):
        self.ready()
        self.assertNotIn("reviewFile",self.execute("contact-sheet",{}))
        result=self.execute("pass",{})
        review=result["reviewFile"]
        record=w.e.read(Path(review))
        stamp=self.execute("resume",{})["timeline"]["stamp"]
        self.assertEqual(stamp,record["stamp"])
        request=dict(target="timeline",stamp=stamp,note="Reviewed test",reviewFile=review)
        sheet=self.out/"sheet-0001.png"
        image=sheet.read_bytes()
        sheet.write_bytes(image[:-1])
        with self.assertRaisesRegex(ValueError,"Review materials"):self.write("complete",**request)
        sheet.write_bytes(image)
        w.e.save(Path(review),dict(record,project="other"))
        with self.assertRaises(ValueError):self.write("complete",**request)
        self.assertEqual(self.execute("resume",{})["timeline"]["ai"],"missing")

    def test_mp4_replacement_with_same_size_and_time_is_rejected(self):
        self.ready()
        self.execute("render",{})
        check=self.execute("verify-export",{})
        file=Path(check["path"])
        before=file.stat()
        with file.open("r+b") as output:
            output.seek(-1,2)
            byte=output.read(1)[0]
            output.seek(-1,2)
            output.write(bytes([byte^1]))
        os.utime(file,ns=(before.st_atime_ns,before.st_mtime_ns))
        stamp=self.execute("resume",{})["exportReview"]["stamp"]
        with self.assertRaisesRegex(ValueError,"Review materials"):
            self.write("complete",target="export",stamp=stamp,note="Wrong bytes",reviewFile=check["reviewFile"])

    def test_export_stamp_follows_verified_content_not_the_report_name(self):
        self.ready()
        result=self.execute("deliver",{})
        stamp=self.execute("resume",{})["exportReview"]["stamp"]
        self.write("complete",target="export",stamp=stamp,note="Test only",reviewFile=result["reviewFile"])
        self.execute("verify-export",{})
        current=self.execute("resume",{})["exportReview"]
        self.assertEqual((current["stamp"],current["ai"]),(stamp,"current"))
        path=w.delivery.registry("primary")
        verified=w.e.read(path)
        verified["verification"]["sha256"]="0"*64
        w.e.save(path,verified)
        after=self.execute("resume",{})["exportReview"]
        self.assertNotEqual(after["stamp"],stamp)
        self.assertEqual(after["ai"],"stale")

    def test_recover_manual_change_after_visual_review(self):
        self.ready()
        review=self.execute("pass",{})["reviewFile"]
        with decisions.manual_session():
            state=st.state()
            cmd=dict(self.body["commands"][1],key="primary")
            spans=decisions.ranges(cmd,st.projects.timeline(state,"primary"))
            key,title=st.projects.edit_timeline(state,cmd,st.metadata)
            st.commit(state,title,event=decisions.event(key,title,kind="operation",spans=spans))
        after=self.execute("resume",{})
        self.assertEqual(after["lastManual"]["author"],"human")
        self.assertEqual(after["pending"]["stale"]["first"],[2])
        self.assertEqual(after["counts"]["good"],7)
        self.assertEqual(after["checks"]["technical"],"missing")
        with self.assertRaises(ValueError):self.execute("batch",self.body)
        self.assertEqual(self.execute("context",dict(first=2))["frames"][2]["effects"][0]["kind"],"color")
        self.ready()
        stamp=self.execute("resume",{})["timeline"]["stamp"]
        revision=st.state()["revision"]
        for fields in ({},{"reviewFile":review}):
            with self.assertRaises(ValueError):
                self.write("complete",target="timeline",stamp=stamp,note="New stamp only",**fields)
        self.assertEqual(st.state()["revision"],revision)
        new=self.execute("pass",{})["reviewFile"]
        self.write("complete",target="timeline",stamp=stamp,reviewFile=new,note="New review")
        self.assertEqual(self.execute("resume",{})["timeline"]["ai"],"current")
