"""Tests for the shared key sampler and the actual compositor/encoder path."""
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from contrast_studio.timeline import keyframes as k
from contrast_studio.clients import studio
from contrast_studio.clients.studio import e


def key(at,values,ease="linear"):
    return dict(at=at,values=values,ease=ease)


class Effects(unittest.TestCase):
    def test_channels_preserve_unrelated_values_and_hold_after_last(self):
        keys=[key(0,[100,50,50]),dict(key(3,[200,35,35]),fields=[0]),
              dict(key(6,[160,55,49]),fields=[1])]
        values=k.samples("crop",keys,10)
        self.assertEqual(values[3],[200,52.5,50])
        self.assertEqual(values[-1],[200,55,50])
        keys[0]["eases"]={"1":"hold"}
        self.assertEqual(k.samples("crop",keys,10)[3],[200,50,50])
        keys[1]["fields"]=[4]
        with self.assertRaises(ValueError):k.samples("crop",keys,10)

    def test_independent_contour_and_feather_roundtrip(self):
        from contrast_studio.timeline import modifiers
        mask=dict(points=[[.1,.2],[.5,.1],[.5,.7]],smooth=True)
        start=[v for p in mask["points"] for v in [*p,.02,0,.03,0]]
        end=start.copy()
        end[0]=.3
        opts=dict(mask=mask,shape_keys=[key(0,start),key(6,end)],feather_keys=[key(0,[1]),key(2,[8])])
        checked=modifiers.validate_options("opacity",opts,10)
        self.assertEqual(checked,modifiers.validate_options("opacity",checked,10))
        frame=modifiers.at_frame(checked,3)
        self.assertEqual(frame["mask"]["points"][0],[.2,.2])
        self.assertEqual(frame["mask"]["feather"],8)
        self.assertNotIn("shape_keys",frame)
        self.assertTrue(e.patch_matte(120,180,frame["mask"],120).max()>0)
        layout={}
        k.edit(layout,{"slot":(10,1)},dict(op="effect",kind="opacity",chunks=[["slot",0,9]],
            keys=[key(0,[0])],options={**checked,"target":"frame"}))
        rendered=k.resolve(json.loads(json.dumps(layout)),"slot")
        self.assertEqual(rendered["3"]["_stack"][0]["options"]["mask"],frame["mask"])
        self.assertEqual(rendered["9"]["_stack"][0]["options"]["mask"]["points"][0],[.3,.2])
        end.pop()
        with self.assertRaises(ValueError):modifiers.validate_options("opacity",opts,10)

    def test_intervals(self):
        for mode in k.EASING:
            keys=[key(0,[100,50,50],mode),key(8,[200,25,75],"hold"),key(10,[300,40,40])]
            values=k.samples("crop",keys,11)
            self.assertEqual(values[0],keys[0]["values"])
            self.assertEqual(values[8:10],[keys[1]["values"]]*2)
            self.assertEqual(values[-1],keys[2]["values"])
            self.assertEqual(values[:9],sorted(values[:9]))
            for v in values:k.validate_values("crop",v)
        self.assertEqual(k.ease("smooth",.5),.5)
        self.assertLess(k.ease("expo",.5),k.ease("in",.5))
        self.assertGreater(k.ease("decay",.5),k.ease("out",.5))
        self.assertEqual(k.samples("crop",[key(0,[101,50,50])],1),[[101,50,50]])

    def test_legacy_rgb(self):
        times=[i*.04171 for i in range(90)]
        grades={"8":[.8,.93,.91],"41":[1.1,1.3,1],"70":[1.01,1,.97]}
        for i,t in enumerate(times):
            expected=[e.np.interp(t,[times[int(j)] for j in grades],[v[c] for v in grades.values()]) for c in (2,1,0)]
            actual=e.color_gains({"times":times},{"grades":grades},i)
            e.np.testing.assert_array_equal(actual,expected)

    def test_wrap_and_constraints(self):
        layout={}
        slots={"a":(5,1),"b":(5,1)}
        group=dict(op="effect",kind="crop",chunks=[["b",4,4],["a",0,1]],
                   keys=[key(0,[100,50,50]),key(2,[150,50,50])])
        k.edit(layout,slots,group)
        self.assertEqual(k.resolve(layout,"a")["0"]["crop"][0],125)
        self.assertEqual(k.resolve(layout,"b")["4"]["crop"][0],100)
        k.edit(layout,slots,group)
        self.assertEqual(len(k.resolve(layout,"a")["0"]["_stack"]),2)
        with self.assertRaises(ValueError):k.edit(layout,slots,{**group,"chunks":[["a",0,1],["a",1,1]]})
        for v in ([110,5,50],[100,float("nan"),50],[1000,50,50],[True,1,2],[50,50,50,181]):
            with self.assertRaises(ValueError):k.validate_values("crop",v)
        self.assertEqual(k.samples("crop",[key(0,[100,50,50])],3),[[100,50,50]]*3)
        for keys in ([key(1,[100,50,50])],group["keys"][::-1],group["keys"]*2):
            with self.assertRaises(ValueError):k.samples("crop",keys,3)

    def test_composite_render_and_history(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(e,"DATA",Path(tmp)/"media"):
            src=Path(tmp)/"input.mp4"
            subprocess.run([str(e.FF),"-v","error","-f","lavfi","-i","testsrc2=s=160x240:r=8:d=1",str(src)],check=True)
            asset=e.ingest(src)
            ws=studio.state()
            studio.select(ws,"primary",asset)
            studio.commit(ws)
            clip="primary/"+asset
            def edit(op,**fields):
                _,title=studio.projects.edit_timeline(ws,dict(key="primary",op=op,**fields),studio.metadata)
                studio.commit(ws,title)
            def frames():
                m,r=studio.item(ws,"primary")
                return [e.frame(m,r,ref) for ref in e.picture_refs(m,e.plan(m,r))]
            edit("timing",clip=clip,lane=1,first=1,last=4,pin=7,drawings=[1,4])
            before=frames()
            edit("effect",kind="crop",chunks=[[clip,1,4]],keys=[key(0,[100,50,50]),key(3,[250,50,50])])
            crop_id=next(iter(ws["timelines"]["primary"]["effects"]))
            cropped=frames()
            e.np.testing.assert_array_equal(cropped[2],e.apply_effects(before[2],{"crop":[150,50,50]}))
            for pos in [0,1,5,6,7]:e.np.testing.assert_array_equal(cropped[pos],before[pos])
            edit("toggle_effect",id=crop_id)
            e.np.testing.assert_array_equal(frames(),before)
            studio.replay(ws,"undo","primary")
            e.np.testing.assert_array_equal(frames(),cropped)
            studio.replay(ws,"redo","primary")
            e.np.testing.assert_array_equal(frames(),before)
            edit("toggle_effect",id=crop_id)
            dark=[-30,100,100,100,100,100]
            edit("effect",kind="color",chunks=[[clip,2,2]],keys=[key(0,dark)])
            after=frames()
            self.assertLess(after[2].mean(),cropped[2].mean()-20)
            m,r=studio.item(studio.state(),"primary")
            path=Path(tmp)/"result.mp4"
            e.render(m,r,path,crf=0)
            cap=e.cv2.VideoCapture(str(path))
            try:
                self.assertEqual(cap.get(e.cv2.CAP_PROP_FPS),8)
                for expected in after:
                    ok,img=cap.read()
                    self.assertTrue(ok)
                    self.assertLess(abs(float(img.mean()-expected.mean())),12)
                    self.assertLess(float(e.cv2.absdiff(img,expected).mean()),15)
                self.assertFalse(cap.read()[0])
            finally:cap.release()

    def test_color_after_opaque_layer(self):
        img=e.np.full((10,10,3),200,e.np.uint8)
        meta={"count":1,"id":"a"*64,"width":10,"patch_stack":{"0":[{}]},
              "effects":{"0":{"color":[0,100,100,50,100,100]}}}
        ref=e.picture_ref(meta,0,0)
        with patch.object(e,"image_read",return_value=img*0),patch.object(e,"apply_patch_image",return_value=img):
            actual=e.frame(meta,e.BASE_RECIPE,ref)
            self.assertEqual(list(actual[0,0]),[200,200,100])
            self.assertFalse(e.frame(meta,e.BASE_RECIPE,ref,original=True).any())
