"use strict";

function points(t,forced=null) {
  const seg=sequence.find(s=>t<s.start+s.span-1e-8)||sequence.at(-1);
  if(!seg)return [];
  const {d,span,tail,seam,key}=seg;
  const local=Math.max(0,Math.min(t-seg.start,span));
  const pos=(tail?d.plan.duration-span:0)+local;
  const rawTime=seam ? (tail?d.meta.duration-span:0)+local :
    mode==="both"?originalTime(d,local):local;
  const src=forced??indexAt(d.meta.times,rawTime);
  const edit=forced!==null?(slotSources.get(forced)??forced):d.plan.indices[indexAt(d.plan.times,pos)]??0;
  const position=forced??d.plan.positions[indexAt(d.plan.times,pos)];
  return [{id:"before",i:src,key,raw:1},{id:"after",i:edit,key,raw:0,pos:position}].filter(p=>mode==="both"||mode===p.id);
}
function imageKey(p) {return state.media_revision+"/"+p.key+"/"+p.raw+"/"+p.i+"/"+(p.pos??p.i)+"/"+(p.layer??"");}
function frameUrl(p,width,timing=""){
  return previewUrl("/api/frame?"+new URLSearchParams({slot:p.key,i:p.i,pos:p.pos??p.i,raw:p.raw,w:width,media_rev:state.media_revision,
    ...(p.layer?{layer:p.layer}:{}),...(timing?{timing}:{})}));
}
function loadImage(p,detail=false) {
  const timing=timingFrameQuery(p);
  const key=(p.asset?"asset/"+p.asset+"/"+p.i:imageKey(p)+timing)+(detail?"/full":"/preview");
  if(!images.has(key)){
    const img=new Image();
    img.alt=(p.raw?(tr("frame_settings.source_frame")+" "):(tr("playback.output_frame")+" "))+(p.i+1);
    if(p.asset){
      const video=state.resources[p.asset]?.kind==="video";
      img.src=(video?"/api/asset-frame?":"/api/art?")+new URLSearchParams({id:p.asset,i:p.i});
    }else img.src=frameUrl(p,detail?0:460,timing);
    if(detail && images.size>12)for(const k of images.keys())if(k.endsWith("/full")){images.delete(k);break;}
    const promise=img.decode().then(()=>img).catch(err=>{if(images.get(key)===promise) images.delete(key);throw err;});
    images.set(key,promise);
  }
  return images.get(key);
}
function topTimelinePicture(index){
  const base=track.children[index];
  if(!base||timelineExposure(index)<0)return null;
  if(mode!=="after"||!base.dataset.ref)return base;
  const timed=timingColumns.get(index);
  const layers=timelineLayers.get(index);
  for(const [row,lane] of laneLayout.lanes.entries()){
    const overlay=overlayAt(lane,index);
    if(timed?.picture&&row>=timed.lane)return timed.picture;
    if(overlay&&!overlay.hidden&&!overlay.matches(".cell-hidden,.lane-muted")&&
       (!layers||layers.some(l=>l.id===lane&&l.contributes)))return overlay;
    if(row===Number(base.dataset.row)&&!base.hidden&&!base.matches(".cell-hidden,.lane-muted,.omitted")&&
       (!layers||layers.some(l=>l.id==="base"&&l.contributes)))return base;
  }
  return timed?.picture??null;
}
let inspectingMarks=null;
function paintFrameCursor(){
  el("compareFrames").disabled=selected<0||!track.children[selected]?.dataset.slot;
  const line=el("timelineCursor");
  line.hidden=selected<0;
  if(selected>=0)line.style.setProperty("--cursor-index",selected);
  const picture=topTimelinePicture(selected);
  if(picture!==outputCell){
    outputCell?.classList.remove("frame-preview-output");outputCell=picture;
    outputCell?.classList.add("frame-preview-output");
  }
  const revealed=inspectedCell&&timelinePictures(selected).find(entry=>entry.picture===inspectedCell);
  const eye=el("inspectedEye");
  const marks=revealed&&markCache.get(selected+"/"+revealed.cell.dataset.row)?.stack;
  const next=marks&&visualRow(+marks.dataset.row)===revealed.row?marks:null;
  if(inspectingMarks!==next){
    inspectingMarks?.classList.remove("inspecting");
    next?.classList.add("inspecting");
    inspectingMarks=next;
  }
  eye.hidden=!revealed;
  if(revealed){
    inspectedCell.classList.add("frame-preview-inspected");
    eye.style.setProperty("--inspect-index",selected);
    eye.style.top="calc("+rowTop(revealed.row)+" + 2px)";
  }
}
function clickTimelineCell(event,cell,index,view="track"){
  if(event.shiftKey&&mode==="after"){choose(index,{picture:cell,cell});return;}
  if((state.slots[scene]||state.assemblies[scene])&&!trial){
    if(event.ctrlKey||event.metaKey)selectPicture(cell,true,view);
    anchor=index+1;
    if(!tempBrace)setRange(anchor,anchor);
  }
  choose(index);
}
function inspectionPoint(cell,index){
  const base=track.children[index],{slot,position,ref}=base.dataset;
  if(!ref)return null;
  const pos=Number(position),row=Number(cell.dataset.row),lane=laneLayout.lanes[row];
  const patch=cell===base?null:laneLayout.patches?.[lane]?.[ref];
  if(patch)return {id:"after",key:slot,asset:patch.image,i:patch.source_frame??0,pos};
  const source=cell===base?pos:Number(cell.dataset.source)-1;
  return {id:"after",key:slot,i:source,raw:0,layer:cell===base?"base":"edits",pos};
}
async function show(t,forced=null,{follow=true,detail=!running,column=null,inspection=null,timing=null,blank=false}={}) {
  cursor=Math.min(Math.max(0,t),Math.max(0,total-.00001));
  const cell=forced!=null?assemblyCells[forced]:null;
  const p=inspection?[inspection]:cell?[{id:"after",key:cell.seg.key,i:cell.source,raw:0,pos:cell.pos}]:points(cursor,forced);
  if(timing)for(const point of p)point.timing=timing;
  const d=state.slots[scene];
  const step=indexAt(frameTimes,cursor);
  const output=d&&p.length?(forced??(mode==="before"?p[0].i:d.plan.positions[indexAt(d.plan.times,cursor)])):frameTimes.length?(forced??playbackCells[step]??step):-1;
  const i=column??outputColumn(output);
  const moved=i!==selected||output!==selectedOutput;
  if(moved){
    selectedOutput=output;
    mainRail.select(i,follow);
    selected=i;
    if(!running&&el("historyScope").value==="range")journal();
    motionVerdict();
  }
  if(!running&&!trial&&mode==="after"&&i>=0&&!tempBrace&&!cellRange&&range[0]===range[1]&&range[0]!==i+1){
    anchor=i+1;range=[anchor,anchor];
    el("rangeFrom").value=el("rangeTo").value=anchor;
  }
  if(!inspection&&inspectedCell){inspectedCell.classList.remove("frame-preview-inspected");inspectedCell=null;}
  if(moved||inspection||!running)markerPanel.position();
  paintFrameCursor();
  showEffectValues(output,inspection);
  traceCursor(output);
  clearCoverage();
  updateDockContext();
  const outputs=mode==="after"&&i>=0?drawingOutputs(i):[];
  const repeat=outputs.length>1;
  const suffix=repeat||i!==output?(" "+tr("frame_settings.output")+" ")+(output+1):"";
  el("position").textContent=frameTimes.length?(tr("studio.frame")+" ")+(i+1)+" / "+track.childElementCount+suffix:tr("playback.no_frames");
  el("prevFrame").disabled=el("nextFrame").disabled=!repeat&&stepIndex(-1)<0;
  el("clock").textContent=sec(cursor)+" / "+sec(total);
  const version=++paint;
  const silent=!inspection&&(blank||mode==="after"&&(exposureAtCell(output)<0||
    track.children[output]?.classList.contains("lane-muted")));
  el("screen").classList.toggle("lane-blank",!!silent);
  if(silent){el("after").lastElementChild.textContent=blank?tr("playback.frame_skipped_in_edit"):tr("playback.empty_on_active_tracks");drawVectors();return;}
  let imgs;
  try{
    imgs=await Promise.all(p.map(v=>loadImage(v,detail)));
  }catch(err){
    // The server can invalidate the frame before the edit response reaches the browser.
    if(version===paint&&busyEdit)await busyEdit;
    if(version!==paint)return;
    throw err;
  }
  if(version!==paint) return;
  p.forEach((v,part)=>{
    const f=el(v.id);
    if(f.firstElementChild!==imgs[part]) f.firstElementChild.replaceWith(imgs[part]);
    const hidden=forced!==null && track.children[forced]?.classList.contains("omitted");
    const label=hidden&&exposureAtCell(forced)>=0?(tr("playback.frame_replacement")+" ")+(forced+1):hidden?tr("playback.hidden_frame"):v.raw?tr("comparison_view.source"):tr("timing.result");
    f.lastElementChild.textContent=inspection?(tr("playback.selected_cell_preview")+" ")+sourceLabel(v.key,Number(track.children[i].dataset.position)):
      label+" / "+names[v.key]+(tr("playback.source_frame")+" ")+sourceLabel(v.key,v.i,"");
  });
  drawVectors();
}

