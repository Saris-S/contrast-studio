"""Regression tests for the modifier inspector and assembly tools."""
import base64
import json
import unittest
from copy import deepcopy
from unittest.mock import patch

from contrast_studio.media import composition
from contrast_studio.analysis import curves_report
from contrast_studio.media import engine as e
from contrast_studio.analysis import frame_compare
from contrast_studio.timeline import keyframes
from contrast_studio.timeline import projects


def grade(brightness=0,red=100):
    values=[brightness,100,100,red,100,100]
    return dict(kind="color",keys=[dict(at=0,values=values,ease="linear")])


class FrameComparison(unittest.TestCase):
    def test_numeric_thresholds_are_independent(self):
        image=e.np.full((96,128,3),100,e.np.uint8)
        frames=[image,image+10]
        old=frame_compare.analyse(frames)["maps"]
        now=frame_compare.analyse(frames,thresholds={"light":10,"edges":0,"chroma":1.5})["maps"]
        self.assertGreater(old["light"]["pixels"],0)
        self.assertEqual(now["light"]["pixels"],0)
        self.assertEqual(old["residual"],now["residual"])
        self.assertEqual(now["edges"]["radius"],0)
        self.assertEqual(now["chroma"]["threshold"],1.5)
        for bad in [{"edges":1.1},{"chroma":float("nan")},{"light":-1},{"light":True},
                    {"flow":101},{"residual":256},{"prediction":"3"},{"unknown":1},[]]:
            with self.subTest(bad=bad),self.assertRaises(ValueError):
                frame_compare.analyse(frames,thresholds=bad)

    def test_arrow_thresholds_do_not_change_movement_statistics(self):
        image=e.np.random.default_rng(42).integers(0,256,(150,240,3),dtype=e.np.uint8)
        frames=[e.np.roll(image,i*2,axis=1) for i in range(4)]
        old=frame_compare.analyse(frames)["maps"]
        now=frame_compare.analyse(frames,thresholds={"flow":90,"prediction":90})["maps"]
        for method,stat in [("flow","p95"),("prediction","lk")]:
            self.assertGreater(old[method]["count"],0)
            self.assertEqual(now[method]["count"],0)
            self.assertEqual(now[method][stat],old[method][stat])

    def test_isolated_marks_preserve_measurements_and_have_transparent_background(self):
        a=e.np.random.default_rng(42).integers(0,256,(150,240,3),dtype=e.np.uint8)
        frames=[e.np.roll(a,i*2,axis=1) for i in range(4)]
        frames[-1][60:90,50:95]=230
        regular=frame_compare.analyse(frames)
        overlay=frame_compare.analyse(frames,overlay=True)
        for name,row in overlay["maps"].items():
            buf=e.np.frombuffer(base64.b64decode(row.pop("image")),e.np.uint8)
            alpha=e.cv2.imdecode(buf,e.cv2.IMREAD_UNCHANGED)[:,:,3]
            self.assertTrue((alpha==0).any(),name)
            if "pixels" in row:self.assertEqual(e.np.count_nonzero(alpha),row["pixels"])
            elif name=="prediction" or row["count"]:self.assertTrue(alpha.any(),name)
            regular["maps"][name].pop("image")
        self.assertEqual(regular,overlay)

    def test_identity_no_false_changes(self):
        image=e.np.random.default_rng(42).integers(0,256,(96,128,3),dtype=e.np.uint8)
        result=frame_compare.analyse([image,image])
        self.assertEqual(result["coverage"],100)
        self.assertEqual(result["maps"]["flow"]["p95"],0)
        self.assertNotIn("prediction",result["maps"])
        for field in ("light","chroma","residual","edges"):
            self.assertEqual(result["maps"][field]["pixels"],0)

    def test_chroma_and_luma_are_separate(self):
        a=e.np.full((96,128,3),100,e.np.uint8)
        b=a.copy()
        b[20:70,30:90]=(140,92,100)
        maps=frame_compare.analyse([a,b])["maps"]
        self.assertGreater(maps["chroma"]["pixels"],2000)
        self.assertEqual(maps["light"]["pixels"],0)
        bright=frame_compare.analyse([a,a+12])["maps"]
        self.assertGreater(bright["light"]["positive"],8000)
        self.assertEqual(bright["chroma"]["pixels"],0)

    def test_translation_reduces_residual(self):
        a=e.np.random.default_rng(0).integers(0,256,(180,240,3),dtype=e.np.uint8)
        a=e.cv2.GaussianBlur(a,(5,5),1)
        frames=[e.np.roll(a,i*3,axis=1) for i in range(4)]
        result=frame_compare.analyse(frames)
        json.dumps(result,allow_nan=False)
        maps=result["maps"]
        self.assertAlmostEqual(maps["flow"]["p95"],3,delta=1)
        self.assertLess(maps["residual"]["percent"],10)
        self.assertLess(maps["prediction"]["lk"],2)
        self.assertLess(result["tested"],a.shape[0]*a.shape[1])

    def test_distinct_illustrations_at_same_position(self):
        state={"slots":{"a":"v"}}
        points=[dict(key="a",pos=2,i=0,asset="other"),dict(key="a",pos=2,i=2,layer="base")]
        def item(state,key):return {"count":3},{}
        with patch.object(projects,"resources",return_value={"other":{"kind":"video"}}), \
                patch.object(e,"frame",side_effect=["overlay","base"]) as frame, \
                patch.object(frame_compare,"analyse") as analyse:
            frame_compare.read_pair(state,{"points":points},item,lambda asset:{"id":asset})
            self.assertEqual(analyse.call_args.args[0],["overlay","base"])
            self.assertEqual(frame.call_args_list[0].args[0]["id"],"other")
            self.assertTrue(frame.call_args_list[1].args[0]["edits_off"])


