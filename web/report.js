"use strict";
const el = id => document.getElementById(id);
/**
 * @template {HTMLElement} T
 * @param {string} id
 * @param {new (...args: any[]) => T} type
 * @returns {T}
 */
function control(id,type){
  const element=el(id);
  if(!(element instanceof type))throw Error((tr("report.element_not_found")+" ")+id+" ("+type.name+")");
  return element;
}
const names = Object.create(null);
const cutNames = Object.create(null);
let state, cuts=[], mode="after", sequence=[], cursor=0, total=0, running=false, generation=0, paint=0, refreshing=false;
const images=new Map();
let scene=editorPrefs.getItem("contrast-open-project")||"", frameTimes=[], selected=-1;
let inspectedCell=null,outputCell=null;
let scale=1, trackKey="";
let range=[1,1], anchor=1, rangeSource="", vision=null, visionKey="", trial=null, busyEdit=false;
let auditionRequest=0;
let renderingProject=false;
let proposals=[], searchRequest=0, analysisRequest=0;
const importance=score=>score==null?100:Math.min(100,Math.max(0,Math.round(score*50)));
const importanceColor=value=>"hsl("+((100-value)*1.2)+" 77% 65%)";
const included=(n,first,last)=>first<=last?n>=first&&n<=last:n>=first||n<=last;
const spanName=(first,last)=>first===last?String(first):first+(first>last?"↻":"-")+last;
const qualityNames={good:tr("report.good_image"),uncertain:tr("report.uncertain_assessment"),bad:tr("report.image_defect")};
const strip=el("frames"), track=el("frameTrack");
const mainRail=createFrameRail(track,strip);
const laneCells=el("laneCells"),sourcePicker=el("sourcePicker");
let slotSources=new Map();
let assemblyCells=[],playbackCells=[];
function exposureAtCell(index){
  if(mode==="after"&&activeExposure[index]!=null)return activeExposure[index];
  if(assemblyCells.length)return assemblyCells[index]?.exposure??-1;
  const plan=state.slots[scene]?.plan;
  return plan?planIndex(plan,index):index;
}
const sec = v => v.toLocaleString(studioConfig.language,{maximumFractionDigits:2})+(" "+tr("pixel_audit.s"));
function displayLabel(text){return text;}
function node(tag,text,cls) {
  const n=document.createElement(tag);
  n.textContent=text;
  if (cls) n.className=cls;
  return n;
}
function error(err) { el("error").textContent=err.message; el("error").hidden=false; }
function action(text,fn) {
  const b=node("button",text);
  b.onclick=()=>Promise.resolve().then(fn).catch(error);
  return b;
}
async function get(path) {
  const r=await fetch(previewUrl(path));
  if (!r.ok) throw Error((await r.json().catch(()=>({}))).error || tr("report.could_not_load_report_data"));
  return r.json();
}
function originalTime(d,t){
  const runs=d.plan.runs;
  const run=runs.find(v=>t<v.out+v.end-v.start-1e-8)??runs.at(-1);
  return run?run.start+Math.max(0,t-run.out):0;
}
function editTime(d,t){
  for(const r of d.plan.runs)if(t<r.end)return r.out+Math.max(0,t-r.start);
  return d.plan.duration;
}
function stop() {
  if(running)queueMicrotask(()=>{if(!running)updateDockContext();});
  ++generation; running=false; el("play").textContent=tr("modifier.play"); el("interlude").hidden=true;
}
function frameChanges(clip,pos,overlay){
  const r=clip.recipe,details=[];
  if(r.tone_curves?.[pos])details.push((tr("report.ffmpeg_tone_curves")+" ")+Object.keys(r.tone_curves[pos]).join(", "));
  const picture=(overlay&&(r.art_frames?.[pos]||r.repairs?.[pos]))||"base";
  for(const mask of r.region_grades?.[pos]??[]){
    if(mask.image===picture)details.push((tr("report.regional_brightness")+" ")+((mask.gain-1)*100).toLocaleString(studioConfig.language,{maximumFractionDigits:1,signDisplay:"always"})+tr("report.feather"));
  }
  const match=r.match_rgb?.[pos];
  if(match)details.push((tr("report.transition_color_matching")+" ")+match.map((g,i)=>"RGB"[i]+" ×"+g.toFixed(3)).join(", "));
  const keys=Object.keys(r.grades).map(Number).sort((a,b)=>a-b);
  if(keys.length&&!(overlay&&r.foreign_frames?.[pos])){
    const a=keys.filter(k=>k<=pos).at(-1)??keys[0],b=keys.find(k=>k>=pos)??keys.at(-1);
    const times=clip.meta.times,t=a===b?0:(times[pos]-times[a])/(times[b]-times[a]);
    const rgb=r.grades[a].map((v,c)=>v+t*(r.grades[b][c]-v));
    if(rgb.some(g=>Math.abs(g-1)>1e-8)){
      details.push((r.grades[pos]?tr("report.color_key"):tr("report.color_from_adjacent_keys"))+" - "+rgb.map((g,i)=>"RGB"[i]+" ×"+g.toFixed(3)).join(", ")+".");
    }
  }
  return details;
}
function pictureName(recipe,id){
  return displayLabel(state.resources[recipe.image_sources?.[id]??id]?.name)??tr("report.frame_processing");
}
function commentAction(slot,pos,layer,fallback){
  return action(tr("report.comment"),()=>editComment(slot,pos,layer,fallback));
}
function editComment(slot,pos,layer,fallback){
  closeMenus();stop();
  const dialog=el("commentDialog"),field=el("commentText"),save=el("saveComment"),rev=state.revision;
  field.value=state.slots[slot].comments?.[layer]?.[pos]??(layer==="edits"?fallback??"":"");
  el("commentTitle").textContent=(tr("report.comment_2")+" ")+sourceLabel(slot,pos);
  el("commentError").textContent="";save.disabled=false;dialog.showModal();field.focus();
  save.onclick=async ()=>{
    if(state.revision!==rev){el("commentError").textContent=tr("report.the_edit_changed_reopen_the_comment");return;}
    save.disabled=true;
    try{await mutate("frame-comment",{i:pos,layer,text:field.value},slot);dialog.close();}
    catch(err){el("commentError").textContent=err.message;save.disabled=false;}
  };
}
function visibleReview(clip,pos,src,output=selectedOutput){
  if(mode==="after"&&qcByOutput.has(output+1))return qcByOutput.get(output+1).assessment;
  if(!clip)return null;
  const base=mode==="before"||clip.meta.edits_off||clip.meta.hidden_edits?.includes(Number(pos));
  const review=(base?clip.base_assessments:clip.assessments)?.[src];
  return review&&mode!=="before"&&clip.meta.patch_stack?.[pos]?.length?{...review,stale:true}:review;
}
el("closePicker").onclick=()=>sourcePicker.close();
observeLayout(layoutTrack,strip);
strip.addEventListener("wheel",event=>{
  if(track.childElementCount<2 || !strip.clientWidth)return;
  event.preventDefault();
  const unit=event.deltaMode===1?16:event.deltaMode===2?strip.clientWidth:1;
  if(event.shiftKey || Math.abs(event.deltaX)>Math.abs(event.deltaY)){
    strip.scrollLeft+=(event.deltaX || event.deltaY)*unit;return;
  }
  const offset=Math.max(0,Math.min(strip.clientWidth,event.clientX-strip.getBoundingClientRect().left-strip.clientLeft));
  const anchor=(strip.scrollLeft+offset)/track.getBoundingClientRect().width;
  const limit=Math.max(1,Math.min(track.childElementCount,Math.max(4,track.childElementCount*120/strip.clientWidth)));
  scale=Math.min(limit,Math.max(1,scale*Math.exp(-event.deltaY*unit*.002)));
  layoutTrack();
  strip.scrollLeft=anchor*track.getBoundingClientRect().width-offset;
},{passive:false});
let drag=null, suppressClick=false;
const traceHoldMs=350;
function frameAtPointer(x){
  return railFrameAt(x,track.getBoundingClientRect(),track.childElementCount);
}
function scrubAtPointer(x){
  const left=strip.getBoundingClientRect().left+strip.clientLeft;
  const index=frameAtPointer(Math.max(left,Math.min(x,left+strip.clientWidth-1)));
  if(index!==selected||running||inspectedCell)choose(index,{follow:false,detail:false});
}
strip.addEventListener("pointerdown",event=>{
  if(event.target.closest("#fxTrack button,#markerTrack button")){suppressClick=false;return;}
  if(!track.childElementCount||!event.isPrimary||event.button!==0)return;
  const viewport=strip.getBoundingClientRect();
  if(event.clientY>=viewport.top+strip.clientTop+strip.clientHeight)return;
  suppressClick=false;
  const graph=event.target.closest("#tracePanel");
  const gesture={id:event.pointerId,traceStart:graph?event.timeStamp:null};
  if(graph)strip.classList.add("trace-held");
  if(event.altKey){
    event.preventDefault();
    drag={...gesture,scrubbing:true};
    strip.setPointerCapture(event.pointerId);
    strip.classList.add("scrubbing");
    scrubAtPointer(event.clientX);
    return;
  }
  const target=graph??event.target.closest("button,[data-index]")??event.target;
  const selecting=event.ctrlKey||event.metaKey;
  if(!graph&&event.shiftKey&&!selecting)return;
  let dragCell=target.closest("#frameTrack button,#laneCells button");
  const mark=target.closest(".frame-marks");
  if(mark){
    const lane=laneLayout.lanes.find(id=>String(id)===mark.dataset.layer), index=Number(mark.dataset.index);
    dragCell=mark.dataset.layer==="base"?track.children[index]:overlayAt(lane,index);
  }
  const first=frameAtPointer(event.clientX)+1;
  drag={...gesture,x:event.clientX,y:event.clientY,button:dragCell,left:strip.scrollLeft,panning:strip.scrollWidth>strip.clientWidth+1,moved:false,
    row:target.closest(".frame-row")?timelineVisualRowAt(event.clientY):null,previous:selecting?[...picked]:[],
    views:selecting?new Map(pickedViews):null,
    grouping:selecting&&!trial&&!disabledGroups.size&&(!!state.slots[scene]||!!state.assemblies[scene]),first,slot:scene,rev:state.revision};
  const capture=drag.grouping&&target.closest("#groupTrack")?el("groupTrack"):target;
  capture.setPointerCapture(event.pointerId);
});
strip.addEventListener("pointermove",event=>{
  if(!drag || event.pointerId!==drag.id)return;
  if(drag.scrubbing){
    scrubAtPointer(event.clientX);
    return;
  }
  const dx=event.clientX-drag.x;
  if(!drag.moved){
    const dy=event.clientY-drag.y;
    if(Math.max(Math.abs(dx),Math.abs(dy))<4)return;
    drag.vertical=drag.button&&!drag.grouping&&!trial&&!disabledGroups.size&&Math.abs(dy)>Math.abs(dx)&&laneLayout.lanes.length>1;
    if(drag.vertical&&!picked.has(drag.button.dataset.ref))selectPicture(drag.button,event.ctrlKey);
    drag.moved=true;
    strip.classList.add("dragging");
    if(running)stop();
  }
  if(drag.vertical){
    const row=laneRowAt(event.clientY),from=Number(drag.button.dataset.row);
    const bounds=track.getBoundingClientRect();
    const inside=row>=0&&event.clientY>=bounds.top&&event.clientY<bounds.bottom;
    drag.delta=inside?row-from:0;
    for(const h of document.querySelectorAll(".lane-head"))h.classList.toggle("drop-target",!!drag.delta&&row===Number(h.dataset.row));
  }else if(drag.grouping){
    const box=strip.getBoundingClientRect();
    if(event.clientX<box.left+18)strip.scrollLeft-=24;
    if(event.clientX>box.right-18)strip.scrollLeft+=24;
    const last=frameAtPointer(event.clientX)+1;
    if(drag.row!==null&&mode==="after")pickRectangle(drag.first,last,drag.row,timelineVisualRowAt(event.clientY),drag.previous,drag.views);
    else{cellRange=false;startTempBrace(drag.first,last);}
  }else if(drag.panning)strip.scrollLeft=drag.left-dx;
  else{
    const index=frameAtPointer(event.clientX);
    if(index!==selected){
      if(state.slots[scene]&&!trial&&!tempBrace){anchor=index+1;setRange(anchor,anchor);}
      choose(index);
    }
  }
});
function endDrag(event){
  if(drag?.id!==event.pointerId)return;
  const graph=drag.traceStart!=null;
  if(graph)strip.classList.remove("trace-held");
  if(drag.scrubbing){
    drag=null;
    suppressClick=true;
    strip.classList.remove("scrubbing");
    if(selected>=0)choose(selected,{follow:false});
    return;
  }
  // Holding a graph reveals the curves without seeking on release.
  suppressClick=drag.moved||(graph&&event.timeStamp-drag.traceStart>=traceHoldMs);
  const save=drag.grouping&&drag.moved&&event.type==="pointerup"&&drag.slot===scene&&drag.rev===state.revision;
  if(drag.vertical&&drag.delta&&event.type==="pointerup"&&drag.slot===scene&&drag.rev===state.revision)editPicked("move",drag.delta).catch(error);
  document.querySelectorAll(".drop-target").forEach(h=>h.classList.remove("drop-target"));
  drag=null;strip.classList.remove("dragging");
  if(save){
    anchor=range[0];
    renderBraces();
  }else if(suppressClick&&!graph){renderBraces();}
}
for(const type of ["pointerup","pointercancel","lostpointercapture"])strip.addEventListener(type,endDrag);
strip.addEventListener("click",event=>{
  if(suppressClick && event.detail!==0){event.stopImmediatePropagation();event.preventDefault();}
  suppressClick=false;
},true);
function configure(t=0,options) {
  if(!state)return;
  closeMenus();
  if(sourcePicker.open)sourcePicker.close();
  stop();showDesktopControls();buildTimeline();
  switchDecisionDraft();
  journal();
  activityStatus(null);
  updateRenderButton();
  libraryUI();syncProjectOptions();updateMotionContext();
  for(const id of ["before","after"])el(id).hidden=!(mode===id||mode==="both")||!sequence.length;
  el("playInfo").textContent=sequence.length ? (sequence[0].seam?cutNames[scene]+(" "+tr("report.clip_endings_and_starts")):mode==="both"?tr("report.changing_either_frame_changes_the_comparison_step"):""):tr("report.add_a_clip_on_the_project_tab");
  show(t,null,options).catch(error);
  const restoreSearch=(state.slots[scene]||state.assemblies[scene])&&rangeSource!==projectRangeId()&&!trial;
  const searchScene=scene;
  syncAnalysis().then(()=>{
    if(restoreSearch&&scene===searchScene&&!trial)return search(true);
  }).catch(error);
}
function inspect(key,frame,compare=true) {
  discardTrial();
  scene=key;
  if(compare)mode="both";
  const d=state.slots[key];
  let t=0;
  if(d && frame!=null){
    t=editTime(d,d.meta.times[frame]);
  }
  configure(t);if(d&&frame!=null)choose(frame);el("screen").scrollIntoView({block:"nearest"});
}
function changeSummary(key,d){
  const {meta:m,recipe:r,plan:p}=d, lines=[];
  const add=(text,frame)=>lines.push({text,frame});
  if(r.drop.length)add((tr("report.excluded_source_frames")+" ")+r.drop.map(i=>i+1).join(", ")+".",r.drop[0]);
  for(const [j,i] of p.positions.entries()){
    if(p.indices[j]!==i)add((tr("studio.frame")+" ")+(i+1)+(" "+tr("report.replaced_by_frame")+" ")+(p.indices[j]+1)+".",i);
  }
  if(r.cut?.length)add((tr("report.frames_cut")+" ")+r.cut.map(i=>i+1).join(", ")+(tr("report.duration")+" ")+sec(p.duration)+".",r.cut[0]);
  for(const [field,label] of [["grades",tr("history.color_keys")],["repairs",tr("report.replacement_images")]]){
    const ids=Object.keys(r[field]).map(Number).sort((a,b)=>a-b);
    if(ids.length)add(label+(" "+tr("report.on_frames")+" ")+ids.map(i=>i+1).join(", ")+".",ids[0]);
  }
  const [a,b]=r.range??[0,m.count-1];
  if(a!==0||b!==m.count-1)add((tr("report.kept_section_from_frame")+" ")+(a+1)+(" "+tr("report.through")+" ")+(b+1)+(tr("report.duration")+" ")+sec(m.duration)+" → "+sec(p.duration)+".",a);
  if(r.fps)add((tr("inspector.in_output")+" ")+new Set(p.indices).size+(" "+tr("report.distinct_source_images_out_of")+" ")+m.count+(" "+tr("report.over")+" ")+sec(p.duration)+".",null);
  return lines;
}
function summaries(){
  const wrap=el("summary"); wrap.replaceChildren();
  let edits=0,frames=0;
  for(const [key,d] of Object.entries(state.slots)){
    if(d.owner)continue;
    frames+=d.meta.count;
    const changes=changeSummary(key,d); edits+=changes.length;
    const part=node("article","","entry");part.append(node("h3",names[key]));
    part.append(node("p",d.meta.count+(" "+tr("report.source_frames")+" ")+sec(d.meta.duration)+".","muted"));
    if(!changes.length)part.append(node("p",tr("report.no_edits_yet")));
    for(const c of changes){
      const p=node("p",c.text+" ");
      p.append(action(tr("diagnostics.compare"),()=>inspect(key,c.frame)));part.append(p);
    }
    wrap.append(part);
  }
  el("intro").textContent=frames?(edits?tr("report.current_edits_and_comparison_with_sources"):tr("report.source_material_no_edits_yet")):tr("report.no_clips_in_the_library_yet");
  if(frames)wrap.append(node("p",(tr("report.changes_between_consecutive_frames_were_measured_automatically")+" ")+frames+".","muted"));
}
function transitions(){
  const wrap=el("cuts");wrap.replaceChildren();
  el("seamIntro").textContent=cuts.length?tr("report.compare_changes_at_the_boundary_with_nearby"):tr("report.add_media_to_inspect_transitions");
  for(const c of cuts){
    const key=c.from+","+c.to, div=node("article","","cut");
    cutNames[key]=(names[c.from]||"")+" → "+(names[c.to]||"");
    div.append(node("h3",cutNames[key]));
    let msg=tr("report.not_enough_neighboring_frames_for_comparison");
    if(c.nearby_mad!=null){
      if(c.nearby_mad===0)msg=c.mad===0?tr("report.boundary_frames_match"):tr("report.the_boundary_changes_while_neighboring_frames_match");
      else if(c.mad>c.nearby_mad)msg=(tr("report.boundary_change_is")+" ")+(c.mad/c.nearby_mad).toLocaleString(studioConfig.language,{maximumFractionDigits:1})+(" "+tr("report.times_the_adjacent_step"));
      else msg=tr("report.boundary_change_is_within_the_adjacent_step");
    }
    div.append(node("p",msg),action(tr("report.preview_join"),()=>{inspect(key,null,false);return play();}));wrap.append(div);
  }
}
/**
 * @param {number} i
 * @param {{picture?:Element,cell?:Element,output?:number,retainTarget?:boolean,follow?:boolean,detail?:boolean}} [selection]
 */
