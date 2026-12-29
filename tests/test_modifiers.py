"""Functional tests for the modifier stack. All generated media stays temporary."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from contrast_studio.media import engine as e
from contrast_studio.timeline import keyframes as k
from contrast_studio.timeline import modifiers as m

cv,np=e.cv2,e.np
BOX=[[.2,.2],[.8,.2],[.8,.8],[.2,.8]]


class Modifiers(unittest.TestCase):
    def test_mask_stack_operations_and_independent_animation(self):
        child=dict(points=[[.5,0],[1,0],[1,1],[.5,1]],feather=0)
        for mode,expected in [("add",[255,255,255]),("intersect",[0,255,0]),("subtract",[255,0,0])]:
            opts=m.validate_options("opacity",dict(target="frame",mask=dict(points=BOX,feather=0),
                extra_masks=[dict(mode=mode,mask=child,feather_keys=[
                    dict(at=0,values=[0],ease="linear"),dict(at=2,values=[6],ease="linear")])]),3)
            sample=m.at_frame(opts,1)
            self.assertEqual(sample["extra_masks"][0]["mask"]["feather"],3)
            self.assertEqual(sample["mask"].get("feather",0),0)
            self.assertEqual(m.matte(100,100,sample,100)[50,[30,60,90]].tolist(),expected)
        for bad in [dict(extra_masks=[dict(mode="add",mask=child)]),
                    dict(mask=child,extra_masks=[dict(mode="bad",mask=child)])]:
            with self.assertRaises(ValueError):m.validate_options("opacity",bad,1)

    def test_mask_and_rotation(self):
        img=np.full((120,100,3),64,np.uint8)
        img[30:40,30:40]=200
        out=e.apply_effects(img,{"crop":[100,50,50,180]})
        np.testing.assert_array_equal(out,img[::-1,::-1])
        for border in m.BORDERS:
            out=e.apply_effects(img,{"crop":[50,50,50,0],"_options":{"crop":{"border":border}}})
            self.assertEqual(out[0,0,0],0 if border in ("black","transparent") else 64)
        mask={"points":BOX,"feather":8}
        opts={"color":{"mask":mask}}
        fx={"color":[10,100,100,100,100,100],"_options":opts}
        out=e.apply_effects(img,fx)
        self.assertGreater(out[60,50,0],out[60,23,0])
        self.assertGreater(out[60,23,0],out[60,0,0])
        self.assertEqual(out[60,0,0],64)
        opts["color"]["invert"]=True
        inv=e.apply_effects(img,fx)
        self.assertEqual(inv[60,50,0],64)
        self.assertGreater(inv[60,0,0],64)

    def test_opacity_respects_missing_layers(self):
        meta={"id":"a"*64,"width":100,"count":1}
        recipe={"repairs":{},"grades":{}}
        img=np.full((120,100,3),64,np.uint8)
        def result(layers,target):
            effect={"opacity":[25],"_options":{"opacity":{"target":target}}}
            info=dict(meta,effects={"0":effect},patch_stack={"0":layers})
            return e.frame(info,recipe,e.picture_ref(info,0,0))[0,0,0]
        with patch.object(e,"image_read",return_value=img),patch.object(e,"apply_patch_image",side_effect=lambda _,p,w:np.full_like(img,p)):
            self.assertEqual(result([],"overlay"),64)
            self.assertEqual(result([],"frame"),16)
            self.assertEqual(result([100,200],"overlay"),125)
            self.assertEqual(result([100,200],"frame"),50)

    def test_track_moves_both_ways_skips_gaps_and_holds_on_loss(self):
        img=np.random.default_rng(42).integers(20,180,(180,200,3),np.uint8)
        frames=[None if dx is None else cv.warpAffine(img,np.float32([[1,0,dx],[0,1,0]]),(200,180)) for dx in (-3,None,0,4)]
        frames.append(np.zeros_like(img))
        tracked=m.track([1,None,3,4,5],2,{"points":BOX},lambda n:frames[n-1])
        self.assertEqual(set(tracked["track"]),{"0","2","3"})
        self.assertEqual(tracked["stops"],[4])
        opts=m.validate_options("color",dict(mask={"points":BOX},track=tracked["track"]),5)
        self.assertAlmostEqual(m.at_frame(opts,0)["mask"]["points"][0][0],.185,delta=.003)
        self.assertAlmostEqual(m.at_frame(opts,4)["mask"]["points"][0][0],.22,delta=.003)
        with self.assertRaises(ValueError):m.validate_options("color",opts,2)

    def test_map_survives_reload_and_resolves_strength(self):
        img=np.random.default_rng(1).integers(40,150,(100,140,3),np.uint8)
        ref=img+np.uint8([8,2,14])
        with tempfile.TemporaryDirectory() as tmp,patch.object(e,"DATA",Path(tmp)),patch.object(m,"_drafts",m.OrderedDict()):
            opts=m.build_map(img,ref,6)
            self.assertGreater(opts["coverage"],95)
            layout={}
            keys=[dict(at=i,ease="linear",values=[i*50]) for i in [0,2]]
            k.edit(layout,{"clip":(3,1)},dict(op="effect",kind="lightmap",chunks=[["clip",0,2]],keys=keys,options=opts))
            m._drafts.clear()
            m._read_map.cache_clear()
            for i,fx in k.resolve(layout,"clip").items():
                np.testing.assert_array_equal(e.apply_effects(img,fx),img+np.uint8([4,1,7])*int(i))
            with self.assertRaises(ValueError):m.validate_options("lightmap",{"map":"../file"},3)
            with self.assertRaises(ValueError):m.build_map(img,np.full_like(img,255),4)
