import unittest
from unittest.mock import patch

from contrast_studio.review import drawing_review as review


class DrawingReviewTests(unittest.TestCase):
    def test_window_uses_visible_exposures_across_instances(self):
        meta = {"hidden_edits":[2]}
        part = ("primary", meta, {}, 0, {"positions":[0,2], "indices":[1,2],
                                      "times":[0,.04], "duration":.1})
        secondary = ("secondary", {}, {}, 3, {"positions":[1], "indices":[1],
                                        "times":[0], "duration":.04})
        frames = review.window([part,secondary], 3, 1, False)
        self.assertEqual([f["number"] for f in frames], [1,3,5])
        self.assertTrue(frames[0]["replaced"])
        self.assertTrue(frames[1]["base"])
        self.assertAlmostEqual(frames[1]["time"], .06)
        self.assertEqual([f["number"] for f in review.window([part,secondary], 1, 3, True)], [5,1,3])
        with self.assertRaises(ValueError):
            review.window([part,secondary], 2, 3, True)

    def test_follow_motion_both_ways_and_report_lost_texture(self):
        cv,np = review.cv,review.np
        base = np.random.default_rng(17).integers(30,180,(96,96,3),dtype=np.uint8)
        images = [cv.warpAffine(base,np.float32([[1,0,i*3],[0,1,i]]),(96,96)) for i in range(3)]
        meta = {"width":96,"height":96}
        frames = [dict(number=i+1,slot="primary",source=i,base=False) for i in range(3)]
        def measure():
            with patch.object(review.e,"frame",side_effect=lambda m,r,i:images[i]):
                return review.measure([("primary",meta,{},0,{})],frames,2,(.25,.25,.4,.4))["rows"]
        rows = measure()
        self.assertAlmostEqual(rows[0]["dx"],-3,delta=.5)
        self.assertAlmostEqual(rows[2]["dy"],1,delta=.5)
        self.assertGreater(rows[1]["sharp"],0)
        images=[np.zeros_like(base)]*3
        rows=measure()
        self.assertIsNone(rows[0])
        self.assertIsNone(rows[2])
