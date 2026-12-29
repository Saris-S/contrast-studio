"use strict";

const pointForms=new Intl.PluralRules("ru");
function maskSummary(mask){
  const count=mask.points.length;
  const noun={one:tr("frame_settings.point"),few:tr("frame_settings.points"),many:tr("frame_settings.points_2")}[pointForms.select(count)];
  return count+" "+noun+", "+(mask.feather?(tr("frame_settings.feather")+" ")+mask.feather+"\u00a0px":tr("frame_settings.no_feather"));
}

function applyVisibility(layers,table){
  const byLane=new Map(layers.map(l=>[l.lane,l]));
  for(const layer of layers){
    if(layer.visibility||!layer.drawing)continue;
    const value=table?.[layer.lane];
    layer.share=value?.share??0;
    layer.contributes=layer.share>0;
    if(!layer.contributes){
      const cover=byLane.get(value?.coveredBy);
      layer.visibility=cover?tr("frame_settings.covered_by_layer")+cover.title+"»":tr("frame_settings.layer_does_not_contribute_to_the_output");
      continue;
    }
    layer.mix=value.mix;
    layer.below=byLane.get(value.below)?.title;
    layer.above=byLane.get(value.above)?.title;
    layer.through=table[value.above]?.mix;
  }
}
function layerRelation(layer){
  const lines=[];
  const trackName=(title,form,fallback)=>title.startsWith(tr("library.track")+" ")&&/^\d+$/.test(title.slice(tr("library.track").length+1))
    ?title.replace(tr("library.track"),form):fallback+"«"+title+"»";
  if(layer.mix==="mask")lines.push(layer.below
    ?(tr("frame_settings.frame_partly_covers")+" ")+trackName(layer.below,tr("frame_settings.track"),"")+"."
    :tr("frame_settings.no_visible_frame_under_the_mask"));
  else if(layer.mix)lines.push(layer.below
    ?tr("frame_settings.frame_blends_with_layer")+layer.below+"»."
    :tr("frame_settings.no_visible_layer_below_this_translucent_frame"));
  if(layer.above)lines.push(layer.through==="mask"
    ?(tr("frame_settings.frame_partly_covered_by")+" ")+trackName(layer.above,tr("frame_settings.track_2"),(tr("frame_settings.layer")+" "))+"."
    :tr("frame_settings.frame_partly_covered_by_layer")+layer.above+"».");
  return lines.join("\n");
}
const timelineLayers=new Map();

