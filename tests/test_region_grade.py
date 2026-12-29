from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from contrast_studio.analysis import region_grade as rg


class RegionGradeTests(TestCase):
    def test_feather_and_picture_identity(self):
        e,np=rg.e,rg.np
        mask={"rect":[.4,.4,.2,.2],"gain":.8,"feather":.5,"image":"a"*64}
        recipe={**e.BASE_RECIPE,"repairs":{"0":"a"*64},"region_grades":{"0":[mask]}}
        meta={"count":1,"id":"c"*64}
        with patch.object(e,"image_read",side_effect=lambda path:np.full((100,100,3),100,np.uint8)):
            img=e.frame(meta,recipe,0)
            self.assertEqual(img[50,50,0],80)
            self.assertTrue(80<img[50,35,0]<100)
            self.assertEqual(img[50,25,0],100)
            self.assertTrue((e.frame(meta,recipe,(0,"base"))==100).all())
            self.assertTrue((e.frame(meta,recipe,0,original=True)==100).all())

    def test_refuses_stale_revision_before_computing(self):
        with patch.object(rg.studio,"state",return_value={"revision":6}):
            with self.assertRaises(ValueError):
                rg.run(SimpleNamespace(apply=True, revision=5))
