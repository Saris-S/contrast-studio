"use strict";

let timingDraft=null, timingDrag=null;
const timingFrameStates=new Map();
const timingColumns=new Map(),timingPlaybackColumns=new Map();
const timingPictures=new Map();
let timingMarksKey="";
const timingStrip=()=>el("timingTrack");
const exposureBudget=d=>d.pin-d.first-(d.last<d.pin-1?1:0);
const timingEnd=d=>d.first+d.drawings.length-1;
const timingSpeed=d=>d.drawings.length>1?Math.round(100*(d.last-d.first)/(d.drawings.length-1)):"";

function chooseDrawings(first,last,count){
  if(count===1)return [last];
  return Array.from({length:count},(_,i)=>Math.round(first+(last-first)*i/(count-1)));
}
function timingIndex(clip,source){
  return frameIndex(clip+"/"+source);
}
function timingRequest(d){
  return {key:d.key,id:d.id,lane:d.lane,clip:d.clip,first:d.first,last:d.last,pin:d.pin,drawings:d.drawings};
}
function timingFrameQuery(p){
  const draft=mode==="after"&&!trial&&!disabledGroups.size&&timingDraft?.dirty&&timingDraft.rev===state.revision?timingRequest(timingDraft):null;
  const d=p.timing??draft,pos=p.pos??p.i;
  if(d&&d.key===scene&&!p.raw&&!p.layer&&p.key===d.clip.split("/")[0]&&pos>=d.first&&pos<d.pin){
    return JSON.stringify(d);
  }
  return "";
}
function timingNotice(message=""){el("timingStatus").textContent=message;}