function choose(i,{picture,cell,output:preferred,retainTarget,...options}={}){
  if(!track.childElementCount)return;
  if(!retainTarget)focusProperties(null);
  const idx=Math.max(0,Math.min(i,track.childElementCount-1)), d=state.slots[scene];
  const output=timelineExposure(idx,preferred),target=output<0?idx:output;
  const inspection=picture&&picture!==topTimelinePicture(idx)?inspectionPoint(cell,idx):null;
  inspectedCell?.classList.remove("frame-preview-inspected");
  inspectedCell=inspection?picture:null;
  let t=d?(mode==="before"?d.meta.times[target]:editTime(d,d.meta.times[target])):(assemblyCells[target]?.time??frameTimes[target]);
  if(d&&mode!=="before"&&d.plan.positions[indexAt(d.plan.times,t)]!==target){
    const exposure=planIndex(d.plan,target);
    if(exposure>=0)t=d.plan.times[exposure];
  }
  const draft=timingColumns.get(idx)?.draft;
  stop();show(t,d||assemblyCells.length?target:null,{...options,column:idx,inspection,blank:output<0,
    timing:draft?timingRequest(draft):null}).catch(error);
}
function hasLayerSelection(){
  return cellRange||(!tempBrace&&(picked.size>1||[...picked].some(ref=>ref.includes(":"))));
}
const jumpTarget=el("jumpTarget");
const occurrences=el("jumpOccurrence");
function resetJump(){
  jumpTarget.setCustomValidity("");
  el("jumpChoices").hidden=true;
  occurrences.replaceChildren();
}
jumpTarget.oninput=resetJump;
function jumpOutput(output){
  if(output>=0)jumpTo(mode==="after"?outputColumn(output):output,output);
}
function jumpTo(index,output){
  const reveal=mode==="after"&&!topTimelinePicture(index)?timelinePictures(index)[0]:null;
  choose(index,{...reveal,output});
  requestAnimationFrame(()=>{if(selected===index)mainRail.reveal();});
}
occurrences.onchange=()=>jumpTo(+occurrences.value);
el("frameJump").onsubmit=event=>{
  event.preventDefault();
  const label=jumpTarget.value.trim().toUpperCase();
  resetJump();
  const count=track.childElementCount;
  let index=-1;
  if(/^\d+$/.test(label))index=Number(label)-1;
  else if(label){
    const matches=[];
    for(let i=0;i<count;i++)if(track.children[i].dataset.slot&&frameAddress(i).label.toUpperCase()===label)matches.push(i);
    index=matches.find(i=>i>selected)??matches[0]??-1;
    if(matches.length>1){
      for(const [n,i] of matches.entries()){
        const suffix=timelineExposure(i)<0?(" "+tr("comparison_view.skipped")):"";
        occurrences.add(new Option(label+(" "+tr("comparison_view.symbol")+" ")+(i+1)+" / "+(n+1)+(" "+tr("diagnostics.of")+" ")+matches.length+suffix,i,false,i===index));
      }
      el("jumpChoices").hidden=false;
    }
  }
  if(index<0||index>=count){
    jumpTarget.setCustomValidity(tr("report.frame_not_found_enter_a_timeline_number"));
    jumpTarget.reportValidity();
    return;
  }
  jumpTo(index);
  jumpTarget.blur();
};
function stepIndex(delta,exact=false,from=selected){
  const count=track.childElementCount;
  if(from<0)return -1;
  for(let step=1;step<count;step++){
    const i=(from+step*delta+count)%count;
    if(exact||timelineExposure(i)>=0)return i;
  }
  return -1;
}
function stepFrame(delta,exact=false){
  if(!exact&&mode==="after"&&timelineExposure(selected)>=0){
    const next=adjacentOutput(selectedOutput,delta);
    if(next>=0){choose(outputColumn(next),{output:next});return;}
    const other=stepIndex(delta);
    const column=other<0?selected:other;
    choose(column,{output:drawingOutputs(column).at(delta>0?0:-1)});
    return;
  }
  showStep(stepIndex(delta,exact),exact);
}
function showStep(i,exact){
  if(i<0||i>=track.childElementCount)return;
  if(!exact||mode!=="after"){choose(i);return;}
  const previous=inspectedCell&&timelinePictures(selected).find(entry=>entry.picture===inspectedCell);
  const cells=timelinePictures(i);
  const sameRow=previous&&cells.find(entry=>entry.row===previous.row);
  const reveal=sameRow??(!topTimelinePicture(i)?cells[0]:null);
  choose(i,reveal??{});
}
function stepPreviewRow(delta){
  if(mode!=="after"||selected<0)return;
  const cells=timelinePictures(selected),current=inspectedCell??topTimelinePicture(selected);
  const from=cells.findIndex(entry=>entry.picture===current);
  const next=from<0?(delta>0?0:cells.length-1):from+delta;
  if(cells[next])choose(selected,cells[next]);
}
el("prevFrame").onclick=()=>stepFrame(-1);el("nextFrame").onclick=()=>stepFrame(1);
document.addEventListener("keydown",e=>{
  if(document.querySelector("dialog[open]")||e.target.isContentEditable||["INPUT","TEXTAREA","SELECT"].includes(e.target.tagName))return;
  if((e.ctrlKey||e.metaKey)&&["KeyG","KeyU"].includes(e.code)&&!e.altKey){
    e.preventDefault();if(!e.repeat)el(e.code==="KeyG"?"bindFrames":"unbindFrames").click();return;
  }
  const editKey=["KeyZ","KeyY"].includes(e.code)?e.code.slice(-1).toLowerCase():e.key.toLowerCase();
  if((e.ctrlKey||e.metaKey)&&!e.altKey&&["z","y"].includes(editKey)){
    e.preventDefault();const cmd=editKey==="y"||e.shiftKey?"redo":"undo";
    if(!e.repeat&&!el(cmd).disabled)mutate(cmd).catch(error);return;
  }
  if(e.altKey||e.metaKey||e.ctrlKey||!frameTimes.length)return;
  if(e.defaultPrevented||document.querySelector(".timeline-menu:popover-open")||e.target.closest("#shortcutPanel"))return;
  const local=e.target.closest("button,summary,a[href],[role=button],[role=tab],[role=slider]");
  if(local&&!local.closest("#frameTrack,#laneCells,#timingTrack"))return;
  if(e.code==="Space"&&!e.shiftKey){
    e.preventDefault();if(!e.repeat)play().catch(error);return;
  }
  if(mainRail.navigate(e,i=>showStep(i,true),stepFrame))return;
  const row={ArrowUp:-1,ArrowDown:1}[e.key];
  if(row&&mode==="after"){e.preventDefault();stepPreviewRow(row);}
});
el("expand").onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await el("workspace").requestFullscreen();}catch(err){error(err);}};
document.addEventListener("fullscreenchange",()=>{
  const button=el("expand"),active=document.fullscreenElement===el("workspace");
  button.toggleAttribute("data-fullscreen",active);
  button.dataset.tip=active?tr("report.exit_full_screen"):tr("studio.full_screen");
  button.setAttribute("aria-label",button.dataset.tip);
});
el("play").dataset.tip=tr("report.play_from_the_selected_position_or_pause");
el("play").setAttribute("aria-keyshortcuts","Space");
el("undo").setAttribute("aria-keyshortcuts","Control+Z Meta+Z");
el("redo").setAttribute("aria-keyshortcuts","Control+Y Control+Shift+Z Meta+Shift+Z");
el("play").onclick=()=>play().catch(error);
function updateRenderButton(){
  const project=state.slots[scene]||state.assemblies[scene];
  el("renderProject").disabled=renderingProject||exportJobs.has(scene)||!project||!sequence.length;
}
function exportScope(){
  const clip=el("exportClip").value;
  return clip?{clip}:{};
}
function syncExportClips(){
  const select=el("exportClip"),last=select.value,parts=projectParts(scene);
  select.replaceChildren(new Option(tr("passport.full_sequence"),""));
  if(parts.length>1)parts.forEach(({key},i)=>{
    const {meta,plan}=state.slots[key];
    const entry=new Option((i+1)+". "+displayLabel(names[key]||meta.name)+" / "+plan.positions.length+(" "+tr("inspector.frames")),key+"/"+meta.id);
    entry.disabled=!plan.positions.length;select.add(entry);
  });
  if([...select.options].some(o=>!o.disabled&&o.value===last))select.value=last;
  el("renderScope").hidden=parts.length<2;
}
el("exportClip").onchange=()=>{
  el("renderStatus").textContent="";
  el("deliveryPanel").hidden=true;
  if(qcData&&!el("reviewRun").disabled)loadQuality(false);
};
el("renderProject").onclick=()=>{
  if(el("renderScope").hidden)return renderSelected();
  if(el("renderPanel").matches(":popover-open")){el("renderPanel").hidePopover();return;}
  el("renderStatus").textContent="";
  el("renderPanel").showPopover();
};
el("startExport").onclick=renderSelected;
async function renderSelected(){
  if(renderingProject)return;
  const panel=el("renderPanel"),status=el("renderStatus");
  if(!panel.matches(":popover-open"))panel.showPopover();
  if(trial||disabledGroups.size||timingDraft?.dirty){
    status.textContent=tr("report.return_to_the_saved_edit_or_apply");
    return;
  }
  const project=scene,rev=state.revision;
  renderingProject=true;updateRenderButton();el("verifyExport").disabled=true;
  el("exportClip").disabled=el("startExport").disabled=true;
  status.textContent=tr("report.choose_a_folder_to_start_rendering");
  try{
    const result=await requestStudio("render",{revision:rev,...exportScope()},project);
    if(result.cancelled){panel.hidePopover();return;}
    status.textContent=result.registered===false
      ?(tr("report.mp4_saved_separately_the_newer_render_remains")+" ")+result.path
      :(tr("report.mp4_saved")+" ")+result.path;
    if(scene===project&&state.revision===rev&&qcData?.project===project)await loadQuality(false);
  }catch(err){
    status.textContent=err.message;
  }finally{
    el("exportClip").disabled=el("startExport").disabled=false;
    renderingProject=false;updateRenderButton();el("verifyExport").disabled=exportJobs.has(scene);
  }
}
bindLaneControls();
document.addEventListener("visibilitychange",()=>{if(document.hidden)stop();else poll();});
const followEdits=el("followEdits");
followEdits.checked=editorPrefs.getItem("contrast-follow-edits")==="true";
followEdits.onchange=()=>editorPrefs.setItem("contrast-follow-edits",String(followEdits.checked));
let groupSpans=[];
function updateGroupButton(){
  const active=!!localLoop?.frames,button=el("groupLoop");
  button.hidden=!active&&(!groupSpans.length||mode!=="after"||!!trial);
  button.setAttribute("aria-pressed",String(active));
  button.textContent=active?tr("report.exit_loop"):tr("timeline.repeat_group");
}
async function repeatGroup(spans,name){
  closeMenus();stop();
  const positions=state.slots[scene]?.plan.positions;
  const frames=[],times=[];let length=0;
  for(const [a,b] of spans)for(let j=0;j<frameTimes.length;j++){
    const n=(positions?positions[j]:(playbackCells[j]??j))+1;
    if(n<a||n>b)continue;
    frames.push(j);times.push(length);length+=(frameTimes[j+1]??total)-frameTimes[j];
  }
  if(!frames.length){el("playInfo").textContent=tr("report.no_visible_frames_in_this_group");return;}
  localLoop={frames,times,length,name};el("endSeamLoop").hidden=true;
  cursor=frameTimes[frames[0]];updateGroupButton();return play();
}
el("groupLoop").onclick=()=>{
  if(!localLoop?.frames){repeatGroup(groupSpans,spanName(...range)).catch(error);return;}
  stop();localLoop=null;el("playInfo").textContent="";updateGroupButton();
};
function setRange(a,b,clear=true,spans=null){
  const d=state?.slots[scene];
  const count=d?.meta.count??track.childElementCount;if(!count)return;
  const clamp=n=>Math.min(count,Math.max(1,Math.trunc(n)||1));
  range=[clamp(a),clamp(b)];
  const [first,last]=range;
  const selection=spans??(first===last?[]:first<last?[[first,last]]:[[first,count],[1,last]]);
  if(localLoop?.frames&&JSON.stringify(groupSpans)!==JSON.stringify(selection)){
    stop();localLoop=null;el("playInfo").textContent="";
  }
  groupSpans=selection;updateGroupButton();
  updateDockContext();
  el("rangeFrom").value=range[0];el("rangeTo").value=range[1];
  if(clear){
    if((state.slots[scene]||state.assemblies[scene])&&!trial)editorPrefs.removeItem(cutSelectionKey());
    searchRequest++;el("candidates").replaceChildren();
    if(proposals.length){proposals=[];renderBraces();}
  }
  for(const b of track.children)b.classList.toggle("inrange",!cellRange&&range[0]!==range[1]&&included(+b.dataset.number,...range));
}
function verdict(){
  const ref=track.children[selectedOutput]?.dataset;
  const d=state?.slots[ref?.slot],img=Number(ref?.picture),pos=Number(ref?.position);
  const q=visibleReview(d,pos,img);
  el("frameActions").hidden=!(state?.slots[scene]||state?.assemblies[scene])||!d;
  el("frameModifiers").disabled=!d||!!trial;
  el("visualVerdict").textContent=q?(q.stale?(tr("projects.before_edit")+" "):"")+qualityNames[q.quality]:tr("help.not_reviewed");
  el("visualVerdict").dataset.grade=q&&!q.stale?q.quality:"unknown";
  el("reviewText").textContent=q?.reason||tr("report.no_observation_yet");
}
function decorate(){
  if(!vision)return;
  const labels=[],qualityLabels=[];
  for(const [i,b] of Array.from(track.children).entries()){
    const v=vision.frames[i],d=state.slots[b.dataset.slot],q=visibleReview(d,b.dataset.position,b.dataset.picture,i);
    if(q && !q.stale)b.dataset.quality=q.quality;
    else delete b.dataset.quality;
    b.dataset.grade=d?.base_assessments[b.dataset.position]?.quality??"unknown";
    if(q?.reference_quality&&!q.stale)qualityLabels.push(q.reference_quality===q.quality);
    if(!v?.visible)continue;
    b.dataset.level=v.level;
    if(q?.expected&&q.same_context&&!q.stale)labels.push(q.expected===v.level);
  }
  el("calibration").textContent=[[labels,tr("report.importance")],[qualityLabels,tr("report.quality")]].filter(([a])=>a.length)
    .map(([a,title])=>title+(" "+tr("report.matched_the_user_s_assessment_for")+" ")+a.filter(Boolean).length+(" "+tr("diagnostics.of")+" ")+a.length+(" "+tr("report.frames"))).join(" ");
  renderBraces();
  renderMotionTracks();
  motionVerdict();
}
function updateHistoryButtons(){
  const owner=state.slots[scene]?.owner??scene;
  const history=state.project_history[owner]??{};
  for(const [direction,keys] of [["undo","Ctrl+Z"],["redo",tr("report.ctrl_y_or_ctrl_shift_z")]]){
    const button=el(direction);
    const count=history[direction]??0;
    button.disabled=!count||!!busyEdit||!!trial||!!disabledGroups.size;
    button.dataset.tip=trial?tr("report.finish_the_join_preview"):disabledGroups.size?tr("report.enable_all_report_blocks"):
      (count?(tr("report.available_project_steps")+" ")+count:tr("report.no_available_steps"))+" ("+keys+")";
  }
}
async function syncAnalysis(force=false,findBlocks=false){
  const d=state.slots[scene];
  updateHistoryButtons();
  const assembly=state.assemblies[scene];
  el("clipCard").hidden=!d&&!assembly;
  const empty=!d&&!assemblyCells.length;
  updateDockContext();
  el("frameJump").hidden=empty;
  el("emptyFrame").hidden=!empty;
  el("analysisEmpty").hidden=!empty;
  el("analysisTools").hidden=empty;
  el("openMethods").disabled=empty;

  if(assembly){
    el("clipHeading").textContent=(tr("report.sequence")+" ")+displayLabel(assembly.name);
    el("clipCount").textContent=sequence.reduce((n,s)=>n+s.d.plan.positions.length,0)+(" "+tr("diagnostics.of")+" ")+sequence.reduce((n,s)=>n+s.d.meta.count,0);
    el("clipDuration").textContent=sec(total);
  }
  for(const b of document.querySelectorAll("[data-edit],#rangeFrom,#rangeTo,#seamLimit,#seamOffset,#searchCuts,#frameActions"))b.disabled=!!trial;
  el("groupTrack").hidden=!d&&!state.assemblies[scene];
  if(!d&&!assemblyCells.length){
    analysisRequest++;searchRequest++;proposals=[];vision=null;visionKey="";
    if(rangeSource!==scene){rangeSource=scene;range=[1,1];anchor=1;}
    renderBraces();return;
  }
  const src=projectRangeId(),count=track.childElementCount;
  if(d){
    el("clipHeading").textContent=(tr("report.clip")+" ")+names[scene];
    el("clipCount").textContent=d.plan.positions.length+(" "+tr("diagnostics.of")+" ")+count;
    el("clipDuration").textContent=sec(d.plan.duration);
  }
  if(rangeSource!==src){
    rangeSource=src;range=JSON.parse(editorPrefs.getItem(cutSelectionKey())||"[1,1]");
    resetJump();
    anchor=range[0];el("candidates").replaceChildren();
  }
  if(!tempBrace&&!cellRange&&range[0]===range[1]&&selected>=0)range=[selected+1,selected+1];
  el("rangeFrom").max=count;el("rangeTo").max=count;setRange(...range,false);
  el("contentNotes").replaceChildren(...(d?.content??[]).map(c=>node("p",(tr("settings.preview")+" ")+c.first+"-"+c.last+". "+c.text)));
  const key=scene+"/"+state.media_revision;
  const button=el("findBlocks");button.disabled=!!trial;button.removeAttribute("aria-busy");
  if(trial){decorate();return;}
  if(!prefs.calc.importance&&!findBlocks){
    ++analysisRequest;vision=null;visionKey="";verdict();renderBraces();return;
  }
  if(!force && visionKey===key && vision){decorate();return;}
  const previousBlocks=visionKey===key?vision?.blocks:[];
  const request=++analysisRequest;
  el("blockStatus").textContent="";
  searchRequest++;
  button.disabled=true;button.setAttribute("aria-busy","true");
  proposals=[];el("candidates").replaceChildren();vision=null;visionKey=key;renderBraces();verdict();el("calibration").textContent="";
  try{
    const path="/api/importance?slot="+scene+"&media_rev="+state.media_revision+"&blocks=";
    const savedBlocks=findBlocks?null:await analysisData(path+"1",{cachedOnly:true});
    if(request!==analysisRequest)return;
    const v=(!force&&savedBlocks)||await analysisData(path+Number(findBlocks),{force});
    if(request!==analysisRequest||visionKey!==key||trial)return;
    if(!findBlocks)v.blocks=savedBlocks?.blocks??previousBlocks??[];
    vision=v;decorate();
    if(findBlocks)el("blockStatus").textContent=(tr("report.groups_with_a_soft_join")+" ")+v.blocks.length+".";
  }catch(err){if(request===analysisRequest&&visionKey===key)error(err);}
  finally{if(request===analysisRequest){button.disabled=!!trial;button.removeAttribute("aria-busy");}}
}
function discardTrial(){
  auditionRequest++;
  if(trial){
    for(const [key,fields] of Object.entries(trial.saved))Object.assign(state.slots[key],fields);
    vision=trial.originalVision;mode=trial.originalMode;range=trial.originalRange;cursor=trial.originalCursor;trial=null;
  }
  el("auditionBar").hidden=true;
}
async function audition(candidate){
  const slot=scene, rev=state.media_revision, ticket=++auditionRequest, searchId=searchRequest;
  const p=await get("/api/audition?"+new URLSearchParams({slot,media_rev:rev,first:candidate.first,last:candidate.last}));
  if(ticket!==auditionRequest||slot!==scene||rev!==state.media_revision||searchId!==searchRequest)return;
  const keys=p.parts?Object.keys(p.parts):[slot];
  trial??={slot,saved:Object.fromEntries(keys.map(k=>[k,{plan:state.slots[k].plan,recipe:state.slots[k].recipe}])),originalVision:vision,originalMode:mode,originalCursor:cursor,originalRange:[...range]};
  trial.candidate=candidate;trial.cut=p;
  setRange(candidate.first,candidate.last,false);el("auditionBar").hidden=false;
  el("auditionTitle").textContent=(tr("report.preview")+" ")+spanName(candidate.first,candidate.last)+", CV "+candidate.percent.toLocaleString(studioConfig.language)+"%";
  await playTrial(true);
}
async function playTrial(withCut){
  if(!trial)return;
  const versions=withCut?(trial.cut.parts??{[trial.slot]:trial.cut}):trial.saved;
  for(const [k,v] of Object.entries(versions))Object.assign(state.slots[k],{plan:v.plan,recipe:v.recipe});
  vision=withCut?trial.cut.analysis:trial.originalVision;mode="after";
  el("playCut").setAttribute("aria-pressed",String(withCut));
  el("playCurrent").setAttribute("aria-pressed",String(!withCut));
  const left=trial.candidate.join[0]-1,d=state.slots[trial.slot];
  configure();
  const start=d?editTime(d,d.meta.times[left]):assemblyCells[left].time;
  await show((start-Math.min(.5,total/2)+total)%total);
  await play();
}
const seamLimit=el("seamLimit"),seamOffset=el("seamOffset");
for(const field of [seamLimit,seamOffset]){
  field.value=editorPrefs.getItem(field.id)??field.defaultValue;
  if(!field.validity.valid)field.value=field.defaultValue;
  field.oninput=()=>{
    setRange(...range);
    if(field.validity.valid)editorPrefs.setItem(field.id,field.value);
  };
}
function projectRangeId(){return scene+"/"+(state.slots[scene]?.meta.id??"assembly");}
function cutSelectionKey(){return "contrast-cut-selection/"+projectRangeId()+"/"+state.media_revision;}
async function search(cachedOnly=false){
  if(!seamLimit.reportValidity()||!seamOffset.reportValidity())return;
  const maxPercent=seamLimit.valueAsNumber,maxOffset=seamOffset.valueAsNumber;
  el("error").hidden=true;
  if(trial){discardTrial();configure(cursor);}
  const request=++searchRequest,slot=scene,rev=state.media_revision,[first,last]=range,container=el("candidates");
  if(cachedOnly&&!editorPrefs.getItem(cutSelectionKey()))return;
  if(!cachedOnly){
    proposals=[];renderBraces();container.textContent=tr("report.finding_boundaries");
  }
  const data=await analysisData("/api/candidates?"+new URLSearchParams({slot,media_rev:rev,first,last,max_percent:maxPercent,max_offset:maxOffset,
    methods:activeMethods().filter(k=>k==="lk"||k==="dis").join(","),width:prefs.width,history:prefs.history}),{cachedOnly,force:!cachedOnly});
  if(!data||request!==searchRequest||slot!==scene||rev!==state.media_revision||first!==range[0]||last!==range[1]||trial)return;
  if(!cachedOnly)editorPrefs.setItem(cutSelectionKey(),JSON.stringify(range));
  proposals=data.candidates;renderBraces();
  const bounds=maxOffset?(tr("report.extending_up_to")+" ")+maxOffset+(" "+tr("report.frames_on_each_side")):tr("report.exactly_at_bracket");
  container.replaceChildren(node("p",data.candidates.length?(tr("report.join_options_up_to")+" ")+maxPercent+"% CV":(tr("report.join_up_to")+" ")+maxPercent+"% CV "+bounds+(" "+tr("report.not_found"))));
  for(const c of data.candidates){
    const extra=[];
    const n=track.childElementCount;
    if(c.extra_left)extra.push(tr("report.left")+c.extra_left+" ("+spanName(c.first,(first+n-2)%n+1)+")");
    if(c.extra_right)extra.push(tr("report.right")+c.extra_right+" ("+spanName(last%n+1,c.last)+")");
    const join=c.join.map(n=>assemblyCells[n-1]?sourceLabel(assemblyCells[n-1].seg.key,assemblyCells[n-1].pos):n);
    const label=(tr("report.preview")+" ")+join.join(" → ")+", CV "+c.percent.toLocaleString(studioConfig.language)+"%, "+(extra.length?extra.join(", "):tr("report.exactly_at_bracket"))+", −"+sec(c.seconds);
    const metrics=Object.entries(c.motion??{}).filter(([k])=>prefs.calc[k]).map(([k,v])=>k.toUpperCase()+" "+motionValue(k,v));
    const b=action([label,...metrics].join(", "),()=>audition(c));b.dataset.tip=(tr("report.play_clip_without_this_range")+" ")+spanName(c.first,c.last);
    b.dataset.proposal=c.first+"/"+c.last;container.append(b);
  }
  container.append(node("small",(tr("report.boundaries_checked")+" ")+data.checked+(tr("report.search")+" ")+data.milliseconds+(" "+tr("report.ms"))));
}
el("rangeFrom").onchange=()=>{anchor=+el("rangeFrom").value;startTempBrace(anchor,range[1]);};
el("rangeTo").onchange=()=>startTempBrace(range[0],+el("rangeTo").value);
for(const b of document.querySelectorAll("[data-edit]"))b.onclick=()=>{
  if(trial)return;
  const mode=b.dataset.edit;
  const layerSelection=hasLayerSelection();
  if(layerSelection&&["cut","restore"].includes(mode)){editPicked(mode==="cut"?"hide_cells":"show_cells")?.catch(error);return;}
  mutate("hide",{first:range[0],last:range[1],mode}).catch(error);
};
for(const id of ["undo","redo"])el(id).onclick=()=>mutate(id).catch(error);
el("searchCuts").onclick=()=>search().catch(error);
el("findBlocks").onclick=()=>syncAnalysis(true,true).catch(error);
el("acceptCut").onclick=()=>{if(trial)mutate("hide",{...trial.candidate,mode:"cut"}).catch(error);};
el("playCut").onclick=()=>playTrial(true).catch(error);
el("playCurrent").onclick=()=>playTrial(false).catch(error);
el("cancelCut").onclick=()=>{discardTrial();configure(cursor);};
function menuAction(label,tip,fn){
  const b=action(label,fn);
  b.dataset.tip=tip;b.setAttribute("aria-label",tip);
  if(/\p{L}/u.test(label))b.dataset.tipTitle=label;
  return b;
}
function openMenu(id,x,y,items){
  for(const m of document.querySelectorAll(".timeline-menu:popover-open"))m.hidePopover();
  const menu=el(id);menu.replaceChildren(...items);menu.showPopover();
  menu.style.left=Math.max(3,Math.min(x,innerWidth-menu.offsetWidth-4))+"px";
  menu.style.top=Math.max(3,Math.min(y,innerHeight-menu.offsetHeight-4))+"px";
}
function closeMenus(){
  for(const m of document.querySelectorAll(".timeline-menu:popover-open"))m.hidePopover();
}
function openCutSearch(){
  if(document.fullscreenElement)document.exitFullscreen().catch(error);
  showCutProperties();
}
function braceActions(first,last,stored,hiddenCount,size){
  if(stored&&cellRange)return [
    [tr("timeline.hide_selected"),tr("report.hide_selected_cells_only"),()=>{closeMenus();return editPicked("hide_cells");}],
    [tr("timeline.show_selected"),tr("report.show_selected_cells_only"),()=>{closeMenus();return editPicked("show_cells");}],
    [tr("report.find_join"),tr("report.find_a_join_for_this_time_range"),()=>{closeMenus();openCutSearch();return search();}],
    [tr("report.remove_bracket"),tr("report.clear_selection"),()=>{closeMenus();clearTimelineSelection();}]
  ];
  const select=()=>{anchor=first;setRange(first,last);};
  const hide=()=>{closeMenus();select();return mutate("hide",{first,last,mode:"cut"});};
  const restore=()=>{closeMenus();select();return mutate("hide",{first,last,mode:"restore"});};
  const items=[[tr("report.find_join"),tr("report.find_the_closest_join_to_this_bracket"),()=>{closeMenus();select();openCutSearch();return search();}]];
  if(hiddenCount<size)items.push([tr("report.hide_group"),tr("report.skip_group_frames_and_shorten_the_clip"),hide]);
  if(hiddenCount)items.push([tr("report.restore"),tr("report.restore_hidden_group_frames"),restore]);
  if(stored)items.push([tr("report.remove_bracket"),tr("report.clear_temporary_selection"),()=>{closeMenus();clearTimelineSelection();}]);
  return items;
}
function highlightProposal(span){
  for(const brace of el("groupTrack").querySelectorAll('[data-kind="proposal"]')){
    brace.classList.toggle("highlighted",brace.dataset.span===span);
  }
}
for(const container of [el("groupTrack"),el("candidates")]){
  const proposalOf=target=>target?.closest?.("[data-proposal]")?.dataset.proposal;
  for(const type of ["pointerover","focusin"])
    container.addEventListener(type,event=>highlightProposal(proposalOf(event.target)));
  for(const type of ["pointerout","focusout"])
    container.addEventListener(type,event=>highlightProposal(proposalOf(event.relatedTarget)));
}
function renderBraces(){
  const lane=el("groupTrack"),d=state.slots[scene];
  const assembly=state.assemblies[scene];
  for(const brace of lane.querySelectorAll(":scope > .brace"))brace.remove();
  if(!d&&!assembly){alignEffectGuides();return;}
  const n=d?.meta.count??track.childElementCount,groups=[],seen=new Set();
  const add=(g,kind)=>{
    const key=kind+"/"+g.first+"/"+g.last;if(seen.has(key))return;
    seen.add(key);groups.push({...g,kind});
  };
  if(el("showCuts").checked&&!trial){
    for(const [i,c] of proposals.entries())groups.push({...c,kind:"proposal",variant:i+1});
  }
  if(tempBrace&&!trial){
    const [a,b]=tempBrace;
    const label=i=>{const ref=track.children[i-1]?.dataset;return ref?.slot?sourceLabel(ref.slot,Number(ref.position)):String(i);};
    add({first:a,last:b,name:label(a)+(a===b?"":(a>b?"↻":"-")+label(b))},drag?.grouping?"draft":"manual");
  }
  if(el("showCuts").checked)for(const g of vision?.blocks??[])add(g,"auto");
  const isSelection=g=>g.kind==="manual"||g.kind==="draft";
  groups.sort((a,b)=>Number(isSelection(a))-Number(isSelection(b)));
  const nodes=[];
  for(const g of groups){
    const {first,last,kind}=g;
    const spans=g.spans??(first<=last?[[first,last]]:[[first,n],[1,last]]);
    let size=0,hidden=0;
    for(const [a,b] of spans)for(let i=a;i<=b;i++){size++;if(exposureAtCell(i-1)<0)hidden++;}
    if(g.size!=null){size=g.size;hidden=g.hidden;}
    const status=hidden===size?tr("report.hidden"):hidden?tr("report.partly_hidden"):tr("report.visible");
    const origin=kind==="proposal"?(tr("report.option")+" ")+g.variant:kind==="auto"?tr("report.cv_group"):tr("report.your_group");
    const name=displayLabel(g.name)??spanName(first,last),title=origin+" "+name+", "+status;
    const groupTip={title:origin,meta:name,fields:[[tr("report.visible_frames"),(size-hidden)+(" "+tr("diagnostics.of")+" ")+size]]};
    if(kind==="proposal")groupTip.fields.push([tr("report.join"),g.join.join(" → ")]);
    const items=[...(g.actions??braceActions(first,last,kind==="manual",hidden,size))];
    if(kind==="manual"&&mode==="after"&&!trial&&!disabledGroups.size)
      items.push([tr("report.match_transition_color"),tr("report.compare_colors_with_reference_frames_and_preview"),()=>openColorReview(first,last)]);
    if(size>hidden&&kind!=="proposal"&&kind!=="draft"&&mode==="after")
      items.unshift([tr("timeline.repeat_group"),tr("report.repeat_only_the_visible_frames_in_this"),()=>{
        setRange(first,last,false,spans);return repeatGroup(spans,name);
      }]);
    const previewVariant=()=>{closeMenus();openCutSearch();return audition(g);};
    let selectedSpans=null;
    function showGroupMenu(x,y){
      const actions=kind==="proposal"?[[tr("report.preview_without_applying"),tr("report.preview_the_full_clip_with_a_temporary"),previewVariant]]:items;
      if(kind!=="proposal"){
        setRange(first,last,true,size===hidden?[]:spans);
        anchor=first;
        selectedSpans=groupSpans;
      }
      openMenu("braceMenu",x,y,[node("strong",title),...actions.map(([caption,tip,fn])=>menuAction(caption,tip,fn))]);
    }
    for(const [a,b] of spans){
      const brace=node("div","","brace");brace.dataset.kind=kind;brace.dataset.span=first+"/"+last;
      setTip(brace,groupTip);
      brace.dataset.visibility=hidden===size?"hidden":hidden?"partial":"visible";
      if(first>last)brace.dataset.wrap=a===first?"start":"end";
      brace.style.left=((a-1)/n*100)+"%";brace.style.width=((b-a+1)/n*100)+"%";
      if(!trial&&kind!=="draft"){
        brace.oncontextmenu=event=>{
          event.preventDefault();showGroupMenu(event.clientX,event.clientY);
        };
      }
      if(kind==="proposal"){
        brace.dataset.proposal=brace.dataset.span;
        const tip=(tr("report.preview_option")+" ")+g.variant+(" "+tr("report.without_applying_range")+" ")+name+(tr("report.join_2")+" ")+g.join.join(" → ");
        const preview=menuAction(tr("comparison_view.symbol_2")+g.variant+" "+name,tip,previewVariant);
        setTip(preview,{...groupTip,footer:tr("report.preview_the_cut_without_changing_the_edit")});
        preview.className="brace-name";brace.append(preview);nodes.push(brace);continue;
      }
      const marker=hidden===size?"⊘ ":hidden?"◐ ":"";
      const label=menuAction(marker+name,title+(" "+tr("report.group_actions")),()=>{
        if(selectedSpans===groupSpans&&range[0]===first&&range[1]===last){
          closeMenus();clearTimelineSelection();return;
        }
        const rect=label.getBoundingClientRect();showGroupMenu(rect.left,rect.bottom);
      });
      label.setAttribute("aria-haspopup","dialog");label.className="brace-name";label.disabled=!!trial||kind==="draft";brace.append(label);
      setTip(label,{...groupTip,footer:label.disabled?"":tr("report.open_group_actions")});
      for(const [caption,tip,fn] of items){
        const b=menuAction(caption,tip,fn);b.className="brace-action";b.disabled=label.disabled;brace.append(b);
      }
      nodes.push(brace);
    }
  }
  lane.prepend(...nodes);
  alignEffectGuides();
}
function frameMenu(b,x,y,info=null){
  if(!b||trial||!(state.slots[scene]||state.assemblies[scene]))return;
  const slot=b.dataset.slot,pos=+b.dataset.position,first=pos+1,last=first,display=+b.dataset.number-1;
  if(!info){choose(display,{picture:b,cell:b});info=activeFrame();}
  const {recipe:r,meta}=state.slots[slot],side=r.holds?.[pos],cut=r.cut?.includes(pos),manual=r.drop.includes(pos)||cut||side!=null||r.art_frames?.[pos];
  const duration=(meta.times[first]??meta.duration)-meta.times[first-1];
  const header=node("strong",(tr("studio.frame")+" ")+sourceLabel(slot,pos)+" / "+info.text);
  const edit=mode=>()=>{closeMenus();return assemblyCells.length?mutate("hide",{first:display+1,last:display+1,mode}):mutate("hide",{first,last,mode},slot);};
  const items=[header,action(tr("frame_settings.frame_modifiers"),()=>openFrameSettings(slot,pos,display,"base")),...pickedMenu(b),commentAction(slot,pos,"base"),
    action(tr("report.find_a_range_to_cut"),()=>{closeMenus();openCutSearch();})];
  if(manual)items.push(menuAction(tr("report.restore_frame"),cut?tr("report.return_the_frame_and_its_duration_to"):tr("report.show_this_frame_again"),edit("restore")));
  if(manual||!b.classList.contains("omitted")){
    if(!cut)items.push(menuAction(tr("report.hide_frame"),(tr("report.skip_frame_and_shorten_the_clip_by")+" ")+(duration*1000).toLocaleString(studioConfig.language,{maximumFractionDigits:2})+(" "+tr("report.ms_export_removes_the_same_audio_interval")),edit("cut")));
    if(side!=="previous")items.push(menuAction(tr("report.replace_with_previous_frame"),el("previousHelp").textContent,edit("previous")));
    if(side!=="next")items.push(menuAction(tr("report.replace_with_next_frame"),el("nextHelp").textContent,edit("next")));
    const lane=laneLayout.lanes[Number(b.dataset.row)];
    if(lane!=null)items.push(menuAction(tr("frame_settings.replace_frame"),(tr("report.choose_a_frame_from_a_clip")+" ")+names[slot]+(" "+tr("report.or_an_image_from_assets")),()=>{closeMenus();pickSource(pos,slot,display,undefined,lane);}));
  }else items.push(node("small",tr("report.skipped_by_frame_rate_or_clip_bounds")));
  openMenu("frameMenu",x,y,items);
}
strip.addEventListener("contextmenu",event=>{
  if(event.defaultPrevented||trial||disabledGroups.size||mode!=="after")return;
  const cell=event.target.closest("#motionTracks [data-index]");
  const b=cell?track.children[+cell.dataset.index]:event.target.closest("#frameTrack button");
  if(!(state.slots[scene]||state.assemblies[scene]))return;
  if(b){event.preventDefault();frameMenu(b,event.clientX,event.clientY);return;}
  if(!event.target.closest(".frame-row")||!track.childElementCount)return;
  const display=frameAtPointer(event.clientX),base=track.children[display];
  const row=laneRowAt(event.clientY);
  if(row<0){event.preventDefault();return;}
  const {slot,position}=base.dataset,lane=laneLayout.lanes[row];
  if(!base.dataset.ref||lane==null)return;
  event.preventDefault();choose(display);
  openMenu("frameMenu",event.clientX,event.clientY,[
    node("strong",laneTitle(lane)+" / "+sourceLabel(slot,+position)),
    action(tr("report.add_frame"),()=>{closeMenus();pickSource(+position,slot,display,undefined,lane);}),
    action(tr("inspector.modifiers"),()=>openFrameSettings(slot,+position,display,lane)),
  ]);
});
el("frameActions").onclick=()=>{
  const rect=el("frameActions").getBoundingClientRect();
  const info=activeFrame();
  if(info.cell?.openFrameMenu)info.cell.openFrameMenu(rect.left,rect.bottom,info);
  else frameMenu(track.children[selected],rect.left,rect.bottom,info);
};
el("compareFrames").onclick=()=>openFramePair(selected,pickedPair());
el("frameModifiers").onclick=()=>{
  const ref=track.children[selected]?.dataset;
  if(!ref?.slot||trial)return;
  openFrameSettings(ref.slot,+ref.position,selected,activeFrame().id);
};
function openLibraryProject(key){
  if(scene===key)return;
  discardTrial();
  jumpTarget.value="";
  resetJump();
  el("dockBody").scrollTop=0;
  scene=key;mode="after";configure();
}
for(const field of document.querySelectorAll(".frame-fields [data-help],.dock-title[data-tip],.drawing-panel h3[data-tip]"))field.tabIndex=0;
// Icons and tooltip data stay independent of the text supplied by a project.
function studioIcon(path){
  const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
  svg.setAttribute("viewBox","0 0 24 24");svg.setAttribute("aria-hidden","true");
  const vector=document.createElementNS(svg.namespaceURI,"path");
  vector.setAttribute("d",path);
  svg.append(vector);
  return svg;
}

