"use strict";

// A key describes a value. The number of addressed drawings defines its scope.
function isFrameEffect(g){
  return g.chunks.length===1&&g.chunks[0][1]===g.chunks[0][2];
}
function effectValues(kind,values,all=false){
  return state.effect_schema.types[kind].fields.flatMap(([label,,,initial,unit],i)=>{
    const value=values[i]??initial;
    if(!all&&value===initial)return [];
    return [[label,value.toLocaleString(studioConfig.language,{maximumFractionDigits:5})+unit]];
  });
}
// Easing is monotone between keys. A split bracket can start or end between them.
function effectRangeFields(g,start,end){
  const lines=[];
  for(const {i,lane,name,base,unit} of visibleCurveFields(g)){
    if(typeof i!=="number")continue;
    const turns=[];
    let previous=sampleChannel(lane,start)[0],direction=0;
    const visit=value=>{
      const next=Math.sign(value-previous);
      if(!next)return;
      if(next!==direction)turns.push(previous);
      direction=next;
      previous=value;
    };
    for(const key of lane){
      if(key.at<=start||key.at>=end)continue;
      visit(key.values[0]);
    }
    visit(sampleChannel(lane,end)[0]);
    if(!turns.length&&previous===base)continue;
    turns.push(previous);
    const format=value=>value.toLocaleString(studioConfig.language,{maximumFractionDigits:5})+unit;
    lines.push([name,turns.map(format).join(" → ")]);
  }
  return lines;
}
function effectRangeDescription(g,start,end){
  return effectRangeFields(g,start,end).map(row=>row.join(" ")).join("\n")||tr("effect_brackets.original_values");
}
function groupEffectTip(g,title,start,end){
  const reveal=isConstantEffect(g)&&revealsLowerLayer(g.kind,g.keys[0].values,g.options);
  const fields=effectRangeFields(g,start,end);
  return {kind:g.kind,icon:modPath(g.kind),title,meta:g.enabled?"":tr("settings.off"),disabled:!g.enabled,
    text:reveal?tr("effect_brackets.the_layer_below_is_visible_inside_the"):fields.length?"":tr("effect_brackets.original_values"),
    fields,items:maskCards(g.options,start)};
}
// One bracket per range and target. Its selected icon supplies the visible graph.
function* effectBands(){
  const bands=new Map();
  for(const [id,g] of Object.entries(laneLayout.effects??{}).sort((a,b)=>(a[1].order??0)-(b[1].order??0))){
    const key=isFrameEffect(g)?id:JSON.stringify([g.chunks,g.options?.lane_track??g.options?.lane]);
    if(!bands.has(key))bands.set(key,[]);
    bands.get(key).push([id,g]);
  }
  for(const members of bands.values()){
    const selected=propertyTarget?.kind==="effect"&&propertyTarget.project===scene&&
      members.find(([id])=>id===propertyTarget.id);
    const [id,g]=selected||members.find(([,effect])=>effect.enabled)||members[0];
    yield {id,g,members};
  }
}
function toggleBand(members,enabled){
  if(members.length===1)return timelineEdit("toggle_effect",{id:members[0][0]});
  const chunks=members[0][1].chunks,ids=new Set(members.map(([id])=>id));
  const rows=effectsOnRange(chunks).map(([id,g])=>({
    id,kind:g.kind,options:g.options,keys:g.keys,enabled:ids.has(id)?!enabled:g.enabled
  }));
  return timelineEdit("effect_stack",{chunks,rows});
}
function effectHeader(brace,g,id,spec,positions,start,end,constant,members){
  const summary=node("div","","fx-summary");
  const enabled=members.every(([,effect])=>effect.enabled);
  const toggle=action("⏻",()=>toggleBand(members,enabled));
  toggle.setAttribute("aria-pressed",enabled?"true":members.some(([,effect])=>effect.enabled)?"mixed":"false");
  toggle.dataset.tip=(enabled?tr("effect_brackets.disable"):tr("effect_brackets.enable"))+(members.length>1?(" "+tr("effect_brackets.all_effects_in_this_bracket")):(" "+tr("effect_brackets.effect_in_preview_and_render")));
  const missing=positions.some(i=>i==null);
  const reveal=constant&&revealsLowerLayer(g.kind,g.keys[0].values,g.options);
  const lane=effectLane(g,start);
  const scope=g.options?.lane_track?tr("effect_brackets.by_frame"):lane==null?compositeScope(g.options):laneLayout.lanes.includes(lane)?laneTitle(lane):tr("effect_brackets.track_removed");
  const name=spec.title;
  const title=name+" / "+scope;
  const open=draw=>{
    const at=positions.indexOf(selectedOutput);
    openEffect(g.kind,id,at>=start&&at<=end?at:start,{draw});
  };
  const edit=action("⚙",()=>open(false));
  edit.className="fx-edit-button";
  const heading=modifierButton(g.kind,(tr("effect_brackets.group_properties")+" ")+title,"",()=>showGroupProperties("effect",id));
  heading.classList.add("fx-owner");
  edit.setAttribute("aria-label",(tr("effect_brackets.settings")+" ")+title);
  const label=i=>{
    if(positions[i]==null)return "…";
    const {slot,position}=track.children[positions[i]].dataset;
    return sourceLabel(slot,Number(position));
  };
  const span=start===end?label(start):label(start)+" → "+label(end);
  toggle.setAttribute("aria-label",toggle.dataset.tip+" "+title+" "+span);
  toggle.dataset.tipTitle=edit.dataset.tipTitle=name+" / "+span;
  edit.dataset.tip=tr("effect_brackets.add_a_modifier_adjust_settings_and_edit");
  const detail=reveal?tr("effect_brackets.the_layer_below_is_visible_inside_the"):effectRangeDescription(g,start,end);
  const cards=[];
  const groupTip=()=>{
    if(cards.length===1)return {...cards[0](),meta:span};
    return {title:tr("modifier.group_modifiers"),meta:span,items:cards.map(create=>create()),neutral:true};
  };
  setTip(brace,groupTip);
  summary.append(toggle,edit);
  for(const [other,entry] of members){
    const same=members.filter(([,g])=>g.kind===entry.kind);
    const label=modCatalog[entry.kind][0]+(same.length>1?" "+(same.findIndex(([key])=>key===other)+1):"");
    const icon=other===id?heading:modifierButton(entry.kind,label+" / "+span,tr("effect_brackets.show_settings_and_keys"),()=>{
      showGroupProperties("effect",other);
      const delta={ids:new Set(members.map(([key])=>key))};
      renderEffectOutlines(delta);
      renderEffects(delta);
    });
    const card=()=>groupEffectTip(entry,label,start,end);
    cards.push(card);
    setTip(icon,()=>({...card(),meta:span,footer:other===id?tr("effect_brackets.show_or_hide_group_properties"):tr("effect_brackets.show_settings_and_keys")}));
    icon.classList.toggle("fx-inactive",!entry.enabled);
    if(members.length>1)icon.setAttribute("aria-current",String(id===other));
    summary.append(icon);
    const layers=maskLayers(entry.options);
    for(const [maskIndex,o] of layers.entries()){
      const tip=maskTip(o,maskIndex,layers.length,start,label);
      const title=tip.title+" / "+label;
      const contour=modifierButton("mask",title+" / "+span,tip.footer,()=>{
          const at=positions.indexOf(selectedOutput);
          openEffect(entry.kind,other,at>=start&&at<=end?at:start,{draw:true,maskIndex});
        });
      setTip(contour,{...tip,title,meta:span});
      contour.disabled=missing;
      summary.append(contour);
    }
  }
  const info=node("span",span,"fx-info");
  if(!reveal){
    if(constant&&g.kind!=="crop")info.append(node("span","   "+scopedEffectLabel(g,g.keys[0].values),"fx-short"));
    info.append(node("span","   "+detail.replaceAll("\n","   "),"fx-detail"));
  }
  setTip(info,()=>({...groupTip(),footer:tr("effect_brackets.show_or_hide_group_properties")}));
  info.setAttribute("aria-label",title);
  info.onclick=()=>heading.click();
  summary.append(info);
  if(missing){
    edit.disabled=true;
    const remove=action(tr("effect_brackets.delete_effect"),()=>timelineEdit("remove_effect",{id}));
    remove.dataset.tip=tr("effect_brackets.one_of_the_clips_was_removed_remove");
    summary.append(remove);
  }
  return summary;
}
// All bracket types use the same coordinates, including wrapped selections.
function packBrackets(items,fromLane=false){
  const rows=[];
  for(const item of [...items].sort((a,b)=>a.left-b.left||b.right-a.right)){
    let row=rows.find(r=>r.right+3<=item.left);
    if(!row){row={height:0,items:[]};rows.push(row);}
    row.items.push(item);
    row.right=item.right;
    row.height=Math.max(row.height,item.height);
    item.row=row;
  }
  // Keep nested groups in order, but reserve space only over overlapping spans.
  if(fromLane){
    let height=0;
    for(let i=rows.length-1;i>=0;i--){
      const current=rows[i].items;
      for(const item of current)item.offset=item.height+2;
      for(const lower of rows.slice(i+1)){
        let start=0;
        for(const item of current){
          while(start<lower.items.length&&lower.items[start].right+3<=item.left)start++;
          for(let k=start;k<lower.items.length&&lower.items[k].left<item.right+3;k++){
            item.offset=Math.max(item.offset,lower.items[k].offset+item.height+2);
          }
        }
      }
      for(const item of current)height=Math.max(height,item.offset);
    }
    return height;
  }
  let y=0;
  for(const row of rows){row.top=y;y+=row.height+2;}
  return y;
}
function bindBracketFocus(rail){
  const highlight=target=>{
    const id=target?.closest?.(".fx-bracket,.timing-brace")?.dataset.effect;
    for(const band of el("fxOutlines").children)band.classList.toggle("fx-emphasis",band.dataset.effect===id);
  };
  rail.addEventListener("pointerover",e=>highlight(e.target));
  rail.addEventListener("pointerleave",()=>highlight(null));
  rail.addEventListener("focusin",e=>highlight(e.target));
  rail.addEventListener("focusout",e=>highlight(e.relatedTarget));
}
function occupiedCell(i,row){
  return timelineLayers.get(i)?.some(l=>l.row>=0&&(l.drawing||l.note)&&visualRow(l.row)===row)
    ||timingPictures.get(i)?.some(p=>p.row===row);
}
function clusterKeys(box,width){
  const marks=box.querySelectorAll(".fx-marker");
  let head=null,anchor;
  for(const mark of marks){
    const x=parseFloat(mark.style.left)*width/100;
    mark.classList.toggle("fx-compact",width*Number(mark.dataset.share)<76);
    mark.hidden=!!head&&x-anchor<15;
    if(!mark.hidden){
      head=mark;anchor=x;
      head.keys=[];
      head.classList.remove("fx-cluster");
    }
    head.keys.push(mark);
    head.setAttribute("aria-label",head.keys.map(k=>k.dataset.description).join("\n"));
    if(mark.hidden)head.classList.add("fx-cluster");
  }
}
function alignEffectGuides(){
  const groups=el("groupTrack");
  const active=propertyTarget?.kind==="effect"&&propertyTarget.project===scene?propertyTarget.id:null;
  const visibility=control("curveVisibility",HTMLSelectElement).value;
  for(const band of el("fxOutlines").children)band.classList.toggle("fx-selected",band.dataset.effect===active);
  const items=Array.from(document.querySelectorAll("#fxTrack .fx-bracket,#groupTrack > .brace,#timingHeadings > .timing-brace"),box=>{
    const rect=box.getBoundingClientRect();
    const timing=box.classList.contains("timing-brace"),fx=box.classList.contains("fx-bracket");
    const right=timing?Math.max(rect.right,box.lastElementChild.getBoundingClientRect().right):rect.right;
    const selectedGroup=fx&&box.dataset.effect===active;
    const visible=fx&&(visibility==="always"||visibility==="selected"&&selectedGroup);
    if(fx){
      box.classList.toggle("fx-selected",selectedGroup);
      box.classList.toggle("show-data",visible);
      box.querySelector(".fx-owner").setAttribute("aria-expanded",String(selectedGroup));
      if(visible){
        pendingCurves.get(box)?.();
        pendingCurves.delete(box);
        clusterKeys(box,rect.width);
      }
    }
    const graphHeight=Math.min(Number(box.dataset.graphRows??0),innerHeight<850?1:3)*curveRowHeight;
    const extra=visible?(graphHeight||(box.querySelector(".fx-marker")?22:0)):0;
    const height=fx?30+extra:timing?26:box.dataset.kind==="auto"?36:25;
    return {box,left:rect.left,right,height,fx};
  }).filter(item=>item.right>item.left);
  const global=items.filter(item=>item.box.classList.contains("brace"));
  groups.style.height=(packBrackets(global)+19)+"px";
  for(const {box,row} of global)box.style.top=(row.top)+"px";
  if(!laneLayout||mode!=="after"||!track.childElementCount)return;
  const count=laneLayout.lanes.length+timingRows.size;
  const bands=Array.from({length:count},()=>[]);
  for(const item of items){
    if(item.box.classList.contains("brace"))continue;
    const row=Number(item.box.dataset.row);
    (bands[row]??bands[0])?.push(item);
  }
  const inset=4;
  const gaps=bands.map(list=>list.length?packBrackets(list,true)+inset:0);
  applyLaneGaps(gaps);
  for(const [index,list] of bands.entries()){
    for(const {box,offset,height,fx} of list){
      box.style.top="calc("+rowTop(index)+" - "+offset+"px)";
      if(fx){
        // Paint the lower header over the fill of any enclosing group.
        box.style.zIndex=String(gaps[index]-offset);
        box.style.height=height+"px";
        box.style.setProperty("--fx-tail",(offset-height)+"px");
      }else box.style.height=offset+"px";
    }
  }
}
// The header supplies the top border on its own lane, even below other tracks.
function effectOutline(columns,headerRow=0){
  const spans=[],last=new Map();
  for(const x of [...columns.keys()].sort((a,b)=>a-b)){
    const rows=columns.get(x);
    for(const y of rows){
      const top=y!==headerRow&&!rows.has(y-1),bottom=!rows.has(y+1);
      let span=last.get(y);
      if(span?.end!==x||span.top!==top||span.bottom!==bottom){
        span={x,y,top,bottom,left:!columns.get(x-1)?.has(y)};
        spans.push(span);last.set(y,span);
      }
      span.end=x+1;
      span.right=!columns.get(x+1)?.has(y);
    }
  }
  // Match each inside bend to both edges of the step, regardless of row order.
  for(const s of spans){
    if(s.bottom&&!s.left&&columns.get(s.x-1)?.has(s.y+1))s.turnLeft=true;
    if(s.bottom&&!s.right&&columns.get(s.end)?.has(s.y+1))s.turnRight=true;
    if(!s.top&&s.y>headerRow){
      if(s.left&&columns.get(s.x-1)?.has(s.y-1))s.joinLeft=true;
      if(s.right&&columns.get(s.end)?.has(s.y-1))s.joinRight=true;
    }
  }
  return spans;
}
function effectRows(g,layers,at=0){
  const lane=effectLane(g,at);
  const rows=new Set();
  for(const l of layers){
    if(l.row>=0&&l.drawing&&(lane===undefined?l.contributes:l.lane===lane))rows.add(visualRow(l.row));
  }
  return rows;
}
function* effectSegments(g,positions){
  let start=0;
  while(start<positions.length){
    if(positions[start]==null){start++;continue;}
    let end=start;
    while(positions[end+1]===positions[end]+1)end++;
    let row=Infinity;
    const columns=new Map();
    for(let i=start;i<=end;i++){
      const rows=effectRows(g,timelineLayers.get(positions[i])??[],i);
      if(rows.size)columns.set(positions[i],rows);
      for(const y of rows)row=Math.min(row,y);
    }
    if(!Number.isFinite(row))row=visualRow(Math.max(0,laneLayout.lanes.indexOf(effectLane(g,start))));
    // Connect a composite to its header through empty cells only.
    for(const [x,rows] of columns){
      const first=Math.min(...rows);
      if(first===row||effectLane(g,start+x-positions[start])!=null)continue;
      for(let y=first-1;y>=row;y--){
        if(occupiedCell(x,y))break;
        rows.add(y);
      }
    }
    yield {start,end,row,columns};
    start=end+1;
  }
}
// A changed modifier may change which layer contributes to another modifier.
function effectDelta(before,after,positions=effectPositions){
  const {effects:old={},...a}=before,{effects:next={},...b}=after;
  if(JSON.stringify(a)!==JSON.stringify(b))return null;
  const ids=new Set(),columns=new Set();
  for(const id of new Set([...Object.keys(old),...Object.keys(next)])){
    if(JSON.stringify(old[id])===JSON.stringify(next[id]))continue;
    ids.add(id);
    for(const g of [old[id],next[id]])if(g){
      for(const i of positions(g.chunks))if(Number.isInteger(i))columns.add(i);
    }
  }
  if(!ids.size)return null;
  for(const [id,g] of Object.entries(next)){
    if(!ids.has(id)&&positions(g.chunks).some(i=>columns.has(i)))ids.add(id);
  }
  return {ids,columns};
}
function clearEffectBands(container,delta){
  if(!delta){container.replaceChildren();return;}
  for(const band of [...container.children]){
    if(delta.ids.has(band.dataset.effect))band.remove();
  }
}
function renderEffectOutlines(delta=null){
  const outlines=el("fxOutlines"),count=track.childElementCount;
  clearEffectBands(outlines,delta);
  if(!count||!timelineLayers.size||trial||disabledGroups.size)return;
  function outline(columns,row,id,cls){
    for(const {x,y,end,top,bottom,left,right,turnLeft,turnRight,joinLeft,joinRight} of effectOutline(columns,row)){
      const band=node("div","",cls);
      band.dataset.effect=id;
      band.style.left=100*x/count+"%";
      band.style.width=100*(end-x)/count+"%";
      const from=!top&&y>row?"calc("+rowTop(y-1)+" + var(--lane-height))":rowTop(y);
      band.style.top=from;
      if(!bottom||from!==rowTop(y))band.style.height="calc("+rowTop(y)+" + var(--lane-height) - "+from+")";
      band.style.borderWidth=[top,right,bottom,left].map(on=>on?"1px":"0").join(" ");
      band.style.borderRadius=[top&&left,top&&right,bottom&&right,bottom&&left].map(on=>on?"var(--bend)":"0").join(" ");
      if(bottom&&left)band.classList.add("foot-left");
      if(bottom&&right)band.classList.add("foot-right");
      outlines.append(band);
      if(joinLeft||joinRight||turnLeft||turnRight){
        band.classList.add("stepped");
        if(joinLeft)band.style.setProperty("--tl","var(--bend)");
        if(joinRight)band.style.setProperty("--tr","var(--bend)");
        if(turnLeft)band.style.setProperty("--bl","var(--bend)");
        if(turnRight)band.style.setProperty("--br","var(--bend)");
        for(const side of ["left","right"]){
          if(!(side==="left"?turnLeft:turnRight))continue;
          const turn=node("div","",cls+" fx-turn turn-"+side);
          turn.dataset.effect=id;
          turn.style[side]=100*(side==="left"?x:count-end)/count+"%";
          turn.style.top="calc("+rowTop(y)+" + var(--lane-height) - 1px)";
          outlines.append(turn);
        }
      }
    }
  }
  for(const {id,g,members} of effectBands()){
    if(isFrameEffect(g)||!members.some(([,entry])=>entry.enabled)||delta&&!delta.ids.has(id))continue;
    for(const {columns,row} of effectSegments(g,effectPositions(g.chunks))){
      outline(columns,row,id,"fx-"+g.kind);
    }
  }
  if(delta)return;
  for(const brace of el("timingHeadings").children){
    const {start,end,row,target}=brace.dataset,columns=new Map();
    for(let i=+start;i<+end;i++)columns.set(i,new Set([+row,+target]));
    outline(columns,+row,brace.dataset.effect,brace.className.replace("timing-brace","timing-outline"));
  }
}
function renderEffects(delta=null){
  const rail=el("fxTrack");
  clearEffectBands(rail,delta);
  const count=track.childElementCount,editable=mode==="after"&&count&&!trial&&!disabledGroups.size;
  for(const b of document.querySelectorAll(".fx-create"))b.disabled=!editable;
  if(!editable){alignEffectGuides();return;}
  let cursor=rail.firstElementChild;
  for(const {id,g,members} of effectBands()){
    if(isFrameEffect(g)&&effectPositions(g.chunks)[0]!=null)continue;
    if(delta&&!delta.ids.has(id)){
      while(cursor instanceof HTMLElement&&cursor.dataset.effect===id)cursor=cursor.nextElementSibling;
      continue;
    }
    const positions=effectPositions(g.chunks),spec=state.effect_schema.types[g.kind];
    if(!spec||!positions.some(Number.isInteger))continue;
    const times=poseTimes(g);
    const constant=isConstantEffect(g);
    const allKeys=times.map(at=>g.keys.find(k=>k.at===at)??{at});
    const describe=k=>{
      const number=positions[k.at]+1;
      return (tr("studio.frame")+" ")+number+"    "+keyCaption(g,k.at);
    };
    for(const {start,end,row} of effectSegments(g,positions)){
      const brace=node("div","","fx-bracket fx-"+g.kind);
      brace.dataset.effect=id;
      brace.dataset.row=row;
      brace.dataset.start=positions[start];
      brace.dataset.end=positions[end]+1;
      brace.classList.toggle("fx-muted",!members.some(([,entry])=>entry.enabled));
      brace.style.left=100*positions[start]/count+"%";
      brace.style.width=100*(end-start+1)/count+"%";
      brace.append(effectHeader(brace,g,id,spec,positions,start,end,constant,members));
      brace.onclick=e=>{
        if(!e.target.closest("button,.fx-info"))showGroupProperties("effect",id);
      };
      rail.insertBefore(brace,cursor);
      if(document.body.classList.contains("expanded-curves")){
        pendingCurves.set(brace,()=>bracketCurves(brace,g,id,positions,start,end));
        continue;
      }
      if(constant)continue;
      const keys=allKeys.filter(k=>k.at>=start&&k.at<=end);
      for(const [i,k] of keys.entries()){
        const desc=describe(k);
        const mark=action("◆",()=>{
          if(!mark.keys||mark.keys.length===1)return openEffect(g.kind,id,k.at);
          const rect=mark.getBoundingClientRect();
          openMenu("braceMenu",rect.left,rect.bottom,mark.keys.map(m=>action(m.dataset.description,()=>{
            closeMenus();openEffect(g.kind,id,+m.dataset.at);
          })));
        });
        mark.className="fx-marker";
        mark.style.left=100*(k.at-start+.5)/(end-start+1)+"%";
        mark.dataset.description=desc;
        mark.dataset.frame=positions[k.at]+1;
        setTip(mark,()=>({
          title:spec.title,icon:modPath(g.kind),
          items:(mark.keys??[mark]).map(m=>({title:(tr("studio.frame")+" ")+m.dataset.frame,text:keyCaption(g,+m.dataset.at)})),
          footer:mark.keys?.length>1?tr("effect_brackets.choose_a_key_from_the_list"):tr("effect_brackets.open_key")
        }));
        mark.dataset.at=k.at;
        const label=node("span",keyCaption(g,k.at),"fx-marker-text");
        const left=i===keys.length-1&&i>0;
        const share=left||i===keys.length-2 ? .5 : 1;
        const gap=left?k.at-keys[i-1].at:(keys[i+1]?.at??(end+.5))-k.at;
        mark.dataset.share=gap*share/(end-start+1);
        label.classList.toggle("fx-end",left);
        label.style.maxWidth="max(0px,calc("+gap*share+" * var(--cell-width) - 13px))";
        mark.append(label);brace.append(mark);
      }
    }
  }
  alignEffectGuides();
}