function timingScope(){
  if(mode!=="after"||trial||disabledGroups.size)return null;
  const cells=allCells().filter(b=>picked.has(b.dataset.ref)&&!b.hidden);
  const rows=new Set(cells.map(b=>Number(b.dataset.row)));
  if(rows.size!==1)return null;
  const refs=cells.map(b=>b.dataset.ref.split(":").at(-1));
  const clip=refs[0].slice(0,refs[0].lastIndexOf("/"));
  if(!refs.every(ref=>ref.startsWith(clip+"/")))return null;
  const indices=[...new Set(refs.map(ref=>Number(ref.split("/").at(-1))))].sort((a,b)=>a-b);
  if(indices.length<2||indices.at(-1)-indices[0]+1!==indices.length)return null;
  const lane=laneLayout.lanes[[...rows][0]];
  const first=indices[0],last=indices.at(-1);
  if(timingIndex(clip,first)<0||timingIndex(clip,last)<0)return null;
  return {key:scene,lane,clip,first,last};
}
function timingLimit(d){
  const [slot]=d.clip.split("/");
  const data=state.slots[slot];
  if(!data)return d.last+1;
  const exposed=new Set(data.plan.positions),hidden=new Set(laneLayout.hidden_cells);
  const baseLane=projectParts(scene).find(p=>p.key===slot)?.lane??1;
  const patches=laneLayout.patches?.[d.lane]??{};
  let end=d.last+1;
  while(end<data.meta.count){
    const ref=d.clip+"/"+end;
    const base=exposed.has(end)&&(laneLayout.placements[ref]??baseLane)===d.lane&&!hidden.has(ref);
    const patch=exposed.has(end)&&patches[ref]&&!hidden.has(d.lane+":"+ref);
    if(!base&&!patch)break;
    end++;
  }
  const next=Object.entries(laneLayout.timing_groups??{}).filter(([id,g])=>
    id!==d.id&&g.clip===d.clip&&g.lane===d.lane&&g.first>d.last).map(([,g])=>g.first);
  return Math.min(end,...next);
}
function beginTiming(){
  const d=timingScope();
  if(!d)return;
  d.pin=Math.min(timingLimit(d),d.last+8);
  d.drawings=chooseDrawings(d.first,d.last,d.last-d.first+1);
  activateTiming(d);
  focusProperties("timing");
}
function timingDraftFor(d){
  return {...d,drawings:[...d.drawings],initialDrawings:d.drawings.join(","),initialPin:d.pin,
    dirty:false,delta:0,rev:state.revision};
}
function activateTiming(d){
  timingDraft=timingDraftFor(d);
  timingNotice();
  renderTiming();
}
function timingChanged(d){
  d.dirty=d.pin!==d.initialPin||d.drawings.join(",")!==d.initialDrawings;
}
function closeTimingSelection(){
  if(!timingDraft)return;
  timingDraft=null;timingNotice();renderTiming();
}
// Keep the same rounding and pin boundary as timing.mapping in the renderer.
function timingSequence(d){
  const frames=[...d.drawings],end=timingEnd(d);
  for(let pos=end+1;pos<d.pin;pos++){
    frames.push(Math.min(d.pin-1,Math.round(d.last+(pos-end)*(d.pin-d.last)/(d.pin-end))));
  }
  return frames;
}
function timingDistribution(d,start){
  const positions=new Map();
  for(const [offset,frame] of d.drawings.entries()){
    if(!positions.has(frame))positions.set(frame,[]);
    positions.get(frame).push(start+offset);
  }
  return positions;
}
function resizeTiming(d,count){
  const length=Math.max(1,Math.min(exposureBudget(d),Math.round(count)));
  if(!Number.isFinite(length)||d.drawings.length===length)return false;
  d.drawings=chooseDrawings(d.first,d.last,length);
  d.delta=0;timingChanged(d);
  return true;
}
function updateTiming(count){
  if(!timingDraft||!resizeTiming(timingDraft,count))return;
  timingNotice();renderTiming();
}
function adjustDrawing(d,source,direction){
  if(source===d.last||d.enabled===false)return false;
  if(direction>0&&d.drawings.length>=exposureBudget(d))return false;
  if(direction<0&&!d.drawings.includes(source))return false;
  if(direction>0)d.drawings=[...d.drawings,source].sort((a,b)=>a-b);
  else d.drawings.splice(d.drawings.indexOf(source),1);
  d.delta+=direction;timingChanged(d);
  return true;
}
function timingDrawingButton(d,i,repetitions,change){
  const edge=i===d.last;
  const label=edge?"🔒":repetitions>1?"− ×"+repetitions:repetitions?"−":"+";
  const tip=edge?tr("timing.last_frame_pinned"):repetitions?tr("timing.remove_one_exposure"):tr("timing.restore_image");
  const button=menuAction(label,tip,()=>change(i,repetitions?-1:1));
  button.disabled=edge||d.enabled===false;
  if(!edge)button.className=repetitions?"timing-skip":"timing-keep";
  if((d.delta>0&&repetitions||d.delta<0&&!repetitions)&&!edge)button.classList.add("timing-swap");
  return button;
}
function changeDrawing(source,direction){
  const d=timingDraft;
  if(!d)return;
  if(!adjustDrawing(d,source,direction)){
    timingNotice(tr("timing.no_space_before_pinned_position_remove_an"));
    return;
  }
  timingNotice(d.delta>0?tr("timing.image_added_click_a_red_minus_to"):
    d.delta<0?tr("timing.image_removed_click_a_green_plus_to"):"");
  renderTiming();
}
async function applyTiming(d=timingDraft){
  if(!d?.dirty||busyEdit)return;
  if(d.rev!==state.revision)throw Error(tr("timing.the_edit_changed_reopen_the_bracket"));
  await timelineEdit("timing",timingRequest(d));
  const id=Object.entries(laneLayout.timing_groups??{}).find(([id,g])=>
    id===d.id||g.clip===d.clip&&g.lane===d.lane&&g.first===d.first)?.[0];
  if(id)activateTiming({...laneLayout.timing_groups[id],key:scene,id});
}
async function setTimingEnabled(d){
  if(busyEdit||timingDraft?.dirty)return;
  await timelineEdit("set_timing_enabled",{id:d.id,enabled:d.enabled===false});
}
function placeTiming(element,start,end,count){
  element.style.left=(100*start/count)+"%";
  element.style.width=(100*Math.max(1,end-start+1)/count)+"%";
}
function timingBracket(d,start,count,active){
  const end=start+Math.max(d.last-d.first,d.drawings.length-1);
  const bracket=node("div","","timing-brace");
  bracket.dataset.effect="timing:"+(d.id??d.clip);
  bracket.classList.toggle("timing-draft",Boolean(d.dirty||!d.id));
  bracket.classList.toggle("timing-active",active);
  const enabled=d.enabled!==false;
  bracket.classList.toggle("timing-disabled",!enabled);
  placeTiming(bracket,start,end,count);
  const [slot]=d.clip.split("/");
  const rate=state.slots[slot].plan.rate;
  const summary=action("",()=>{
    if(timingDraft?.dirty){timingNotice(tr("timing.apply_the_current_timing_or_discard_the"));return;}
    if(active){
      focusProperties(null);
      closeTimingSelection();
      return;
    }
    activateTiming({...d,key:scene});
    showGroupProperties("timing");
  });
  summary.className="timing-summary";
  const speed=timingSpeed(d),duration=sec(d.drawings.length/rate);
  const timingTip={title:tr("timing.timing"),icon:"M3 18a10 10 0 1 1 18 0M12 15l5-7M6 14h1m0-5 1 1m4-4v1m5 7h1",state:!enabled?tr("inspector.disabled"):d.dirty?tr("inspector.draft"):"",
    fields:[...(speed===""?[]:[[tr("inspector.speed"),speed+"%"]]),[tr("timeline.frames"),(d.last-d.first+1)+" → "+d.drawings.length],[tr("timing.duration"),duration]],
    footer:active?tr("timing.deselect_timing_group"):tr("timing.show_timing_group_properties")};
  setTip(bracket,timingTip);
  setTip(summary,timingTip);
  summary.setAttribute("aria-expanded",String(active));
  if(speed!=="")summary.append(node("span",speed+"%"));
  summary.append(node("span",(d.last-d.first+1)+" → "+d.drawings.length+(" "+tr("inspector.frames"))),node("span",duration));
  const gear=menuAction("⚙",(tr("timing.timing_settings_2")+" ")+laneTitle(d.lane),()=>{
    if(!active&&timingDraft?.dirty){
      timingNotice(tr("timing.apply_current_timing_or_clear_the_selection"));return;
    }
    openTimingDialog(active?d:{...d,key:scene},gear);
  });
  gear.className="timing-gear";
  gear.dataset.tipTitle=tr("timing.timing");
  gear.dataset.tip=tr("timing.edit_speed_and_frame_sequence");
  gear.setAttribute("aria-haspopup","dialog");
  gear.setAttribute("aria-controls","timingDialog");
  if(d.id){
    const tip=enabled?tr("timing.disable_timing"):tr("timing.enable_timing");
    const toggle=menuAction("⏻",tip,()=>setTimingEnabled(d));
    toggle.className="timing-toggle";
    toggle.setAttribute("aria-label",tip);
    toggle.setAttribute("aria-pressed",String(enabled));
    toggle.disabled=!!timingDraft?.dirty;
    bracket.append(toggle);
  }
  bracket.append(gear,summary);
  bracket.onclick=e=>{if(e.target===bracket)summary.click();};
  if(active&&d.history)bracket.append(d.history.bar);
  if(active&&d.dirty){
    const confirm=menuAction("✓",tr("timing.apply_timing_and_shift"),()=>applyTiming().catch(error));
    confirm.className="timing-check";confirm.disabled=d.rev!==state.revision;
    bracket.append(confirm);
  }
  return bracket;
}