function setDisabled(control,reason){
  control.disabled=!!reason;
  if(reason)control.dataset.tipReason=reason;
  else delete control.dataset.tipReason;
}

// Simple controls use data-tip or data-help. Collections supply records on demand,
// so scrolling a long timeline never builds hidden cards or fetches thumbnails.
const {setTip,closeTip,scheduleTip}=(()=>{
  const popup=el("studioTip"),home=popup.parentElement,sources=new WeakMap();
  const selector="[data-tip],[data-tip-reason],[data-help],[data-reading],button[aria-label]:not(#frameTrack > button)";
  let current=null,described=null,timer,relocate=0;
  function setTip(owner,source){
    if(source==null){
      sources.delete(owner);delete owner.dataset.tip;
      if(current===owner)closeTip();
      return;
    }
    sources.set(owner,source);
    owner.dataset.tip??="";
    if(current===owner&&popup.matches(":popover-open"))show(owner);
  }
  function heading(owner){
    const explicit=owner.dataset.tipTitle||owner.getAttribute("aria-label")||owner.querySelector("dt")?.textContent;
    if(explicit)return explicit;
    const label=owner.labels?.[0]??owner;
    const caption=label.querySelector(":scope > strong,:scope > legend");
    if(caption&&!label.matches("button"))return caption.textContent;
    if(!label.querySelector("input,select,textarea,button"))return label.textContent.trim();
    return [...label.childNodes].filter(n=>n.nodeType===Node.TEXT_NODE||n.matches?.("strong,span:not(:has(select))"))
      .map(n=>n.textContent.trim()).filter(Boolean).join(" ");
  }
  function read(owner){
    const source=sources.get(owner);
    if(source)return typeof source==="function"?source(owner):source;
    const text=owner.dataset.tip||(owner.dataset.help?el(owner.dataset.help)?.textContent:"");
    const title=heading(owner);
    if(!text&&!title)return null;
    const icon=owner.querySelector(":scope > svg[viewBox]:only-child")?.cloneNode(true);
    if(owner.disabled&&owner.dataset.tipReason)return {title,icon,text:owner.dataset.tipReason};
    return {title,icon,text:text===title?"":text};
  }
  function caption(data,main=false){
    const line=node("div","",main?"tip-head":"tip-caption");
    if(data.icon){
      const icon=typeof data.icon==="string"?studioIcon(data.icon):data.icon;
      icon.setAttribute("aria-hidden","true");
      line.append(icon);
    }
    if(data.title)line.append(node("span",data.title,"tip-name"));
    if(data.meta)line.append(node("span",data.meta,"tip-meta"));
    return line;
  }
  function content(parent,data){
    if(data.state)parent.append(node("div",data.state,"tip-state"));
    if(data.text)parent.append(node("div",data.text,"tip-copy"));
    if(data.fields?.length){
      const fields=node("dl","","tip-fields");
      for(const [name,value] of data.fields)fields.append(node("dt",name),node("dd",value));
      parent.append(fields);
    }
    if(data.items?.length){
      const list=node("div","","tip-list");
      for(const item of data.items){
        const card=node("div","","tip-card");
        if(item.kind)card.dataset.kind=item.kind;
        if(item.active)card.setAttribute("aria-current","true");
        if(item.disabled)card.classList.add("tip-off");
        if(item.title||item.meta)card.append(caption(item));
        content(card,item);
        list.append(card);
      }
      parent.append(list);
    }
  }
  function draw(owner,data){
    const style=getComputedStyle(owner);
    const tone=data.neutral?"":data.color||style.getPropertyValue("--tip-color")||style.getPropertyValue("--fx")||style.getPropertyValue("--brace");
    popup.toggleAttribute("data-tinted",!!tone);
    popup.style.setProperty("--tip-color",tone);
    popup.replaceChildren();
    if(data.title||data.meta)popup.append(caption(data,true));
    const body=node("div","","tip-body");
    if((owner.disabled||data.disabled)&&!data.state)body.append(node("div",data.disabled?tr("modifiers.off"):tr("report.unavailable"),"tip-disabled"));
    if(data.preview){
      data.preview.className="tip-preview";
      body.append(data.preview);
    }
    content(body,data);
    if(body.childElementCount)popup.append(body);
    if(data.footer)popup.append(node("div",data.footer,"tip-foot"));
    popup.scrollTop=0;
  }
  function place(owner){
    popup.style.maxHeight="";
    const box=owner.getBoundingClientRect(),width=popup.offsetWidth,height=popup.offsetHeight;
    const pair=owner.closest("#pairTimelines");
    const above=(pair?.getBoundingClientRect().top??box.top)-height-8;
    const below=box.bottom+8,left=box.left-width-8,right=box.right+8;
    let x=box.left,y=box.top;
    if(owner.closest("aside,.timeline-menu")&&left>=10)x=left;
    else if(pair&&above>=10)y=above;
    else if(below+height<=innerHeight-10)y=below;
    else if(above>=10)y=above;
    else if(right+width<=innerWidth-10)x=right;
    else if(left>=10)x=left;
    else{
      const topSpace=box.top-18,bottomSpace=innerHeight-below-10;
      const room=Math.max(topSpace,bottomSpace);
      if(room>=48)popup.style.maxHeight=room+"px";
      y=topSpace>bottomSpace?box.top-popup.offsetHeight-8:below;
    }
    popup.style.left=Math.max(10,Math.min(x,innerWidth-width-10))+"px";
    popup.style.top=Math.max(10,Math.min(y,innerHeight-popup.offsetHeight-10))+"px";
  }
  function describe(owner,add){
    const ids=(owner.getAttribute("aria-describedby")||"").split(/\s+/).filter(id=>id&&id!==popup.id);
    if(add)ids.push(popup.id);
    if(ids.length)owner.setAttribute("aria-describedby",ids.join(" "));
    else owner.removeAttribute("aria-describedby");
  }
  function closeTip(){
    cancelAnimationFrame(relocate);relocate=0;
    clearTimeout(timer);
    if(popup.matches(":popover-open"))popup.hidePopover();
    if(described)describe(described,false);
    described=null;
    if(popup.parentElement!==home)home.append(popup);
    current=null;
  }
  function show(owner){
    if(owner!==current)return;
    if(!owner.isConnected||!owner.getClientRects().length||owner.hasAttribute("data-reading"))return closeTip();
    const data=read(owner);
    if(!data)return closeTip();
    // Modal dialogs make the rest of the document inert, including popovers.
    const host=owner.closest("dialog[open]")??home;
    if(host!==popup.parentElement)host.append(popup);
    draw(owner,data);
    if(!popup.childElementCount)return closeTip();
    if(!popup.matches(":popover-open")){
      popup.showPopover();
      described=owner.contains(document.activeElement)?document.activeElement:owner;
      describe(described,true);
    }
    place(owner);
  }
  function scheduleTip(owner,immediate=false){
    clearTimeout(timer);
    if(owner===current&&popup.matches(":popover-open")){
      if(immediate)show(owner);
      return;
    }
    closeTip();
    if(owner.hasAttribute("data-reading"))return;
    current=owner;
    if(immediate)show(owner);
    else timer=setTimeout(()=>show(owner),500);
  }
  function targetFor(target){
    return target instanceof Element?target.closest(selector):null;
  }
  el("editMarks").addEventListener("click",event=>{
    if(!(event.target instanceof Element))return;
    const owner=event.target.closest("button[data-tip]");
    if(owner)scheduleTip(owner,true);
  });
  document.addEventListener("pointerover",e=>{
    if(e.pointerType==="touch"||e.buttons||!(e.target instanceof Element))return;
    if(popup.contains(e.target)){clearTimeout(timer);return;}
    const owner=targetFor(e.target);
    if(owner&&owner!==targetFor(e.relatedTarget))scheduleTip(owner);
  });
  document.addEventListener("pointerup",e=>{
    if(e.pointerType!=="touch"||!(e.target instanceof Element))return;
    const owner=targetFor(e.target);
    if(owner&&!e.target.closest("button,summary,input,select,label,a,textarea"))scheduleTip(owner,true);
  });
  document.addEventListener("pointerout",e=>{
    const next=e.relatedTarget;
    if(!current||next instanceof Node&&(current.contains(next)||popup.contains(next)))return;
    clearTimeout(timer);timer=setTimeout(closeTip,120);
  });
  document.addEventListener("focusin",e=>{
    if(!(e.target instanceof Element)||!e.target.matches(":focus-visible"))return;
    const owner=targetFor(e.target);
    if(owner)scheduleTip(owner);
  });
  document.addEventListener("focusout",closeTip);
  document.addEventListener("close",e=>{
    if(e.target instanceof HTMLDialogElement&&(e.target.contains(current)||e.target.contains(popup)))closeTip();
  },true);
  document.addEventListener("pointerdown",e=>{if(e.target instanceof Node&&!popup.contains(e.target))closeTip();});
  document.addEventListener("keydown",e=>{if(e.key==="Escape")closeTip();});
  document.addEventListener("scroll",e=>{
    if(!current||relocate||!popup.matches(":popover-open")||!(e.target instanceof Node)||!e.target.contains(current))return;
    // Selecting a marker can scroll both the timeline and its inspector.
    relocate=requestAnimationFrame(()=>{
      relocate=0;
      if(!current?.isConnected||!(current.matches(":hover")||described?.matches(":focus-visible")))closeTip();
      else place(current);
    });
  },true);
  window.addEventListener("resize",closeTip);
  return {setTip,closeTip,scheduleTip};
})();
initProjectUI();bindTimingControls();bindEffects();bindInspector();bindCoverage();bindTraces();desktopControls.bind();refresh().then(desktopControls.resumeLanguage).catch(error); setInterval(poll,1500);
