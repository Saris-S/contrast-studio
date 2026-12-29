"""Regression coverage for temporal inputs, scrubbing and review of visible positions."""
import copy
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from contrast_studio.timeline import keyframes
from contrast_studio.timeline import modifiers
from contrast_studio.analysis import review_spots
from contrast_studio.clients import studio
from contrast_studio.media import temporal
from contrast_studio.clients.studio import e


def effect(clip,n,**opts):
    return dict(op="effect",kind="denoise",chunks=[[clip,0,n-1]],options=opts,
                keys=[dict(at=k,values=[3,6,100],ease="linear") for k in sorted({0,n-1})])


class Noise(unittest.TestCase):
    def run_filter(self,levels,**opts):
        frames=[e.np.full((32,32,3),v,e.np.uint8) for v in levels]
        opts=modifiers.validate_options("denoise",opts,len(levels))
        items=[({"width":32,"height":32},{},i,i,dict(at=i,options=opts,values=[3,6,100]))
               for i in range(len(levels))]
        seq=temporal.Sequence(items)
        with seq.output,patch.object(e,"frame",side_effect=lambda m,r,index:frames[index]):
            last=seq.read(len(items)-1)
            result=[seq.read(i) for i in range(len(items))]
            e.np.testing.assert_array_equal(result[-1],last)
            return [int(im[0,0,0]) for im in result]

    def test_two_gates_and_gradual_change(self):
        levels=list(range(100,109))
        self.assertEqual(self.run_filter(levels),levels)
        self.assertEqual(self.run_filter(levels,trend=False),[100]*7+[107,108])
        self.assertEqual(self.run_filter(levels,trend=False,method="previous"),[100]*4+[104]*4+[108])
        self.assertEqual(self.run_filter([104,106,100],anchor=2,trend=False),[104,104,100])
        self.assertEqual(self.run_filter([(100,100,100),(102,100,104)]),[100,102])

    def test_loop_and_motion_guard(self):
        self.assertEqual(self.run_filter([100,101,102],loop=True,trend=False),[102]*3)
        self.assertEqual(self.run_filter([100,102,150]),[100,102,150])
        self.assertEqual(self.run_filter([100,102,150],protect=False,trend=False),[100,100,150])

    def test_ffmpeg_block_boundary(self):
        self.assertEqual(self.run_filter([100]*15,method="ffmpeg"),[100]*15)

    def test_limits_and_order(self):
        slots={"a":(7,1)}
        for bad in (dict(anchor=7),dict(method="other"),dict(lane="base"),dict(loop="off")):
            with self.assertRaises(ValueError):keyframes.edit({},slots,effect("a",7,**bad))
        with self.assertRaises(ValueError):keyframes.edit({},slots,effect("a",1))
        layout={}
        keyframes.edit(layout,slots,effect("a",6))
        keyframes.edit(layout,slots,effect("a",7))
        keyframes.edit(layout,slots,dict(op="effect",kind="crop",chunks=[["a",0,0]],
            keys=[dict(at=0,values=[130,50,50],ease="linear")]))
        rows=keyframes.resolve(layout,"a")["0"]["_stack"]
        self.assertEqual([r["kind"] for r in rows],["crop","denoise","denoise"])
        self.assertLess(rows[0]["order"],rows[1]["order"])
        first,second=rows[1]["id"],rows[2]["id"]
        keyframes.edit(layout,slots,dict(op="move_effect",id=first,other=second))
        self.assertEqual(keyframes.ordered(layout)[1:],[second,first])
        with self.assertRaises(ValueError):
            keyframes.edit(layout,slots,dict(op="move_effect",id=first,other=rows[0]["id"]))

    def test_overlap_uses_previous_output_and_invalidates_downstream_cache(self):
        layout={}
        for start,end,strength in [(0,2,50),(1,3,100)]:
            row=effect("a",3,method="previous",protect=False,trend=False)
            row["chunks"]=[["a",start,end]]
            for key in row["keys"]:key["values"]=[8,6,strength]
            keyframes.edit(layout,{"a":(4,1)},row)
        first,second=keyframes.ordered(layout)
        def pixels():
            m=dict(id="d"*64,height=32,width=32,count=4,effects=keyframes.resolve(layout,"a"))
            recipe={"repairs":{},"grades":{}}
            m=temporal.attach(m,recipe,layout,"a",None)
            return [int(e.frame(m,recipe,e.picture_ref(m,i,i))[0,0,0]) for i in [3,0,1,2]]
        levels=[100,104,108,109]
        with patch.object(e,"plan",return_value=dict(positions=range(4),indices=range(4))),\
             patch.object(e,"raw_path",side_effect=lambda folder,i:i),\
             patch.object(e,"image_read",side_effect=lambda i:e.np.full((32,32,3),levels[i],e.np.uint8)):
            self.assertEqual(pixels(),[102,100,102,102])
            layout["effects"][first]["enabled"]=False
            self.assertEqual(pixels(),[104,100,104,104])
            layout["effects"][first]["enabled"]=True
            keyframes.edit(layout,{},dict(op="move_effect",id=second,other=first))
            self.assertEqual(pixels(),[104,100,102,103])

    def test_real_draft_render_hidden_anchor_and_toggle(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(e,"DATA",Path(tmp)/"media"):
            src=Path(tmp)/"input.mp4"
            subprocess.run([str(e.FF),"-v","error","-f","lavfi","-i","testsrc2=s=160x240:r=8:d=1",str(src)],check=True)
            asset=e.ingest(src)
            ws=studio.state()
            studio.select(ws,"primary",asset)
            studio.commit(ws)
            clip="primary/"+asset
            def edit(**data):studio.projects.edit_timeline(ws,dict(key="primary",**data),studio.metadata)
            edit(op="hide_cells",frames=[clip+"/1"])
            body=dict(effect(clip,8,anchor=1,trend=False,protect=False),project="primary",
                      media=ws.get("media_revision",ws["revision"]))
            def frames(state):
                m,r=studio.item(state,"primary")
                return [e.frame(m,r,ref) for ref in e.picture_refs(m,e.plan(m,r))]
            orig=frames(ws)
            draft=copy.deepcopy(ws)
            temporal.restore(draft,temporal.register(ws,body,studio.metadata))
            e.np.testing.assert_array_equal(orig,frames(ws))
            edit(**body)
            ident=next(iter(ws["timelines"]["primary"]["effects"]))
            m,r=studio.item(ws,"primary")
            self.assertEqual([x[-1]["at"] for x in m["_temporal"][ident][1]],[0,2,3,4,5,6,7])
            result=frames(ws)
            self.assertTrue(studio.analyzer(ws,"primary").report(False))
            e.render(m,r,Path(tmp)/"filtered.mp4")
            e.np.testing.assert_array_equal(result,frames(draft))
            self.assertFalse(e.np.array_equal(orig,result))
            edit(op="toggle_effect",id=ident)
            e.np.testing.assert_array_equal(orig,frames(ws))
            edit(**body,id=ident,enabled=True)
            e.np.testing.assert_array_equal(result,frames(ws))


    def test_project_preset_and_local_precedence(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(e,"DATA",Path(tmp)/"media"):
            src=Path(tmp)/"input.mp4"
            subprocess.run([str(e.FF),"-v","error","-f","lavfi","-i","testsrc2=s=160x240:r=8:d=2",str(src)],check=True)
            asset=e.ingest(src)
            ws=studio.state()
            studio.select(ws,"primary",asset)
            studio.commit(ws)
            clip="primary/"+asset
            def edit(**data):studio.projects.edit_timeline(ws,dict(key="primary",**data),studio.metadata)
            def frames(state):
                m,r=studio.item(state,"primary")
                return [e.frame(m,r,ref) for ref in e.picture_refs(m,e.plan(m,r))]
            edit(op="hide_cells",frames=[clip+"/0",clip+"/2"])
            studio.commit(ws)
            orig=frames(ws)
            preset: dict=dict(enabled=True,values=[3,6,100],options=dict(trend=False,protect=False))
            body=dict(project="primary",media=ws["media_revision"],preset=preset)
            original=copy.deepcopy(ws)
            check=studio.noise_check.check(ws,body,studio.assembly_parts)
            self.assertEqual(original,ws)
            self.assertEqual(check["frames"],16)
            self.assertEqual(check["overrides"],0)
            self.assertEqual(check["rows"][0]["from"],1)
            self.assertEqual(check["rows"][0]["to"],2)
            self.assertEqual(check["rows"][0]["before"],check["rows"][0]["after"])
            test=copy.deepcopy(ws)
            data=dict(effect(clip,16,**preset["options"]),project_scope=True,**body)
            temporal.restore(test,temporal.register(ws,data,studio.metadata))
            edit(op="project_noise",preset=preset)
            studio.commit(ws)
            self.assertFalse(ws["timelines"]["primary"].get("effects"))
            m,r=studio.item(ws,"primary")
            self.assertEqual(m["_temporal"][temporal.PROJECT_ID][1][0][2],1)
            self.assertNotIn("0",m["effects"])
            self.assertEqual(m["effects"]["3"]["denoise"][2],25)
            result=frames(ws)
            e.np.testing.assert_array_equal(result,frames(test))
            e.np.testing.assert_array_equal([result[0],result[-1]],[orig[0],orig[-1]])
            self.assertFalse(e.np.array_equal(orig,result))
            studio.replay(ws,"undo","primary")
            e.np.testing.assert_array_equal(orig,frames(ws))
            studio.replay(ws,"redo","primary")
            e.np.testing.assert_array_equal(result,frames(ws))
            masked=dict(preset,options=dict(preset["options"],mask=dict(
                points=[[0,0],[.5,0],[.5,1],[0,1]],smooth=False,feather=0),invert=True))
            edit(op="project_noise",preset=masked)
            actual=e.np.array(frames(ws))
            e.np.testing.assert_array_equal(actual[:,:,:75],e.np.array(orig)[:,:,:75])
            e.np.testing.assert_array_equal(actual[:,:,85:],e.np.array(result)[:,:,85:])
            local=effect(clip,16,method="previous")
            for key in local["keys"]:key["values"][2]=0
            edit(**local)
            e.np.testing.assert_array_equal(orig,frames(ws))
            m,_=studio.item(ws,"primary")
            self.assertEqual(len(m["effects"]["8"]["_stack"]),1)
            ident=next(iter(ws["timelines"]["primary"]["effects"]))
            edit(op="toggle_effect",id=ident)
            e.np.testing.assert_array_equal(actual,frames(ws))
            edit(op="project_noise",preset=dict(preset,enabled=False))
            e.np.testing.assert_array_equal(orig,frames(ws))

    def test_project_config_validation(self):
        preset=dict(enabled=True,values=[3,6,100],options=dict(anchor=6,loop=True))
        cfg=temporal.project_settings(preset)
        self.assertEqual(cfg["options"]["anchor"],0)
        self.assertFalse(cfg["options"]["loop"])
        for bad in (dict(enabled=1),dict(values=[3,6,101]),dict(protect_seams="false"),
                    dict(options=dict(track={"0":[] })),dict(options=dict(method="missing"))):
            with self.assertRaises(ValueError):temporal.project_settings(dict(preset,**bad))


class Review(unittest.TestCase):
    def test_visible_neighbors_across_seam(self):
        m=dict(width=160,height=240)
        def pair(slot,offset):
            return slot,m,{},offset,dict(times=[0,.04],duration=.08,indices=[0,2],positions=[0,2])
        parts=[pair("left",0),pair("right",4)]
        blank=e.np.zeros((240,160,3),e.np.uint8)
        with patch.object(e,"frame",return_value=blank):
            report=review_spots.analyse(parts)
            loop=review_spots.analyse(parts,True)
        json.dumps(report,allow_nan=False)
        self.assertFalse(report["findings"])
        self.assertEqual([(r["from"],r["to"]) for r in report["rows"]],[(1,3),(3,5),(5,7)])
        self.assertTrue(report["rows"][1]["seam"])
        self.assertEqual(loop["rows"][0]["from"],7)
        self.assertEqual(loop["rows"][0]["to"],1)

    def test_region_and_vectors_are_in_source_coordinates(self):
        field=e.np.zeros((120,80),e.np.float32)
        field[10:20,40:50]=12
        self.assertIsNone(review_spots.strongest(field,field==0,4,.5))
        spot=review_spots.strongest(field,field>=0,4,.5)
        self.assertEqual(spot["box"],[80,20,20,20])
        prediction=review_spots.motion_spot(dict(vectors=[[.5,.4,.05,0,-.05,0]]),160,240)
        self.assertEqual(prediction["predicted"],[8,0])
        self.assertEqual(prediction["measured"],[-8,0])
        self.assertEqual(prediction["value"],16)