function timingLink(d,start,total,id){
  const from=start+d.last-d.first;
  const to=start+d.drawings.length-1;
  const svgNode=(name,attrs={})=>{
    const element=document.createElementNS("http://www.w3.org/2000/svg",name);
    for(const [key,value] of Object.entries(attrs))element.setAttribute(key,value);
    return element;
  };
  const svg=svgNode("svg",{class:"timing-link","aria-hidden":"true"});
  svg.dataset.from=(from+.5)/total;
  svg.dataset.to=(to+.5)/total;
  svg.dataset.columns=total;
  const markerId="timing-arrowhead-"+id;
  const defs=svgNode("defs");
  const marker=svgNode("marker",{id:markerId,markerWidth:9,markerHeight:9,
    refX:8,refY:4.5,orient:"auto",markerUnits:"userSpaceOnUse"});
  marker.append(svgNode("path",{d:"M0 0 L9 4.5 L0 9 L2.4 4.5 Z",fill:"#ff5b61"}));
  defs.append(marker);
  svg.append(defs,svgNode("path",{class:"timing-curve",fill:"none",
    stroke:"#ff5b61","stroke-width":2.5,"stroke-linecap":"round","stroke-dasharray":"5 4","marker-end":"url(#"+markerId+")"}));
  return svg;
}

