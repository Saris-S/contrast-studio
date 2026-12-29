"""Isolated regression checks; all writes go to a temporary synthetic library."""
import json
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path
from copy import deepcopy
import subprocess
from contrast_studio import api
from contrast_studio.analysis import frame_compare
from contrast_studio.clients import studio as s
from contrast_studio.clients.studio import e


def example_sequence(workspace, *names):
    workspace["assemblies"] = {"sequence": dict(name="Sequence", parts=[
        dict(project=name, lane=1) for name in names])}
    layout = s.projects.timeline(workspace, "sequence")
    layout["options"] = {"loop": True, "crf": 16}
    workspace.setdefault("timelines", {})["sequence"] = layout


class Workflow(unittest.TestCase):
    def test_group_before_after_matches_saved_composite(self):
        with tempfile.TemporaryDirectory() as folder,patch.object(e,"DATA",Path(folder)/"library"):
            src=Path(folder)/"stack.mp4"
            subprocess.run([str(e.FF),"-v","error","-f","lavfi","-i","testsrc2=s=80x120:r=8:d=1",str(src)],check=True)
            ws=s.state()
            asset=e.ingest(src)
            s.select(ws,"primary",asset)
            before=deepcopy(ws)
            chunks=[[f"primary/{asset}",1,4]]
            rows=[dict(kind="color",keys=[dict(at=0,values=[n,100,100,100,100,100],ease="linear")])
                  for n in (10,15)]
            token=s.register_stack(ws,dict(project="primary",chunks=chunks,media=ws.get("media_revision",ws["revision"]),
                                           stack=dict(active=1,rows=rows)))
            q=dict(slot="primary",i="2",pos="2")
            images=[s.preview_frame(ws,dict(q,stack_preview=token,before=value)) for value in ("1","0")]
            self.assertEqual(ws,before)
            self.assertFalse(e.np.array_equal(*images))
            for count,img in enumerate(images,1):
                copy=deepcopy(ws)
                s.projects.edit_timeline(copy,dict(op="effect_stack",key="primary",rows=rows[:count],chunks=chunks),s.metadata)
                self.assertTrue(e.np.array_equal(img,s.preview_frame(copy,q)))
            with self.assertRaises(ValueError):
                s.stack_preview_state(dict(ws,media_revision=-1),token,False)

    def test_compare_draft_uses_preview_pixels_without_changing_project(self):
        with tempfile.TemporaryDirectory() as folder,patch.object(e,"DATA",Path(folder)/"library"):
            src=Path(folder)/"preview.mp4"
            subprocess.run([str(e.FF),"-v","error","-f","lavfi","-i","testsrc2=s=80x120:r=8:d=1",str(src)],check=True)
            ws=s.state()
            s.select(ws,"primary",e.ingest(src))
            before=deepcopy(ws)
            off={"draft_effect":"color"}
            on={**off,"values":"[10,100,100,100,100,100]","options":"{}"}
            points=[dict(key="primary",i=2,pos=2,preview=query) for query in (off,on)]
            with patch.object(frame_compare,"analyse",side_effect=lambda frames,*args:frames):
                images=api.invoke("compare", ws, "primary", {"points":points})
            self.assertFalse(e.np.array_equal(*images))
            for img,query in zip(images,[off,on]):
                rendered=s.preview_frame(ws,dict(query,slot="primary",i="2",pos="2"))
                self.assertTrue(e.np.array_equal(img,rendered))
            self.assertEqual(ws,before)

    def test_draft_patch_matches_saved_composite_without_mutating_workspace(self):
        with tempfile.TemporaryDirectory() as folder,patch.object(e,"DATA",Path(folder)/"library"):
            src=Path(folder)/"mask.mp4"
            subprocess.run([str(e.FF),"-v","error","-f","lavfi","-i","testsrc2=s=80x120:r=8:d=1",str(src)],check=True)
            asset=e.ingest(src)
            ws=s.state()
            s.select(ws,"primary",asset)
            s.projects.edit_timeline(ws,dict(key="primary",op="add",above=True),s.metadata)
            data=dict(lane=2,frames=[f"primary/{asset}/2"],image=asset,source_frame=6,
                      points=[[.1,.1],[.9,.1],[.9,.9],[.1,.9]],opacity=.6)
            before=deepcopy(ws)
            point=dict(key="primary",i=2,pos=2)
            original=s.compare_preview(ws,dict(point,preview={"omit_patch":"2"}))
            draft=s.compare_preview(ws,dict(point,preview={"draft_patch":json.dumps(data)}))
            self.assertEqual(ws,before)
            self.assertFalse(e.np.array_equal(original,draft))
            s.projects.edit_timeline(ws,dict(key="primary",op="patch",**data),s.metadata)
            saved=s.preview_frame(ws,dict(slot="primary",i=2,pos=2))
            self.assertTrue(e.np.array_equal(draft,saved))

    def test_timing_sources_share_free_ordinary_cells_and_get_a_lane_on_collision(self):
        clip="primary/asset"
        group={"clip":clip,"lane":1,"first":2,"last":5}
        layout={"lanes":["edits",1],"next":2,"placements":{},"timing_groups":{"g":group},
                "patches":{"edits":{clip+"/8":{"note":"unrelated shot"}}}}
        ws={"slots":{"primary":"asset"},"assemblies":{}}
        s.projects.place_timing_sources(ws,"primary",layout)
        self.assertEqual(layout["lanes"],["edits",1])
        self.assertEqual(group["source_lane"],"edits")
        layout["patches"]["edits"][clip+"/3"]={"note":"occupied"}
        s.projects.place_timing_sources(ws,"primary",layout)
        self.assertEqual(layout["lanes"],["edits",2,1])
        self.assertEqual(group["source_lane"],2)
        self.assertEqual(layout["patches"]["edits"][clip+"/3"]["note"],"occupied")
        s.projects.place_timing_sources(ws,"primary",layout)
        self.assertEqual(layout["lanes"],["edits",2,1])

    def test_timing_group_reuses_drawings_and_keeps_anchor_and_clock(self):
        with tempfile.TemporaryDirectory() as folder,patch.object(e,"DATA",Path(folder)/"library"):
            src=Path(folder)/"timing.mp4"
            subprocess.run([str(e.FF),"-v","error","-f","lavfi","-i","testsrc2=s=80x120:r=8:d=1",str(src)],check=True)
            asset=e.ingest(src)
            ws=s.state()
            s.select(ws,"primary",asset)
            s.commit(ws)
            meta,recipe=s.item(ws,"primary")
            original=e.plan(meta,recipe)
            args={"key":"primary","op":"timing","clip":"primary/"+asset,"lane":1,"first":1,"last":4,"pin":7,
                  "drawings":[1,4]}
            s.projects.edit_timeline(ws,args,s.metadata)
            s.commit(ws,"Timing")
            meta,recipe=s.item(ws,"primary")
            plan=e.plan(meta,recipe)
            self.assertEqual(plan["positions"],original["positions"])
            self.assertEqual(plan["times"],original["times"])
            self.assertEqual(plan["indices"],[0,1,4,5,5,6,6,7])
            actual=e.frame(meta,recipe,e.picture_refs(meta,plan)[2])
            self.assertTrue(e.np.array_equal(actual,e.frame(meta,recipe,4,original=True)))
            with self.assertRaisesRegex(ValueError,"overlaps"):
                s.projects.edit_timeline(ws,args,s.metadata)
            s.replay(ws,"undo","primary")
            self.assertEqual(e.plan(*s.item(ws,"primary"))["indices"],original["indices"])
            s.replay(ws,"redo","primary")
            self.assertEqual(e.plan(*s.item(ws,"primary"))["indices"],plan["indices"])
            ident=next(iter(ws["timelines"]["primary"]["timing_groups"]))
            toggle={"key":"primary","op":"set_timing_enabled","id":ident}
            s.projects.edit_timeline(ws,{**toggle,"enabled":False},s.metadata)
            s.commit(ws,"Timing disabled")
            meta,recipe=s.item(s.state(),"primary")
            disabled=e.plan(meta,recipe)
            self.assertEqual(disabled["indices"],original["indices"])
            self.assertEqual(disabled["times"],original["times"])
            self.assertEqual(ws["timelines"]["primary"]["timing_groups"][ident]["drawings"],[1,4])
            self.assertTrue(e.np.array_equal(e.frame(meta,recipe,e.picture_refs(meta,disabled)[2]),
                                            e.frame(meta,recipe,2,original=True)))
            s.replay(ws,"undo","primary")
            self.assertEqual(e.plan(*s.item(ws,"primary"))["indices"],plan["indices"])
            s.replay(ws,"redo","primary")
            self.assertEqual(e.plan(*s.item(ws,"primary"))["indices"],original["indices"])
            s.projects.edit_timeline(ws,{**toggle,"enabled":True},s.metadata)
            self.assertEqual(e.plan(*s.item(ws,"primary"))["indices"],plan["indices"])
            s.projects.edit_timeline(ws,{**args,"id":ident,"drawings":[4]},s.metadata)
            compact=e.plan(*s.item(ws,"primary"))
            self.assertEqual(compact["indices"][1],4)
            self.assertEqual(compact["times"],original["times"])

    def test_timing_group_on_upper_track_keeps_base_and_respects_mute(self):
        with tempfile.TemporaryDirectory() as folder,patch.object(e,"DATA",Path(folder)/"library"):
            src=Path(folder)/"timing.mp4"
            subprocess.run([str(e.FF),"-v","error","-f","lavfi","-i","testsrc2=s=80x120:r=8:d=1",str(src)],check=True)
            asset=e.ingest(src)
            ws=s.state()
            s.select(ws,"primary",asset)
            clip="primary/"+asset
            def edit(op,**args):
                s.projects.edit_timeline(ws,dict(key="primary",op=op,**args),s.metadata)
            edit("add",above=True)
            for i in range(1,7):
                edit("patch",lane=2,frames=[f"{clip}/{i}"],image=asset,source_frame=i,points=[],opacity=1)
            edit("timing",clip=clip,lane=2,first=1,last=4,pin=7,drawings=[1,4])
            meta,recipe=s.item(ws,"primary")
            self.assertEqual(e.plan(meta,recipe)["indices"],list(range(8)))
            self.assertEqual(meta["patch_stack"]["2"][0]["source_frame"],4)
            self.assertNotIn("7",meta["patch_stack"])
            ident=next(iter(ws["timelines"]["primary"]["timing_groups"]))
            edit("set_timing_enabled",id=ident,enabled=False)
            self.assertEqual(s.item(ws,"primary")[0]["patch_stack"]["2"][0]["source_frame"],2)
            edit("set_timing_enabled",id=ident,enabled=True)
            self.assertEqual(s.item(ws,"primary")[0]["patch_stack"]["2"][0]["source_frame"],4)
            edit("mute",lane=2)
            self.assertNotIn("patch_stack",s.item(ws,"primary")[0])

    def test_legacy_tracks_migrate_once_with_hidden_cells_and_history(self):
        ref="primary/video/5"
        old={"lanes":[1,2],"next":3,"edit_lanes":["edits","edit2"],
             "placements":{ref:2},"patches":{"edit2":{ref:{"note":"Contour"}}},
             "replacement_lanes":{ref:"edit2"},"mute":["edits"],"solo":[2],
             "hidden_cells":["edit2:"+ref],"groups":{"g":[ref,"edit2:"+ref]}}
        ws={"timelines":{"primary":deepcopy(old)},"history":{"undo":[
            {"changes":{"timelines":[{},{"primary":deepcopy(old)}]}}],"redo":[]}}
        s.projects.migrate_tracks(ws)
        expected={k:v for k,v in old.items() if k!="edit_lanes"}
        expected.update(lanes=["edit2","edits",1,2],track_version=1)
        self.assertEqual(ws["timelines"]["primary"],expected)
        self.assertEqual(ws["history"]["undo"][0]["changes"]["timelines"][1]["primary"],expected)
        original=deepcopy(ws)
        s.projects.migrate_tracks(ws)
        self.assertEqual(ws,original)

    def test_curved_contour_feathers_only_inside_at_preview_and_export_scale(self):
        points=[[.25,.25],[.75,.25],[.75,.75],[.25,.75]]
        plain=e.patch_matte(201,201,{"points":points},201)
        smooth={"points":points,"smooth":True}
        hard=e.patch_matte(201,201,smooth,201)
        self.assertEqual(plain[43,100],0)
        self.assertEqual(hard[43,100],255)
        feather=e.patch_matte(201,201,{**smooth,"feather":16},201)
        self.assertTrue((feather[hard==0]==0).all())
        self.assertLess(feather[43,100],190)
        self.assertGreater(feather[43,100],0)
        self.assertEqual(feather[100,100],255)
        proxy=e.patch_matte(101,101,{**smooth,"feather":16},201)
        self.assertLess(abs(int(feather[44,100])-int(proxy[22,50])),20)
        manual={**smooth,"handles":[[0,0],[0,0],None,None]}
        self.assertEqual(e.patch_matte(201,201,manual,201)[43,100],0)
        with self.assertRaises(ValueError):e.mask_geometry({**smooth,"handles":[[1,0]]})
        with self.assertRaises(ValueError):e.mask_geometry({**smooth,"feather":-1})

    def test_move_edit_group_preserves_masks_replacements_and_history(self):
        with tempfile.TemporaryDirectory() as folder,patch.object(e,"DATA",Path(folder)/"library"):
            src=Path(folder)/"clip.mp4"
            subprocess.run([str(e.FF),"-v","error","-f","lavfi","-i","color=white:s=80x120:r=8:d=1",str(src)],check=True)
            asset=e.ingest(src)
            ws=s.state()
            s.select(ws,"secondary",asset)
            recipe=s.item(ws,"secondary")[1]
            recipe["holds"]={"1":5}
            art=e.store_image(e.np.full((120,80,3),40,e.np.uint8))
            s.projects.register_resource(ws,art,"Detail","art")
            recipe["art_frames"]={"5":art,"3":art}
            s.commit(ws)
            a,b=["secondary/"+asset+"/"+str(i) for i in (1,3)]
            def edit(op,**args):
                _,title=s.projects.edit_timeline(ws,dict(key="secondary",op=op,**args),s.metadata)
                s.commit(ws,title)
            def pixels(pos):
                meta,r=s.item(ws,"secondary")
                plan=e.plan(meta,r,include_muted=True)
                return int(e.frame(meta,r,e.picture_refs(meta,plan)[pos])[60,40,0])
            edit("add_edit")
            edit("add_edit")
            edit("group",frames=["edits:"+a,"edits:"+b])
            edit("hide_cells",frames=["edits:"+b])
            edit("move",frames=["edits:"+a],delta=-1)
            layout=s.projects.timeline(ws,"secondary")
            self.assertEqual(set(next(iter(layout["groups"].values()))),{"edit2:"+a,"edit2:"+b})
            self.assertEqual(layout["hidden_cells"],["edit2:"+b])
            self.assertEqual(pixels(1),40)
            self.assertGreater(pixels(3),245)
            edit("mute",lane="edit2")
            self.assertGreater(pixels(1),245)
            edit("mute",lane="edit2")
            points=[[.1,.1],[.9,.1],[.5,.95]]
            edit("patch",lane="edits",frames=[a],image=art,points=points,opacity=.5,note="Contour")
            before=deepcopy(s.projects.timeline(ws,"secondary"))
            with self.assertRaisesRegex(ValueError,"occupied"):
                edit("move",frames=["edit2:"+b],delta=1)
            self.assertEqual(s.projects.timeline(ws,"secondary"),before)
            edit("move",frames=["edits:"+a],delta=-2)
            self.assertEqual(s.projects.timeline(ws,"secondary")["patches"]["edit3"][a]["points"],points)
            s.replay(ws,"undo","secondary")
            self.assertEqual(s.projects.timeline(ws,"secondary"),before)
            edit("delete",lane="edits")
            self.assertEqual(pixels(1),40)
            edit("mute",lane="edit2")
            self.assertGreater(pixels(1),245)

    def test_upper_edit_layers_render_and_reveal_the_lower_repair(self):
        with tempfile.TemporaryDirectory() as folder,patch.object(e,"DATA",Path(folder)/"library"):
            src=Path(folder)/"source.mp4"
            subprocess.run([str(e.FF),"-v","error","-f","lavfi","-i","color=white:s=80x120:r=8:d=1",str(src)],check=True)
            asset=e.ingest(src)
            ws=s.state()
            s.select(ws,"secondary",asset)
            ref="secondary/"+asset+"/1"
            def art(level):
                key=e.store_image(e.np.full((120,80,3),level,e.np.uint8))
                s.projects.register_resource(ws,key,str(level),"art")
                return key
            recipe=s.item(ws,"secondary")[1]
            recipe["art_frames"]={"1":art(40)}
            middle,top=art(120),art(200)
            example_sequence(ws, "secondary")
            s.commit(ws)
            def edit(op,**args):
                _,reason=s.projects.edit_timeline(ws,dict(key="secondary",op=op,**args),s.metadata)
                s.commit(ws,reason)
            def picture():
                m,r=s.item(ws,"secondary")
                return e.frame(m,r,e.picture_refs(m,e.plan(m,r))[1])
            edit("add_edit")
            edit("patch",lane="edit2",frames=[ref],image=middle,points=[],opacity=1)
            edit("add_edit")
            square=[[.25,.25],[.75,.25],[.75,.75],[.25,.75]]
            edit("patch",lane="edit3",frames=[ref],image=top,points=square,opacity=.5)
            expected=picture()
            self.assertEqual(expected[60,40,0],160)
            self.assertTrue((expected[:20]==120).all())
            m,r=s.item(ws,"secondary")
            self.assertEqual(e.picture_refs(m,e.plan(m,r))[0],0)
            rendered=s.render_project(ws, "secondary", e.DATA)
            decoded=e.frame(s.metadata(e.ingest(rendered)),e.BASE_RECIPE,1)
            self.assertLess(abs(int(decoded[60,40,0])-160),5)
            self.assertLess(abs(int(decoded[8,8,0])-120),5)
            edit("hide_cells",frames=["edit3:"+ref])
            self.assertTrue((picture()==120).all())
            edit("show_cells",frames=["edit3:"+ref])
            edit("mute",lane="edit2")
            self.assertEqual(picture()[8,8,0],40)
            edit("mute",lane="edit2")
            edit("delete",lane="edit3")
            self.assertTrue((picture()==120).all())
            s.replay(ws,"undo","secondary")
            self.assertTrue(e.np.array_equal(picture(),expected))
            edit("solo",lane="edit3")
            m,r=s.item(ws,"secondary")
            plan=e.plan(m,r)
            self.assertEqual(plan["positions"],[1])
            isolated=e.frame(m,r,e.picture_refs(m,plan)[0])
            self.assertEqual(isolated[8,8,0],0)
            self.assertEqual(isolated[60,40,0],100)
            edit("solo",lane="edit3")
            edit("delete",lane="edits")
            edit("mute",lane="edit2")
            self.assertGreater(picture()[8,8,0],245)
            s.replay(ws,"undo","secondary")
            s.replay(ws,"undo","secondary")
            self.assertTrue(e.np.array_equal(picture(),expected))
            edit("patch",lane="edit2",frames=[ref],image=asset,source_frame=0)
            self.assertGreater(picture()[8,8,0],245)
            take=s.assembly_parts(ws,"sequence")[0][0]
            m,r=s.item(ws,take)
            self.assertEqual(e.frame(m,r,e.picture_refs(m,e.plan(m,r))[1])[8,8,0],40)

    def test_shared_quality_follows_the_picture_across_takes_and_replacements(self):
        with tempfile.TemporaryDirectory() as folder,patch.object(e,"DATA",Path(folder)/"library"):
            src=Path(folder)/"clip.mp4"
            subprocess.run([str(e.FF),"-v","error","-f","lavfi","-i","color=white:s=80x120:r=8:d=1",str(src)],check=True)
            asset=e.ingest(src)
            w=s.state()
            s.select(w,"primary",asset)
            example_sequence(w, "primary")
            s.commit(w)
            take=s.assembly_parts(w,"sequence")[0][0]
            legacy={"quality":"good","reason":"Original","frame":2,"appearance":"[{}, null]"}
            w["assessments"]={"primary/"+asset:{"1":legacy}}
            r=s.item(w,take)[1]
            r["grades"]={"1":[.95,1,1]}
            self.assertEqual(s.snapshot(w)["slots"][take]["assessments"]["1"]["reason"],"Original")
            art=e.store_image(e.np.zeros((120,80,3),dtype="uint8"))
            r["repairs"]["1"]=art
            info=s.snapshot(w)["slots"][take]
            self.assertNotIn("1",info["assessments"])
            self.assertEqual(info["base_assessments"]["1"]["quality"],"good")
            s.assess(w,take,{"source":asset,"frames":[{"frame":2,"quality":"bad","reason":"Fixture"}]})
            s.assign_picture(w,"primary",{"i":4,"source_slot":take,"frame":1})
            info=s.snapshot(w)["slots"]["primary"]
            self.assertEqual(info["assessments"]["4"]["quality"],"bad")
            self.assertEqual(info["assessments"]["1"]["quality"],"good")

    def test_layer_selection_hides_one_exposure_of_a_shared_repair(self):
        with tempfile.TemporaryDirectory() as folder,patch.object(e,"DATA",Path(folder)/"library"):
            src=Path(folder)/"clip.mp4"
            subprocess.run([str(e.FF),"-v","error","-f","lavfi","-i","color=white:s=80x120:r=8:d=1",str(src)],check=True)
            asset=e.ingest(src)
            w=s.state()
            s.select(w,"primary",asset)
            _,recipe=s.item(w,"primary")
            recipe["holds"]={"1":5}
            recipe["art_frames"]={"5":e.store_image(e.np.zeros((120,80,3),dtype="uint8"))}
            s.commit(w)
            prefix="primary/"+asset+"/"
            _,title=s.projects.edit_timeline(w,{"key":"primary","op":"hide_cells","frames":["edits:"+prefix+"5",prefix+"1"]},s.metadata)
            s.commit(w,title)
            w=s.state()
            m,r=s.item(w,"primary")
            plan=e.plan(m,r)
            self.assertEqual(plan["positions"],list(range(8)))
            self.assertEqual(e.picture_refs(m,plan)[1],5)
            self.assertEqual(e.picture_refs(m,plan)[5],(5,"base"))
            analysis=s.analyzer(w,"primary")
            self.assertFalse(e.np.array_equal(analysis.picture(analysis.sources[1]),analysis.picture(analysis.sources[5])))
            rendered=s.render_project(w, "primary", e.DATA)
            audit=s.pixel_audit.video(rendered, s.projects.loop_enabled(w, "primary"))
            self.assertEqual(audit["count"],8)
            self.assertEqual(len(audit["pairs"]),7)
            self.assertEqual(audit["texture"]["measured"]+audit["texture"]["insufficient"],7)
            output=s.metadata(e.ingest(rendered))
            self.assertLess(e.frame(output,e.BASE_RECIPE,1).mean(),5)
            self.assertGreater(e.frame(output,e.BASE_RECIPE,5).mean(),240)
            self.assertEqual(output["count"],8)
            s.replay(w,"undo","primary")
            m,r=s.item(w,"primary")
            self.assertEqual(e.picture_refs(m,e.plan(m,r))[5],5)

    def test_edit_lane_mute_and_solo(self):
        with tempfile.TemporaryDirectory() as folder,patch.object(e,"DATA",Path(folder)/"library"):
            src=Path(folder)/"white.mp4"
            subprocess.run([str(e.FF),"-v","error","-f","lavfi","-i","color=white:s=80x120:r=8:d=1",str(src)],check=True)
            key=e.ingest(src)
            w=s.state()
            s.select(w,"primary",key)
            m,r=s.item(w,"primary")
            r["holds"]={"1":5}
            r["art_frames"]={"5":e.store_image(e.np.zeros((120,80,3),dtype="uint8"))}
            def toggle(op,lane):
                s.projects.edit_timeline(w,{"key":"primary","op":op,"lane":lane},s.metadata)
                return s.item(w,"primary")
            m,r=toggle("mute","edits")
            self.assertEqual(e.plan(m,r)["indices"],list(range(8)))
            self.assertGreater(e.frame(m,r,5).mean(),240)
            m,r=toggle("mute","edits")
            m,r=toggle("solo","edits")
            self.assertEqual(e.plan(m,r)["positions"],[1,5])
            self.assertEqual(e.plan(m,r)["indices"],[5,5])
            self.assertLess(e.frame(m,r,5).mean(),1)
            self.assertEqual(e.plan(m,r,include_muted=True)["duration"],1)
            m,r=toggle("mute","edits")
            self.assertFalse(e.plan(m,r)["positions"])
            m,r=toggle("solo",1)
            self.assertEqual(e.plan(m,r)["indices"],list(range(8)))

    def test_video_variant_preserves_origin_on_reimport_and_rejects_cycles(self):
        ws={"versions":{}, "resources":{"original":{"kind":"video","name":"Daylight"}}}
        register=s.projects.register_resource
        register(ws,"result","Daylight FF.mp4","video","original","deflicker,curves","Foliage reviewed")
        register(ws,"result","other.mp4","video")
        result=s.projects.resources(ws)["result"]
        self.assertEqual(result["name"],"Daylight FF.mp4")
        self.assertEqual(result["processing"],{"parent":"original","filters":"deflicker,curves",
                                               "observation":"Foliage reviewed"})
        with self.assertRaises(ValueError):
            register(ws,"original","Daylight","video","result","curves")
        self.assertNotIn("processing",ws["resources"]["original"])
        with self.assertRaises(ValueError):
            register(ws,"result","Daylight FF.mp4","video","original","eq")

    def test_catalog_only_includes_uploaded_art_and_reference(self):
        recipe={"repairs":{"2":"internal","3":"imported"},"image_notes":{"internal":"Color correction",
                "imported":"Full image loaded from file pose.png."}}
        ws={"recipes":{"primary/video":recipe},"versions":{},"reference":"reference"}
        self.assertEqual(s.projects.resources(ws),{"reference":{"kind":"art","name":"Reference image"},
                                                    "imported":{"kind":"art","name":"pose.png"}})

    def test_solo_moved_frame_keeps_export_clock_and_excludes_muted_cv(self):
        with tempfile.TemporaryDirectory() as folder,patch.object(e,"DATA",Path(folder)/"library"):
            src=Path(folder)/"clip.mp4"
            subprocess.run([str(e.FF),"-v","error","-f","lavfi","-i","color=c=white:s=80x120:r=8:d=1",
                            "-f","lavfi","-i","sine=frequency=440:duration=1",str(src)],check=True)
            asset=e.ingest(src)
            w=s.state()
            s.select(w,"primary",asset)
            s.commit(w)
            ref="primary/"+asset+"/3"
            for action in ({"op":"add"},{"op":"move","frames":[ref],"delta":1},{"op":"solo","lane":2}):
                _,title=s.projects.edit_timeline(w,{"key":"primary",**action},s.metadata)
                s.commit(w,title)
            w=s.state()
            self.assertEqual(s.analyzer(w,"primary").ids,[3])
            self.assertEqual(s.snapshot(w)["slots"]["primary"]["plan"]["positions"],list(range(8)))
            path=s.render_project(w, "primary", e.DATA)
            result=s.metadata(e.ingest(path))
            self.assertEqual(result["count"],8)
            self.assertAlmostEqual(result["duration"],1,places=2)
            for i in range(8):
                value=e.frame(result,e.BASE_RECIPE,i).mean()
                self.assertTrue(value>240 if i==3 else value<5)
            raw=subprocess.check_output([str(e.FF),"-v","error","-i",str(path),"-map","0:a","-f","f32le","-ac","1","-ar","8000","-"])
            sound=e.np.frombuffer(raw,dtype="<f4")
            self.assertLess(abs(sound[800:1600]).max(),.005)
            self.assertGreater(abs(sound[3250:3750]).max(),.03)
            s.replay(w,"undo","primary")
            self.assertEqual(s.analyzer(w,"primary").ids,list(range(8)))

    def test_replacing_a_trimmed_frame_preserves_visibility_and_donor(self):
        meta={"count":6,"duration":6,"times":list(range(6))}
        recipe={**deepcopy(e.BASE_RECIPE),"range":[2,5],"protect":[4]}
        with patch.object(s,"item",return_value=(meta,recipe)):
            s.assign_picture({},"primary",{"i":0,"source_slot":"primary","frame":3})
            self.assertEqual(e.plan(meta,recipe)["positions"],[2,3,4,5])
            recipe["range"]=[0,5]
            self.assertEqual(e.plan(meta,recipe)["indices"][0],3)
            s.assign_picture({},"primary",{"i":4,"source_slot":"primary","frame":2})
            self.assertEqual(e.plan(meta,recipe)["indices"][4],2)
            self.assertEqual(recipe["protect"],[4])

    def test_cross_clip_selection_uses_one_playback_grid(self):
        meta={"id":"asset","count":6,"duration":6,"times":list(range(6))}
        def proxy(m,r):
            return lambda i:e.np.full((40,32,4),i,dtype=e.np.float32)
        with tempfile.TemporaryDirectory() as folder,patch.object(e,"DATA",Path(folder)),patch.object(s,"metadata",return_value=meta),patch("contrast_studio.analysis.cut_analysis.clip",side_effect=proxy):
            w=s.state()
            for slot in ("primary","secondary"):s.select(w,slot,"asset")
            example_sequence(w,"primary","secondary","primary")
            s.commit(w)
            analysis=s.analyzer(w,"sequence")
            cut=analysis.search(6,8,100,0)["candidates"][0]
            self.assertEqual(cut["join"],[5,9])
            self.assertEqual(cut["seconds"],3)
            s.edit_assembly(w,"sequence",6,8,"cut")
            analysis=s.analyzer(w,"sequence")
            self.assertEqual(analysis.ids[4:6],[4,8])
            self.assertFalse(analysis.report(False)["frames"][6]["visible"])
            self.assertEqual(s.item(w,"secondary")[1].get("cut",[]),[])
            s.edit_assembly(w,"sequence",6,8,"restore")
            parts=s.edit_assembly(w,"sequence",7,12,"cut")
            self.assertEqual([len(p["indices"]) for *_,p in parts],[6,0,6])
            self.assertEqual(s.analyzer(w,"sequence").search(18,1,100,0)["candidates"][0]["join"],[17,2])

    def test_assembly_edits_and_undo_stay_with_their_project(self):
        meta={"id":"asset","count":6,"duration":6,"times":list(range(6))}
        with tempfile.TemporaryDirectory() as folder,patch.object(e,"DATA",Path(folder)),patch.object(s,"metadata",return_value=meta):
            w=s.state()
            for slot in ("primary","secondary"):s.select(w,slot,"asset")
            example_sequence(w,"primary","secondary","primary")
            s.commit(w)
            first,secondary,last=[part["key"] for part in s.projects.segments(w,"sequence")]
            s.hide(w,first,2,2,"cut")
            self.assertEqual(s.item(w,last)[1].get("cut",[]),[])
            self.assertEqual(s.item(w,"primary")[1].get("cut",[]),[])
            s.hide(w,"primary",4,4,"cut")
            s.replay(w,"undo","sequence")
            self.assertEqual(s.item(w,first)[1].get("cut",[]),[])
            self.assertEqual(s.item(w,"primary")[1]["cut"],[3])
            s.replay(w,"redo","sequence")
            project,_=s.projects.change(w,{"op":"create","name":"Copy"})
            s.projects.change(w,{"op":"append","key":project,"project":"sequence","lane":1})
            s.commit(w)
            first_copy=s.projects.segments(w,project)[0]["key"]
            self.assertNotEqual(first,first_copy)
            s.hide(w,first_copy,3,3,"cut")
            reopened=s.state()
            self.assertEqual(s.item(reopened,first_copy)[1]["cut"],[1,2])
            self.assertEqual(s.item(reopened,first)[1]["cut"],[1])
            self.assertEqual(s.item(reopened,secondary)[1].get("cut",[]),[])

    def test_assembly_brace_uses_source_positions_across_seams_and_loop(self):
        state={"slots":{"primary":"i","secondary":"a"}}
        example_sequence(state,"primary","secondary","primary")
        recipes={"primary":{**deepcopy(e.BASE_RECIPE),"cut":[0]},"secondary":deepcopy(e.BASE_RECIPE)}
        def clip(_,slot):
            return {"id":state["slots"][slot],"count":5,"duration":5,"times":list(range(5))},recipes[slot]
        with patch.object(s,"item",side_effect=clip),patch.object(s,"commit"):
            body={"project":"sequence","op":"add","first":4,"last":6}
            s.assembly_group(state,body)
            group=state["groups"]["assembly/sequence"][0]
            self.assertEqual([(c["slot"],c["positions"]) for c in group["chunks"]],[("primary",[4]),("secondary",[0,1])])
            s.assembly_group(state,{**body,"op":"hide","id":group["id"]})
            self.assertEqual(recipes["primary"]["cut"],[0,4])
            s.assembly_group(state,{**body,"op":"restore","id":group["id"]})
            self.assertEqual(recipes["primary"]["cut"],[0])
            self.assertEqual(recipes["secondary"]["cut"],[])
            s.assembly_group(state,{**body,"first":13,"last":2})
            chunks=state["groups"]["assembly/sequence"][-1]["chunks"]
            self.assertEqual([(c["occurrence"],c["positions"]) for c in chunks],[(1,[4]),(0,[1,2])])

    def test_prediction_detects_reversal_of_equal_size(self):
        np=e.np
        still=np.random.default_rng(15).integers(20,215,(128,144,3),dtype="uint8")
        def image(slot,i,w):return np.roll(still,i*3,axis=1)
        results=[]
        for target in (4,2):
            seq=[("clip",i,1/24,144) for i in (0,1,2,3,target,5)]
            row=s.motion_analysis.analyse(seq,image,{"lk","dis"},144,3,False)[4]
            results.append(row)
            self.assertGreater(row["points"],20)
            self.assertAlmostEqual(row["dis"],3,delta=.6)
        self.assertLess(results[0]["lk"],.5)
        self.assertGreater(results[1]["lk"],5)
        only=s.motion_analysis.analyse(seq,image,{"cv"},144,3,False)
        self.assertEqual(set(only[3]),{"cv"})
        self.assertFalse(only[0])

    def test_linked_tracks_and_independent_report_preview(self):
        p=s.projects
        before=deepcopy(e.BASE_RECIPE)
        trimmed={**before,"range":[2,96]}
        repaired={**trimmed,"repairs":{"4":"paint"}}
        rid="primary/source"
        state={"slots":{"primary":"source","secondary":"second"},"recipes":{rid:repaired},
               "history":{"undo":[{"title":"Trim","changes":{"recipes":[{rid:before},{rid:trimmed}]}},
                                  {"title":"Image","changes":{"recipes":[{rid:trimmed},{rid:repaired}]}}]}}
        example_sequence(state,"primary","secondary","primary")
        self.assertEqual([r["key"] for r in p.segments(state,"sequence")],["primary","secondary","primary"])
        key,_=p.change(state,{"op":"create","name":"Series"})
        p.change(state,{"op":"append","key":key,"project":"sequence","lane":3})
        self.assertEqual([r["lane"] for r in p.segments(state,key)],[3,3,3])
        ev=next(iter(p.recipe_events(state)))
        p.change(state,{"op":"report","key":"primary","name":"Trim","events":[ev]})
        group=next(iter(state["report_groups"]))
        self.assertEqual(p.preview(state,group)["recipes"][rid],{**before,"repairs":{"4":"paint"}})
        self.assertEqual(state["recipes"][rid],repaired)
        with self.assertRaises(ValueError):
            p.change(deepcopy(state),{"op":"append","key":"sequence","project":key,"lane":1})

    def test_project_undo_and_default_assembly(self):
        with tempfile.TemporaryDirectory() as folder,patch.object(e,"DATA",Path(folder)):
            ws=s.state()
            key,title=s.projects.change(ws,{"op":"create","name":"Sequence"})
            s.commit(ws,title)
            self.assertIn(key,s.projects.assemblies(s.state()))
            s.replay(s.state(),"undo")
            self.assertEqual(list(s.projects.assemblies(s.state())),[])
            s.replay(s.state(),"redo")
            self.assertIn(key,s.projects.assemblies(s.state()))

    def test_hidden_interval_uses_only_visible_neighbors(self):
        n=97
        meta={"count":n,"duration":n,"times":list(range(n))}
        recipe={**deepcopy(e.BASE_RECIPE),"cut":list(range(27,62))}
        visible=list(range(27))+list(range(62,n))
        pictures={i:e.np.full((40,32,4),i,dtype="float32") for i in visible}
        with patch("contrast_studio.analysis.cut_analysis.clip",return_value=pictures.__getitem__):
            cut=s.CutAnalysis(meta,recipe)
            frames=cut.report()["frames"]
            self.assertEqual([i for i,f in enumerate(frames) if f["visible"]],visible)
            self.assertTrue(all(f["score"] is None and f["quality"] is None for f in frames[27:62]))
            with patch("contrast_studio.analysis.cut_analysis.seam",return_value=0) as seam:
                cut.join(26,26)
                self.assertEqual([int(pic[0,0,0])+1 for pic in seam.call_args.args],[25,26,63,64])
        compact={"count":len(visible),"duration":len(visible),"times":list(range(len(visible)))}
        with patch("contrast_studio.analysis.cut_analysis.clip",return_value=lambda i:pictures[visible[i]]):
            expected=s.CutAnalysis(compact,e.BASE_RECIPE).report(False)["frames"]
        self.assertEqual([frames[i] for i in visible],expected)

    def test_replacement_positions_in_analysis_and_export(self):
        with tempfile.TemporaryDirectory() as temp:
            folder=Path(temp)
            self.addCleanup(setattr,e,"DATA",e.DATA)
            e.DATA=folder/"library"
            src=folder/"ramp.mp4"
            subprocess.run([str(e.FF),"-loglevel","error","-f","lavfi","-i",
                            "nullsrc=s=80x120:r=8:d=1,geq=lum=20+25*N:cb=128:cr=128",str(src)],check=True)
            key=e.ingest(src)
            w=s.state()
            s.select(w,"primary",key)
            s.commit(w)
            def score():
                return s.analyzer(w,"primary").report(False)["frames"][4]["score"]
            self.assertGreater(score(),0)
            s.hide(w,"primary",4,6,"replace",source=1)
            meta,recipe=s.item(w,"primary")
            plan=e.plan(meta,recipe)
            self.assertEqual(plan["positions"],list(range(8)))
            self.assertEqual(plan["indices"],[0,1,2,0,0,0,6,7])
            self.assertEqual(score(),0)
            output=s.metadata(e.ingest(s.render_project(w, "primary", e.DATA)))
            self.assertEqual(output["count"],8)
            for i in (3,4,5):
                actual=e.frame(output,e.BASE_RECIPE,i).mean()
                self.assertAlmostEqual(actual,e.frame(meta,e.BASE_RECIPE,0).mean(),delta=4)
            s.hide(w,"primary",6,6,"replace",source=8)
            self.assertGreater(score(),0)
            s.replay(w,"undo")
            self.assertEqual(score(),0)
            s.hide(w,"primary",7,7,"previous")
            self.assertEqual(e.plan(*s.item(w,"primary"))["indices"][6],0)
            s.hide(w,"primary",1,1,"cut")
            self.assertEqual(e.plan(*s.item(w,"primary"))["indices"][2:6],[0]*4)

    def test_directional_replacement(self):
        meta = {"count":8,"duration":1,"times":[i/8 for i in range(8)]}
        recipe = {**deepcopy(e.BASE_RECIPE),"holds":{"0":"previous","7":"next","3":"previous","4":"next"}}
        plan = e.plan(meta,recipe)
        self.assertEqual(plan["indices"],[6,1,2,2,5,5,6,1])
        self.assertEqual(plan["times"],meta["times"])
        self.assertEqual(plan["runs"],[{"start":0,"out":0,"end":1}])
        recipe.update(fps=4,holds={"2":"next"})
        self.assertEqual(e.plan(meta,recipe)["indices"],[0,4,4,6])
        recipe.update(fps=0,cut=[3],holds={"2":"next"})
        self.assertEqual(e.plan(meta,recipe)["indices"],[0,1,4,4,5,6,7])
        recipe["holds"]={str(i):"previous" for i in range(8)}
        with self.assertRaises(ValueError):
            e.plan(meta,recipe)

    def test_cut_review_and_history(self):
        old=e.DATA
        with tempfile.TemporaryDirectory() as temp:
            folder=Path(temp)
            e.DATA=folder/"library"
            self.addCleanup(setattr,e,"DATA",old)
            src=folder/"tones.mp4"
            subprocess.run([str(e.FF),"-loglevel","error","-f","lavfi","-i",
                            "color=gray:s=80x120:r=30:d=1","-f","lavfi","-i",
                            "aevalsrc=sin(2*PI*if(between(t\\,0.2\\,0.8)\\,1600\\,400)*t):s=48000:d=1",
                            "-shortest","-c:v","libx264",str(src)],check=True)
            key=e.ingest(src)
            w=s.state()
            for slot in ("primary","secondary"):s.select(w,slot,key)
            s.projects.edit_timeline(w,dict(key="primary",op="project_options",loop=True,crf=16),s.metadata)
            s.commit(w)
            m,r=s.item(w,"primary")
            partner=deepcopy(s.item(w,"secondary")[1])
            a=s.analyzer(w,"primary")
            with patch.object(a,"evaluate_cut",return_value=(.2,[6,25])):
                self.assertFalse(a.search(7,24,9)["candidates"])
                self.assertEqual(a.search(7,24,10)["candidates"][0]["percent"],10)
            with self.assertRaises(ValueError):
                a.search(7,24,101)
            with patch.object(a,"evaluate_cut",return_value=None):
                for limit,checks in [(0,1),(1,4),(10,121)]:
                    result=a.search(30,1,max_offset=limit)
                    self.assertEqual(result["checked"],checks)
                    self.assertEqual(result["candidates"],[])
            target=set(e.frame_interval(30,26,5))
            with patch.object(a,"evaluate_cut",side_effect=lambda arc,last:(0,[25,6]) if arc==target else None):
                self.assertFalse(a.search(28,3,max_offset=1)["candidates"])
                candidate=a.search(28,3,max_offset=2)["candidates"][0]
                self.assertEqual((candidate["extra_left"],candidate["extra_right"]),(2,2))
            with self.assertRaises(ValueError):
                a.search(7,24,max_offset=-1)
            wrap=a.search(28,3)["candidates"][0]
            self.assertEqual((wrap["first"],wrap["last"],wrap["join"]),(28,3,[27,4]))
            self.assertEqual(wrap["extra_left"]+wrap["extra_right"],0)
            self.assertEqual(a.report()["frames"][0]["quality"]["grade"],"good")
            s.hide(w,"primary",28,3,"cut",keep_group=True)
            self.assertEqual(e.plan(*s.item(w,"primary"))["indices"],list(range(3,27)))
            self.assertEqual(s.snapshot(w)["slots"]["primary"]["groups"],[{"first":28,"last":3}])
            s.replay(w,"undo")
            self.assertFalse(s.snapshot(w)["slots"]["primary"]["groups"])
            m,r=s.item(w,"primary")
            self.assertEqual(a.search(7,24)["candidates"][0]["first"],7)
            self.assertEqual(a.search(7,24)["candidates"][0]["last"],24)
            self.assertFalse(a.search(1,30)["candidates"])
            self.assertTrue(a.report()["blocks"])
            # A clean jump over the event and a discontinuity without any clean boundary.
            pictures=e.np.stack([a.picture(i) for i in a.ids])
            a.picture=pictures.__getitem__
            pictures[6:24]+=80
            self.assertEqual(a.search(7,24)["candidates"][0]["last"],24)
            pictures[24:]+=40
            a.locked={5,24}
            self.assertFalse(a.search(7,24)["candidates"])
            a=s.analyzer(w,"primary")
            r["fps"]=12
            cadence=s.analyzer(w,"primary")
            self.assertTrue(cadence.search(7,24)["candidates"])
            r["fps"]=0
            s.assess(w,"primary",{"source":key,"frames":[{"frame":4,"quality":"uncertain","expected":"green",
                     "reference_quality":"good","reason":"Control assessment"}]})
            r["protect"]=[3]
            s.commit(w,"Pinning")
            self.assertFalse(s.analyzer(w,"primary").search(4,6)["candidates"])
            self.assertEqual(s.analyzer(w,"primary").report()["frames"][3]["level"],"green")
            s.hide(w,"primary",7,24,"cut")
            p=e.plan(m,r)
            self.assertEqual(len(p["indices"]),12)
            self.assertAlmostEqual(p["duration"],.4,places=4)
            self.assertEqual(len(p["runs"]),2)
            info=s.snapshot(w)["slots"]["primary"]["assessments"]["3"]
            self.assertFalse(info["stale"])
            self.assertFalse(info["same_context"])
            target=s.render_project(w, "primary", e.DATA)
            audio=subprocess.check_output([str(e.FF),"-loglevel","error","-i",str(target),"-map","0:a:0",
                                           "-f","f32le","-ac","1","-ar","48000","pipe:1"])
            samples=e.np.frombuffer(audio,dtype=e.np.float32)
            for start in (2400,12000):
                spectrum=abs(e.np.fft.rfft(samples[start:start+4800]))
                self.assertLess(abs(spectrum.argmax()*10-400),20)
            self.assertAlmostEqual(s.metadata(e.ingest(target))["duration"],.4,places=3)
            s.replay(w,"undo")
            self.assertAlmostEqual(e.plan(*s.item(w,"primary"))["duration"],1,places=4)
            w=s.state()
            s.replay(w,"redo")
            self.assertEqual(s.item(w,"secondary")[1],partner)
            s.replay(w,"undo")
            s.hide(w,"primary",7,12,"drop")
            self.assertAlmostEqual(e.plan(*s.item(w,"primary"))["duration"],1,places=4)
            self.assertFalse(w["history"]["redo"])
            s.hide(w,"primary",7,12,"restore")
            self.assertEqual(e.plan(*s.item(w,"primary"))["indices"],list(range(30)))
            self.assertEqual(e.digest(src),key)

    def test_pair_roundtrip(self):
        old = e.DATA
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            e.DATA = folder / "library"
            try:
                clips = []
                for name, color in (("primary", "blue"), ("secondary", "red")):
                    src = folder / (name+".mp4")
                    subprocess.run([str(e.FF), "-loglevel", "error", "-f", "lavfi", "-i",
                                    f"color={color}:s=80x120:r=30:d=1", "-f", "lavfi", "-i",
                                    "sine=frequency=440:duration=1", "-shortest", "-c:v", "libx264", str(src)], check=True)
                    clips.append(e.ingest(src))
                ws = s.state()
                s.select(ws, "primary", clips[0])
                s.select(ws, "secondary", clips[1])
                m, r = s.item(ws, "primary")
                r.update(fps=12, drop=[2], protect=[3], grades={"0":[1,1,.7], "5":[1,1,1]})
                plan = e.plan(m, r)
                ids = plan["indices"]
                self.assertEqual(len(ids), 12)
                self.assertIn(3, ids)
                self.assertNotIn(2, ids)
                self.assertTrue(all(0 < b-a <= 3 for a,b in zip(ids,ids[1:])))
                self.assertAlmostEqual(plan["duration"], 1, places=4)
                img = e.frame(m, r, 0)
                self.assertLess(img[0,0,0], e.frame(m,r,0,original=True)[0,0,0])
                roi = e.region_series(m, r, (.2,.2,.3,.3), 2, True)
                self.assertIsNotNone(roi[2])
                self.assertIsNone(roi[1])
                png = folder / "repair.png"
                png.write_bytes(e.encode(img, ".png"))
                r["repairs"]["2"] = e.put_image(png, (120,80))
                self.assertTrue(e.frame(m,r,2).size)
                with self.assertRaises(ValueError):
                    e.put_image(png, (20,20))
                partner = deepcopy(r)
                s.select(ws, "secondary", clips[0])
                self.assertEqual(s.item(ws,"primary")[1], partner)
                s.select(ws, "secondary", clips[1])
                self.assertEqual(s.item(ws,"secondary")[1], e.BASE_RECIPE)
                self.assertEqual(s.seams(ws), [])
                example_sequence(ws,"primary","secondary","primary")
                self.assertEqual({(v["from"],v["to"]) for v in s.seams(ws)},{("primary","primary"),("primary","secondary"),("secondary","primary")})
                s.commit(ws)
                self.assertEqual(s.state(), ws)
                target = s.render_project(ws, "primary", e.DATA)
                new = s.metadata(e.ingest(target))
                self.assertEqual(new["count"],12)
                self.assertTrue(new["audio"])
                self.assertAlmostEqual(new["duration"], 1, places=4)
                self.assertEqual(e.digest(folder/"primary.mp4"), clips[0])
                r.update(range=[3,26])
                shortened = e.plan(m,r)
                self.assertAlmostEqual(shortened["duration"],.8,places=4)
                self.assertTrue(all(3 <= i <= 26 for i in shortened["indices"]))
                r["drop"] = [3]
                with self.assertRaises(ValueError):
                    e.plan(m,r)
            finally:
                s.metadata.cache_clear()
                e.DATA = old


if __name__ == "__main__":
    unittest.main()
