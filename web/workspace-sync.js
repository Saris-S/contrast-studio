"use strict";

async function refresh(fresh,timelineEditInfo=null){
  while(refreshing)await refreshing.catch(()=>{});
  const pending=loadReport(fresh,timelineEditInfo);
  refreshing=pending;
  try{await pending;}finally{refreshing=false;}
}
function updatePendingThumbs(revision){
  for(const img of document.querySelectorAll("#frameTrack img,#laneCells img")){
    if(img.complete&&img.naturalWidth||!img.src)continue;
    const url=new URL(img.src);
    if(url.searchParams.has("media_rev")&&url.searchParams.get("media_rev")!==String(revision)){
      url.searchParams.set("media_rev",revision);img.src=url.href;
    }
  }
}
function refreshTimelineEdit(fresh,field){
  if(!state.timelines[scene]||!fresh.timelines[scene]||trial||disabledGroups.size)return false;
  const previous=state.timelines[scene],layout=fresh.timelines[scene];
  if(JSON.stringify(previous.lanes)!==JSON.stringify(layout.lanes))return false;
  if(JSON.stringify(state.assemblies[scene])!==JSON.stringify(fresh.assemblies[scene]))return false;
  const clock=d=>JSON.stringify([d.plan.duration,d.plan.positions,d.plan.times]);
  const sources=d=>new Map(d.plan.positions.map((pos,i)=>[pos,d.plan.indices[i]]));
  const previousSources=new Map(),nextSources=new Map();
  for(const {key,d} of sequence){
    const current=fresh.slots[key];
    if(!current||d.meta.id!==current.meta.id||clock(d)!==clock(current)||
       JSON.stringify(d.recipe)!==JSON.stringify(current.recipe))return false;
    previousSources.set(key,sources(d));nextSources.set(key,sources(current));
  }
  const donor=(d,m,pos)=>[d.meta.timing_base?.[pos]==null?m.get(pos):pos,d.plan.edit_donors?.[pos]].join("/");
  for(const cell of track.children){
    const {slot,position}=cell.dataset,pos=+position;
    if(!slot)continue;
    if(donor(state.slots[slot],previousSources.get(slot),pos)!==donor(fresh.slots[slot],nextSources.get(slot),pos))return false;
  }
  const delta=sequence.every(({key,d})=>JSON.stringify(d.comments)===JSON.stringify(fresh.slots[key].comments))
    ?effectDelta(previous,layout):null;
  state=fresh;laneLayout=fresh.timelines[scene];images.clear();
  for(const seg of sequence)seg.d=fresh.slots[seg.key];
  for(const cell of assemblyCells)cell.source=nextSources.get(cell.seg.key).get(cell.pos)??cell.pos;
  slotSources=nextSources.get(scene)??new Map();
  for(const cell of track.children){
    const {slot,position}=cell.dataset;
    if(slot){
      const picture=String(nextSources.get(slot).get(+position)??position);
      if(cell.dataset.picture!==picture)cell.dataset.picture=picture;
    }
  }
  updatePendingThumbs(fresh.media_revision);
  if(delta||field==="effects"){
    renderFrameMarks(delta);renderEffects(delta);paintFrameCursor();
  }else if(field==="timing_groups"){
    updateLaneExposure();renderTiming(true);
  }else renderLanes();
  renderAssemblySeams();syncProjectOptions();updateMotionContext();
  summaries();journal();renderBatches();syncAnalysis().catch(error);
  const rev=fresh.revision;
  get("/api/seams?rev="+rev).then(rows=>{
    if(state.revision===rev){cuts=rows;transitions();}
  }).catch(err=>{if(state.revision===rev)error(err);});
  return true;
}
async function loadReport(fresh,edit){
  fresh??=await get("/api/state");
  if(state&&fresh.revision<state.revision)return;
  const keep=edit?.project===scene&&edit.mode===mode?
    {selected,outputRef:track.children[selectedOutput]?.dataset.ref,left:strip.scrollLeft,scale,ref:track.children[selected]?.dataset.ref}:null;
  if(keep&&state.media_revision!==fresh.media_revision&&mode==="after"&&state?.revision===edit.revision&&fresh.revision===edit.revision+1&&refreshTimelineEdit(fresh,edit.field)){
    if(keep.selected>=0)choose(keep.selected,{follow:false,output:selectedOutput,retainTarget:true});
    strip.scrollLeft=keep.left;
    return;
  }
  if(state&&fresh.media_revision===state.media_revision){
    const columns=new Set();
    for(const [slot,d] of Object.entries(state.slots)){
      d.groups=fresh.slots[slot].groups;
      d.assessments=fresh.slots[slot].assessments;
      d.base_assessments=fresh.slots[slot].base_assessments;
      const notes=fresh.slots[slot].comments;
      for(const layer of ["base","edits"]){
        const old=d.comments?.[layer]??{},next=notes?.[layer]??{};
        for(const pos of new Set([...Object.keys(old),...Object.keys(next)])){
          if(old[pos]===next[pos])continue;
          const index=frameIndex(slot+"/"+d.meta.id+"/"+pos);
          if(index>=0)columns.add(index);
        }
      }
      d.comments=notes;
    }
    if(JSON.stringify(state.timelines)!==JSON.stringify(fresh.timelines)){
      state.timelines=fresh.timelines;renderLanes();renderInstanceLinks();
    }else if(columns.size)renderFrameMarks({columns,ids:new Set()});
    state.assembly_groups=fresh.assembly_groups;state.project_log=fresh.project_log;
    state.decisions=fresh.decisions;
    state.passports=fresh.passports;
    state.markerProjects=fresh.markerProjects;
    if(JSON.stringify(state.folders)!==JSON.stringify(fresh.folders)){
      state.folders=fresh.folders;
      projectPicker.sync(true);
    }
    state.batches=fresh.batches;renderBatches();
    state.revision=fresh.revision;state.history=fresh.history;state.project_history=fresh.project_history;state.journal=fresh.journal;
    updateHistoryButtons();
    syncProjectOptions();updateDockContext();journal();renderBraces();return;
  }
  const rows=await get("/api/seams?rev="+fresh.revision);
  discardTrial();state=fresh;cuts=rows;images.clear();el("error").hidden=true;
  el("candidates").replaceChildren();
  for(const [key,name] of Object.entries(state.clip_names??{}))names[key]=displayLabel(name);
  for(const [key,d] of Object.entries(state.slots))if(d.owner)names[key]=names[d.origin]??d.origin;
  if(!state.assemblies?.[scene]&&!scene.split(",").every(k=>state.slots[k]))scene=Object.keys(state.assemblies)[0]??Object.keys(state.clip_names)[0]??Object.keys(state.slots)[0]??"";
  summaries();transitions();configure(cursor,keep?{follow:false}:undefined);
  if(keep&&edit.project===scene){
    if(scale!==keep.scale){scale=keep.scale;layoutTrack();}
    const idx=keep.ref?frameIndex(keep.ref):-1;
    if(keep.selected>=0)choose(idx<0?keep.selected:idx,{follow:false,output:frameIndex(keep.outputRef),retainTarget:true});
    strip.scrollLeft=keep.left;
  }
}