function timingArrow(d,start,total,active){
  const svg=timingLink(d,start,total,d.id??"draft");
  const handle=menuAction("",tr("timing.drag_group_end_along_the_timeline"),()=>{
    if(!active)activateTiming({...d,key:scene});
  });
  handle.className="timing-arrow";
  handle.disabled=d.enabled===false;
  handle.style.left=100*Number(svg.dataset.to)+"%";
  handle.onpointerdown=event=>{
    if(event.button!==0||handle.disabled)return;
    event.preventDefault();event.stopPropagation();
    timingDrag={id:event.pointerId,start};
    if(!active)activateTiming({...d,key:scene});
  };
  return [svg,handle];
}

function layoutTimingLink(svg,row,handle=null){
  const {width,height}=svg.getBoundingClientRect();
  if(!width||!height)return;
  const from=Number(svg.dataset.from)*width,to=Number(svg.dataset.to)*width;
  const h=row.getBoundingClientRect().height;
  const seam=height/2,first=h/2,last=height-h/2;
  if(handle)handle.style.top=last+"px";
  const numberHeight=parseFloat(getComputedStyle(svg).getPropertyValue("--timing-number-height"));
  const aboveNumber=h-numberHeight-2;
  const cellWidth=width/Number(svg.dataset.columns);
  const gutter=from+(Math.sign(to-from)||-1)*cellWidth/2;
  const direction=Math.sign(to-gutter),distance=Math.abs(to-gutter);
  const shoulder=Math.min(20,(aboveNumber-first)/2);
  const join=Math.min(8,distance/5),turn=Math.min(24,distance*.6,height/7);
  // Cross the row of frame numbers along a cell boundary.
  const path="M "+from+" "+first+" C "+from+" "+(first+shoulder)+" "+gutter+" "+(aboveNumber-shoulder)+" "+gutter+" "+aboveNumber+
    " V "+(seam-join)+" Q "+gutter+" "+seam+" "+(gutter+direction*join)+" "+seam+
    " H "+(to-direction*turn)+" Q "+to+" "+seam+" "+to+" "+(seam+turn)+" V "+last;
  svg.lastElementChild.setAttribute("d",path);
}

function updateTimingLinks(){
  for(const svg of timingStrip().querySelectorAll(".timing-link")){
    layoutTimingLink(svg,svg.parentElement.querySelector(".timing-originals"),svg.nextElementSibling);
  }
}

function timingImage(d,source,frameIndex,key,previousImages){
  const cell=overlayAt(d.lane,frameIndex)??track.children[frameIndex];
  const original=cell?.querySelector("img");
  const previous=previousImages.get(key);
  const thumb=previous&&previous.src===original?.src?previous:original?.cloneNode();
  const picture=node("div","","timing-picture");
  picture.dataset.source=source;
  picture.dataset.index=frameIndex;
  picture.dataset.thumbKey=key;
  if(thumb)picture.append(thumb);
  const label=track.children[frameIndex]?.querySelector(".frame-number")?.textContent??String(source+1);
  picture.append(node("span",label,"timing-number"));
  return picture;
}

function timingSourceRow(d,start){
  const target=laneLayout.lanes.indexOf(d.lane);
  if(d.source_lane!==undefined)return laneLayout.lanes.indexOf(d.source_lane);
  const above=target-1;
  if(above<0)return -1;
  const lane=laneLayout.lanes[above];
  for(let i=0;i<=d.last-d.first;i++){
    const index=start+i;
    if(overlayAt(lane,index)||Number(track.children[index]?.dataset.row)===above)return -1;
  }
  return above;
}

function registerTimingColumn(index,picture,lane,outputs,d){
  const persisted=state.slots[d.clip.split("/")[0]]?.exposures?.[+track.children[index].dataset.position];
  if(!d.dirty&&persisted?.lane===d.lane)outputs=persisted.positions.map(pos=>pos+index-(+track.children[index].dataset.position));
  if(!timingColumns.has(index)||lane<timingColumns.get(index).lane){
    timingColumns.set(index,{picture,lane,outputs,draft:d.dirty?d:null});
  }
  for(const pos of outputs){
    if(!timingPlaybackColumns.has(pos)||lane<timingPlaybackColumns.get(pos).lane)timingPlaybackColumns.set(pos,{index,lane});
  }
}

