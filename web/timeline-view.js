"use strict";

const thumbKeys=new WeakMap();
function sourceThumbKey(clip,pos,slot,assembly){
  if(!clip||mode!=="after"||trial||disabledGroups.size)return null;
  const r=clip.recipe;
  const label=sourceLabel(slot,pos,assembly?undefined:"");
  return JSON.stringify([slot,clip.meta.id,pos,label,r.grades,r.match_rgb?.[pos],r.region_grades?.[pos],
    r.tone_curves?.[pos],!!(r.art_frames?.[pos]||r.repairs[pos])]);
}
function buildTimeline() {
  const assembly=state.assemblies?.[scene];
  const parts=assembly?projectParts(scene):scene.split(",").map(key=>({key,lane:1}));
  const keys=parts.map(p=>p.key);
  total=0;sequence=[];
  for(const [j,key] of keys.entries()){
    const d=state.slots[key];
    if(!d) continue;
    const raw=mode==="before";
    const length=raw?d.meta.duration:d.plan.duration;
    const short=!assembly&&keys.length>1;
    const span=short?Math.min(.55,length):length;
    sequence.push({key,d,span,start:total,lane:parts[j].lane,tail:short && j===0,seam:short});
    total+=span;
  }
  el("play").disabled=!total;
  const times=[];
  for(const s of sequence){
    if(!s.span)continue;
    times.push(s.start);
    for(const orig of (mode==="both"?[true,false]:[mode==="before"])){
      const stamps=orig?s.d.meta.times:s.d.plan.times;
      const length=orig?s.d.meta.duration:s.d.plan.duration;
      const offset=s.tail?length-s.span:orig&&mode==="both"&&!s.seam?s.d.meta.times[s.d.recipe.range?.[0]??0]:0;
      for(const t of stamps){
        const local=orig&&mode==="both"&&!s.seam?editTime(s.d,t):t-offset;
        if(local>1e-8 && local<s.span-1e-8)times.push(s.start+local);
      }
    }
  }
  times.sort((a,b)=>a-b);
  frameTimes=times.filter((t,i)=>!i||t-times[i-1]>1e-7);
  const data=state.slots[scene];
  assemblyCells=[];playbackCells=[];
  if(assembly&&mode==="after"){
    for(const seg of sequence){
      const plan=seg.d.plan,visible=new Map(plan.positions.map((pos,j)=>[pos,j]));
      for(let pos=0;pos<seg.d.meta.count;pos++){
        const j=visible.get(pos);
        const exposure=j==null?-1:playbackCells.length;
        if(j!=null)playbackCells.push(assemblyCells.length);
        assemblyCells.push({seg,pos,exposure,source:j==null?pos:plan.indices[j],
          time:seg.start+(j==null?editTime(seg.d,seg.d.meta.times[pos]):plan.times[j])});
      }
    }
  }
  const stripTimes=assemblyCells.length?assemblyCells.map(c=>c.time):data?data.meta.times:frameTimes;
  const key=scene+"/"+mode+"/"+stripTimes.length;
  if(key!==trackKey){
    // The first import can replace an empty, collapsed rail before the next layout.
    const available=strip.clientWidth||strip.parentElement.clientWidth||document.documentElement.clientWidth;
    scale=Math.max(1,stripTimes.length*36/Math.max(1,available));
    strip.scrollLeft=0;
    trackKey=key;
  }
  selected=-1;selectedOutput=-1;
  inspectedCell?.classList.remove("frame-preview-inspected");
  outputCell?.classList.remove("frame-preview-output");
  inspectedCell=null;outputCell=null;
  slotSources=new Map(data?.plan.positions.map((pos,j)=>[pos,data.plan.indices[j]])??[]);
  replacementCells=[];
  const reuse=mode==="after"&&!trial&&!disabledGroups.size&&track.childElementCount===stripTimes.length;
  const foot=el("frameTime");
  const durations=sequence.filter(s=>s.span>0).map(s=>({duration:mode==="before"?s.d.meta.duration:s.d.plan.duration,count:mode==="before"?s.d.meta.count:s.d.plan.indices.length}));
  foot.textContent=durations.length?[...new Set(durations.map(v=>(1000*v.duration/v.count).toLocaleString(studioConfig.language,{maximumFractionDigits:2})))].join(" / ")+(" "+tr("timeline_view.ms_frame")):"";
  foot.dataset.tip=tr("timeline_view.average_duration_of_one_output_position_in");
  const buttons=stripTimes.map((time,i)=>{
    const label=(tr("studio.frame")+" ")+(i+1);
    const entry=assemblyCells[i];
    const seg=entry?.seg??(assembly?sequence.find(s=>time<s.start+s.span-1e-8):null);
    const clip=data??seg?.d,slot=seg?.key??scene;
    const exposure=seg?indexAt(clip.plan.times,time-seg.start):null;
    const pos=entry?.pos??(seg?clip.plan.positions[exposure]:i);
    const shown=entry?[{id:"after",key:slot,i:entry.source,raw:0}]:points(time,data?i:null);
    const picture=shown.at(-1);
    const previous=reuse&&track.children[i];
    const thumbKey=sourceThumbKey(clip,pos,slot,seg);
    const canKeep=previous&&thumbKey&&thumbKeys.get(previous)===thumbKey;
    const b=canKeep?previous:mainRail.button(i,label,(index,event,cell)=>clickTimelineCell(event,cell,index));
    if(picture){
      if(thumbKey)thumbKeys.set(b,thumbKey);
      b.dataset.slot=picture.key;
      b.dataset.picture=picture.i;
      b.dataset.position=clip?pos:picture.i;
    }
    if(clip&&mode==="after"){
      const timed=clip.meta.timing_base?.[pos]!=null;
      const donor=timed?pos:entry?(entry.exposure<0?null:entry.source):seg?clip.plan.indices[exposure]:slotSources.get(i);
      const hold=clip.recipe.holds?.[pos],src=clip.plan.edit_donors?.[pos]??donor??(Number.isInteger(hold)?hold:pos),art=clip.recipe.art_frames?.[src],file=clip.recipe.repairs[src];
      const replaced=src!==pos||!!art||!!file;
      const foreign=clip.recipe.foreign_frames?.[src];
      const caption=foreign?sourceLabel(...foreign):src!==pos?sourceLabel(slot,src):pictureName(clip.recipe,art||file);
      const review=clip.base_assessments[pos];
      b.dataset.grade=review&&!review.stale?review.quality:"unknown";
      b.classList.toggle("omitted",donor==null||!!data&&donor!==pos);
      b.classList.toggle("replaced",replaced);
      const cell=node("button","");
      cell.dataset.index=i;
      cell.setAttribute("aria-label",(tr("timeline_view.choose_replacement_for_frame")+" ")+sourceLabel(slot,pos));
      cell.setAttribute("aria-haspopup","dialog");
      cell.disabled=!!trial||!!disabledGroups.size;
      if(cell.disabled)cell.dataset.tip=tr("timeline_view.return_to_the_saved_edit_to_make");
      if(replaced){
        const review=clip.assessments[src];
        cell.dataset.grade=review&&!review.stale?review.quality:"unknown";
        cell.dataset.source=src+1;
        const historyNote=state.file_history?.[art||file];
        cell.dataset.note=clip.recipe.image_notes?.[art||file]??(historyNote===tr("timeline_view.edit_change")?"":historyNote??"");
        cell.dataset.tip=caption;
        cell.append(sourceThumb(src,slot,0,"edits"),node("span",caption));
      }
      replacementCells[i]=cell;
    }
    if(canKeep)return b;
    const pictures=node("span","","thumbs");
    for(const p of shown){
      const img=frameThumb();
      img.src=frameUrl(clip?{...p,i:pos,layer:"base",raw:clip.recipe.art_frames?.[pos]||clip.recipe.repairs[pos]?1:p.raw}:p,96);
      pictures.append(img);
    }
    b.append(pictures,node("span",clip?sourceLabel(slot,pos,seg?undefined:""):String(i+1),"frame-number"));
    return b;
  });
  mainRail.mount(buttons,reuse);
  if(reuse)updatePendingThumbs(state.media_revision);
  else{
    el("frameRuler").replaceChildren(...buttons.map((_,i)=>node("span",String(i+1))));
  }
  renderLanes();
  renderAssemblySeams();
  layoutTrack();
}
function layoutTrack(){
  const count=track.childElementCount, width=strip.clientWidth;
  if(!width || !count)return;
  scale=Math.max(1,Math.min(scale,count));
  const ruler=el("frameRuler");
  ruler.style.width=laneCells.style.width=track.style.width=el("groupTrack").style.width=(scale*100)+"%";
  el("timingTrack").style.width=track.style.width;
  el("timingHeadings").style.width=track.style.width;
  el("fxTrack").style.width=track.style.width;
  el("tracePanel").style.width=track.style.width;
  updateTimingLinks();
  ruler.style.gridTemplateColumns=laneCells.style.gridTemplateColumns=track.style.gridTemplateColumns="repeat("+count+",minmax(0,1fr))";
  const cell=track.getBoundingClientRect().width/count;
  const font=Math.min(16,Math.max(1,(cell-1)/(String(count).length*.64)));
  strip.style.setProperty("--number-size",font+"px");
  strip.style.setProperty("--cell-width",cell+"px");
  layoutTraceJoins();
  el("markerTrack").style.width=el("motionTracks").style.width=track.style.width;
  el("fxOutlines").style.width=el("editMarks").style.width=track.style.width;
  alignEffectGuides();
  el("metricLabels").style.paddingBottom=(strip.offsetHeight-strip.clientHeight)+"px";
}