// A timing thumbnail and its covered source share a drawing, but are separate cells.
function frameParticipation(index,picture,output){
  const base=track.children[index];
  const entry=timingPictures.get(index)?.find(item=>item.picture===picture);
  const cell=entry?.cell??picture??base;
  const lane=laneLayout?.lanes[Number(cell?.dataset.row)];
  const id=cell===base?"base":lane;
  const result=(state,text,tip)=>({state,text,tip,cell,id,lane:entry?.sourceLane??lane,timing:!!entry});
  const hidden=reason=>result("hidden",tr("frame_settings.hidden"),reason);
  if(!base?.dataset.slot)return result("","","");
  if(mode!=="after")return result("",mode==="before"?tr("comparison_view.source"):"",tr("frame_settings.showing_the_source_image"));
  const timed=timingColumns.get(index);
  const routed=!!entry||(!timed?.picture&&timed?.lane===Number(cell?.dataset.row));
  if(entry?.disabled)return hidden(tr("frame_settings.timing_group_disabled"));
  const covered=cell&&timingFrameStates.get(+cell.dataset.row)?.get(index);
  if(!entry&&covered)return hidden(covered);
  const target=routed?drawingOutput(index,output):index;
  if(target==null)return hidden(tr("frame_settings.this_image_is_skipped_by_the_timing"));
  if(exposureAtCell(target)<0)return hidden(tr("frame_settings.this_image_is_omitted_during_playback"));
  const layer=timelineLayers.get(target)?.find(l=>l.id===id&&l.drawing);
  if(layer&&!layer.contributes)return hidden(layer.visibility||tr("frame_settings.layer_does_not_contribute_to_the_output_2"));
  if(!picture||cell.matches(".cell-hidden,.lane-muted"))return hidden(tr("frame_settings.no_visible_image_on_active_tracks"));
  if(layer?.share<1){
    const text=layer.mix==="mask"?tr("frame_settings.masked"):layer.through==="mask"?tr("frame_settings.under_mask"):tr("frame_settings.partial");
    return result("partial",text,layerRelation(layer)||tr("frame_settings.only_part_of_this_layer_is_visible"));
  }
  const ref=track.children[target]?.dataset,clip=state.slots[ref?.slot];
  const pos=Number(ref?.position),source=Number(ref?.picture);
  const edits=clip&&!clip.meta.edits_off&&!clip.meta.hidden_edits?.includes(pos);
  const foreign=edits&&clip.recipe.foreign_frames?.[source];
  const art=edits&&(clip.recipe.art_frames?.[source]||clip.recipe.repairs?.[source]);
  const replacement=foreign?sourceLabel(...foreign):art?pictureName(clip.recipe,art):
    !routed&&source!==pos&&Number.isFinite(source)?sourceLabel(ref.slot,source):null;
  return result("visible",tr("frame_settings.visible"),replacement?(tr("frame_settings.edit_uses_replacement")+" ")+replacement:
    tr("frame_settings.frame_visible_in_the_edit")+(target!==index?(" "+tr("frame_settings.output_position")+" ")+(target+1)+".":""));
}
function activeFrame(){
  const picture=inspectedCell??topTimelinePicture(selected);
  return frameParticipation(selected,picture,selectedOutput);
}
function frameLayers(index){
  const cell=track.children[index],{slot,position,ref}=cell.dataset;
  const clip=state.slots[slot],pos=Number(position),r=clip.recipe;
  const baseRow=Number(cell.dataset.row),baseLane=laneLayout.lanes[baseRow];
  const under=replacementCells[index],src=Number(under?.dataset.source??pos+1)-1;
  const replaced=under?.hasAttribute("data-source");
  const image=r.art_frames?.[src]??r.repairs[src],foreign=r.foreign_frames?.[src];
  const baseInfo=frameChanges(clip,pos,false);
  const layers=[{id:"base",lane:baseLane,title:baseLane==null?tr("frame_settings.source_frame"):laneTitle(baseLane),row:baseRow,
    info:baseInfo,edited:baseInfo.length>0,note:clip.comments?.base?.[pos],drawing:true}];
  for(const [i,id] of laneLayout.lanes.entries()){
    const record={id,lane:id,title:laneTitle(id),row:i,info:[],edited:false};
    const patch=laneLayout.patches?.[id]?.[ref];
    if(!patch&&id===replacementLane(ref)&&(replaced||clip.comments?.edits?.[pos])){
      record.legacy=true;
      if(replaced){
        const name=foreign?sourceLabel(...foreign):image?pictureName(r,image):sourceLabel(slot,src);
        record.info=[(tr("frame_settings.replacement")+" ")+name,...frameChanges(clip,src,true).filter(line=>src!==pos||!baseInfo.includes(line))];
        record.edited=record.drawing=true;
      }
      record.note=clip.comments?.edits?.[pos]??under?.dataset.note;
    }else if(patch){
        const name=displayLabel(state.resources[patch.image]?.name)??tr("frame_settings.image");
        record.info=[name+(patch.source_frame!=null?(tr("frame_settings.frame")+" ")+(patch.source_frame+1):""),
          (patch.points.length?(tr("frame_settings.mask")+" ")+maskSummary(patch):tr("frame_settings.entire_image"))+(tr("frame_settings.opacity")+" ")+Math.round(patch.opacity*100)+"%"];
        if(patch.points.length)record.info.push(patch.smooth?tr("modifier.smooth_contour"):tr("frame_settings.polygonal_contour"));
        record.edited=record.drawing=record.patch=true;record.note=patch.note;
    }
    if(id===baseLane&&!record.edited&&!record.note)continue;
    layers.push(record);
  }
  layers.sort((a,b)=>b.row-a.row);
  const omitted=planIndex(clip.plan,pos)<0;
  for(const layer of layers){
    const key=layer.id==="base"?ref:layer.id+":"+ref;
    const hidden=laneLayout.hidden_cells?.includes(key);
    const muted=laneLayout.mute.includes(layer.lane)||laneLayout.solo.length&&!laneLayout.solo.includes(layer.lane);
    const timingState=timingFrameStates.get(layer.row)?.get(index);
    layer.visibility=omitted?tr("frame_settings.skipped_in_edit"):hidden?tr("frame_settings.cell_hidden"):muted?tr("frame_settings.track_muted"):null;
    layer.timing=timingState;
  }
  applyVisibility(layers,clip.visibility?.[pos]);
  for(const layer of layers)layer.visibility||=layer.timing;
  return layers;
}

