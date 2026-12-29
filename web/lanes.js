"use strict";
let laneProject="", laneLayout=null, picked=new Set(), groupByFrame=new Map();
let pickedViews=new Map();
let tempBrace=null, activeExposure=[];
let cellRange=false;
let replacementCells=[];
let timingRows=new Set();
const replacementLane=ref=>laneLayout?.replacement_lanes?.[ref]??"edits";
const laneTitle=lane=>(tr("library.track")+" ")+(laneLayout.lanes.indexOf(lane)+1);
const overlays=new Map();
const overlayAt=(lane,index)=>overlays.get(lane)?.get(index);
const allCells=()=>[...track.children,...laneCells.children];
function visualRow(row){
  return row+[...timingRows].filter(index=>index<=row).length;
}
let laneGaps=[];
function rowTop(y){
  return "calc("+y+" * var(--lane-height) + var(--lane-offset-"+y+",0px))";
}
function applyLaneGaps(gaps){
  laneGaps=gaps;
  const matrix=track.closest(".timeline-matrix");
  let offset=0;
  const rows=gaps.map((gap,i)=>{
    offset+=gap;
    matrix.style.setProperty("--lane-offset-"+i,offset+"px");
    return "calc(var(--lane-height) + "+gap+"px)";
  }).join(" ");
  track.style.gridTemplateRows=laneCells.style.gridTemplateRows=rows;
  matrix.style.setProperty("--lane-rows",rows||"none");
  // Paint the same grid behind lane labels and pictures. The gap ends
  // one pixel before the pictures so its lower rule stays outside the cells.
  const lines=gaps.flatMap((gap,i)=>{
    const y=rowTop(i),bottom="calc("+y+" + var(--lane-height))";
    const stops=[];
    if(gap){
      const edge="calc("+y+" - 1px)";
      stops.push("var(--lane-gap-color) calc("+y+" - "+gap+"px) "+edge,
        "var(--lane-rule) "+edge+" "+y);
    }
    const last="calc("+bottom+" - 1px)";
    stops.push("transparent "+y+" "+last,"var(--lane-rule) "+last+" "+bottom);
    return stops;
  });
  matrix.style.setProperty("--lane-lines",lines.length?"linear-gradient(to bottom,"+lines.join(",")+")":"none");
}
function placeDraftLaneHeader(header){
  if(timingRows.has(Number(header.dataset.row))){
    const provisional=node("div","","lane-head timing-provisional");
    provisional.append(node("strong",tr("lanes.new_track")));
    header.before(provisional);
  }
}
function layoutTimingRows(rows){
  timingRows=rows;
  const count=laneLayout.lanes.length+rows.size;
  applyLaneGaps(Array(mode==="after"&&!el("laneAdd").parentElement.hidden?count:0).fill(0));
  for(const cell of allCells()){
    const row=Number(cell.dataset.row);
    if(Number.isInteger(row)&&row>=0)cell.style.gridRow=visualRow(row)+1;
  }
  for(const mark of el("editMarks").children){
    mark.style.top="calc("+rowTop(visualRow(Number(mark.dataset.row)))+" + 2px)";
  }
  for(const header of document.querySelectorAll(".timing-provisional"))header.remove();
  for(const header of document.querySelectorAll(".lane-head[data-row]"))placeDraftLaneHeader(header);
}

