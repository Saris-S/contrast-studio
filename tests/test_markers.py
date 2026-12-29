"""Markers use the same timeline and undo log as the editor."""
from pathlib import Path
from contrast_studio.media import engine as e
from contrast_studio.timeline import markers as cues
from contrast_studio.clients import studio as st
from contrast_studio.commands import workflow
from tests.test_workflow import CommandFixture


class MarkerTests(CommandFixture):
    def write(self, **body):
        state=st.state()
        body.setdefault("revision",state["revision"])
        body.setdefault("note","Review")
        return workflow.execute("markers",state,"primary",body)

    def test_multiple_markers_and_undo(self):
        media=st.state()["media_revision"]
        markers=[dict(clip=self.clip,id=str(i),first=2,last=i,metadata={"value":i}) for i in [2,3,4]]
        data=self.write(upsert=markers)
        self.assertEqual(len(data["events"]),3)
        self.assertEqual(data["events"][0]["timelineStartUs"],125000)
        self.assertEqual(data["events"][-1]["timelineEndUs"],500000)
        self.assertEqual(data["events"][1]["metadata"],{"value":3})
        self.assertEqual(media,st.state()["media_revision"])
        st.replay(st.state(),"undo","primary")
        self.assertEqual(self.write()["events"],[])
        st.replay(st.state(),"redo","primary")
        self.assertEqual(len(self.write()["events"]),3)

    def test_export_and_atomic_validation(self):
        original=self.write(upsert=[dict(clip=self.clip,id="a",first=7)])
        for body in [dict(remove=["a"],upsert=[dict(clip=self.clip,first=9)]),
                     dict(remove=["a"],revision=0),dict(remove=["a"],note="")]:
            with self.assertRaises(ValueError):
                self.write(**body)
            self.assertEqual(self.write(),original)
        result=workflow.execute("marker-export",st.state(),"primary",dict(revision=original["revision"]),self.out)
        self.assertEqual(e.read(Path(result["path"]))["events"],original["events"])

    def test_retime_follows_drawing_and_repeat(self):
        s = st.state()
        layout = st.projects.timeline(s, "primary")
        layout["timing_groups"] = {"t": dict(lane=1, clip=self.clip, first=0, last=4, pin=7, drawings=[0,2,2,4])}
        s.setdefault("timelines", {})["primary"] = layout
        track = cues.Track(s, "primary", st.assembly_parts(s, "primary"))
        rows = [dict(id="r"+str(i), kind="point", first=i, clip=self.clip) for i in [2,3]]
        track.update(dict(revision=s["revision"], note="Repeats", upsert=rows),
                     lambda *_args, **_kwargs: None)
        self.assertEqual([x["start"] for x in track.view()["events"]], [[2,1], [2,2]])
        parts = st.assembly_parts(s, "primary")
        slot, meta, recipe, offset, _ = parts[0]
        cut = dict(recipe, cut=[1])
        trimmed = [(slot, meta, cut, offset, e.plan(meta, cut, include_muted=True))]
        events = {x["id"]: x for x in cues.Track(s, "primary", trimmed).view()["events"]}
        self.assertIn("error", events["r2"])
        self.assertEqual(events["r3"]["first"], 2)
        layout["timing_groups"].clear()
        result = cues.Track(s, "primary", st.assembly_parts(s, "primary")).view()
        events = {x["id"]: x for x in result["events"]}
        self.assertEqual(events["r2"]["first"], 3)
        self.assertIn("error", events["r3"])
