"use strict";

const markerIcons={
  pin:"M12 22S5 14 5 9a7 7 0 1 1 14 0c0 5-7 13-7 13zM10 9a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  flag:"M5 22V3h13l-3 5 3 5H5",
  star:"M12 2l3 6.5 7 .9-5 5 1 7-6-3.4-6 3.4 1-7-5-5 7-.9z",
  sound:"M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14",
  cut:"M8 9l12 11M8 15 20 4M3 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0M3 17a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
  eye:"M2 12Q12 -3 22 12 12 27 2 12zM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0"
};

function markerTarget(view,column){
  for(const clip of view.clips){
    const frames=[];
    clip.drawings.forEach((drawing,i)=>{if(drawing===column)frames.push(i+1);});
    if(frames.length)return {clip,frames};
  }
  return null;
}

function markerPayload({id,clip,kind,label,value,first,last,color,icon,metadata}){
  return {id,clip,kind,label,value,first,last:kind==="range"?last:first,color,icon,metadata};
}

// Drag in drawing space, resize and translate in output space. A skipped drawing
// is never silently replaced by the frame on the other side of a cut.
function markerSpanAt({drawings},{first,last},part,from,to){
  const column=Math.max(drawings[0],Math.min(to,drawings.at(-1)));
  if(from===column)return {first,last};
  const index=part==="last"?drawings.lastIndexOf(column):drawings.indexOf(column);
  if(index<0)return null;
  if(part==="first")return {first:Math.min(index+1,last),last};
  if(part==="last")return {first,last:Math.max(index+1,first)};
  const anchor=drawings.indexOf(from,first-1);
  if(anchor<0||anchor>=last)return null;
  const shift=Math.max(1-first,Math.min(index-anchor,drawings.length-last));
  return {first:first+shift,last:last+shift};
}

function markerEdgeCues(view,item,part){
  const column=part==="first"?item.a:item.b;
  return item.cues.filter(c=>view.schema.intervals.includes(c.kind)&&
    view.clips.find(t=>t.clip===c.clip).drawings[c[part]-1]===column);
}
function markerEdge(view,item,part){
  return markerEdgeCues(view,item,part).length>0;
}

// Split only where the set of selectable cues changes. Repeats share a drawing
// column, but each cue retains its own output frame and ID in the click cycle.
function markerBands(view){
  const drawings=new Map(view.clips.map(c=>[c.clip,c.drawings]));
  const events=new Map();
  function edge(row,column){
    if(!row.has(column))row.set(column,{start:[],end:[]});
    return row.get(column);
  }
  for(const cue of view.events){
    if(cue.error)continue;
    const columns=drawings.get(cue.clip),row=events;
    edge(row,columns[cue.first-1]).start.push(cue);
    edge(row,columns[cue.last-1]+1).end.push(cue);
  }
  const lines=[];
  for(const [kind,row] of Object.entries({events})){
    const active=new Set(),items=[];
    let start=0;
    for(const column of [...row.keys()].sort((a,b)=>a-b)){
      if(active.size){
        const cues=[...active].sort((a,b)=>Number(a.kind==="range")-Number(b.kind==="range"));
        items.push({a:start,b:column-1,cues});
      }
      const change=row.get(column);
      for(const cue of change.end)active.delete(cue);
      for(const cue of change.start)active.add(cue);
      start=column;
    }
    if(items.length||kind==="events"&&view.clips.some(c=>c.drawings.length))lines.push({kind,items});
  }
  return lines;
}

function markerSeconds(us){
  return (us/1e6).toFixed(3)+" s";
}

function markerTitle(cue){
  return cue.label || (cue.kind==="range"?tr("markers.range"):tr("markers.point"));
}