class Inspector(unittest.TestCase):
    def test_stack_reorders_only_matching_ranges_and_rejects_partial_updates(self):
        state={"slots":{"a":"v"}}
        meta=lambda asset:{"count":3}
        def apply(rows,removed=None,last=2):
            projects.edit_timeline(state,dict(op="effect_stack",key="a",chunks=[["a/v",0,last]],
                                               rows=rows,removed=removed or []),meta)
            return state["timelines"]["a"]
        first,=keyframes.ordered(apply([grade(10)]))
        _,other=keyframes.ordered(apply([grade(3)],last=1))
        off=dict(grade(10),id=first,enabled=False)
        layout=apply([grade(2),off])
        new,middle,last=keyframes.ordered(layout)
        self.assertEqual((middle,last),(other,first))
        self.assertFalse(layout["effects"][first]["enabled"])
        saved=deepcopy(state)
        for rows,removed in [([grade(5)],[]),([off,off],[new]),([off],[other]),([dict(kind="invalid")],[first,new])]:
            with self.assertRaises(ValueError):apply(rows,removed)
            self.assertEqual(state,saved)
        self.assertEqual(keyframes.ordered(apply([],removed=[new,first])),[other])

    def test_move_preview_and_persistence(self):
        state={"slots":{"a":"v"}}
        meta=lambda asset:{"count":3}
        projects.edit_timeline(state,dict(key="a",op="paste_effects",chunks=[["a/v",0,0]],
                                          rows=[grade(20),grade(red=50)]),meta)
        layout=state["timelines"]["a"]
        first,second=keyframes.ordered(layout)
        def red(effects):
            image=e.np.full((8,8,3),100,e.np.uint8)
            return int(composition.render(image,[],effects,[1],8)[0,0,2])
        effects=keyframes.resolve(layout,"a/v")["0"]
        self.assertAlmostEqual(red(effects),76,delta=1)
        self.assertEqual(red(keyframes.preview(effects,second,"color")),151)
        self.assertEqual(red(keyframes.preview(effects,first,"color")),50)
        projects.edit_timeline(state,dict(key="a",op="move_effect",id=first,other=second),meta)
        saved=json.loads(json.dumps(state,sort_keys=True))["timelines"]["a"]
        self.assertEqual(red(keyframes.resolve(saved,"a/v")["0"]),101)
        self.assertEqual(len(effects["_stack"]),2)

    def test_patch_opacity_cannot_cross_image_filters(self):
        opts={"lane":2}
        group={"kind":"opacity","options":opts,"chunks":[["a/v",0,1]]}
        layout={"effects":{"o":group,"c":{"kind":"color","options":opts}}}
        slots={"a/v":(2,1)}
        command=dict(op="move_effect",id="o",other="c")
        for placements,phase in [({},"alpha"),({"a/v/1":2},"mixed")]:
            layout["placements"]=placements
            self.assertEqual(keyframes.move_scope(layout,slots,group),[2,phase])
            with self.assertRaises(ValueError):keyframes.edit(layout,slots,command)
            self.assertNotIn("order",group)
        layout["placements"]["a/v/0"]=2
        keyframes.edit(layout,slots,command)
        self.assertEqual(keyframes.ordered(layout),["c","o"])

    def test_invalid_paste_leaves_no_partial_changes(self):
        state={"slots":{"a":"v"}}
        with self.assertRaises(ValueError):
            projects.edit_timeline(state,dict(key="a",op="paste_effects",chunks=[["a/v",0,0]],
                                              rows=[grade(),grade(900)]),lambda _:{"count":2})
        self.assertNotIn("timelines",state)

    def test_graph_uses_only_exposed_positions_and_wraps_on_request(self):
        parts=[("a",{}, {},0,{"positions":[1,3],"indices":[5,5]}),
               ("b",{}, {},6,{"positions":[2],"indices":[7]})]
        def read(meta,recipe,ref):
            im=e.np.zeros((32,32,3),e.np.uint8)
            im[:,:,2]=ref*30
            return im
        with patch.object(e,"frame",side_effect=read) as render:
            rows=curves_report.traces(parts,False)
            self.assertEqual(render.call_count,3)
            loop=curves_report.traces(parts,True)
        self.assertEqual([r[0] for r in rows],[1,3,8])
        self.assertEqual(rows[0][2:],[None,None,0,0,None])
        self.assertEqual(rows[1][2:],[0,0,0,0,None])
        self.assertGreater(rows[2][2],0)
        self.assertEqual(loop[0][2],rows[2][2])

    def test_manual_links_preserve_local_timing_and_seam(self):
        state={"slots":{},"takes":{s:dict(asset="v",recipe=dict(drop=[i],grades={str(i):[1,1,1]}))
                                   for i,s in enumerate(("a","b","c"))},
               "assemblies":{"project":{"parts":[{"project":s,"lane":1} for s in ("a","b","c")]}}}
        layout=projects.timeline(state,"project")
        layout.update(hidden_cells=["a/v/0","b/v/1"],patches={"edits":{"a/v/0":{"opacity":.8}}},
                      effects={"local":dict(grade(),chunks=[["a/v",0,0]],options={"lane":1},enabled=True),
                               "seam":dict(grade(),chunks=[["b/v",2,2],["c/v",0,0]],enabled=True)})
        state["timelines"]={"project":layout}
        def edit(op,**kwargs):
            projects.edit_timeline(state,dict(key="project",source="a",targets=["b"],op=op,**kwargs),None)
            return state["timelines"]["project"]
        before=deepcopy(state["takes"])
        edit("link_instances")
        self.assertEqual(state["takes"],before)
        updated=edit("sync_instances")
        self.assertEqual(updated["hidden_cells"],layout["hidden_cells"])
        self.assertIn("seam",updated["effects"])
        self.assertEqual(len(updated["effects"]),3)
        self.assertEqual(updated["patches"]["edits"]["b/v/0"],{"opacity":.8})
        self.assertEqual(state["takes"]["b"]["recipe"],dict(drop=[1],grades={"0":[1,1,1]}))
        self.assertEqual(state["takes"]["c"],before["c"])
        self.assertEqual(edit("sync_instances",full=True)["hidden_cells"],["a/v/0","b/v/0"])
        self.assertEqual(edit("unlink_instances")["instance_links"],{})
        state["takes"]["b"]["recipe"]["drop"].append(2)
        self.assertEqual(state["takes"]["a"],before["a"])
