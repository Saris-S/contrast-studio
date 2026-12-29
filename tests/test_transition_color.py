import unittest
from unittest.mock import patch
from contrast_studio.analysis import transition_color as color


class TransitionColor(unittest.TestCase):
    def setUp(self):
        rng=color.np.random.default_rng(42)
        self.image=rng.integers(45,165,(96,80,3),dtype="uint8")
        self.meta={"count":7,"times":[i/24 for i in range(7)]}
        self.recipe={**color.e.BASE_RECIPE,"grades":{"1":[1,1,1],"2":[1.08,1,1],"4":[1.08,1,1],"5":[1,1,1]}}
        self.plan={"positions":list(range(7)),"indices":list(range(7)),"times":self.meta["times"],"duration":7/24}
        self.parts=[("primary",self.meta,self.recipe,0,self.plan)]

    def frame(self,m,r,i):
        gains=color.e.color_gains(m,r,i)
        if gains is None:return self.image
        return (self.image*gains).round().astype("uint8")

    def test_correct_only_the_selected_cast_and_keep_exposure_timing(self):
        with patch.object(color.e,"frame",self.frame):
            changes,p=color.propose(self.parts,3,5)
            self.assertEqual(p["issue"],"")
            self.assertEqual(p["anchors"],[2,6])
            self.assertEqual(set(changes["primary"]),{"2","3","4"})
            self.assertAlmostEqual(changes["primary"]["3"][0],1/1.08,delta=.012)
            self.assertTrue(all(abs(f["time"]-1/24)<1e-8 for f in p["frames"].values()))
            self.plan["indices"][0]=3
            changes,p=color.propose(self.parts,3,5)
            self.assertFalse(changes)
            self.assertIn("repeats",p["issue"])

    def test_unreliable_and_hidden_frames(self):
        self.plan["positions"].pop(3)
        self.plan["indices"].pop(3)
        with patch.object(color.e,"frame",return_value=color.np.zeros_like(self.image)):
            changes,p=color.propose(self.parts,3,5)
            self.assertFalse(changes)
            self.assertEqual(p["count"],2)
            self.assertNotIn(4,[f["number"] for f in p["frames"].values()])
            self.assertTrue(p["issue"])