function markerTip(cues,view,selected){
  const first=cues[0];
  const clip=view.clips.find(c=>c.clip===first.clip);
  const items=cues.map(c=>{
    const fields=[];
    if(!c.error){
      fields.push(c.first===c.last?[tr("studio.frame"),String(c.first)]:[tr("timeline.frames"),c.first+" - "+c.last],
        [tr("inspection.timeline"),markerSeconds(c.timelineStartUs)]);
      if(c.kind==="range")fields.push([tr("timing.duration"),markerSeconds(c.endUs-c.startUs)]);
    }
    return {kind:c.color,icon:markerIcons[c.icon],title:markerTitle(c),meta:c.value,
      text:c.error||"",fields,active:cues.length>1&&selected===c.id};
  });
  return {title:clip?clip.ordinal+". "+clip.name:tr("studio.markers"),items,neutral:cues.some(c=>c.color!==first.color)};
}

function renderMarkerItems(line,view,items,bind,active){
  const buttons=[];
  for(const item of items){
    const {a,b,cues}=item,cue=cues[0],multiple=cues.length>1;
    const btn=node("button");
    if(multiple)btn.append(node("span","×"+cues.length));
    else if(cue.kind==="range")btn.append(node("span",markerTitle(cue)));
    else btn.append(studioIcon(markerIcons[cue.icon]));
    btn.dataset.kind=cue.color;
    btn.dataset.events=cues.map(c=>c.id).join(" ");
    btn.classList.toggle("marker-range",!multiple&&view.schema.intervals.includes(cue.kind));
    btn.classList.toggle("in-window",multiple&&cues.some(c=>c.kind==="range"));
    btn.classList.toggle("marker-selected",cues.some(c=>c.id===active));
    btn.style.gridColumn=a+" / "+(b+1);
    for(const part of ["first","last"]){
      if(!markerEdge(view,item,part))continue;
      const handle=node("i","","marker-edge");
      handle.dataset.edge=part;
      handle.setAttribute("aria-hidden","true");
      btn.append(handle);
    }
    if(bind)bind(btn,item);
    else btn.tabIndex=-1;
    buttons.push(btn);
  }
  line.replaceChildren(...buttons);
}

function renderMarkerTrack(view,labels,bindMarker,context,selected){
  const rail=el("markerTrack"),count=track.childElementCount;
  const lines=view&&count&&control("showMarkers",HTMLInputElement).checked?markerBands(view):[];
  rail.hidden=!lines.length;
  rail.replaceChildren();
  if(!lines.length)return;
  rail.style.width=track.style.width;
  const left=node("div","","marker-headings");
  for(const {kind,items} of lines){
    const head=action(tr("studio.markers"),()=>{
      el("markerTab").click();
      control("markerListBlock",HTMLDetailsElement).open=true;
    });
    head.dataset.tip=tr("marker_timeline.right_click_to_add_a_marker_drag");
    head.dataset.kind=kind;
    left.append(head);
    const line=node("div","","marker-row");
    line.dataset.row=kind;
    line.style.gridTemplateColumns="repeat("+count+",minmax(0,1fr))";
    line.oncontextmenu=event=>context(event,items,kind);
    renderMarkerItems(line,view,items,bindMarker,selected);
    rail.append(line);
  }
  labels.prepend(left);
}