async function timelineEdit(op,fields={}){
  if(trial||disabledGroups.size)throw Error(tr("lanes.finish_the_preview_before_making_changes"));
  return mutate("timeline",{key:scene,op,...fields});
}
async function editPicked(op,delta){
  if(trial||disabledGroups.size||busyEdit)return;
  const selection=new Set(picked);
  if(op==="move")for(const ref of picked)for(const member of groupByFrame.get(ref)??[])selection.add(member);
  const lanes=laneLayout.lanes,project=scene;
  await timelineEdit(op,{frames:[...selection],delta});
  if(op==="move"&&scene===project){
    picked=new Set([...selection].map(ref=>{
      if(!ref.includes(":"))return ref;
      const [lane,key]=ref.split(":");
      const index=lanes.findIndex(id=>String(id)===lane);
      return lanes[index+delta]+":"+key;
    }));
    pickedViews.clear();
    paintPicked();
  }
}
function pickedMenu(button){
  if(!picked.has(button.dataset.ref))selectPicture(button);
  return ["hidePicked","showPicked","bindFrames","unbindFrames"].filter(id=>!el(id).disabled).map(id=>
    action(el(id).textContent,()=>{closeMenus();el(id).click();}));
}
function selectPicture(button,add=false,view="track"){
  focusProperties(null);
  const ref=button?.dataset.ref;
  if(!ref||button.hidden)return;
  if(cellRange){
    cellRange=false;tempBrace=null;localLoop=null;
    const n=Number(button.dataset.number??(Number(button.dataset.index)+1));
    setRange(n,n);renderBraces();
  }
  const members=add?[ref]:groupByFrame.get(ref)??[ref];
  const remove=add&&picked.has(ref);
  if(!add){picked.clear();pickedViews.clear();}
  for(const member of members){
    if(remove){picked.delete(member);pickedViews.delete(member);}
    else{picked.add(member);pickedViews.set(member,new Set([member===ref?view:"track"]));}
  }
  paintPicked();
}
function paintPicked(){
  const rows=[],hidden=new Set(laneLayout.hidden_cells);
  for(const b of allCells()){
    const on=picked.has(b.dataset.ref)&&!b.hidden&&b.style.visibility!=="hidden";
    b.classList.toggle("picked",on&&(pickedViews.get(b.dataset.ref)?.has("track")??true));
    if(on)rows.push(Number(b.dataset.row));
  }
  el("pickedCount").textContent=rows.length?(tr("lanes.selected_cells")+" ")+rows.length:"";
  updateDockContext();
  const compare=el("compareFrames");
  compare.classList.toggle("pair-ready",rows.length===2);
  compare.dataset.tip=rows.length===2?tr("lanes.compare_two_frames_in_the_order_you"):rows.length>2?tr("lanes.compare_first_and_last_selected_images"):tr("lanes.ctrl_click_two_images_or_compare_with");
  const readOnly=!!trial||!!disabledGroups.size;
  el("laneAdd").disabled=readOnly;
  el("bindFrames").disabled=readOnly||rows.length<2;
  el("unbindFrames").disabled=readOnly||![...picked].some(ref=>groupByFrame.has(ref));
  el("hidePicked").disabled=readOnly||![...picked].some(ref=>!hidden.has(ref));
  el("showPicked").disabled=readOnly||![...picked].some(ref=>hidden.has(ref));
  el("laneUp").disabled=readOnly||!rows.length||rows.includes(0);
  el("laneDown").disabled=readOnly||!rows.length||rows.includes(laneLayout.lanes.length-1);
  el("createTiming").disabled=!timingScope();
  markTimingPicked();
}
function pruneTimingSelection(){
  if(!pickedViews.size)return;
  const timingRefs=new Set([...timingPictures.values()].flatMap(entries=>entries.filter(entry=>!entry.disabled).map(entry=>entry.cell.dataset.ref)));
  let changed=false;
  for(const [ref,views] of pickedViews){
    if(!views.has("timing")||timingRefs.has(ref))continue;
    changed=true;
    if(views.has("track"))pickedViews.set(ref,new Set(["track"]));
    else{pickedViews.delete(ref);picked.delete(ref);}
  }
  if(!changed)return;
  if(!picked.size&&cellRange){
    cellRange=false;tempBrace=null;localLoop=null;
    const position=Math.max(1,selected+1);
    setRange(position,position);renderBraces();
  }
  paintPicked();
}
function timelineVisualRowAt(y,allowGaps=true){
  const bounds=track.getBoundingClientRect();
  if(!laneLayout.lanes.length)return -1;
  const h=(bounds.height-laneGaps.reduce((s,n)=>s+n,0))/Math.max(1,laneGaps.length);
  let edge=bounds.top;
  for(const [row,gap] of laneGaps.entries()){
    if(!allowGaps&&y<edge+gap)return -1;
    edge+=gap+h;
    if(y<edge)return row;
  }
  return laneGaps.length-1;
}
function laneRowAt(y){
  const physical=timelineVisualRowAt(y,false);
  if(physical<0)return -1;
  const row=laneLayout.lanes.findIndex((_,index)=>physical<=visualRow(index));
  return row<0?laneLayout.lanes.length-1:row;
}
function timelinePictures(index){
  const base=track.children[index],rows=new Map();
  if(!base?.dataset.ref)return [];
  for(const cell of [base,...[...overlays.values()].map(lane=>lane.get(index))]){
    if(!cell?.dataset.ref||cell.hidden||cell.style.visibility==="hidden")continue;
    rows.set(visualRow(Number(cell.dataset.row)),{picture:cell,cell,view:"track"});
  }
  for(const entry of timingPictures.get(index)??[])rows.set(entry.row,entry);
  return [...rows.entries()].sort(([a],[b])=>a-b).map(([row,entry])=>({...entry,row}));
}
function pickRectangle(first,last,startRow,endRow,previous,views){
  const left=Math.min(first,last),right=Math.max(first,last);
  const top=Math.min(startRow,endRow),bottom=Math.max(startRow,endRow);
  picked=new Set(previous);
  pickedViews=new Map(views);
  for(let i=left-1;i<right;i++){
    for(const {cell,row,view,disabled} of timelinePictures(i)){
      if(disabled||row<top||row>bottom)continue;
      const ref=cell.dataset.ref;
      picked.add(ref);
      pickedViews.set(ref,new Set([...(pickedViews.get(ref)??[]),view]));
    }
  }
  cellRange=true;
  startTempBrace(left,right);paintPicked();
}
function renderLanes(){
  resetFrameIndices();
  if(laneProject!==scene){laneProject=scene;picked.clear();pickedViews.clear();tempBrace=null;cellRange=false;}
  const editing=!!(state.slots[scene]||state.assemblies[scene])&&mode==="after";
  el("laneAdd").parentElement.hidden=!editing;
  const defaultLanes=[...new Set(projectParts(scene).map(p=>p.lane))];
  const defaultSources=defaultLanes.filter(Number.isInteger).sort((a,b)=>a-b);
  const defaultOthers=defaultLanes.filter(id=>typeof id==="string"&&id!=="edits").sort();
  laneLayout=state.timelines?.[scene]??{lanes:["edits",...defaultOthers,...(defaultSources.length?defaultSources:[1])],
    placements:{},groups:{},mute:[],solo:[]};
  const {lanes,placements,groups}=laneLayout;
  if(!editing)laneCells.replaceChildren();
  overlays.clear();
  groupByFrame=new Map();
  for(const members of Object.values(groups))for(const ref of members)groupByFrame.set(ref,members);
  const bases=new Map(projectParts(scene).map(p=>[p.key,p.lane]));
  const rowByLane=new Map(lanes.map((lane,i)=>[lane,i]));
  const refs=new Set(),hidden=new Set(laneLayout.hidden_cells);
  for(const [i,b] of Array.from(track.children).entries()){
    const {slot,position}=b.dataset,d=state.slots[slot];
    if(!d||!editing)continue;
    const ref=slot+"/"+d.meta.id+"/"+position;
    const row=rowByLane.get(placements[ref]??bases.get(slot)??1);
    b.dataset.ref=ref;b.dataset.row=String(row??-1);b.hidden=row===undefined;
    b.style.gridColumn=String(i+1);b.style.gridRow=String((row??0)+1);
    b.classList.toggle("cell-hidden",hidden.has(ref));
    if(!b.hidden)refs.add(ref);
  }
  updateLaneExposure();
  if(editing)renderLaneCells(refs,hidden);
  picked=new Set([...picked].filter(ref=>refs.has(ref)));
  paintPicked();
  renderTiming(true);
  renderEffects();
}
function updateLaneExposure(){
  activeExposure=[];
  const visible=new Map(sequence.map(({key,d})=>[key,new Set(d.plan.positions)]));
  const off=new Map(sequence.map(({key,d})=>[key,new Set(d.meta.lane_off)]));
  let next=0;
  for(const [index,cell] of Array.from(track.children).entries()){
    const {ref,slot,position}=cell.dataset;
    if(!ref)continue;
    const muted=off.get(slot)?.has(+position);
    activeExposure[index]=!muted&&visible.get(slot)?.has(+position)?next++:-1;
    cell.classList.toggle("lane-muted",!!muted);
  }
}
function renderLaneHeaders(labels){
  if(!laneLayout||el("laneAdd").parentElement.hidden)return;
  const headers=node("div","","lane-headers");
  for(const [row,lane] of laneLayout.lanes.entries()){
    const header=node("div","","lane-head");
    header.dataset.row=row;
    const title=laneTitle(lane);
    const select=menuAction(title,tr("lanes.track_properties"),()=>focusProperties("lane",lane));
    select.className="lane-select";
    header.append(select);
    const controls=node("div");
    for(const [op,text,tip] of [["mute","M",tr("inspector.mute")],["solo","S",tr("inspector.solo")],["delete","×",tr("lanes.delete")]]){
      const btn=action(text,()=>timelineEdit(op,{lane}));
      const label=tip+" / "+title.toLowerCase();
      btn.dataset.op=op;
      btn.dataset.tip=label;
      btn.setAttribute("aria-label",label);
      btn.disabled=!!trial||!!disabledGroups.size;
      if(op!=="delete")btn.setAttribute("aria-pressed",String(laneLayout[op].includes(lane)));
      controls.append(btn);
    }
    header.append(controls);headers.append(header);placeDraftLaneHeader(header);
  }
  labels.prepend(headers);
}
function clearTimelineSelection(){
  focusProperties(null);
  closeTimingSelection();
  if(tempBrace||localLoop?.frames)stop();
  tempBrace=null;localLoop=null;picked.clear();pickedViews.clear();cellRange=false;
  const first=Math.max(1,selected+1);
  setRange(first,first);paintPicked();renderBraces();
  if(el("historyScope").value==="range")journal();
}
function startTempBrace(a,b){
  focusProperties(null);
  setRange(a,b,true,a===b?[[a,b]]:null);
  tempBrace=[...range];
  renderBraces();
  if(el("historyScope").value==="range")journal();
}
function bindLaneControls(){
  el("laneAdd").onclick=()=>timelineEdit("add",{above:true})?.catch(error);
  for(const [id,op,delta] of [["bindFrames","group"],["unbindFrames","ungroup"],["laneUp","move",-1],["laneDown","move",1],["hidePicked","hide_cells"],["showPicked","show_cells"]]){
    el(id).onclick=()=>editPicked(op,delta)?.catch(error);
  }
  strip.addEventListener("click",ev=>{
    if(suppressClick)return;
    if(ev.target===track||ev.target===strip||ev.target===el("groupTrack")||ev.target.classList.contains("frame-row")){
      clearTimelineSelection();
      if(ev.target===track&&track.childElementCount)choose(frameAtPointer(ev.clientX));
    }
  });
}
