import json
import unittest
from unittest.mock import patch

from contrast_studio.media import engine as e
import numpy as np

from contrast_studio.media import composition as comp
from contrast_studio.timeline import modifiers
from contrast_studio.timeline import projects


BOX={"points":[[.2,.2],[.8,.2],[.8,.8],[.2,.8]],"feather":3}
FULL={"opacity":1,"points":[]}


def opacity(value,**opts):
    return {"opacity":[value],"_options":{"opacity":opts}}


class CompositionTests(unittest.TestCase):
    def test_mask_agrees_with_render_for_each_layer(self):
        lanes=[1,"edit4",5]
        for fx in (opacity(0,lane=5,mask=BOX),opacity(40,lane="edit4",mask=BOX,invert=True),
                   opacity(25,target="frame"),opacity(0,lane=99)):
            patches=[dict(FULL,opacity=.6),dict(FULL,points=BOX["points"],feather=6)]
            fields,_=comp.weights(80,60,lanes,patches,fx,False)
            unit=np.eye(3,dtype=np.uint8)*255
            images=[np.tile(color,(60,80,1)) for color in unit]
            with patch.object(e,"patch_source",side_effect=images[1:]):
                rendered=comp.render(images[0],patches,fx,lanes,80)
            for i,lane in enumerate(lanes):
                np.testing.assert_allclose(rendered[:,:,i],np.broadcast_to(fields[lane],(60,80))*255,atol=1.5)

    def test_spider_cover_and_mute(self):
        def result(lanes):
            return comp.describe(json.dumps([60,80,lanes,[FULL]*(len(lanes)-1),opacity(0,lane=5,mask=BOX),False]))
        self.assertEqual(result([1,5])[5]["below"],1)
        layers=result([1,"edit4",5])
        self.assertEqual(layers[5]["below"],"edit4")
        self.assertEqual(layers[1]["coveredBy"],"edit4")
        self.assertEqual(result([1,"edit4"])["edit4"],{"share":1})
        self.assertEqual(result([1])[1]["share"],1)

    def test_isolated_view_does_not_leak_other_color(self):
        meta={"width":3,"height":3,"input_lanes":[1],"patch_lanes":{"0":[3]},
              "patch_stack":{"0":[dict(FULL,opacity=.5)]}}
        red=np.full((3,3,3),[0,0,200],np.uint8)
        with patch.object(e,"plan",return_value={"positions":[0],"indices":[0]}), \
                patch.object(e,"patch_source",return_value=red),patch.object(e,"frame",return_value=red[:,:,::-1]):
            np.testing.assert_array_equal(comp.preview(meta,{},0,"3",False),red//2)
            np.testing.assert_array_equal(comp.preview(meta,{},0,"1",False),red[:,:,::-1]//2)
            self.assertFalse(comp.preview(meta,{},0,"99",False).any())

    def test_global_crop_transforms_coverage(self):
        fx={"crop":[200,25,25,0],"_options":{"crop":{"border":"black","mask":BOX}}}
        fields,_=comp.weights(80,60,[1,5],[dict(FULL,**BOX)],fx,False)
        self.assertLess(fields[5][16,20],.1)
        self.assertAlmostEqual(fields[5][35,48],1,places=4)

    def test_old_targets_keep_position_through_undo_and_missing_cells(self):
        layout={"track_version":1,"mute":[],"solo":[],"lanes":[5,3,1],
                "patches":{"5":{"slot/id/1":FULL},"3":{"slot/id/2":FULL}},
                "effects":{"group":{"kind":"opacity","chunks":[["slot/id",0,2]]}}}
        state={"history":{"undo":[{"changes":{"timelines":[{},{"clip":layout}]}}]}}
        projects.migrate_tracks(state)
        layout["mute"].append(5)
        projects.migrate_tracks(state)
        options=layout["effects"]["group"]["options"]
        self.assertEqual(options["lane_track"],[None,5,3])
        self.assertEqual(modifiers.at_frame(options,2)["lane"],3)
        self.assertFalse(any(comp.route(opacity(0,**modifiers.at_frame(options,0)),[1,3])))

    def test_color_targets_only_selected_lane(self):
        fx={"color":[10,100,100,100,100,100],"_options":{"color":{"lane":3}}}
        base=np.full((6,6,3),100,np.uint8)
        with patch.object(e,"patch_source",return_value=base):
            top=comp.render(base,[FULL],fx,[1,3],6)
            other=comp.render(base,[FULL],fx,[1,4],6)
        self.assertGreater(top.mean(),120)
        np.testing.assert_array_equal(base,other)