let polling=false,lastCheck="",lastActivityTip="";
function activityStatus(task,message="",tasks=[],last=null){
  const status=el("projectActivity");
  const cancel=el("stopJob");
  cancel.hidden=!task?.id||task.status!=="running"||!task.cancellable;
  cancel.dataset.job=task?.id??"";
  cancel.disabled=!!task?.stopping;
  const prefix={cancelled:tr("workspace_sync.cancelled"),running:tr("workspace_sync.running"),done:tr("passport.ready"),error:tr("workspace_sync.error")};
  const describe=row=>[row.label,row.name,row.stage,row.total?row.completed+" / "+row.total:"",row.error].filter(Boolean).join(" / ");
  const title=tasks.length>1?tr("workspace_sync.running_2")+tasks.length+") / "+tasks.map(row=>row.label).join(", "):
    task?prefix[task.status]+" / "+describe(task):"";
  const failure=tasks.length&&last?.status==="error"?(tr("workspace_sync.error_2")+" ")+describe(last):"";
  const text=[title,failure,message].filter(Boolean).join(" | ");
  const detail=tasks.length>1?JSON.stringify([tasks.map(describe),failure,message]):"";
  if(detail!==lastActivityTip){
    lastActivityTip=detail;
    setTip(status,detail?{title:tr("workspace_sync.running"),meta:String(tasks.length),
      items:tasks.map(row=>({title:row.label,text:row.name})),footer:[failure,message].filter(Boolean).join("\n")}:null);
  }
  if(status.textContent!==text)status.textContent=text;
  status.hidden=!text;
  status.dataset.state=task?.status??"";
}
async function poll(){
  if(document.hidden||refreshing||busyEdit||polling)return;
  polling=true;
  const project=scene;
  try{
    const {revision,task,tasks,last}=await get("/api/activity?project="+encodeURIComponent(project));
    if(project!==scene||refreshing||busyEdit)return;
    activityStatus(task,"",tasks,last);
    if(!state)return await refresh();
    if(revision<=state.revision){
      if(last?.status==="done"&&["pass","analyze","render","deliver","verify-export"].includes(last.action)&&last.id!==lastCheck&&
         !el("reviewRun").disabled&&!document.querySelector(".qc-editor[open]")){
        lastCheck=last.id;loadQuality(false);
      }
      return;
    }
    const pending=()=>running||trial||disabledGroups.size||timingDraft?.dirty||document.querySelector("dialog[open]");
    const defer=()=>activityStatus(task,tr("workspace_sync.update_available_it_will_appear_when_you"),tasks,last);
    if(pending())return defer();
    const previous=state.revision,fresh=await get("/api/state");
    if(project!==scene||refreshing||busyEdit||previous!==state.revision)return;
    if(pending())return defer();
    await refresh(fresh,{project,mode,revision:previous,field:"lanes"});
    const row=state.decisions?.findLast(r=>r.revision>previous&&r.project===scene&&r.media);
    if(row&&scene===project&&mode==="after"&&followEdits.checked&&!pending()){
      const at=decisionPosition(row);
      jumpOutput(at);
    }
  }catch(err){error(err);}
  finally{polling=false;}
}

