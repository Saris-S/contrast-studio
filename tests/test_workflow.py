"""Exercise the same commands as the operator on a temporary project."""
from concurrent.futures import ThreadPoolExecutor
import tempfile
from pathlib import Path
import subprocess
from threading import Event
import unittest
from unittest.mock import patch

from contrast_studio import api
from contrast_studio.media import engine as e
from contrast_studio.analysis import frame_compare
from contrast_studio.media import geometry
from contrast_studio.clients import studio as st
from contrast_studio.commands import workflow
from contrast_studio.timeline import edit_groups

cv,np=e.cv2,e.np


class Transforms(unittest.TestCase):
    def test_alignment_and_legacy(self):
        img=np.random.default_rng(42).integers(0,255,(192,256,3),dtype=np.uint8)
        shifted=cv.warpAffine(img,np.float32([[1,0,4],[0,1,-2]]),(256,192))
        report=geometry.measure(img,shifted)
        self.assertTrue(report["reliable"])
        aligned=e.apply_effects(shifted,{"crop":report["values"]})
        self.assertLess(float(cv.absdiff(img,aligned)[10:-10,10:-10].mean()),2)
        old=[108,48,51,3]
        np.testing.assert_array_equal(e.apply_effects(img,{"crop":old}),e.apply_effects(img,{"crop":old+geometry.DEFAULT[4:]}))
        self.assertFalse(geometry.measure(img*0,img*0)["reliable"])

    def test_perspective_and_bounds(self):
        values=geometry.DEFAULT[:]
        values[14]=10
        points=geometry.quad(values,200,120)
        np.testing.assert_allclose(points[0],[20,0])
        values[14]=100
        with self.assertRaises(ValueError):geometry.quad(values,200,120)

    def test_transparent_overlay(self):
        under=np.full((64,64,3),95,np.uint8)
        with patch.object(e,"patch_source",return_value=under*2):
            out=e.apply_patch_image(under,{"opacity":1,"points":[]},64,
                    {"crop":[50,50,50,0],"_options":{"crop":{"border":"transparent"}}})
        self.assertEqual(out[0,0,0],95)
        self.assertEqual(out[32,32,0],190)