// Keep the captured button alive while the preview splits or joins bands under it.
function startMarkerDrag(event,view,item,selected,blocked,commit){
  const button=event.currentTarget,line=button.parentElement;
  const part=event.target.closest("[data-edge]")?.dataset.edge??"move";
  const choices=part==="move"?item.cues:markerEdgeCues(view,item,part);
  const cue=choices.length===1?choices[0]:choices.find(c=>c.id===selected);
  const clip=cue&&view.clips.find(c=>c.clip===cue.clip);
  const grab=frameAtPointer(event.clientX)+1;
  // At overview zoom one grip can span more than one drawing. Keep its actual edge anchored.
  const from=cue&&part!=="move"?clip.drawings[cue[part]-1]:grab;
  const threshold=Math.min(3,track.getBoundingClientRect().width/track.childElementCount/2);
  const controller=new AbortController(),options={signal:controller.signal};
  const preview=node("div","","marker-row marker-draft"),reading=node("output","","curve-reading marker-reading");
  preview.setAttribute("aria-hidden","true");
  preview.style.gridTemplateColumns=line.style.gridTemplateColumns;
  reading.popover="manual";
  if(cue)reading.dataset.kind=cue.color;
  let started=false,column=null,pending=null;
  function paint(to){
    column=to;pending=null;
    preview.replaceChildren();
    if(blocked)return blocked;
    if(!cue)return tr("marker_timeline.right_click_and_select_one_of_the");
    const span=markerSpanAt(clip,cue,part,from,to);
    if(!span||[span.first,span.last].some(n=>outputFrame(clip.positions[n-1]-1).hidden))
      return tr("marker_timeline.there_is_no_visible_frame_here");
    const next={...cue,...span};
    const events=view.events.map(c=>c===cue?next:c);
    const row=markerBands({...view,events}).find(r=>r.kind===line.dataset.row);
    renderMarkerItems(preview,view,row.items,null,cue.id);
    if(span.first!==cue.first||span.last!==cue.last)pending=next;
    const range=view.schema.intervals.includes(cue.kind);
    const address=range?span.first+" - "+span.last+" / "+(span.last-span.first+1)+(" "+tr("inspector.frames")): (tr("studio.frame")+" ")+span.first;
    const delta=part==="move"?span.first-cue.first:span.last-span.first-(cue.last-cue.first);
    return markerTitle(cue)+" / "+address+(delta?" ("+(delta>0?"+":"")+delta+")":"");
  }
  function move(e){
    if(e.pointerId!==event.pointerId)return;
    if(!started){
      if(Math.abs(e.clientX-event.clientX)<threshold)return;
      started=true;
      if(running)stop();
      closeTip();
      button.dataset.reading="";
      button.classList.add(part==="move"?"marker-moving":"marker-resizing");
      line.append(preview,reading);
      reading.showPopover();
    }
    const bounds=strip.getBoundingClientRect();
    if(e.type==="pointermove"){
      if(e.clientX<bounds.left)strip.scrollLeft-=18;
      if(e.clientX>bounds.right)strip.scrollLeft+=18;
    }
    const to=frameAtPointer(e.clientX)+1+(from-grab);
    if(to!==column){
      reading.textContent=paint(to);
      reading.classList.toggle("marker-blocked",!preview.childElementCount);
      preview.hidden=!preview.childElementCount;
    }
    reading.style.left=Math.max(5,Math.min(e.clientX+10,innerWidth-reading.offsetWidth-5))+"px";
    reading.style.top=Math.max(5,line.getBoundingClientRect().top-reading.offsetHeight-5)+"px";
  }
  function finish(e){
    if(e?.pointerId!=null&&e.pointerId!==event.pointerId)return;
    if(e?.type==="pointerup")move(e);
    controller.abort();
    if(button.hasPointerCapture(event.pointerId))button.releasePointerCapture(event.pointerId);
    reading.remove();
    delete button.dataset.reading;
    button.classList.remove("marker-moving","marker-resizing");
    if(started)suppressClick=true;
    const saving=commit(e?.type==="pointerup"?pending:null);
    if(saving){
      // Keep the drop visible until the saved row replaces it, or roll back on failure.
      preview.classList.add("marker-saving");
      saving.finally(()=>preview.remove());
    }else preview.remove();
  }
  button.setPointerCapture(event.pointerId);
  button.addEventListener("pointermove",move,options);
  for(const name of ["pointerup","pointercancel","lostpointercapture"])button.addEventListener(name,finish,options);
  window.addEventListener("blur",finish,options);
  document.addEventListener("keydown",e=>{
    if(e.key==="Escape"){
      e.preventDefault();e.stopPropagation();finish();
    }
  },{...options,capture:true});
  return ()=>finish();
}