function timingPair(d,start,count,active,previousImages,sourceRow){
  const pair=node("div","","timing-pair");
  const lane=laneLayout.lanes.indexOf(d.lane);
  const enabled=d.enabled!==false;
  const y=sourceRow<0?visualRow(lane)-1:visualRow(sourceRow),target=visualRow(lane);
  pair.style.top=rowTop(y);
  pair.style.height="calc("+rowTop(target)+" - "+rowTop(y)+" + var(--lane-height))";
  pair.dataset.sourceRow=sourceRow;
  pair.dataset.targetRow=lane;
  pair.setAttribute("role","group");
  pair.setAttribute("aria-label",(tr("inspector.timing")+" ")+laneTitle(d.lane));
  const muted=laneLayout.mute.includes(d.lane)||laneLayout.solo.length>0&&!laneLayout.solo.includes(d.lane);
  pair.classList.toggle("lane-muted",muted);
  pair.classList.toggle("timing-active",active);
  pair.classList.toggle("timing-disabled",!enabled);
  pair.classList.toggle("timing-draft",Boolean(d.dirty||!d.id));
  const originals=node("div","","timing-originals");
  originals.onclick=event=>{
    if(event.target.closest("button"))return;
    const picture=event.target.closest(".timing-picture");
    if(!picture)return;
    const index=Number(picture.dataset.index),cell=overlayAt(d.lane,index)??track.children[index];
    if(event.shiftKey){choose(index,{picture,cell});return;}
    if(!enabled){
      if(!event.ctrlKey&&!event.metaKey)choose(index);
      return;
    }
    if(!active)activateTiming({...d,key:scene});
    clickTimelineCell(event,cell,index,"timing");
  };
  const sourceCount=d.last-d.first+1;
  placeTiming(originals,start,start+sourceCount-1,count);
  originals.style.gridTemplateColumns="repeat("+sourceCount+",minmax(0,1fr))";
  const distribution=timingDistribution(d,start);
  const states=timingFrameStates.get(lane)??new Map();
  timingFrameStates.set(lane,states);
  const covers=enabled&&!muted&&(d.id||d.dirty);
  const key=d.clip+"/"+d.lane+"/"+d.first;
  for(let i=d.first;i<=d.last;i++){
    const outputs=distribution.get(i)??[],repetitions=outputs.length;
    const index=start+i-d.first;
    const picture=timingImage(d,i,index,key+"/source/"+i,previousImages);
    const cell=overlayAt(d.lane,index)??track.children[index];
    if(cell?.dataset.ref&&picture.querySelector("img")){
      const entries=timingPictures.get(index)??[];
      entries.push({picture,cell,sourceLane:laneLayout.lanes[sourceRow],row:sourceRow<0?visualRow(lane)-1:visualRow(sourceRow),view:"timing",disabled:!enabled});
      timingPictures.set(index,entries);
    }
    picture.classList.toggle("timing-omitted",!repetitions);
    if(covers){
      states.set(index,d.dirty?tr("timing.source_image_covered_in_timing_preview"):tr("timing.source_image_covered_by_timing"));
      registerTimingColumn(index,picture,lane,outputs,d);
    }
    if(active)picture.append(timingDrawingButton(d,i,repetitions,changeDrawing));
    originals.append(picture);
  }
  if(covers){
    const end=timingEnd(d),tail=new Map();
    const sequence=timingSequence(d);
    for(let output=end+1;output<d.pin;output++){
      const source=sequence[output-d.first];
      const index=start+source-d.first;
      if(!tail.has(index))tail.set(index,[]);
      tail.get(index).push(start+output-d.first);
    }
    for(let source=d.last+1;source<d.pin;source++){
      const index=start+source-d.first;
      registerTimingColumn(index,null,lane,tail.get(index)??[],d);
    }
    const last=start+d.last-d.first;
    for(const pos of tail.get(last)??[]){
      if(!timingPlaybackColumns.has(pos)||lane<timingPlaybackColumns.get(pos).lane)timingPlaybackColumns.set(pos,{index:last,lane});
    }
  }
  pair.append(originals,...timingArrow(d,start,count,active));
  return pair;
}

function markTimingPicked(){
  for(const pair of timingStrip().querySelectorAll(".timing-pair:not(.timing-disabled)")){
    const lane=laneLayout.lanes[Number(pair.dataset.targetRow)];
    for(const picture of pair.querySelectorAll(".timing-picture")){
      const index=Number(picture.dataset.index);
      const cell=overlayAt(lane,index)??track.children[index];
      picture.classList.toggle("picked",picked.has(cell?.dataset.ref)&&!!pickedViews.get(cell.dataset.ref)?.has("timing"));
    }
  }
}

