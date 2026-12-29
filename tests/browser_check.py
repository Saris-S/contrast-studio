"""One-shot browser integration test on an isolated generated timeline."""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile
import threading
import webbrowser
from unittest.mock import patch

from contrast_studio.media import engine as e
from contrast_studio.clients import http_adapter
from contrast_studio.clients import studio as st


def fixture(folder,count):
    source=folder/"test.mp4"
    subprocess.run([str(e.FF),"-v","error","-f","lavfi","-i","testsrc2=s=96x128:r=24",
                    "-frames:v",str(count),str(source)],check=True)
    state=st.state()
    asset=e.ingest(source)
    st.select(state,"primary",asset)
    state["assemblies"]={}
    state["clip_names"]={"primary":"Example"}
    st.commit(state)
    state=st.state()
    def effect(kind,a,b,start,end,**options):
        st.projects.edit_timeline(state,dict(op="effect",key="primary",kind=kind,
            chunks=[["primary/"+asset,a,b]],options=options,
            keys=[dict(at=0,values=start,ease="linear")]+(
                [dict(at=b-a,values=end,ease="linear")] if b>a else [])),st.metadata)
    mask=dict(points=[[.1,.2],[.6,.2],[.6,.8],[.1,.8]],feather=3,smooth=True)
    st.projects.edit_timeline(state,dict(op="patch",key="primary",lane="edits",
        frames=[f"primary/{asset}/7"],image=asset,source_frame=8,points=mask["points"],
        opacity=1,note="Masked overlay"),st.metadata)
    st.projects.edit_timeline(state,dict(op="patch",key="primary",lane="edits",
        frames=[f"primary/{asset}/8"],image=asset,source_frame=9,points=[],opacity=.06),st.metadata)
    effect("opacity",82,94,[0],[0],mask=mask,lane=1)
    effect("color",10,22,[4,100,100,100,100,100],[0,100,100,100,100,100])
    effect("opacity",18,18,[85],[85])
    for pos in (24,25,26):
        effect("opacity",pos,pos,[90],[90])
        effect("crop",pos,pos,[102,50,50],[102,50,50])
        if pos>24:
            values=[2,100,100,100,100,100]
            effect("color",pos,pos,values,values,mask=mask)
    tones=[64,128,192]*4
    effect("curves",26,26,tones,tones)
    effect("denoise",70,78,[8,12,50],[8,12,0],mask=mask,invert=True)
    st.projects.edit_timeline(state,dict(op="timing",key="primary",clip="primary/"+asset,
        lane=1,first=30,last=59,pin=66,drawings=[30+round(i*29/23) for i in range(24)]),st.metadata)
    st.commit(state)


class CheckServer(st.StudioServer):
    # Wait for outstanding thumbnail reads before removing the temporary library.
    daemon_threads=False
    result: dict
    finished: threading.Event


class CheckHandler(st.Handler):
    def route(self,post):
        if self.path=="/" and not post:
            return self.editor(check_script=Path(__file__).with_name("browser-check.js").read_text(encoding="utf-8"))
        if self.path=="/check-result" and post:
            if not isinstance(self.server,CheckServer):raise RuntimeError("Missing test server")
            origin="http://127.0.0.1:"+str(self.server.server_port)
            if self.headers.get("Origin")!=origin:raise ValueError("Origin")
            size=int(self.headers["Content-Length"])
            if not 0<size<=16384:raise ValueError("Report size")
            report=json.loads(self.rfile.read(size))
            self.obj({"received":True})
            self.server.result=report
            self.server.finished.set()
            return
        return super().route(post)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frames",type=int,default=1200)
    parser.add_argument("--port",type=int,default=0)
    parser.add_argument("--open",action="store_true")
    args=parser.parse_args()
    if not 100<=args.frames<=20000:parser.error("--frames: 100..20000")
    with tempfile.TemporaryDirectory() as tmp:
        folder=Path(tmp)
        e.DATA=folder/"library"
        fixture(folder,args.frames)
        with patch.object(http_adapter,"choose",return_value=str(folder)), CheckServer(("127.0.0.1",args.port),CheckHandler) as server:
            server.finished=threading.Event()
            url=f"http://127.0.0.1:{server.server_port}/"
            print(url,flush=True)
            server.timeout=1
            if args.open:webbrowser.open(url)
            deadline=threading.Timer(180,server.finished.set)
            deadline.daemon=True
            deadline.start()
            try:
                while not server.finished.is_set():server.handle_request()
            finally:
                deadline.cancel()
            report=getattr(server,"result",{"error":"Browser timeout"})
            print(json.dumps(report,ensure_ascii=False),flush=True)
            return 0 if report.get("ok") and report.get("frames")==args.frames else 1


if __name__=="__main__":
    raise SystemExit(main())
