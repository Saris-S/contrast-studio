"use strict";
(() => {
  const dialog=el("curveDialog"), channel=el("curveChannel"), neutral=[64,128,192];
  let session=null,ticket=0,timer;
  function sync(){
    if(!session)return;
    const s=session;
    const changed=s.mixed||["master","red","green","blue"].some(k=>
      (s.draft[k]??neutral).some((v,i)=>v!==(s.curve[k]??neutral)[i]));
    syncApply(el("curveApply"),changed,true,s.saving);
  }
  function imageUrl(choice){
    const s=session;
    const q=new URLSearchParams({slot:s.slot,pos:s.pos,i:s.i,rev:s.rev,w:512,view:"result"});
    if(choice==="raw")q.set("raw","1");
    if(choice==="result"||choice==="without")q.set("draft_curve",JSON.stringify(choice==="result"?s.draft:{}));
    return "/api/frame?"+q;
  }
  function preview(){
    sync();
    if(session)el("curveImage").src=imageUrl("result");
  }
  function points(){
    const box=el("curvePoints");box.replaceChildren();
    const s=session,k=channel.value,values=s.draft[k]||neutral;
    [tr("tone_curves.shadows"),tr("tone_curves.midtones"),tr("tone_curves.highlights")].forEach((name,i)=>{
      const row=document.createElement("div"),dt=document.createElement("dt"),dd=document.createElement("dd");
      const label=document.createElement("label"),input=document.createElement("input"),value=document.createElement("output");
      input.type="range";input.min=0;input.max=255;input.value=values[i];input.id="curvePoint"+i;
      label.htmlFor=input.id;label.textContent=name;value.textContent=input.value;
      input.oninput=()=>{
        const ys=[...(s.draft[k]||neutral)];ys[i]=Number(input.value);
        if(ys.every((v,j)=>v===neutral[j]))delete s.draft[k];else s.draft[k]=ys;
        s.history.record(name);sync();
        value.textContent=input.value;clearTimeout(timer);timer=setTimeout(preview,160);
      };
      dt.append(label);dd.append(input,value);row.append(dt,dd);box.append(row);
    });
  }
  window.openCurveSettings=async(first,last,back=null)=>{
    if(mode!=="after"||trial||disabledGroups.size||selected<0){error(Error(tr("tone_curves.choose_a_frame_in_the_current_edit")));return;}
    stop();closeMenus();
    dialog.returnValue="";
    el("curveBack").hidden=!back;
    if(back)dialog.addEventListener("close",()=>{if(dialog.returnValue!=="dismiss")back();},{once:true});
    const token=++ticket,rev=state.revision,project=scene;
    el("curveControls").hidden=true;el("curveStatus").textContent=tr("tone_curves.loading_range");dialog.showModal();
    try{
      const result=await get("/api/curve-scope?"+new URLSearchParams({project,first,last,target:(drawingOutput(selected)??selected)+1,rev}));
      if(token!==ticket)return;
      session={...result,draft:structuredClone(result.curve),rev,project,first,last};
      session.history=bindDraftHistory(dialog,el("curveApply"),()=>session.draft,value=>{
        clearTimeout(timer);session.draft=value;points();preview();
      });
      el("curveStatus").textContent=(tr("report.preview")+" ")+sourceLabel(result.slot,result.i)+(tr("tone_curves.range")+" ")+first+"-"+last+
        (tr("tone_curves.visible_frames")+" ")+result.count+(result.count>1?tr("tone_curves.applying_changes_updates_this_entire_range"):"");
      editingWipe(el("curveSurface"),imageUrl,{context:()=>"curve"});
      channel.value="master";points();preview();el("curveControls").hidden=false;
    }catch(err){if(token===ticket)el("curveStatus").textContent=err.message;}
  };
  el("curveOpen").onclick=()=>{
    try{
      const positions=drawingScope(selected);
      if(!positions.length)throw Error(tr("tone_curves.image_skipped_by_timing"));
      openCurveSettings(positions[0]+1,positions.at(-1)+1);
    }catch(err){error(err);}
  };
  channel.onchange=points;
  el("curveClear").onclick=()=>{if(!session||session.saving)return;session.draft={};session.history.record(tr("tone_curves.reset_curves"));points();preview();};
  el("curveImage").onerror=()=>{if(session)el("curveStatus").textContent=tr("tone_curves.could_not_load_curve_preview");};
  el("curveApply").onclick=async()=>{
    const s=session;if(!s||s.saving||el("curveApply").disabled)return;
    s.saving=true;sync();
    try{
      if(state.revision!==s.rev||scene!==s.project)throw Error(tr("tone_curves.the_edit_changed_reopen_the_tool"));
      await mutate("tone-curve",{project:s.project,first:s.first,last:s.last,curve:s.draft});
      if(s===session)dialog.close();
    }catch(err){if(s===session)el("curveStatus").textContent=err.message;else error(err);}
    finally{if(s===session){s.saving=false;sync();}}
  };
  el("curveBack").onclick=()=>dialog.close();
  el("curveClose").onclick=()=>dialog.close("dismiss");
  dialog.onclose=()=>{ticket++;clearTimeout(timer);session=null;};
})();