function refreshTimingMarks(key,force){
  if(force||timingMarksKey!==key)renderFrameMarks();
  timingMarksKey=key;
}

function renderTiming(forceMarks=false){
  const strip=timingStrip();
  if(!strip)return;
  if(timingDraft?.key!==scene){timingDraft=null;timingNotice();}
  if(timingDraft&&!timingDraft.dirty&&timingDraft.rev!==state.revision){
    const stored=laneLayout.timing_groups?.[timingDraft.id];
    timingDraft=stored?timingDraftFor({...stored,key:scene,id:timingDraft.id}):null;
  }
  const count=track.childElementCount;
  const editable=Boolean(count&&mode==="after"&&!trial&&!disabledGroups.size);
  const d=editable?timingDraft:null;
  if(document.body._history?.draft!==d)document.body._history?.dispose();
  if(d&&!d.history?.bar.isConnected){
    const history=bindDraftHistory(document.body,null,
      ()=>({drawings:d.drawings,pin:d.pin,delta:d.delta}),value=>{
        Object.assign(d,value);timingChanged(d);timingNotice();renderTiming();
      },()=>busyEdit||d.enabled===false);
    history.draft=d;
    Object.defineProperty(d,"history",{value:history,configurable:true});
  }
  if(d)d.history.record(tr("timing_dialog.timing"));
  el("createTiming").disabled=!editable||!timingScope();
  const previousImages=new Map([...strip.querySelectorAll("[data-thumb-key] img")].map(img=>[img.parentElement.dataset.thumbKey,img]));
  strip.replaceChildren();
  timingFrameStates.clear();
  timingColumns.clear();timingPlaybackColumns.clear();timingPictures.clear();
  const headings=el("timingHeadings");
  headings.replaceChildren();
  if(!editable){
    strip.hidden=true;layoutTimingRows(new Set());refreshTimingMarks("",forceMarks);paintFrameCursor();return;
  }
  const stored=Object.entries(laneLayout.timing_groups??{}).filter(([,g])=>laneLayout.lanes.includes(g.lane));
  const shown=stored.filter(([id])=>id!==d?.id).map(([id,g])=>({...g,id}));
  if(d)shown.push(d);
  const visible=shown.map(g=>[g,timingIndex(g.clip,g.first)]).filter(([g,start])=>start>=0&&laneLayout.lanes.includes(g.lane))
    .map(([g,start])=>[g,start,timingSourceRow(g,start)]);
  const enabled=visible.filter(([g])=>g.enabled!==false);
  const pending=new Set(visible.filter(([, , row])=>row<0).map(([g])=>laneLayout.lanes.indexOf(g.lane)));
  layoutTimingRows(pending);
  strip.hidden=!visible.length;
  strip.style.width=track.style.width;
  for(const [g,start,row] of visible){
    const sourceRow=pending.has(laneLayout.lanes.indexOf(g.lane))?-1:row;
    const lane=visualRow(laneLayout.lanes.indexOf(g.lane));
    const bracket=timingBracket(g,start,count,g===d);
    bracket.dataset.row=sourceRow<0?lane-1:visualRow(sourceRow);
    bracket.dataset.target=lane;
    bracket.dataset.start=start;
    bracket.dataset.end=start+Math.max(g.last-g.first+1,g.drawings.length);
    headings.append(bracket);
    strip.append(timingPair(g,start,count,g===d,previousImages,sourceRow));
  }
  const marksKey=enabled.map(([g,start])=>[g.lane,start,g.last-g.first,!!g.id,!!g.dirty].join(":")).sort().join("|");
  refreshTimingMarks(marksKey,forceMarks);
  pruneTimingSelection();
  renderEffectOutlines();
  markTimingPicked();paintFrameCursor();
  if(selected>=0)updateDockContext();
  updateTimingLinks();
  alignEffectGuides();
}

function bindTimingControls(){
el("createTiming").onclick=beginTiming;
window.addEventListener("pointermove",event=>{
  if(event.pointerId!==timingDrag?.id)return;
  updateTiming(frameAtPointer(event.clientX)-timingDrag.start+1);
});
function releaseTiming(event){if(timingDrag?.id===event.pointerId)timingDrag=null;}
window.addEventListener("pointerup",releaseTiming);
window.addEventListener("pointercancel",releaseTiming);
}