async function play(){
  if(running){stop();await show(cursor);return;}
  if(!total)return;
  if(tempBrace&&!trial&&mode==="after"&&!localLoop?.frames){
    const [a,b]=tempBrace,n=track.childElementCount;
    return repeatGroup(a<=b?[[a,b]]:[[a,n],[1,b]],spanName(a,b));
  }
  const ticket=++generation;running=true;el("play").textContent=tr("layer.pause");
  clearCoverage();
  const info=el("playInfo");
  info.textContent=tr("playback.preparing_clip");
  const todo=new Map();
  const group=localLoop?.frames?localLoop:null;
  const subset=group?.frames;
  const times=subset?subset.map(j=>frameTimes[j]):frameTimes;
  for(const t of times) for(const p of points(t)) todo.set(imageKey(p),p);
  const queue=[...todo.values()];
  async function worker(){while(queue.length&&generation===ticket)await loadImage(queue.pop());}
  try{await Promise.all(Array.from({length:6},worker));}catch(err){if(ticket===generation){stop();throw err;}return;}
  if(ticket!==generation)return;
  info.textContent=group?(tr("playback.group_repeat")+" ")+displayLabel(group.name):tr("playback.muted_preview");
  const start=performance.now(),from=cursor;
  const current=group?.frames.indexOf(indexAt(frameTimes,from))??-1;
  const offset=current<0?0:group.times[current]+from-frameTimes[group.frames[current]];
  function tick(now){
    if(ticket!==generation)return;
    const pause=sequence[0]?.seam ? .45 : 0;
    const elapsed=Math.max(0,now-start)/1000;
    let t;
    if(group){
      const clock=(offset+elapsed)%group.length;
      const j=indexAt(group.times,clock);
      t=frameTimes[group.frames[j]]+clock-group.times[j];
    }else if(localLoop)t=(localLoop.start+((from-localLoop.start+total)%total+elapsed)%localLoop.length)%total;
    else t=(from+elapsed)%(total+pause);
    el("interlude").hidden=t<total;
    if(t<total)show(t).catch(err=>{stop();error(err);});
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}
