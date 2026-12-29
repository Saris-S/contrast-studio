import subprocess
import unittest
from unittest.mock import patch

from contrast_studio.clients import studio

e=studio.e


class ToneCurveTests(unittest.TestCase):
    def test_matches_native_filter_on_colored_pixels(self):
        img=e.np.random.default_rng(42).integers(0,256,(64,96,3),dtype=e.np.uint8)
        curve={"master":[77,128,192],"blue":[55,128,203]}
        def points(ys):
            return " ".join(f"{x/255:.10f}/{y/255:.10f}" for x,y in zip((0,64,128,192,255),[0,*ys,255]))
        native=subprocess.run([str(e.FF),"-v","error","-f","rawvideo","-pix_fmt","bgr24","-s","96x64",
                               "-i","pipe:0","-vf","curves=master="+points(curve["master"])+":blue="+points(curve["blue"]),
                               "-frames:v","1","-f","rawvideo","-pix_fmt","bgr24","pipe:1"],
                              input=img.tobytes(),capture_output=True,check=True).stdout
        m={"id":"f"*64,"count":1}
        with patch.object(e,"image_read",return_value=img):
            recipe={**e.BASE_RECIPE,"tone_curves":{"0":curve}}
            self.assertEqual(e.frame(m,recipe,0).tobytes(),native)
            self.assertNotEqual(native,img.tobytes())
            self.assertEqual(e.frame(m,recipe,0,original=True).tobytes(),img.tobytes())

    def test_scope_uses_visible_sources_and_fences_repeated_holds(self):
        part=("primary",{"count":4},{},0,{"positions":[0,2,3],"indices":[0,2,2]})
        with patch.object(studio,"assembly_parts",return_value=[part]):
            self.assertEqual([r[2] for r in studio.curve_scope({},"primary",3,4)],[3,4])
            with self.assertRaises(ValueError):studio.curve_scope({},"primary",3,3)
            with self.assertRaises(ValueError):studio.curve_scope({},"primary",2,2)
        self.assertEqual(e.curve_key({"master":[64,128,192]}),())
        with self.assertRaises(ValueError):e.curve_key({"red":[0,128,300]})