async function mutate(cmd,body={},slot=null){
  if(slot===null&&cmd==="hide"&&state.assemblies[scene])body={...body,project:scene};
  slot??=state.slots[scene]?scene:"";
  if(disabledGroups.size&&cmd!=="folders")throw Error(tr("workspace_sync.enable_all_report_blocks_before_editing_the"));
  if(busyEdit)throw Error(tr("workspace_sync.wait_for_the_previous_edit_to_finish"));
  const effects=cmd==="timeline"&&["effect","effect_stack","toggle_effect","remove_effect","move_effect","paste_effects","project_noise"].includes(body.op);
  const edit=["timeline","undo","redo","hide","batch"].includes(cmd)
    ?{project:scene,mode,revision:state.revision,field:effects?"effects":body.op==="set_timing_enabled"?"timing_groups":"lanes"}:null;
  let release;
  busyEdit=new Promise(resolve=>{release=resolve;});
  try{
    if(cmd!=="group"&&cmd!=="folders")stop();
    el("error").hidden=true;
    updateHistoryButtons();
    if(cmd==="undo"||cmd==="redo")body={project:state.slots[scene]?.owner??scene};
    const operation=cmd==="decision"?"note":cmd;
    const projectCommand=cmd==="project"||cmd==="timeline";
    const project=projectCommand?body.key??null:cmd==="folders"?null:body.project??body.key??scene;
    const request=projectCommand?{command:body}:{...body};
    request.revision??=state.revision;
    if(["picture-source","remove-picture","frame-comment"].includes(cmd))request.slot=slot;
    if(cmd==="batch"&&request.op==="toggle_batch")request.strict=false;
    const result=await requestStudio(operation,request,project,{snapshot:cmd!=="folders",loop:body.loop});
    const data=cmd==="folders"?result:result.state;
    if(cmd==="folders"){
      if(data.revision>=state.revision){
        state.folders=data.folders;
        state.revision=data.revision;
      }
      return data;
    }
    await refresh(data,edit);
  }finally{
    busyEdit=false;release();updateHistoryButtons();
  }
}