const markCache=new Map();
function renderFrameMarks(delta=null){
  if(!delta)timelineLayers.clear();
  const marks=el("editMarks"),doc=document.createDocumentFragment(),count=track.childElementCount;
  const stale=new Set(delta?[...markCache.keys()].filter(k=>delta.columns.has(Number(k.split("/")[0]))):markCache.keys());
  const affected=new Map();
  for(const [id,g] of Object.entries(laneLayout?.effects??{})){
    if(!isFrameEffect(g))continue;
    const [i]=effectPositions(g.chunks);
    if(i==null||delta&&!delta.columns.has(i))continue;
    if(!affected.has(i))affected.set(i,[]);
    affected.get(i).push([id,g]);
  }
  if(mode==="after")for(const i of delta?.columns??Array.from(track.children,(_,i)=>i)){
    const cell=track.children[i];
    if(!cell.dataset.ref)continue;
    const {slot,position}=cell.dataset,pos=Number(position),label=sourceLabel(slot,pos);
    const layers=frameLayers(i);
    timelineLayers.set(i,layers);
    const inventory=affected.has(i)||layers.some(l=>l.edited)?frameModifiers(i,affected.get(i)??[]):null;
    for(const layer of layers){
      if(layer.row<0||layer.id==="base"&&overlayAt(layer.lane,i))continue;
      if(layer.id!=="base"&&!layer.edited&&!layer.note)continue;
      const local=inventory?localModifierRows(inventory,layer,Number(cell.dataset.row)):[];
      const relation=layerRelation(layer);
      if(!layer.visibility&&!relation&&!local.length&&!layer.note)continue;
      const key=i+"/"+layer.row;
      const signature=JSON.stringify([count,cell.dataset.ref,label,layer.id,layer.title,layer.visibility,relation,
        local.map(r=>[r.kind,r.id,r.mask,r.enabled,r.detail,!!r.patch]),layer.note,visualRow(layer.row)]);
      const old=markCache.get(key);
      stale.delete(key);
      if(old?.signature===signature&&old.stack.parentNode===marks)continue;
      old?.stack.remove();
      const stack=node("div","","frame-marks");
      markCache.set(key,{signature,stack});
      stack.dataset.index=i;stack.dataset.layer=layer.id;
      stack.dataset.row=layer.row;
      stack.style.left=(i*100/count)+"%";stack.style.width=(100/count)+"%";
      stack.style.top="calc("+rowTop(visualRow(layer.row))+" + 2px)";
      function icon(cls,title,tip){
        const b=node("button","",cls);b.setAttribute("aria-label",title+" / "+label);
        b.dataset.tip=tip;return b;
      }
      if(layer.visibility||relation){
        const indicator=node("span","",layer.visibility?"covered-mark":"mix-mark");
        if(!layer.visibility){
          indicator.dataset.mix=layer.mix==="mask"||layer.through==="mask"?"mask":"blend";
          if(layer.mix)indicator.textContent=layer.above?"↕":"↓";
          else indicator.classList.add("part-visible");
        }
        indicator.setAttribute("role","img");
        indicator.setAttribute("aria-label",label+" / "+layer.title);
        indicator.dataset.tipTitle=label;
        indicator.setAttribute("aria-description",layer.visibility||relation);
        indicator.tabIndex=0;
        setTip(indicator,{title:label,text:layer.visibility||relation,icon:layer.mix?
          "M12 3v18m-6-6 6 6 6-6"+(layer.above?"M6 9l6-6 6 6":""):
          "M2 12Q12-2 22 12 12 26 2 12ZM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0"});
        stack.append(indicator);
      }
      if(layer.note){
        const note=icon("comment-mark",tr("frame_settings.comment"),layer.note);
        setTip(note,()=>({title:tr("frame_settings.comment"),meta:label,icon:"M3 4h18v13H9l-5 4v-4H3zM7 9h10M7 13h5",
          text:layer.note,footer:trial||disabledGroups.size?"":tr("frame_settings.right_click_to_edit")}));
        note.oncontextmenu=ev=>{
          ev.preventDefault();ev.stopPropagation();
          if(trial||disabledGroups.size)return;
          if(layer.id==="base"||layer.legacy)editComment(slot,pos,layer.id==="base"?"base":"edits",layer.note);
          else openFrameSettings(slot,pos,i,layer.id,true);
        };
        stack.append(note);
      }
      for(const [item,r] of (local.length>3?[null]:local).entries()){
        const title=r?localTitle(r):tr("frame_settings.modifiers")+local.length+")";
        const settings=modifierButton(r?.kind??"bundle",title+" / "+label,r?.detail||label,()=>openLocalModifier(i,layer,r));
        settings.classList.add("settings-mark");
        settings.style.gridRow=String(item+1);
        settings.dataset.tipTitle=label;
        setTip(settings,modifierTip);
        if(r){
          settings.dataset.item=item;
          settings.classList.toggle("mod-off",!r.enabled);
        }
        markMasked(settings,r?r.mask:local.filter(row=>row.mask).map(row=>localTitle(row)+" / "+row.mask).join("\n"));
        settings.addEventListener("click",ev=>ev.stopPropagation());
        stack.append(settings);
      }
      doc.append(stack);
    }
  }
  for(const key of stale){markCache.get(key).stack.remove();markCache.delete(key);}
  marks.append(doc);
  if(!delta||delta.ids.size)renderEffectOutlines(delta);
}

