"""Exercise resumption across fresh CLI processes in an isolated library."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


def check(primary,secondary,alternate=None):
    with tempfile.TemporaryDirectory(prefix="contrast-handoff-") as directory:
        root=Path(directory)
        env=dict(os.environ,CONTRAST_DATA=str(root/"library"),PYTHONUTF8="1")
        studio=Path(__file__).resolve().parents[1]
        request=root/"request.json"
        def run(action,project=None,**data):
            request.write_text(json.dumps(data),encoding="utf-8")
            cmd=[sys.executable,"-B","application.py",action,"--input",str(request)]
            if project:cmd.extend(["-p",project])
            process=subprocess.run(cmd,cwd=studio,env=env,capture_output=True,encoding="utf-8")
            if process.returncode:raise RuntimeError(process.stderr[-1500:]+process.stdout[-600:])
            return json.loads(process.stdout)
        def pair(path):
            return run("prepare",revision=run("inspect")["revision"],clips=[str(primary.resolve()),str(path.resolve())],
                       name="Handoff check",passport=dict(goal=dict(value="Check the transition on a copy",source="ai")))
        creation=pair(secondary)
        key=creation["project"]
        start=run("resume",key)
        if start["passport"]["fields"]["goal"]["source"]!="ai":raise AssertionError("Goal source missing")
        end=creation["clips"][0]["frames"]
        join=[end,end+1]
        run("note",key,revision=start["revision"],positions=join,title="Join",outcome="rejected",
            note="Rejected decision test",alternatives="Shift boundary",revisit="When the source changes")
        # A committed request whose answer the next process never received.
        run("note",key,revision=run("resume",key)["revision"],positions=join,title="Verification",
            outcome="review",note="Match poses")
        returned=run("resume",key)
        context=run("context",key,positions=join)
        if (returned["openReviewCount"]!=1 or not returned.get("lastRejected",{}).get("revisit")
                or end+1 not in context["neighbors"][str(end)]):raise AssertionError("Join context missing")
        # Exercise the same HTTP handler and revision checks as the editor in another process.
        manual="""import json,sys,threading,urllib.request
from contrast_studio.clients import studio as st
from http.server import ThreadingHTTPServer
key,revision,clip=sys.argv[1:]
body=dict(key=key,op='effect',kind='color',chunks=[[clip,0,0]],
          keys=[dict(at=0,ease='linear',values=[1,100,100,100,100,100])])
with ThreadingHTTPServer(('127.0.0.1',0),st.Handler) as server:
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        url='http://127.0.0.1:'+str(server.server_port)+'/api/v1'
        body=dict(action='timeline',project=key,request=dict(revision=int(revision),command=body))
        req=urllib.request.Request(url,data=json.dumps(body).encode(),headers={'X-Contrast-Studio':'1','Content-Type':'application/json'})
        with urllib.request.urlopen(req,timeout=60) as response: json.load(response)
    finally:server.shutdown()
"""
        clip=context["frames"][str(end+1)]["clip"]
        subprocess.run([sys.executable,"-B","-c",manual,key,str(returned["revision"]),clip],env=env,cwd=studio,check=True)
        changed=run("resume",key)
        updated=run("context",key,positions=join)
        if (changed["lastManual"]["id"]!=updated["history"]["lastManual"]["id"] or
                not updated["frames"][str(end+1)]["effects"]):raise AssertionError("Manual edit not visible")
        # Fail before a file can be registered. No invented receipt or changed revision.
        interrupted="""import sys
from contrast_studio.workspace import activity
from contrast_studio.clients import studio as st
from contrast_studio.commands import workflow
from pathlib import Path
from unittest.mock import patch
key=sys.argv[1]
try:
    with activity.observe(key,'render',{}),patch.object(st,'render_project',side_effect=OSError('handoff-test')):
        workflow.execute('render',st.state(),key,{},Path(sys.argv[2]))
except OSError as err:
    if str(err)!='handoff-test':raise
"""
        subprocess.run([sys.executable,"-B","-c",interrupted,key,str(root)],env=env,cwd=studio,check=True)
        final=run("resume",key)
        if (final["exportInfo"] or final["activity"]["last"]["status"]!="error"
                or final["revision"]!=changed["revision"]):raise AssertionError("Render error changed state")
        report=dict(clips=[v["frames"] for v in creation["clips"]],actual=start["passport"]["actual"],
                    recovered=True,manual=changed["lastManual"]["author"],interruptedRender=final["activity"]["last"]["status"])
        if alternate:
            other=pair(alternate)["project"]
            report["alternate"]=run("resume",other)["passport"]["actual"]
            if run("resume",key)["lastManual"]["id"]!=changed["lastManual"]["id"]:raise AssertionError("Another project changed")
        return report


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--primary",type=Path,required=True)
    parser.add_argument("--secondary",type=Path,required=True)
    parser.add_argument("--alternate",type=Path)
    print(json.dumps(check(**vars(parser.parse_args())),ensure_ascii=False))
