import unittest

from contrast_studio.analysis import pixel_audit as audit


class PixelAuditTests(unittest.TestCase):
    def test_reliability_mask_matches_report_coverage(self):
        np=audit.np
        current=np.tile(np.arange(128,dtype=np.uint8),(64,1))
        detector=audit.Detector(current.shape,5)
        for previous in (current,np.roll(current,1,axis=1)):
            _,_,valid=detector.aligned_luminance(previous,current)
            coverage,_=detector.compare(previous,current)
            self.assertAlmostEqual(coverage,100*valid.mean(),delta=.01)
            self.assertFalse(valid[32,2])
            self.assertTrue(valid[32,72])

    def test_finds_local_flash_and_return_at_an_arbitrary_location(self):
        np=audit.np
        gray=np.random.default_rng(9).integers(65,95,(96,128),dtype=np.uint8)
        first=np.repeat(gray[:,:,None],3,axis=2)
        bright=first.copy()
        bright[39:62,45:72]+=20
        report=audit.analyse([(9,first),(20,bright),(21,first)],True)
        self.assertEqual([(r["from"],r["to"]) for r in report["pairs"]],[(21,9),(9,20),(20,21)])
        self.assertFalse(report["pairs"][0]["regions"])
        for row,sign in zip(report["pairs"][1:],(1,-1)):
            region=row["regions"][0]
            self.assertGreater(sign*region["change"],10)
            x,y,w,h=region["box"]
            self.assertTrue(x<=58<x+w and y<=50<y+h)
        self.assertIn(report["shortlist"][0],(20,21))

    def test_texture_pattern_vs_exposure_and_skipped_positions(self):
        np=audit.np
        rng=np.random.default_rng(42)
        a,b=[rng.integers(94,107,(121,183,1),dtype=np.uint8).repeat(3,axis=2) for _ in range(2)]
        images=[a]*4+[a+20,b]+[a]*5
        report=audit.analyse((3+i*2,img) for i,img in enumerate(images))
        self.assertEqual(report["texture"]["shortlist"],[13,15])
        self.assertEqual(report["texture"]["measured"],10)
        self.assertEqual(report["pairs"][3]["texture"]["similarity"],1)
        sample=report["pairs"][4]["texture"]
        self.assertEqual(sample["signals"],["pattern"])
        self.assertEqual(sample["baseline"],1)
        x,y,w,h=sample["box"]
        self.assertTrue(0<=x<=183-w and 0<=y<=121-h)

    def test_texture_loss_and_return_on_loop_without_cosine(self):
        np=audit.np
        a=np.random.default_rng(4).integers(96,105,(96,128,1),dtype=np.uint8).repeat(3,axis=2)
        report=audit.analyse([(6,a),(9,np.full_like(a,100))],True)
        self.assertEqual(report["texture"]["insufficient"],2)
        self.assertEqual([p["texture"]["signals"] for p in report["pairs"]],[["increase"],["loss"]])
        self.assertEqual({p["to"] for p in report["pairs"]},{6,9})
        self.assertTrue(all(p["texture"]["similarity"] is None for p in report["pairs"]))

    def test_texture_rejects_moving_stripes(self):
        np=audit.np
        a=np.tile(np.repeat([30,200],6),(120,16)).astype(np.uint8)
        a=np.repeat(a[:,:,None],3,axis=2)
        report=audit.analyse([(1,a),(2,np.roll(a,5,axis=1))])
        self.assertEqual(report["texture"]["insufficient"],1)
        self.assertEqual(report["texture"]["shortlist"],[])

    def test_invalid_dark_and_nonloop_edges(self):
        black=audit.np.zeros((64,64,3),dtype=audit.np.uint8)
        r=audit.analyse([(1,black),(4,black)])
        self.assertEqual(r["texture"]["insufficient"],1)
        self.assertIsNone(r["pairs"][0].pop("texture")["similarity"])
        self.assertEqual(r["pairs"],[{"from":1,"to":4,"coverage":0.,"regions":[]}])
        self.assertEqual(r["shortlist"],[])
        self.assertEqual(audit.analyse([(5,black)],True)["pairs"],[])
        with self.assertRaises(ValueError):
            audit.analyse([])