const patchCache=new WeakMap();
function renderLaneCells(refs,hidden){
  const doc=document.createDocumentFragment();
  const stale=new Map([...laneCells.children].map(cell=>[cell.dataset.ref,cell]));
  for(const [row,lane] of laneLayout.lanes.entries()){
    const rowCells=new Map();
    overlays.set(lane,rowCells);
    const cells=laneLayout.patches?.[lane]??{};
    const muted=laneLayout.mute.includes(lane)||laneLayout.solo.length>0&&!laneLayout.solo.includes(lane);
    for(const [i,base] of Array.from(track.children).entries()){
      const ref=base.dataset.ref,patch=cells[ref],pos=Number(base.dataset.position),slot=base.dataset.slot;
      if(!ref)continue;
      const legacy=!patch&&lane===replacementLane(ref)&&replacementCells[i]?.hasAttribute("data-source");
      if(!legacy&&!patch)continue;
      const key=lane+":"+ref,title=laneTitle(lane)+" / "+sourceLabel(slot,pos);
      const old=stale.get(key);
      const signature=patch&&JSON.stringify([i,row,patch.image,patch.source_frame,!!patch.points.length,state.resources[patch.image]?.name]);
      if(old&&patch&&patchCache.get(old)===signature){
        old.classList.toggle("cell-hidden",hidden.has(key));
        old.classList.toggle("lane-muted",muted);
        stale.delete(key);refs.add(key);rowCells.set(i,old);
        continue;
      }
      const cell=legacy?replacementCells[i]:node("button","");
      if(old===cell)stale.delete(key);
      if(patch)patchCache.set(cell,signature);
      cell.dataset.index=i;cell.dataset.row=row;
      cell.dataset.ref=lane+":"+ref;
      cell.style.gridColumn=i+1;cell.style.gridRow=row+1;
      cell.setAttribute("aria-label",title);cell.setAttribute("aria-haspopup","dialog");
      cell.classList.toggle("cell-hidden",hidden.has(cell.dataset.ref));
      cell.classList.toggle("lane-muted",muted);
      refs.add(cell.dataset.ref);
      if(patch){
        cell.dataset.source=patch.image;
        const name=displayLabel(state.resources[patch.image]?.name)??tr("layer.replacement");
        const caption=name+(patch.source_frame!=null?(" "+tr("comparison_view.symbol_2"))+(patch.source_frame+1):"");
        cell.append(assetThumb(patch.image,patch.source_frame??0),node("span",caption));
      }
      const open=()=>openFrameSettings(slot,pos,i,lane);
      cell.onclick=event=>{if(!suppressClick)clickTimelineCell(event,cell,i);};
      cell.ondblclick=()=>{if(!trial&&!disabledGroups.size)open();};
      const menu=(x,y,status)=>{
        const items=[node("strong",title+" / "+status.text),
          action(tr("frame_settings.replace_frame"),()=>{closeMenus();pickSource(pos,slot,i,patch?.image,legacy?null:lane);}),
          action(tr("frame_settings.frame_modifiers"),open),...pickedMenu(cell)];
        if(legacy)items.push(commentAction(slot,pos,"edits",cell.dataset.note));
        items.push(action(tr("frame_settings.remove_frame"),()=>{closeMenus();return legacy?restoreReplacement(pos+1,slot):timelineEdit("remove_patch",{lane,frames:[ref]});}));
        openMenu("frameMenu",x,y,items);
      };
      cell.openFrameMenu=menu;
      cell.oncontextmenu=event=>{
        if(trial||disabledGroups.size)return;
        event.preventDefault();choose(i,{picture:cell,cell});
        menu(event.clientX,event.clientY,activeFrame());
      };
      rowCells.set(i,cell);
      if(!cell.parentNode)doc.append(cell);
    }
  }
  for(const cell of stale.values())cell.remove();
  laneCells.append(doc);
}

