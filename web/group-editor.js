"use strict";

// Group membership is the ordered set of source spans, independent of the playhead.
function effectsOnRange(chunks){
  const key=JSON.stringify(chunks);
  return Object.entries(laneLayout.effects??{})
    .filter(([,g])=>JSON.stringify(g.chunks)===key)
    .sort((a,b)=>(a[1].order??0)-(b[1].order??0));
}
function groupEntry(kind,id=null,saved=null){
  return {uid:id??crypto.randomUUID(),id,kind,enabled:saved?.enabled!==false,
    keys:structuredClone(saved?.keys),options:structuredClone(saved?.options??{})};
}
function captureGroup(){
  if(fx.entry)Object.assign(fx.entry,{keys:fx.keys,options:fx.options});
  return fx.group;
}
function initEffectGroup(){
  const active=fx.positions.length>1&&!fx.config.projectPreset;
  el("fxGroup").hidden=!active;
  el("fxParameters").hidden=false;
  el("fxCatalog").hidden=true;
  el("fxCards").hidden=false;
  el("fxGroup").scrollTop=0;
  if(!active)return;
  fx.group=effectsOnRange(fx.chunks).map(([id,g])=>groupEntry(g.kind,id,g));
  fx.originalIds=fx.group.map(row=>row.id);
  fx.entry=fx.group.find(row=>row.id===fx.id);
  if(!fx.entry){
    fx.entry=groupEntry(fx.kind);
    fx.group.push(fx.entry);
  }
  captureGroup();
  // Opening a different panel must not save its editor defaults to an untouched effect.
  fx.loadedEntries=new Map();
  for(const entry of fx.group){
    if(!entry.id)continue;
    if(entry!==fx.entry)prepareModifierOptions(entry);
    fx.loadedEntries.set(entry.id,JSON.stringify([entry.keys,entry.options]));
  }
  fx.allowNoise=canAddNoise(fx.positions);
}
function incompleteEntry(row){
  return row.kind==="lightmap"&&!row.options.map||maskIncomplete(row.options);
}
function groupCommand(preview=false){
  const group=captureGroup(),rows=[];
  let active=-1;
  for(const entry of group){
    const {id,kind,enabled}=entry;
    let {keys,options}=entry;
    if(id&&fx.loadedEntries.get(id)===JSON.stringify([keys,options])){
      ({keys,options}=laneLayout.effects[id]);
    }
    if(preview&&incompleteEntry(entry)){
      if(kind==="lightmap"&&!options.map)continue;
      if(!id&&options.mask?.points.length<3)continue;
      options=previewContours(options);
    }
    if(entry===fx.entry)active=rows.length;
    rows.push({id,kind,keys,enabled,options});
  }
  const removed=fx.originalIds.filter(id=>!group.some(r=>r.id===id));
  return {rows,removed,...(preview?{active}:{})};
}
function groupScope(entry){
  if(entry.kind==="denoise")return tr("modifier.final_frame");
  const o=entry.options;
  if(o.lane_track)return tr("effect_brackets.by_frame");
  return o.lane==null?compositeScope(o):laneTitle(o.lane);
}
function groupPhase(row){
  if(row.kind==="denoise")return "output";
  if(row.kind!=="opacity")return "pixels";
  const phases=new Set();
  for(const [at,i] of fx.positions.entries()){
    const lane=effectLane(row,at);
    if(lane==null)continue;
    const layer=timelineLayers.get(i)?.find(l=>l.lane===lane);
    phases.add(layer?.patch?"alpha":"pixels");
  }
  return phases.size>1?"mixed":phases.has("alpha")?"alpha":"pixels";
}
function groupStage(row){
  return JSON.stringify([row.options.lane_track??row.options.lane,groupPhase(row)]);
}
function sortedGroup(){
  return stackOrder(fx.group.map((g,order)=>({g:{...g,order},at:fx.at,entry:g,
    patchTarget:groupPhase(g)==="alpha"}))).map(r=>r.entry);
}
function addGroupModifier(kind,visibility=null){
  const row=groupEntry(kind);
  if(visibility){
    row.options=visibility;
    row.keys=[{at:0,values:[0],ease:"linear"}];
    appendContour(row.options);
  }
  fx.group.push(row);
  activateGroupEntry(row,(tr("group_editor.add")+" ")+modCatalog[kind][0],!!visibility);
}
function showGroupCatalog(open){
  el("fxMaskTargets").hidden=true;
  el("fxCards").hidden=false;
  const available=sortedGroup();
  const used=new Set(fx.group.map(r=>r.kind));
  modifierCards(el("fxCards"),kind=>{
    if(kind!=="mask"){
      if(fx.group.some(r=>r.kind===kind))return;
      addGroupModifier(kind);
      return;
    }
    const targets=el("fxMaskTargets");
    el("fxCards").hidden=true;
    targets.hidden=false;
    const header=node("div","","fx-row");
    const back=action("←",()=>showGroupCatalog(true));
    back.dataset.tip=tr("group_editor.return_to_the_modifier_catalog");
    back.setAttribute("aria-label",back.dataset.tip);
    header.append(back,node("strong",tr("group_editor.mask_target")));
    targets.replaceChildren(header);
    visibilityTargets(targets,options=>addGroupModifier("opacity",options));
    if(available.length)targets.append(node("strong",tr("group_editor.restrict_effect_to_mask")));
    for(const entry of available){
      const button=action(groupName(entry)+" / "+groupScope(entry),()=>{
        const index=appendContour(entry.options);
        activateGroupEntry(entry,tr("group_editor.add_mask"),true,index);
      });
      button.disabled=maskIncomplete(entry.options);
      button.dataset.tip=button.disabled?tr("group_editor.finish_or_delete_the_open_contour"):tr("group_editor.add_an_independent_contour_to_this_effect");
      button.dataset.kind=entry.kind;
      button.prepend(modIcon(entry.kind));
      targets.append(button);
    }
    targets.scrollIntoView({block:"start"});
  },{used,canDenoise:fx.allowNoise});
  modifierLibrary("fx",fx.group.length,open,showGroupCatalog);
  el("fxGroup").scrollTop=0;
}
function groupName(entry){
  const name=modCatalog[entry.kind][0],similar=fx.group.filter(r=>r.kind===entry.kind);
  return similar.length>1?name+" "+(similar.indexOf(entry)+1):name;
}
function syncEffectGroup(){
  captureGroup();
  const root=el("fxGroup"),stack=el("fxStack");
  root.inert=!!fx.tracking;
  const stamp=JSON.stringify([fx.entry?.uid,fx.maskIndex,fx.group.map(r=>[r.uid,r.enabled,
    maskLayers(r.options).map(o=>[o.mode,!!o.invert]),incompleteEntry(r),groupScope(r)])]);
  if(stamp===fx.stackStamp)return;
  fx.stackStamp=stamp;
  if(fx.entry)el("fxParamTitle").replaceChildren(modIcon(fx.kind),groupName(fx.entry));
  showGroupCatalog(!fx.group.length||!el("fxCatalog").hidden);
  stack.replaceChildren();
  if(!fx.group.length)stack.append(node("small",tr("group_editor.no_effects_left_in_this_range")));
  const ordered=sortedGroup();
  const stages=new Map(ordered.map(entry=>[entry,groupStage(entry)]));
  for(const entry of ordered){
    const line=node("div","","group-line");
    line.classList.toggle("group-off",!entry.enabled);
    const name=groupName(entry);
    const select=action("",()=>activateGroupEntry(entry));
    select.className="group-owner";
    select.dataset.kind=entry.kind;
    select.setAttribute("aria-pressed",String(entry===fx.entry));
    setTip(select,()=>incompleteEntry(entry)?
      {title:name,icon:modPath(entry.kind),text:hint}:
      {...groupEffectTip(entry,name,0,fx.positions.length-1),footer:tr("group_editor.open_settings_and_keys")});
    const incomplete=incompleteEntry(entry);
    const hint=entry.kind==="lightmap"&&!entry.options.map?tr("modifier.calculate_map"):tr("group_editor.finish_contour");
    line.classList.toggle("group-incomplete",incomplete);
    select.append(modIcon(entry.kind),node("strong",name),node("small",incomplete?hint:groupScope(entry)));
    line.append(select);
    const same=ordered.filter(row=>stages.get(entry)===stages.get(row));
    if(same.length>1){
      for(const [delta,text,tip] of [[-1,"↑",tr("effect_stack.apply_earlier")],[1,"↓",tr("effect_stack.apply_later")]]){
        const other=same[same.indexOf(entry)+delta];
        const button=action(text,()=>{
          const a=fx.group.indexOf(entry),b=fx.group.indexOf(other);
          [fx.group[a],fx.group[b]]=[other,entry];
          updateEffect(tr("group_editor.effect_order"));
        });
        button.disabled=!other;button.dataset.tip=tip;button.setAttribute("aria-label",tip+" / "+name);
        line.append(button);
      }
    }
    const power=action("⏻",()=>{
      entry.enabled=!entry.enabled;
      updateEffect(entry.enabled?tr("group_editor.enable_effect"):tr("group_editor.disable_effect"));
    });
    power.dataset.tip=(entry.enabled?tr("effect_brackets.disable"):tr("effect_brackets.enable"))+" / "+name;
    power.setAttribute("aria-label",power.dataset.tip);
    power.setAttribute("aria-pressed",String(entry.enabled));
    if(entry.kind!=="denoise"||fx.allowNoise)line.append(repeatModifier(entry.kind,()=>addGroupModifier(entry.kind)));
    line.append(power,removeModifierButton(name,()=>removeGroupEntry(entry)));
    if(!entry.options.mask){
      stack.append(line);
      continue;
    }
    const children=document.createDocumentFragment(),layers=maskLayers(entry.options);
    for(const [index,o] of layers.entries()){
      const title=layers.length>1?(tr("modifier.mask")+" ")+(index+1):tr("modifier.mask");
      const mask=maskLine(title,()=>activateGroupEntry(entry,null,true,index));
      const scope=(index?maskOperations[o.mode]+" / ":"")+(o.invert?tr("group_editor.outside_contour"):tr("group_editor.inside_contour"));
      mask.append(node("small",scope));
      mask.setAttribute("aria-current",String(entry===fx.entry&&index===fx.maskIndex));
      mask.setAttribute("aria-label",title+" / "+name+" / "+scope);
      setTip(mask,()=>maskTip(o,index,layers.length,fx.at,name));
      children.append(mask);
    }
    stack.append(maskedModifier(line,children,name));
  }
}
function removeGroupEntry(entry=fx.entry){
  const i=fx.group.indexOf(entry);
  if(i<0||fx.tracking)return;
  fx.group.splice(i,1);
  const next=entry===fx.entry?fx.group[i]??fx.group.at(-1):fx.entry;
  activateGroupEntry(next,(tr("group_editor.remove")+" ")+modCatalog[entry.kind][0]);
}
function activateGroupEntry(entry,label=null,draw=false,index=null){
  const previous=fx;
  stopEffect();
  clearTimeout(previous.timer);
  previous.jobs.cancel();
  el("fxCatalog").hidden=true;
  const kind=entry?.kind??"color";
  const same=entry&&entry.uid===previous.entry?.uid;
  const maskIndex=index??(same?Math.min(previous.maskIndex,entry.options.extra_masks?.length??0):0);
  fx={...previous,kind,id:entry?.id??null,entry,maskIndex,spec:state.effect_schema.types[kind],
    config:{...previous.config,values:null,draw,lane:entry?.keys?undefined:previous.options.lane},
    keys:entry?.keys,options:entry?.options??{},point:-1,field:same?previous.field:null,keyList:same?previous.keyList:null,
    samples:[],stackStamp:null,stackToken:null,noiseToken:null,seek:null,jobs:requestOwner(),pending:true};
  prepareDraftFields(!entry?.keys);
  captureGroup();
  el("fxStatus").textContent="";
  el("fxParameters").hidden=!entry;
  buildEffectInputs();effectKeys();initModifier();
  if(!entry)el("fxAnimation").hidden=true;
  if(label)fx.history.record(label);
  fxControls();
  el("fxStack").querySelector('.group-owner[aria-pressed="true"]')?.scrollIntoView({block:"nearest"});
  sampleEffect(fx);
}