class CommandFixture(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.out=Path(folder.name)
        env=patch.object(e,"DATA",self.out/"library")
        env.start()
        self.addCleanup(env.stop)
        self.addCleanup(st.metadata.cache_clear)
        src=self.out/"source.mp4"
        subprocess.run([str(e.FF),"-v","error","-f","lavfi","-i","testsrc2=s=96x128:r=8:d=1",str(src)],check=True)
        s=st.state()
        asset=e.ingest(src)
        st.select(s,"primary",asset)
        st.commit(s,history=False)
        clip="primary/"+asset
        self.body: dict=dict(revision=s["revision"],name="Test",note="Inspect locally",strict=False,commands=[
            dict(op="comment",clip=clip,i=1,text="reason"),
            dict(op="effect",kind="color",chunks=[[clip,1,1]],
                 keys=[dict(at=0,ease="linear",values=[5,100,100,100,100,100])])])
        self.clip=clip

    def execute(self,action,body):
        return workflow.execute(action,st.state(),"primary",body,self.out)


class ProjectFolders(CommandFixture):
    def catalog(self,**request):
        state=st.state()
        if request:request.setdefault("revision",state["revision"])
        return workflow.execute("folders",state,None,request)

    def test_move_clips_and_assemblies_without_revising_media_or_history(self):
        current=st.state()
        current["assemblies"]={"sequence":dict(name="Example",parts=[])}
        st.commit(current,history=False)
        before=st.state()
        self.assertEqual(self.catalog()["folders"],{})
        created=self.catalog(op="create",name="  Sequence A  ",projects=["sequence","primary"])
        folder=created["folder"]
        self.assertEqual(created["folders"][folder],dict(name="Sequence A",projects=["primary","sequence"]))
        self.assertEqual(st.snapshot(st.state())["folders"],created["folders"])
        for action in ("resume","inspect"):
            self.assertEqual(workflow.execute(action,st.state(),None,{})["folders"],created["folders"])
        self.assertFalse(self.catalog(op="move",folder=folder,projects=["primary"])["changed"])
        self.assertEqual(st.state()["revision"],before["revision"]+1)
        other=self.catalog(op="create",name="Alternatives")["folder"]
        moved=self.catalog(op="move",folder=other,projects=["sequence"])
        self.assertEqual(moved["folders"][folder]["projects"],["primary"])
        self.assertEqual(moved["folders"][other]["projects"],["sequence"])
        changed=self.catalog(op="update",folder=folder,name="Sequence A 2",projects=["sequence"])
        self.assertEqual(changed["folders"][folder],dict(name="Sequence A 2",projects=["sequence"]))
        self.assertEqual(changed["folders"][other]["projects"],[])
        self.catalog(op="move",folder="",projects=["sequence"])
        self.catalog(op="move",folder=folder,projects=["sequence","primary"])
        self.catalog(op="delete",folder=folder)
        after=st.state()
        self.assertEqual(after["project_locations"],{})
        for field in ("media_revision","history","recipes","assemblies","slots","takes","decisions"):
            self.assertEqual(after.get(field),before.get(field),field)

    def test_invalid_membership_and_stale_edits_are_atomic(self):
        workspace = st.state()
        workspace["assemblies"] = {"sequence": dict(name="Sequence", parts=[dict(project="primary", lane=1)])}
        st.commit(workspace, history=False)
        folder=self.catalog(op="create",name="Test",projects=["primary"])["folder"]
        before=st.state()
        for request in [dict(op="create",name="   "),dict(op="create",name="tEST"),
                        dict(op="delete",folder=folder,revision=before["revision"]-1),
                        dict(op="move",folder="lost",projects=["primary"]),
                        dict(op="update",folder=folder,name="Other",projects=["sequence","missing"]),
                        dict(op="update",folder=folder,projects=[next(iter(before["takes"]))]),
                        dict(op="move",folder="",projects=["secondary"])]:
            with self.subTest(request=request),self.assertRaises(ValueError):
                self.catalog(**request)
        self.assertEqual(st.state(),before)

    def test_creation_and_undo_preserve_folder_across_reload(self):
        folder=self.catalog(op="create",name="Finished")["folder"]
        state=st.state()
        project,title=st.projects.change(state,dict(op="create",name="Separate project",folder=folder))
        st.commit(state,title)
        st.replay(st.state(),"undo",project)
        self.assertEqual(self.catalog()["folders"][folder]["projects"],[])
        self.catalog(op="update",folder=folder,name="New",projects=["primary"])
        st.replay(st.state(),"redo",project)
        self.assertEqual(self.catalog()["folders"][folder]["projects"],["primary",project])
        src=str(self.out/"source.mp4")
        created=workflow.execute("prepare",st.state(),None,dict(name="Test",revision=st.state()["revision"],
                                 clips=[src,src],folder=folder))
        ids=[clip["project"] for clip in created["clips"]]
        self.assertCountEqual(self.catalog()["folders"][folder]["projects"],["primary",project,*ids,created["project"]])


class Commands(CommandFixture):
    def test_exact_key_reduction_on_new_batch_only(self):
        values=[8,17,26,34,55,38,17]
        keys=[dict(at=i,ease="linear",values=[v]) for i,v in enumerate(values)]
        command=dict(op="effect",kind="opacity",keys=keys,chunks=[[self.clip,0,6]])
        for keep in (True,False):
            state=st.state()
            body=dict(self.body,commands=[dict(command,keep_keys=keep)])
            draft,_,_=edit_groups.prepare(state,"primary",body,st.metadata,st.edit_frames)
            saved=next(iter(st.projects.timeline(draft,"primary")["effects"].values()))["keys"]
            self.assertEqual([k["at"] for k in saved],list(range(7)) if keep else [0,2,3,4,5,6])
            self.assertEqual(st.projects.keyframes.samples("opacity",saved,7),[[v] for v in values])
        self.assertEqual(len(keys),7)
        plan=st.projects.keyframes.simplify("opacity",keys,7,0,2)
        self.assertEqual((plan["after"],plan["error"]),(4,2))

    def test_curve_reduction_per_parameter_and_between_keys(self):
        k=st.projects.keyframes
        keys: list[dict]=[dict(at=i*2,ease="linear",values=[v,100,100,100,100,100]) for i,v in enumerate((0,5,10))]
        keys[1]["eases"]={"0":"hold","1":"smooth"}
        self.assertEqual(k.simplify("color",keys,5,0)["keys"],keys)
        keys[1]["eases"]["0"]="linear"
        plan=k.simplify("color",keys,5,0)
        self.assertEqual(plan["keys"][1]["fields"],[1,2,3,4,5])
        self.assertEqual(plan["keys"][1]["eases"],{"1":"smooth"})
        self.assertEqual(k.samples("color",plan["keys"],5),k.samples("color",keys,5))
        for field,tolerance in ((None,1),(0,-1),(6,0)):
            with self.assertRaises(ValueError):k.simplify("color",keys,5,field,tolerance)

    def test_visible_quality_decisions_are_local_and_undoable(self):
        def read(**body):
            return workflow.execute("quality",st.state(),"primary",body,loop=False)
        before=st.state()
        report=workflow.run_analysis(before,"primary",False)
        self.assertIn("delta",workflow.qc.KINDS)
        self.assertEqual(len(report["traces"][0]),7)
        self.assertNotIn("quality",read(cached=True)["report"])
        updates=[dict(to=n,quality="good",reason="Checked") for n in (2,3)]
        updates+=[{"from":1,"to":2,"kind":k,"status":"intent","reason":"Planned"} for k in ("texture","geometry")]
        updates.append(dict(topic="summary",reason="First pass"))
        rev=before["revision"]
        with self.assertRaises(ValueError):
            read(revision=rev,updates=updates+[{"from":1,"to":3,"kind":"flow","status":"fixed","reason":"Not neighbors"}])
        self.assertEqual(st.state()["revision"],rev)
        result=read(revision=rev,updates=updates)
        self.assertEqual(result["counts"]["good"],2)
        self.assertEqual(len(result["findings"]),2)
        self.assertEqual(read(cached=True)["report"]["context"]["revision"],result["revision"])
        with self.assertRaises(ValueError):read(revision=rev,updates=updates)
        s=st.state()
        workflow.execute("edit",s,"primary",dict(self.body,revision=s["revision"],command=self.body["commands"][1]))
        after=read(cached=True)
        self.assertNotIn("report",after)
        self.assertEqual(after["counts"]["stale"],1)
        self.assertEqual(after["counts"]["good"],1)
        self.assertTrue(after["topics"]["summary"]["stale"])
        self.assertTrue(all(f["status"]=="recheck" for f in after["findings"]))
        st.replay(st.state(),"undo","primary")
        self.assertEqual(read()["counts"]["good"],2)
        st.replay(st.state(),"undo","primary")
        self.assertEqual(read()["counts"]["unknown"],8)
        st.replay(st.state(),"redo","primary")
        self.assertEqual(read()["findings"][0]["status"],"intent")

    def test_project_preferences(self):
        state=st.state()
        cmd=dict(key="primary",op="project_options",loop=True,crf=12)
        for invalid in [dict(crf=99),dict(loop="false"),dict(crf=True)]:
            with self.assertRaises(ValueError):
                st.projects.edit_timeline(state,{**cmd,**invalid},st.metadata)
        st.projects.edit_timeline(state,cmd,st.metadata)
        self.assertEqual(workflow.describe(state,"primary")["layout"]["options"],dict(loop=True,crf=12))
        with patch.object(e,"render",side_effect=lambda m,r,path,crf:path.touch()) as render:
            st.render_project(state,"primary",self.out)
            self.assertEqual(render.call_args.kwargs["crf"],12)
        with patch.object(workflow.drawing_review,"window",return_value=[]) as window, patch.object(workflow.drawing_review,"measure"):
            body=dict(target=1,region=dict(rect=[0,0,.4,.4]))
            workflow.execute("track",state,"primary",body)
            self.assertTrue(window.call_args.args[-1])
            workflow.execute("track",state,"primary",body,loop=False)
            self.assertFalse(window.call_args.args[-1])

    def test_preview_cache_is_isolated_and_follows_external_edits(self):
        before=st.preview_state()
        revision=before["revision"]
        before["slots"]["primary"]=None
        self.assertTrue(st.preview_state()["slots"]["primary"])
        self.assertNotIn("history",before)
        self.execute("batch",self.body)
        self.assertEqual(st.preview_data()[0],revision+1)
        self.assertEqual(st.snapshot(st.state())["timelines"]["primary"]["effects"],
                         st.preview_state()["timelines"]["primary"]["effects"])

    def test_activity_is_separate_from_workspace_and_survives_failure(self):
        before=st.state()
        with self.assertRaisesRegex(ValueError,"invalid"):
            with workflow.activity.observe("primary","verify",{}):
                self.assertEqual(workflow.activity.latest("primary")["status"],"running")
                self.assertIsNone(workflow.activity.latest("other"))
                raise ValueError("invalid")
        self.assertEqual(workflow.activity.latest("primary")["error"],"invalid")
        self.assertEqual(before,st.state())

    def test_concurrent_activity_keeps_the_longer_job_visible(self):
        activity=workflow.activity
        with activity.observe("primary","render",{}):
            with activity.observe("primary","frames",{}):
                status=activity.status("primary")
                self.assertEqual({row["action"] for row in status["tasks"]},{"render","frames"})
            self.assertEqual(activity.latest("primary")["action"],"render")
            with self.assertRaises(ValueError):
                with activity.observe("primary","verify",{}):raise ValueError("bad input")
            status=activity.status("primary")
            self.assertEqual(status["task"]["status"],"running")
            self.assertEqual(status["last"]["error"],"bad input")
        self.assertEqual(activity.status("primary")["tasks"],[])
        self.assertEqual(activity.latest("primary")["status"],"done")

    def test_noise_requires_two_renderable_outputs_in_all_local_paths(self):
        state=st.state()
        st.edit_frames(state,"primary",1,1,"cut")
        cmd=dict(op="effect",key="primary",kind="denoise",chunks=[[self.clip,0,1]],
                 keys=[dict(at=0,ease="linear",values=[3,6,100])],options=dict(method="previous"))
        with self.assertRaisesRegex(ValueError,"two visible"):
            workflow.execute("verify",state,"primary",dict(self.body,commands=[cmd]))
        with self.assertRaisesRegex(ValueError,"two visible"):
            st.projects.edit_timeline(state,dict(key="primary",op="paste_effects",rows=[cmd],chunks=cmd["chunks"]),st.metadata)
        with self.assertRaisesRegex(ValueError,"two visible"):
            st.temporal.register(state,dict(cmd,project="primary",media=state.get("media_revision",state["revision"])),st.metadata)
        st.projects.edit_timeline(state,dict(cmd,chunks=[[self.clip,0,2]]),st.metadata)
        group=next(iter(state["timelines"]["primary"]["effects"]))
        toggle=dict(op="toggle_effect",key="primary",id=group)
        st.projects.edit_timeline(state,toggle,st.metadata)
        st.projects.edit_timeline(state,dict(key="primary",op="hide_cells",frames=[self.clip+"/2"]),st.metadata)
        with self.assertRaisesRegex(ValueError,"two visible"):
            st.projects.edit_timeline(state,toggle,st.metadata)
        self.assertFalse(state["timelines"]["primary"]["effects"][group]["enabled"])

    def test_layer_read_matches_comparison_and_is_separate_from_cell(self):
        state=st.state()
        cmd=dict(self.body["commands"][1],key="primary",options={"lane":1})
        st.projects.edit_timeline(state,cmd,st.metadata)
        effect=next(iter(state["timelines"]["primary"]["effects"]))
        query=dict(positions=[2],lane=1,effect=effect,views=["cell","layer","contribution","without","result"])
        images=workflow.execute("frames",state,"primary",query,self.out)["frames"][0]["images"]
        pictures={view:e.image_read(Path(path)) for view,path in images.items()}
        self.assertFalse(np.array_equal(pictures["layer"],pictures["cell"]))
        np.testing.assert_array_equal(pictures["without"],pictures["cell"])
        np.testing.assert_array_equal(pictures["result"],pictures["layer"])
        points: list[dict]=[dict(key="primary",pos=1,i=1,preview=dict(view=view,lane="1")) for view in ("cell","layer","contribution")]
        with patch.object(frame_compare,"analyse",side_effect=lambda frames,*args:frames):
            frames=api.invoke("compare", state, "primary", {"points":points})
        for point,image in zip(points,frames,strict=True):
            np.testing.assert_array_equal(pictures[point["preview"]["view"]],image)
        with self.assertRaises(ValueError):st.compare_preview(state,dict(points[1],preview={"view":"layer"}))

    def test_discontinuous_decision_and_deleted_effect_keep_exact_spans(self):
        row=self.execute("note",dict(title="Pose",note="Check",positions=[7,8,2],revision=self.body["revision"]))["entry"]
        self.assertEqual(row["spans"],[[self.clip,6,7],[self.clip,1,1]])
        self.assertEqual(self.execute("report",dict(positions=[1,3]))["decisions"],[])
        for bad in ([],[1,1],[True],[9]):
            with self.assertRaises(ValueError):self.execute("report",dict(positions=bad))
        self.execute("batch",dict(self.body,revision=st.state()["revision"]))
        state=st.state()
        effect=next(iter(state["timelines"]["primary"]["effects"]))
        self.execute("batch",dict(self.body,revision=state["revision"],commands=[dict(op="remove_effect",id=effect)]))
        report=self.execute("report",dict(positions=[2]))
        self.assertEqual(report["decisions"][-1]["revision"],state["revision"]+1)
        self.assertEqual(report["decisions"][-1]["spans"],[[self.clip,1,1]])

    def test_operator_frame_views_match_render_and_expand_timing(self):
        state=st.state()
        layout=st.projects.timeline(state,"primary")
        layout["timing_groups"]={"t":dict(lane=1,clip=self.clip,first=0,last=4,pin=7,drawings=[0,2,2,4])}
        state.setdefault("timelines",{})["primary"]=layout
        query=dict(address="drawing",positions=[2,3],views=["result","raw","layer","contribution"],lane=1)
        rows=workflow.execute("frames",state,"primary",query,self.out)["frames"]
        self.assertEqual([x["output"] for x in rows],[None,2,3])
        self.assertEqual(rows[0]["reason"],"timing")
        self.assertEqual(rows[0]["source"],2)
        self.assertNotIn("result",rows[0]["images"])
        m,r=st.item(state,"primary")
        for row in rows[1:]:
            self.assertEqual(row["source"],3)
            self.assertEqual(row["outputs"],[2,3])
            img=e.frame(m,r,e.picture_ref(m,row["pos"],2))
            np.testing.assert_array_equal(e.image_read(Path(row["images"]["result"])),img)
        with self.assertRaises(ValueError):self.execute("frames",dict(positions=[0]))

    def test_inverted_overlay_complements_coverage(self):
        points=[[.12,.1],[.5,.1],[.5,.8],[.12,.8]]
        mask=dict(points=points,feather=3)
        normal=e.patch_matte(96,128,mask,96)
        inverted=e.patch_matte(96,128,dict(mask,invert=True),96)
        self.assertTrue(np.all(normal+inverted==255))

    def test_stack_curve_has_independent_keys_mask_and_source_equivalence(self):
        image=np.arange(256,dtype=np.uint8)[None,:,None].repeat(64,0).repeat(3,2)
        neutral=[64,128,192]*4
        values=[82,131,207]+neutral[3:]
        keys=[dict(at=i,ease="linear",values=v) for i,v in enumerate([neutral,neutral,values])]
        samples=e.keyframes.samples("curves",keys,3)
        self.assertEqual(samples[1],neutral)
        expected=cv.LUT(image,e.ffmpeg_curve_lut(e.curve_key({"master":values[:3]})))
        np.testing.assert_array_equal(e.apply_effects(image,{"curves":samples[2]}),expected)
        mask=dict(points=[[0,0],[.5,0],[.5,1],[0,1]],feather=0)
        altered=e.apply_effects(image,{"curves":values,"_options":{"curves":{"mask":mask}}})
        alpha=e.patch_matte(256,64,mask,256)[:,:,None].astype(np.float32)/255
        np.testing.assert_array_equal(altered,np.rint(image+(expected.astype(np.float32)-image)*alpha))
        np.testing.assert_array_equal(altered[2:-2,:100],expected[2:-2,:100])
        np.testing.assert_array_equal(altered[:,150:],image[:,150:])

    def test_decision_is_retained_across_undo_redo_and_branch(self):
        self.execute("batch",self.body)
        row=self.execute("report",dict(first=2))["decisions"][-1]
        self.assertEqual(row["note"],"Inspect locally")
        self.assertEqual(len(row["operations"]),2)
        self.assertNotIn(row,self.execute("report",dict(first=6))["decisions"])
        for action in ("undo","redo","undo"):st.replay(st.state(),action,"primary")
        history=self.execute("report",{})["decisions"]
        self.assertEqual(history[-1]["related"],row["id"])
        self.assertIn("stale_since",next(x for x in history if x["id"]==row["id"]))

    def test_decision_is_retained_and_only_affected_checks_become_stale(self):
        rev=st.state()["revision"]
        note=dict(revision=rev,title="Leg",note="Avoid moving the edge",first=7,last=2,
                  outcome="rejected",verification="Checked original")
        entry=self.execute("note",note)["entry"]
        self.assertEqual(entry["spans"],[[self.clip,6,7],[self.clip,0,1]])
        self.assertFalse(entry["media"])
        with self.assertRaises(ValueError):self.execute("note",note)
        self.assertEqual(self.execute("report",dict(first=4))["decisions"],[])
        self.execute("batch",dict(self.body,revision=rev+1))
        self.assertEqual(self.execute("report",dict(first=1))["decisions"][0]["stale_since"],rev+2)
        for action in ("undo","redo"):
            row=self.execute(action,dict(revision=st.state()["revision"]))["entry"]
            self.assertEqual(row["action"],action)
        self.assertEqual(self.execute("report",dict(first=7))["decisions"][0]["id"],entry["id"])

    def test_group_round_trip_and_conflict(self):
        s=st.state()
        result=self.execute("batch",self.body)
        ident=next(iter(result["groups"]))
        self.assertEqual(len(st.state()["history"]["undo"]),len(s.get("history",{}).get("undo",[]))+1)
        self.assertEqual(st.state()["frame_comments"][self.clip]["base"]["1"],"reason")
        self.assertEqual(result["groups"][ident]["check"]["changed"],1)
        self.assertTrue(list(self.out.glob("verify-*.png")))
        new=st.state()
        new["frame_comments"][self.clip]["base"]["1"]="manual"
        with self.assertRaises(ValueError):edit_groups.toggle(new,"primary",ident,False)
        for enabled in (False,True):
            self.execute("batch",dict(op="toggle_batch",enabled=enabled,id=ident,revision=st.state()["revision"],strict=False))
            self.assertEqual(bool(st.state()["timelines"]["primary"]["effects"]),enabled)
        st.replay(st.state(),"undo","primary")
        self.assertFalse(st.state()["batches"]["primary"][ident]["enabled"])
        st.replay(st.state(),"redo","primary")
        self.assertTrue(st.state()["batches"]["primary"][ident]["enabled"])

    def test_dry_run_atomic_failure_and_mask_guard(self):
        before=st.state()
        data=dict(self.body,expected={"region":{"rect":[0,0,.1,.1]}},strict=True)
        check=self.execute("verify",data)
        self.assertGreater(check["changes"][0]["outside"],0)
        with self.assertRaises(ValueError):self.execute("batch",data)
        with self.assertRaises(ValueError):self.execute("batch",dict(self.body,commands=self.body["commands"]+[{"op":"invalid"}]))
        with self.assertRaises(ValueError):self.execute("batch",dict(self.body,revision=-1))
        self.assertEqual(before,st.state())

    def test_verify_composite_boundary_and_invalid_input(self):
        body: dict=dict(self.body,strict=True)
        cmd=body["commands"][1]
        cmd["keys"][0]["values"][0]=1
        mask=dict(points=[[.1,.1],[.9,.1],[.9,.9],[.1,.9]],feather=3)
        for expected in [dict(region=dict(mask=mask)),dict(region={}),dict(regoin={}),
                         dict(regions={"2":{"points":mask["points"],"extra_masks":[]}}),
                         dict(region={"effect":"auto"})]:
            with self.assertRaises(ValueError):self.execute("batch",dict(body,expected=expected))
        with self.assertRaises(ValueError):self.execute("batch",dict(body,note="  "))
        self.assertEqual(st.state()["revision"],body["revision"])
        self.assertEqual(self.execute("verify",body)["changes"][0]["boundary"],"unchecked")
        cmd["options"]=dict(mask=mask,extra_masks=[dict(mode="subtract",mask=dict(
            points=[[.35,.35],[.65,.35],[.65,.65],[.35,.65]],feather=0))])
        body["expected"]=dict(positions=[2],region=dict(effect="auto"))
        row=self.execute("verify",body)["changes"][0]
        self.assertEqual((row["boundary"],row["outside"]),("inside",0))
        self.execute("batch",body)

    def test_local_repair_requires_complete_boundary_coverage(self):
        cmd=self.body["commands"][1]
        cmd["chunks"][0][2]=2
        cmd["keys"][0]["values"][0]=.5
        cmd["keys"].append(dict(cmd["keys"][0],at=1))
        region={"rect":[0,0,1,1]}
        body=dict(self.body,commands=[cmd],expected=dict(positions=[2,3],regions={"2":region}))
        info=self.execute("verify",body)
        self.assertEqual(info["boundaries"],dict(checked=1,unchecked=[3],required=True))
        self.assertIn(dict(frame=3,loss="unchecked"),info["warnings"])
        for strict in (True,False):
            with self.assertRaisesRegex(ValueError,"3"):self.execute("batch",dict(body,strict=strict))
        self.assertEqual(st.state()["revision"],body["revision"])
        body["expected"]["regions"]["3"]=region
        self.execute("batch",dict(body,strict=True))

    def test_external_freeze_and_deliberate_hold(self):
        # A stopped 32px detail in the delivery resolution was missed by global MAE.
        frames=np.full((8,1080,720,3),128,np.uint8)
        for i,pic in enumerate(frames):pic[500:532,50+60*i:82+60*i]=255
        def encode(name,data):
            path=self.out/(name+".mp4")
            subprocess.run([str(e.FF),"-v","error","-f","rawvideo","-pix_fmt","bgr24",
                "-s","720x1080","-r","8","-i","pipe:0","-c:v","libx264","-pix_fmt","yuv420p",
                "-crf","10",str(path)],input=data.tobytes(),check=True)
            return path
        s=st.state()
        st.select(s,"primary",e.ingest(encode("moves",frames)))
        st.commit(s)
        actual=self.execute("render",{})
        check=self.execute("verify-export",{})
        self.assertTrue(check["attached"])
        self.assertTrue(check["verification"]["ok"],check)
        frozen=encode("still",np.repeat(frames[:1],8,axis=0))
        other=self.execute("verify-export",dict(path=str(frozen)))
        self.assertFalse(other["attached"])
        flags=other["verification"]["flags"]
        self.assertEqual([x["output"] for x in flags if "localFreeze" in x["reasons"]],list(range(2,9)))
        self.assertTrue(all(x["area"] for x in flags))
        retained=self.execute("status",{})["exportInfo"]
        self.assertEqual(retained["path"],actual["path"])
        self.assertTrue(retained["verification"]["ok"])
        s=st.state()
        st.select(s,"primary",e.ingest(frozen))
        st.commit(s)
        self.assertTrue(self.execute("verify-export",dict(path=str(frozen)))["verification"]["ok"])

    def test_prepare_with_canvas_creates_the_project_in_one_revision(self):
        state=st.state()
        src=str(self.out/"source.mp4")
        canvas=dict(size=[720,1080],fit="cover")
        data=workflow.execute("prepare",state,None,dict(name="Portrait",revision=state["revision"],
                              clips=[src]*4,canvas=canvas))
        saved=st.state()
        self.assertEqual(saved["revision"],self.body["revision"]+1)
        self.assertEqual(saved["media_revision"],saved["revision"])
        self.assertEqual(workflow.execute("resume",saved,data["project"],{})["canvas"],canvas)
        parts=st.assembly_parts(saved,data["project"])
        self.assertEqual([m["canvas"] for _,m,*_ in parts],[canvas]*4)
        self.assertEqual(workflow.audit.picture(next(workflow.audit.index(parts))).shape,(1080,720,3))

    def test_canvas_resize_without_pixel_delta_verifies_and_undoes(self):
        for size in ([192,256],[144,216],[48,64]):
            with self.subTest(size=size):
                settings=dict(op="project_options",loop=False,crf=16,canvas=dict(size=size,fit="contain"))
                body=dict(self.body,commands=[settings],strict=True,revision=st.state()["revision"])
                check=self.execute("verify",body)
                self.assertEqual(check["before"]["size"],[96,128])
                self.assertEqual(check["after"]["size"],size)
                self.assertEqual(check["changes"],[])
                self.assertEqual(check["warnings"],[])
                self.execute("batch",body)
                self.assertEqual(self.execute("resume",{})["canvas"],settings["canvas"])
                self.execute("undo",dict(revision=st.state()["revision"]))
                self.assertEqual(self.execute("resume",{})["canvas"]["size"],[96,128])

    def test_one_frame_insert_keeps_duration_and_next_timestamp(self):
        src=self.out/"short.mp4"
        subprocess.run([str(e.FF),"-v","error","-f","lavfi","-i","testsrc2=s=96x128:r=30",
                        "-frames:v","14",str(src)],check=True)
        s=st.state()
        project=workflow.execute("prepare",s,None,dict(name="Insert",revision=s["revision"],
                                 clips=[str(src)]*4))["project"]
        def run(action,**args):return workflow.execute(action,st.state(),project,args,self.out)
        clip=run("inspect")["clips"][1]["clip"]
        run("batch",revision=st.state()["revision"],name="Insert",note="Use one frame",
            expected=dict(frames=43,seconds=43/30),strict=False,commands=[dict(op="cut",clip=clip,first=2,last=14)])
        run("render")
        report=run("verify-export")["verification"]
        self.assertEqual(report["frames"],43)
        rows=e.read(Path(report["report"]))["measurements"]
        self.assertAlmostEqual(rows[14]["seconds"],1/30,places=5)
        self.assertAlmostEqual(rows[15]["pts"],15/30,places=5)
        self.assertAlmostEqual(report["seconds"],43/30,places=5)
        self.assertTrue(report["ok"],report["flags"][:3])

    def test_late_render_preserves_newer_verified_export(self):
        render=st.render_project
        for edit in (False,True):
            with self.subTest(edit=edit),ThreadPoolExecutor(max_workers=1) as pool:
                snapshot=st.state()
                started,release=Event(),Event()
                def delayed(state,*args,**kwargs):
                    if state is snapshot:
                        started.set()
                        if not release.wait(20):raise TimeoutError()
                    return render(state,*args,**kwargs)
                with patch.object(st,"render_project",delayed):
                    older=pool.submit(workflow.execute,"render",snapshot,"primary",{},self.out)
                    try:
                        self.assertTrue(started.wait(5))
                        if edit:self.execute("batch",dict(self.body,revision=snapshot["revision"]))
                        newest=self.execute("deliver",{})
                        self.assertTrue(newest["attached"])
                    finally:
                        release.set()
                    done=older.result()
                self.assertTrue(Path(done["path"]).is_file())
                info=self.execute("resume",{})["exportInfo"]
                self.assertEqual(info["path"],newest["path"])
                self.assertTrue(info["verified"])
                self.assertFalse(done["registered"])
                self.assertTrue(self.execute("verify-export",dict(path=newest["path"]))["attached"])
                if edit:
                    # A slow snapshot can arrive after a newer revision has published.
                    late=workflow.execute("render",snapshot,"primary",{},self.out)
                    self.assertFalse(late["registered"])
                    self.assertEqual(self.execute("resume",{})["exportInfo"],info)

    def test_failed_render_leaves_previous_verification(self):
        self.execute("deliver",{})
        previous=self.execute("resume",{})["exportInfo"]
        with patch.object(st,"render_project",side_effect=ValueError("test failure")):
            with self.assertRaisesRegex(ValueError,"test failure"):
                self.execute("render",{})
        self.assertEqual(self.execute("resume",{})["exportInfo"],previous)
        following=self.execute("render",{})
        self.assertTrue(following["registered"])
        self.assertEqual(self.execute("resume",{})["exportInfo"]["path"],following["path"])

    def test_canvas_and_selected_instance_use_same_render_path(self):
        secondary=self.out/"secondary.mp4"
        subprocess.run([str(e.FF),"-v","error","-f","lavfi","-i","testsrc2=s=128x96:r=12:d=1",str(secondary)],check=True)
        s=st.state()
        data=workflow.execute("prepare",s,None,dict(name="Mixed",revision=s["revision"],
                              clips=[str(self.out/"source.mp4"),str(secondary),str(self.out/"source.mp4"),str(self.out/"source.mp4")]))
        key=data["project"]
        def run(action,**kwargs):return workflow.execute(action,st.state(),key,kwargs,self.out)
        desc=run("inspect")
        clip=desc["clips"][1]["clip"]
        def image(i):
            row=run("frames",positions=[i],views=["result"])["frames"][0]
            return e.image_read(Path(row["images"]["result"]))
        initial=image(9)
        self.assertEqual(initial.shape,(128,96,3))
        self.assertEqual(int(initial[:26].max()),0)
        mask=st.mask_for_transition(st.state(),key,9,False)
        overlay=e.cv2.imdecode(np.frombuffer(mask,np.uint8),e.cv2.IMREAD_UNCHANGED)
        self.assertEqual(overlay.shape,(*initial.shape[:2],4))
        whole=run("deliver")
        self.assertTrue(whole["verification"]["ok"],whole["verification"]["flags"])
        self.assertEqual(whole["verification"]["frames"],36)
        self.assertAlmostEqual(whole["verification"]["seconds"],4,places=3)
        command=self.body["commands"][1]
        command.update(chunks=[[clip,0,0]])
        run("batch",name="Exposure",note="Test first secondary frame",revision=st.state()["revision"],
            commands=[command],strict=False)
        edited=image(9)
        self.assertFalse(np.array_equal(initial,edited))
        sample=run("deliver",clip=clip)
        self.assertTrue(sample["verification"]["ok"],sample)
        self.assertEqual(sample["verification"]["frames"],12)
        first=e.read(Path(sample["verification"]["report"]))["measurements"][0]
        self.assertEqual((first["position"],first["output"],first["pts"]),(9,1,0))
        self.assertEqual(run("status")["exportInfo"]["path"],whole["path"])
        self.assertFalse(run("status")["exportInfo"]["current"])
        self.assertTrue(run("status",clip=clip)["exportInfo"]["current"])
        with self.assertRaises(ValueError):run("render",clip=self.clip)
        s=st.state()
        options=dict(op="project_options",key=key,loop=False,crf=16,canvas=dict(size=[144,216],fit="cover"))
        st.projects.edit_timeline(s,options,st.metadata)
        st.commit(s,"Resize")
        pic=image(9)
        self.assertEqual(pic.shape,(216,144,3))
        self.assertGreater(float(pic[:26].mean()),10)
        report=run("deliver",clip=clip)["verification"]
        self.assertTrue(report["ok"],report)
        self.assertEqual(report["size"],[144,216])

    def test_project_changes_do_not_expire_other_projects_or_hide_questions(self):
        def note(title,**changes):
            return self.execute("note",dict(revision=st.state()["revision"],title=title,note="Reason",**changes))["entry"]
        issue=note("Inspect",outcome="review",positions=[3])
        note("Done",positions=[5])
        resume=self.execute("resume",{})
        self.assertEqual([r["id"] for r in resume["openReviews"]],[issue["id"]])
        self.assertNotIn("outputs",resume)
        resolved=note("Inspected",resolves=issue["id"])
        self.assertEqual(resolved["spans"],issue["spans"])
        with self.assertRaises(ValueError):note("Again",resolves=issue["id"])
        self.execute("deliver",{})
        s=st.state()
        _,title=st.projects.change(s,dict(op="create",name="Other"))
        st.commit(s,title)
        after=self.execute("resume",{})
        self.assertTrue(after["exportInfo"]["verified"])
        self.assertEqual(after["checked"],7)
        self.assertFalse(after["openReviews"])
        self.execute("batch",dict(self.body,revision=st.state()["revision"]))
        after=self.execute("status",{})
        self.assertFalse(after["exportInfo"]["current"])
        self.assertEqual(after["checked"],0)

    def test_delivery_checks_actual_video_and_unreviewed_timeline(self):
        state=self.execute("status",{})
        self.assertFalse(state["timelineReady"])
        self.assertEqual(len(state["pending"]["unknown"]),8)
        self.assertEqual(len(state["missing"]),7)
        result=self.execute("deliver",{})
        self.assertFalse(result["readiness"]["timelineReady"])
        check=result["verification"]
        self.assertTrue(check["ok"],check)
        self.assertEqual(check["frames"],8)
        self.assertEqual(check["seconds"],1)
        self.assertEqual(Path(check["report"]).parent.parent.name,"review")
        self.assertEqual(self.execute("readiness",{})["checked"],7)
        self.assertTrue(self.execute("verify-export",{})["verification"]["ok"])
        wrong=self.out/"wrong.mp4"
        subprocess.run([str(e.FF),"-v","error","-f","lavfi","-i","color=black:s=64x64:r=4:d=1",str(wrong)],check=True)
        report=self.execute("verify-export",dict(path=str(wrong)))["verification"]
        self.assertFalse(report["ok"])
        flags={k for row in report["flags"] for k in row["reasons"]}
        self.assertTrue({"missing","pts","duration","size","repeat","image","color","contrast","texture"}<=flags,flags)

    def test_review_persists_by_pixels_but_loop_adds_a_transition(self):
        updates: list[dict]=[dict(topic=k,reason="Visual check") for k in workflow.qc.TOPICS]
        updates.append(dict(to=2,quality="good",reason="Drawing unchanged"))
        view=self.execute("quality",dict(revision=self.body["revision"],updates=updates))
        state=st.state()
        with patch.object(workflow.qc,"RENDER","updated-engine"):
            result=workflow.run_analysis(state,"primary",False)["quality"]
            self.assertEqual(result["counts"]["good"],1)
            self.assertFalse(result["topics"]["summary"]["stale"])
        loop=workflow.execute("quality",state,"primary",{},loop=True)
        self.assertNotEqual(view["sequence"],loop["sequence"])
        self.assertTrue(loop["topics"]["transitions"]["stale"])
        self.assertTrue(loop["topics"]["summary"]["stale"])
        self.assertFalse(loop["topics"]["anatomy"]["stale"])
        self.assertEqual(loop["readiness"]["pairs"],8)

    def test_pair_isolated_and_outputs_match(self):
        original=st.state()
        video=str(self.out/"source.mp4")
        body=dict(name="First pair",revision=original["revision"],clips=[video]*4)
        result=workflow.execute("prepare",original,None,body)
        state=st.state()
        with self.assertRaises(ValueError):workflow.execute("prepare",state,None,body)
        self.assertEqual(state["slots"]["primary"],self.clip.split("/")[1])
        data=workflow.describe(state,result["project"])
        self.assertEqual(len(set(c["clip"] for c in data["clips"])),4)
        self.assertEqual(len(data["outputs"]),32)
        self.assertEqual(data["outputs"][-1]["pts"],3.875)
        result=workflow.execute("deliver",state,result["project"],{},self.out)
        self.assertTrue(result["verification"]["ok"])

    def test_ready_only_after_all_decisions_and_current_loop(self):
        state=st.state()
        report=workflow.run_analysis(state,"primary",False)
        requests=[dict(to=n,quality="good",reason="Synthetic baseline") for n in range(1,9)]
        requests.extend(dict(topic=k,reason="Test") for k in workflow.qc.TOPICS)
        requests.extend(dict(item,status="allowed",reason="Synthetic motion") for item in
                        report["quality"]["readiness"]["issues"])
        self.execute("quality",dict(revision=state["revision"],updates=requests))
        current=st.state()
        self.assertTrue(workflow.execute("readiness",current,"primary",{},loop=False)["timelineReady"])
        self.assertFalse(workflow.execute("readiness",current,"primary",{},loop=True)["timelineReady"])
        status=workflow.execute("status",current,"primary",{},loop=False)
        self.assertEqual(status["stage"],"export")
        self.execute("note",dict(title="Pose",note="Inspect movement",positions=[3],outcome="review",
                                 revision=st.state()["revision"]))
        self.assertFalse(self.execute("readiness",{})["timelineReady"])
        self.assertFalse(status["topics"] or status["issues"] or status["pending"])

    def test_texture_alerts_in_full_review(self):
        rng=np.random.default_rng(42)
        a,b=[rng.integers(94,107,(128,96,1),dtype=np.uint8).repeat(3,axis=2) for _ in range(2)]
        with patch.object(workflow.audit,"picture",side_effect=lambda row:b if row["number"]==4 else a):
            report=workflow.run_analysis(st.state(),"primary",False)
        hits=[item["index"] for item in report["issues"] if "texture" in item["reasons"]]
        self.assertEqual(sorted(hits),[2,3])
        self.assertEqual(sorted(i["index"] for i in report["findings"] if i["kind"]=="texture"),[2,3])
        for index in hits:
            row=report["rows"][index]
            self.assertEqual(row["regions"]["texture"]["box"],row["pixel"]["texture"]["box"])

    def test_full_pass_and_export(self):
        self.execute("pass",{})
        report=e.read(self.out/"analysis.json")
        self.assertEqual(len(report["rows"]),7)
        self.assertIn("pixel",report["rows"][0])
        self.assertIn("texture",report["rows"][0]["pixel"])
        texture=report["pixelAudit"]["texture"]
        self.assertEqual(texture["measured"]+texture["insufficient"],len(report["rows"]))
        self.assertEqual(len(report["traces"]),report["frames"])
        self.assertEqual(len(report["pixelAudit"]["pictures"]),report["frames"])
        self.assertEqual(report["pixelAudit"]["loop"],report["context"]["loop"])
        self.assertEqual(report["denoise"]["origin"],"default")
        self.assertFalse(report["denoise"]["preset"]["enabled"])
        self.assertIn("flow",report["rows"][0]["trace"])
        self.assertNotIn("grade",report["rows"][0]["detail"])
        self.assertEqual(len(report["issues"]),len({row["index"] for row in report["issues"]}))
        self.assertTrue((self.out/"sheet-0001.png").exists())
        self.assertTrue(Path(self.execute("render",{})["path"]).is_file())

    def test_group_fast_switch_skips_repeated_analysis(self):
        response=self.execute("batch",self.body)
        ident=next(iter(response["groups"]))
        state=st.state()
        with patch.object(workflow.audit,"verify",side_effect=AssertionError):
            workflow.apply_group(state,"primary",dict(op="toggle_batch",enabled=False,id=ident,revision=state["revision"]))
        self.assertFalse(st.state()["batches"]["primary"][ident]["enabled"])

    def test_independent_hidden_cells(self):
        frame=self.clip+"/2"
        result=self.execute("batch",dict(self.body,commands=[dict(op="hide_cells",frames=[frame])]))
        state=st.state()
        clip=workflow.describe(state,"primary")["clips"][0]
        self.assertEqual(clip["positions"],list(range(1,9)))
        self.assertEqual(clip["blanks"],[3])
        self.assertEqual(clip["duration"],1)
        row=self.execute("frames",dict(positions=[3],views=["result"]))["frames"][0]
        self.assertTrue(row["blank"])
        self.assertEqual((row["video_number"],row["pts"]),(3,.25))
        self.assertFalse(e.image_read(Path(row["images"]["result"])).any())
        report=workflow.run_analysis(state,"primary",False)
        self.assertEqual([(i["from"],i["to"]) for i in report["rows"]],[(i,i+1) for i in range(1,8)])
        self.assertEqual(self.execute("status",{})["blanks"],[3])
        self.assertTrue(self.execute("deliver",{})["verification"]["ok"])
        st.projects.edit_timeline(state,dict(key="primary",op="hide_cells",frames=[self.clip+"/3"]),st.metadata)
        edit_groups.toggle(state,"primary",next(iter(result["groups"])),False)
        self.assertEqual(state["timelines"]["primary"]["hidden_cells"],[self.clip+"/3"])

    def test_preview_cut_without_persisting(self):
        body=dict(self.body,commands=[dict(op="cut",clip=self.clip,first=2,last=3)])
        response=self.execute("batch",body)
        ident=next(iter(response["groups"]))
        self.assertEqual(response["groups"][ident]["check"]["after"]["frames"],6)
        ws=st.state()
        original=st.projects.preview(ws,"batch:primary:"+ident)
        self.assertEqual(len(workflow.describe(original,"primary")["clips"][0]["positions"]),8)
        self.assertTrue(ws["batches"]["primary"][ident]["enabled"])
        self.assertEqual(len(workflow.describe(ws,"primary")["clips"][0]["positions"]),6)
        cut,following=workflow.execute("frames",ws,"primary",dict(positions=[2,4]))["frames"]
        self.assertIsNone(cut["video_number"])
        self.assertEqual((following["video_number"],following["pts"]),(2,.125))