function openFrameSettings(slot,pos,display,initial,editImmediately=false){
  const column=display,outputs=drawingOutputs(column);
  const omitted=!outputs.length;
  const direct=initial!=="base"&&!!laneLayout.patches?.[initial]?.[track.children[column].dataset.ref];
  if(!direct&&!omitted)display=drawingOutput(column);
  const address=outputFrame(display);
  slot=address.slot;pos=address.pos;
  stop();closeMenus();closeTip();choose(column);
  const dialog=el("frameSettings"),art=el("patchArt");
  let clip=state.slots[slot];
  const ref=address.ref,donor=omitted?pos:address.i;
  const canvas=el("patchCanvas"),ctx=canvas.getContext("2d"),opacity=el("patchOpacity");
  const detail=el("patchContour");
  const guides=el("patchGuides");
  const field=bindMaskControls("patch",{
    smooth:()=>changePatch(tr("frame_settings.contour_bend")),
    invert:()=>changePatch(tr("frame_settings.invert_mask")),
    feather:()=>changePatch(tr("frame_settings.feather")),
    remove:()=>contour.remove(),
    clear:()=>{points=[];handles=[];invert.checked=false;contour.reset();changePatch(tr("frame_settings.remove_contour"));}
  });
  const shape=field("Smooth"),feather=field("Feather"),invert=field("Invert");
  const jobs=requestOwner();
  let handles=[],maskKey="",readyKey="",maskTimer;
  function resetMatte(){
    clearTimeout(maskTimer);jobs.cancel();overlay?.close();overlay=null;maskKey="";readyKey="";
  }
  function geometry(){
    return {points,smooth:shape.checked,invert:invert.checked,handles,feather:Number(feather.value)};
  }
  let local=null,baseline="";
  const patchState=()=>({...geometry(),image:art.value,frame:sourceFrame.value,opacity:opacity.value,note:note.value});
  function restorePatch(data){
    const reload=data.image!==art.value||data.frame!==sourceFrame.value;
    points=data.points;handles=data.handles;art.value=data.image;sourceFrame.value=data.frame;
    shape.checked=data.smooth;invert.checked=data.invert;opacity.value=data.opacity;
    note.value=data.note;feather.value=data.feather;contour.reset();
    if(reload)preview();else draw();
  }
  const note=el("patchNote");
  const sourceFrame=el("patchSourceFrame");
  let points=[],background=null,overlay=null,ticket=0,project=scene,revision=state.revision;
  let editingLayer=null;
  const readOnly=omitted||!!trial||!!disabledGroups.size;
  let overviewPair=null,inventory=null,framing=false;
  const stage=el("homeStage"),surface=el("homeSurface"),box=el("homeBox");
  function layoutHome(){
    if(!canvas.width||!stage.clientWidth)return;
    surface.viewport=clip.meta.viewport;
    const crop=framing?inventory?.crop:null;
    sizeCropSurface(surface,stage,canvas.width/canvas.height,crop);
    box.hidden=!crop||!overviewPair;
    if(!box.hidden)placeCropBox(box,crop);
  }
  const stopLayout=observeLayout(layoutHome,stage);
  bindCropBox(box,surface,()=>inventory?.crop,values=>placeCropBox(box,values),
    values=>{if(values)inventory.editCrop(values);else layoutHome();},()=>readOnly||!!editingLayer);
  function showHome(showBox){
    if(!overviewPair)return;
    framing=showBox;
    el("homeFraming").checked=framing;
    layoutHome();
    wipe.refresh();
    el("settingsPreviewLabel").textContent=omitted||address.hidden?tr("frame_settings.skipped_during_playback"):"";
  }
  el("homeFraming").onchange=e=>showHome(e.target.checked);
  function patchDraft(){
    return {lane:editingLayer,frames:[ref],image:art.value,source_frame:Number(sourceFrame.value)-1,
      ...geometry(),opacity:Number(opacity.value)/100};
  }
  function compareFrame(){
    if(editingLayer){
      const params=[{omit_patch:String(editingLayer)},{draft_patch:JSON.stringify(patchDraft())}];
      openFramePair(display,editVariants(display,slot,pos,donor,params,(tr("frame_settings.overlay")+" ")+laneTitle(editingLayer)));
      return;
    }
    const layers=settingsPair(column,initial);
    const choices=timelineExposure(column)<0?layers:[{index:column,value:"raw"},{index:column,value:"result"}];
    openFramePair(column,choices,{layers});
  }
  bindEditorModes(dialog,compareFrame);
  const status=msg=>el("patchStatus").textContent=msg;
  function listLayers(focus){
    const rows=frameLayers(display).reverse().filter(layer=>layer.edited||layer.note).map(layer=>{
      const row=node("article","","settings-layer"),heading=node("header","");
      row.classList.toggle("current",layer.id===focus);
      heading.append(node("strong",layer.title),node("small",layer.visibility||layerRelation(layer)||(layer.drawing?tr("frame_settings.enabled"):tr("frame_settings.empty"))));
      row.append(heading);
      for(const line of layer.info)row.append(node("p",line));
      if(layer.note)row.append(node("p",(tr("frame_settings.comment_2")+" ")+layer.note));
      if(laneLayout.patches?.[layer.id]?.[ref]){
        const button=action(tr("frame_settings.layer_contour_and_opacity"),()=>selectPatch(layer.id));
        button.disabled=readOnly;row.append(button);
      }
      return row;
    });
    el("settingsList").replaceChildren(...rows);
    el("layerDetails").hidden=!rows.length;
    inventory=modifierMenu(display,readOnly,dialog,()=>openFrameSettings(slot,pos,column,initial),selectPatch,initial,column,omitted);
    const time=clip.meta.times[pos],duration=(clip.meta.times[pos+1]??clip.meta.duration)-time;
    const facts=[sourceLabel(slot,pos)+" / "+sec(time)+" / "+(Math.round(duration*10000)/10).toLocaleString(studioConfig.language)+(" "+tr("frame_settings.ms"))];
    if(clip.meta.name)facts.push((tr("frame_settings.source")+" ")+displayLabel(clip.meta.name));
    if(clip.recipe.protect.includes(pos))facts.push(tr("frame_settings.frame_pinned_in_the_edit"));
    const review=clip.base_assessments?.[pos];
    facts.push((tr("frame_settings.source_quality_by_ai")+" ")+(qualityNames[review?.quality]??tr("help.not_reviewed"))+(review?.reason?" - "+review.reason:""));
    const replacement=replacementCells[display],lane=replacementLane(ref);
    if(laneLayout.lanes.includes(lane)&&replacement?.hasAttribute("data-source")){
      const assessed=clip.assessments?.[Number(replacement.dataset.source)-1];
      facts.push(tr("frame_settings.replacement_quality_by_ai")+laneTitle(lane)+"): "+(qualityNames[assessed?.quality]??tr("help.not_reviewed"))+(assessed?.reason?" - "+assessed.reason:""));
    }
    if(exposureAtCell(display)>=0){
      const metrics=Object.keys(methods).map(k=>[k,metricValue(k,display)]).filter(([,v])=>v!=null);
      if(metrics.length)facts.push(metrics.map(([k,v])=>methods[k][0]+" "+motionValue(k,v)).join(", "));
    }
    el("settingsFacts").textContent=facts.join("\n");
  }
  function listArt(value){
    const entries=Object.entries(state.resources).sort((a,b)=>a[1].name.localeCompare(b[1].name,"ru"));
    art.replaceChildren(option("",tr("frame_settings.select_asset")));
    for(const [kind,title] of [["art",tr("frame_settings.images")],["video",tr("frame_settings.source_videos")]]){
      const group=document.createElement("optgroup");group.label=title;
      for(const [id,a] of entries)if(a.kind===kind)group.append(option(id,a.name));
      if(group.childElementCount)art.append(group);
    }
    art.value=value||"";
  }
  function draw(){
    if(!editingLayer||!background)return;
    const w=canvas.width,h=canvas.height;
    field("FeatherValue").value=feather.value+" px";el("opacityValue").value=opacity.value+"%";
    const valid=!!art.value&&(!points.length||points.length>=3);
    const key=valid?JSON.stringify({revision,slot,i:donor,pos,patch:patchDraft()}):"";
    if(key!==maskKey){
      clearTimeout(maskTimer);maskKey=key;
      const job=jobs.start();
      if(key)maskTimer=setTimeout(async()=>{
        try{
          const res=await fetch(previewUrl("/api/patch-preview"),{method:"POST",
            headers:{"X-Contrast-Studio":"1","Content-Type":"application/json"},body:key,signal:job.signal});
          if(!res.ok)throw Error((await res.json()).error||tr("frame_settings.could_not_display_the_mask"));
          const bitmap=await createImageBitmap(await res.blob());
          if(!job.active()||!dialog.open||!editingLayer){bitmap.close();return;}
          overlay?.close();overlay=bitmap;readyKey=key;draw();
        }catch(err){if(job.active()){maskKey="";status(err.message);}}
      },45);
    }
    ctx.drawImage(valid&&overlay?overlay:background,0,0,w,h);
    detail.hidden=!points.length||!guides.checked;
    if(!detail.hidden){
      detail.width=w;detail.height=h;
      contour.paint(detail.getContext("2d"));
    }
    field("DeletePoint").disabled=field("ClearMask").disabled=!points.length||readOnly;
    const pending=valid&&key!==readyKey;
    syncApply(el("patchSave"),JSON.stringify(patchState())!==baseline,valid&&!readOnly&&!!overlay,pending);
    const reason=!art.value?tr("frame_settings.choose_a_layer_image"):!valid?tr("frame_settings.place_at_least_three_contour_points"):pending?tr("frame_settings.updating_result"):"";
    setComparisonAvailability(dialog,reason);
    status(reason);
  }
  async function image(url){
    const img=new Image();img.src=url;await img.decode();return img;
  }
  async function preview(){
    const id=++ticket;el("patchSave").disabled=true;
    setComparisonAvailability(dialog,tr("frame_settings.wait_for_the_layer_image_to_load"));
    resetMatte();background=null;detail.hidden=true;ctx.clearRect(0,0,canvas.width,canvas.height);
    const resource=state.resources[art.value],video=resource?.kind==="video";
    el("patchSourceIndex").hidden=!video;
    sourceFrame.disabled=!video||readOnly;sourceFrame.max=String(resource?.count??1);
    if(video&&(!sourceFrame.validity.valid||!sourceFrame.value)){status((tr("frame_settings.choose_a_frame_from_1_to")+" ")+resource.count);return;}
    try{
      const url=frameUrl({key:slot,i:donor,pos,raw:0},0)+"&omit_patch="+encodeURIComponent(editingLayer);
      const under=await image(url);
      if(id!==ticket||!dialog.open)return;
      background=under;canvas.width=under.naturalWidth;canvas.height=under.naturalHeight;
      layoutHome();draw();wipe.refresh();
    }catch(err){if(id===ticket)status(tr("frame_settings.could_not_load_the_mask_image"));}
  }
  async function overview(focus){
    el("patchBack").hidden=true;
    contour.reset();local?.dispose();local=null;
    const id=++ticket;
    resetMatte();
    editingLayer=null;background=null;overlay=null;overviewPair=null;detail.hidden=true;
    el("modifierHome").hidden=false;
    el("patchSettings").hidden=true;canvas.classList.remove("editing");listLayers(focus);
    const excluded=omitted||address.hidden;
    if(excluded)inventory.crop=null;
    framing=!!inventory.crop;
    el("homeCrop").hidden=!framing;
    el("homeFraming").disabled=true;
    setComparisonAvailability(dialog,"");
    box.hidden=true;
    const label=el("settingsPreviewLabel");
    label.textContent=tr("frame_settings.loading_frame");
    ctx.clearRect(0,0,canvas.width,canvas.height);
    try{
      const url=frameUrl({key:slot,i:excluded?pos:donor,pos,raw:Number(excluded)},0)+"&on_canvas=1";
      const [uncropped,img]=await Promise.all([
        inventory.crop?image(url+"&draft_effect=crop&effect_id="+inventory.cropId):null,image(url)]);
      if(id!==ticket||!dialog.open)return;
      canvas.width=img.width;canvas.height=img.height;overviewPair=[uncropped,img];showHome(framing);
      el("homeFraming").disabled=false;
    }catch{if(id===ticket)label.textContent=tr("frame_settings.could_not_load_frame");}
  }
  function selectPatch(lane){
    el("patchBack").hidden=false;
    resetMatte();
    editingLayer=lane;listLayers(lane);
    framing=false;box.hidden=true;
    el("modifierHome").hidden=true;
    el("patchSettings").hidden=false;canvas.classList.add("editing");
    el("patchHeading").textContent=(tr("frame_settings.overlay")+" ")+laneTitle(lane);
    el("settingsPreviewLabel").textContent=(tr("frame_settings.result")+" ")+laneTitle(lane);
    const patch=laneLayout.patches?.[lane]?.[ref];
    el("patchSource").open=!patch;
    sourceFrame.value=(patch?.source_frame??0)+1;
    listArt(patch?.image);points=structuredClone(patch?.points??[]);opacity.value=(patch?.opacity??1)*100;
    handles=structuredClone(patch?.handles??points.map(()=>null));contour.reset();
    shape.checked=!patch||!!patch.smooth;invert.checked=!!patch?.invert;feather.value=patch?.feather??0;guides.checked=true;
    shape.disabled=invert.disabled=feather.disabled=readOnly;
    el("patchSam").disabled=readOnly||address.hidden;
    el("patchSam").onclick=perform(()=>maskLab.open({
      host:dialog,project,media:state.media_revision,positions:[display],at:0,replace:!!points.length,
      valid:()=>editingLayer===lane&&state.revision===revision,
      use(options){
        points=options.mask.points;handles=[];shape.checked=false;guides.checked=true;
        contour.reset();changePatch(tr("sam.change"));
      }
    }));
    note.disabled=readOnly;note.value=patch?.note??"";
    baseline=patch?JSON.stringify(patchState()):"";
    local=bindDraftHistory(dialog,el("patchSave"),patchState,restorePatch,()=>readOnly||busyEdit||dialog.hasAttribute("data-comparing"));
    el("patchRemove").disabled=readOnly||!patch;preview();
  }
  function guard(){
    if(scene!==project||state.revision!==revision)throw Error(tr("frame_settings.the_edit_changed_reopen_frame_settings"));
  }
  function perform(fn){return async()=>{try{guard();await fn();}catch(err){status(err.message);error(err);}};}
  dialog.changeStack=async(op,body)=>{
    guard();
    const active=document.activeElement,info=dialog.querySelector(".settings-info");
    const id=active.closest("[data-effect]")?.dataset.effect;
    const label=active.getAttribute("aria-label"),scroll=info.scrollTop;
    await timelineEdit(op,body);
    if(!dialog.open||dialog.maskPreview!==maskPreview||editingLayer!==null)return;
    revision=state.revision;clip=state.slots[slot];
    const pending=overview(initial);
    const row=[...info.querySelectorAll("[data-effect]")].find(r=>r.dataset.effect===id);
    const button=row?[...row.querySelectorAll("button")].find(b=>b.getAttribute("aria-label")===label):el("stackPaste");
    (op==="toggle_effect"?row?.querySelector(".mod-power"):button?.disabled?row?.querySelector(".mod-card"):button)?.focus({preventScroll:true});
    info.scrollTop=scroll;
    await pending;
  };
  el("settingsHeading").textContent=(tr("frame_settings.modifiers_2")+" ")+frameAddress(column).label+(omitted?(" "+tr("frame_settings.skipped_by_timing")):display!==column?(" "+tr("frame_settings.output"))+(display+1):"");
  if(!dialog.open)dialog.showModal();
  function changePatch(label,reload=false){
    local?.record(label);
    if(reload)preview();else draw();
  }
  const contour=bindContour(canvas,{
    read:geometry,enabled:()=>!!editingLayer&&guides.checked&&!readOnly&&!!background,
    render:draw,message:status,
    change:(m,op)=>{
      points=m.points;handles=m.handles;
      changePatch(op?.kind==="delete"?tr("frame_settings.delete_point"):op?tr("frame_settings.insert_point"):tr("frame_settings.mask_contour"));
    }
  });
  const wipe=editingWipe(surface,choice=>{
    if(choice==="without"&&editingLayer)return background?.src;
    if(choice==="without"&&inventory?.crop&&overviewPair?.[0])return overviewPair[0].src;
    const raw=choice==="raw"||choice==="without";
    return frameUrl({key:slot,pos,i:raw?frameAddress(column).pos:donor,raw:Number(raw)},0)+"&on_canvas=1";
  },{
    priority:e=>contour.hit(e),
    context:()=>editingLayer?"layer":inventory?.crop?"crop":"overview",
    onSplit:visible=>{
      if(!editingLayer&&overviewPair)ctx.drawImage(overviewPair[framing&&!visible?0:1],0,0);
    }
  });
  const maskPreview=dialog.maskPreview=()=>editingLayer?geometry():null;
  if(editImmediately)selectPatch(initial);else overview(initial);
  dialog.onclose=()=>{++ticket;resetMatte();stopLayout();};
  el("patchBack").onclick=()=>overview(editingLayer);
  el("closeSettings").onclick=()=>dialog.close();
  art.onchange=()=>{sourceFrame.value=1;changePatch(tr("frame_settings.mask_source"),true);};
  sourceFrame.oninput=()=>changePatch(tr("frame_settings.layer_frame"),true);
  opacity.oninput=()=>changePatch(tr("frame_settings.opacity_2"));
  note.oninput=()=>changePatch(tr("frame_settings.comment_3"));
  guides.onchange=draw;
  el("patchUpload").disabled=art.disabled=opacity.disabled=readOnly;
  el("patchUpload").onchange=perform(async()=>{
    const input=el("patchUpload"),file=input.files[0];input.value="";if(!file)return;
    const data=await importResource(file,"art");await refresh(data);revision=state.revision;
    listArt(data.imported_asset);local?.record(tr("frame_settings.mask_source"));await preview();
  });
  function applyPatch(op,data){
    return perform(async()=>{
      await timelineEdit(op,data());
      if(!dialog.open||dialog.maskPreview!==maskPreview)return;
      revision=state.revision;clip=state.slots[slot];overview(editingLayer);
    });
  }
  el("patchSave").onclick=applyPatch("patch",()=>({...patchDraft(),note:note.value}));
  el("patchRemove").onclick=applyPatch("remove_patch",()=>{
    return {lane:editingLayer,frames:[ref]};
  });
}
