"use strict";

const slidersPath="M3 6h5m5 0h8M3 12h11m5 0h2M3 18h3m5 0h10 M8 4h5v4H8z M14 10h5v4h-5z M6 16h5v4H6z";
const modCatalog={
  denoise:[tr("library.noise_reduction"),tr("modifiers.selected_range"),"M3 6h2m4 0h1m4 0h2m4 0h1M3 12h5m4 0h9M3 18h18"],
  crop:[tr("modifiers.transform"),tr("modifiers.crop_scale_and_perspective"),"M6 3v15h15 M3 6h15v15"],
  mask:[tr("modifier.mask"),tr("modifiers.contour_and_tracking"),"M4 17 Q6 3 19 5 L20 18 Z M3 16h3v3H3z M17 3h4v4h-4z"],
  color:[tr("markers.color"),tr("modifiers.light_contrast_and_rgb"),slidersPath],
  opacity:[tr("layer.opacity"),tr("modifiers.track_or_full_frame"),"M12 3a9 9 0 1 1 0 18a9 9 0 1 1 0-18v18 M15 6v12m3-9v6"],
  lightmap:[tr("modifiers.color_map"),tr("modifiers.match_a_reference"),"M3 5l6-2 6 3 6-2v15l-6 2-6-3-6 2z M9 3v15 M15 6v15"],
  curves:[tr("modifiers.tone_curves"),tr("modifiers.rgb_channels_mask_and_keys"),"M3 3v18h18 M4 17C15 17 9 5 20 5"],
  curve:[tr("modifiers.source_curves"),tr("modifiers.before_overlays_and_effects"),"M3 3v18h18 M4 17L11 12L20 5 M9 10h4v4H9z"]
};
const drawingIcons={
  remove:"M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7",
  layer:"M3 4h18v16H3z M3 16l6-6 5 5 3-3 4 4 M16 8h1",
  grade:"M12 3a9 9 0 1 0 0 18h2q3-1 1-4t2-4h2q3 0 2-4Q19 3 12 3Z M7 11h1m2-4h1m4 0h1",
  layerOpacity:"M3 5h18v14H3z M12 5v14m3-14v14m3-14v14"
};
function modPath(kind){
  return modCatalog[kind]?.[2]??drawingIcons[kind]??drawingIcons.layer;
}
function modIcon(kind){
  return studioIcon(modPath(kind));
}
function compositeScope(options){
  return options?.mask?tr("modifier.final_frame"):tr("modifier.full_frame");
}
// A contour belongs to its effect or overlay. It has no stack position of its own.
function maskCard(layer,index,count,at){
  return {kind:"mask",icon:modPath("mask"),title:tr("modifier.mask")+(count>1?" "+(index+1):""),
    meta:index?maskOperations[layer.mode]:"",text:contourSummary(layer,at)};
}
function maskCards(options,at=0){
  const layers=maskLayers(options);
  return layers.map((layer,index)=>maskCard(layer,index,layers.length,at)).filter(card=>card.text);
}
function maskTip(layer,index,count,at,owner){
  const card=maskCard(layer,index,count,at);
  return {...card,meta:owner,fields:card.meta?[[tr("modifiers.action"),card.meta]]:[],
    footer:tr("modifiers.edit_contour_and_feather")};
}
function maskLabels(options,at=0){
  const cards=maskCards(options,at);
  return cards.map(c=>cards.length>1?[c.title,c.meta,c.text].filter(Boolean).join(" / "):c.text);
}
function modifierMask(options,at=0){
  return maskLabels(options,at).join("\n");
}
function contourSummary(options,at){
  const mask=options?.mask&&maskAt(options,at);
  if(!mask?.points?.length)return "";
  const scope=options.invert?tr("keyframes.outside_mask"):tr("keyframes.inside_mask");
  const motion=options.track?tr("modifiers.tracking"):options.shape_keys?.length>1?tr("modifiers.keyed_contour"):"";
  return scope+", "+maskSummary(mask)+motion;
}
function modifierButton(kind,label,tip,open){
  const button=menuAction("",tip,open);
  button.className="modifier-mark";
  button.dataset.kind=kind;
  button.setAttribute("aria-label",label);
  if(kind==="bundle")button.textContent="⚙";
  else button.append(modIcon(kind));
  return button;
}
function markMasked(owner,description){
  if(!description)return;
  const badge=modIcon("mask");
  badge.classList.add("mask-badge");
  badge.dataset.kind="mask";
  owner.append(badge);
  owner.setAttribute("aria-description",description);
}
// The timeline can supply an index of single-frame effects instead of scanning the whole project.
function frameModifiers(display,indexed=null){
  const {slot,position,ref}=track.children[display].dataset,pos=+position;
  const clip=state.slots[slot],donor=clip.plan.indices[planIndex(clip.plan,pos)]??pos;
  const effects=clip.meta.effects?.[pos]??{},existing=new Map(),rows=[];
  for(const [id,g] of indexed??Object.entries(laneLayout.effects??{})){
    const positions=indexed?[display]:effectPositions(g.chunks),at=positions.indexOf(display);
    if(at>=0)existing.set(id,{id,g,at,positions,patchTarget:clip.meta.patch_lanes?.[pos]?.includes(effectLane(g,at))});
  }
  const add=(kind,detail,extra={})=>rows.push({kind,title:modCatalog[kind]?.[0],detail,enabled:true,...extra});
  for(const line of frameChanges(clip,donor,true)){
    if(line.startsWith(tr("modifiers.tone_curves")))add("curve",Object.keys(clip.recipe.tone_curves[donor]).join(", "));
    else add("grade",line,{title:tr("modifiers.source_color")});
  }
  const layers=timelineLayers.get(display)??frameLayers(display);
  for(const layer of layers){
    if(layer.id==="base"||!layer.edited)continue;
    const patch=laneLayout.patches?.[layer.id]?.[ref];
    const options={lane:layer.id,enabled:!!layer.contributes,patch};
    add("layer",layer.info[0],{...options,mask:modifierMask({mask:patch,invert:patch?.invert}),title:(layer.legacy?tr("layer.replacement"):tr("modifiers.overlay"))+" / "+layer.title});
    if(patch&&patch.opacity!==1)add("layerOpacity",Math.round(patch.opacity*100)+"%",{...options,title:tr("modifiers.image_opacity")});
  }
  const ordered=stackOrder([...existing.values()]);
  const totals=new Map(),sequence=new Map();
  for(const {g} of ordered)totals.set(g.kind,(totals.get(g.kind)??0)+1);
  for(const entry of ordered){
    const kind=entry.g.kind;
    const {g,at,positions}=entry,mask=modifierMask(g.options,at);
    const v=effects._stack?.find(row=>row.id===entry.id)?.values??g.keys.findLast(k=>k.at<=at).values;
    const lane=effectLane(g,at),overlay=lane!==undefined;
    const target=layers.find(l=>l.lane===lane&&l.drawing);
    let detail=g.enabled?scopedEffectLabel(g,v):tr("modifiers.off");
    if(g.enabled&&overlay&&!target)detail=tr("keyframes.no_frame_on_this_track");
    else if(g.enabled&&kind==="opacity"&&mask&&overlay&&v[0]===0)detail+=", "+(target.below??tr("modifiers.empty_background"));
    const range=isFrameEffect(g)?tr("modifiers.single_frame"):(tr("comparison_view.symbol_2")+" ")+spanName(positions[0]+1,positions.at(-1)+1)+("   "+tr("modifiers.keys")+" ")+poseTimes(g).length;
    const scope=overlay?target?.title??tr("modifiers.missing_track"):compositeScope(g.options);
    const index=(sequence.get(kind)??0)+1;
    sequence.set(kind,index);
    const title=modCatalog[kind][0]+(totals.get(kind)>1?" "+index:"")+" / "+scope;
    add(kind,detail,{...entry,mask,enabled:g.enabled,range,title});
  }
  const inherited=effects._stack?.find(r=>r.id==="@project");
  if(!indexed&&inherited)add("denoise",noiseLabel(inherited.options,inherited.values),
    {title:tr("keyframes.project_noise_reduction"),inherited:true,options:inherited.options,mask:modifierMask(inherited.options)});
  const cropId=effects._stack?.findLast(row=>row.kind==="crop")?.id;
  return {existing,rows,donor,crop:effects.crop,cropId};
}
function localModifierRows(inventory,layer,baseRow){
  return inventory.rows.filter(r=>{
    if(r.inherited)return false;
    if(r.g){
      if(!isFrameEffect(r.g))return false;
      const lane=effectLane(r.g,r.at);
      return lane==null?layer.row===baseRow:lane===layer.lane;
    }
    return r.lane!=null?r.lane===layer.id:layer.id==="base";
  });
}
function localTitle(row){
  return modCatalog[row.kind]?.[0]??row.title.split(" / ")[0];
}
function openLocalModifier(display,layer,r){
  const {slot,position}=track.children[display].dataset;
  const back=()=>openFrameSettings(slot,+position,display,layer.id);
  closeTip();
  if(!r||trial||disabledGroups.size||!drawingOutputs(display).length)return back();
  if(r.patch)return openFrameSettings(slot,+position,display,layer.id,true);
  if(r.g){
    if(timingDraft?.dirty){timingNotice(tr("keyframes.apply_or_close_the_timing_preview_first"));return;}
    stop();choose(display);
    return openEffect(r.kind,r.id,0,{back});
  }
  if(r.kind==="curve")return openCurveSettings(display+1,display+1,back);
  return back();
}
function modifierThumbnail(display){
  const {slot,pos,i}=outputFrame(drawingOutput(display)??display);
  const preview=new Image();
  preview.alt=tr("modifiers.frame_result");preview.fetchPriority="high";
  preview.src=frameUrl({key:slot,pos,i,raw:0},192);
  return preview;
}
function rowMaskOptions(r){
  return r.g?.options??(r.patch?{mask:r.patch,invert:r.patch.invert}:r.options);
}
function modifierCard(r){
  const showFields=r.enabled&&r.g&&["color","crop"].includes(r.kind);
  const fields=showFields?effectValues(r.kind,r.g.keys[0].values):[];
  return {kind:r.kind,icon:modPath(r.kind),title:localTitle(r),disabled:!r.enabled,
    meta:r.enabled?"":tr("settings.off"),text:showFields?(fields.length?"":tr("effect_brackets.original_values")):r.detail,
    fields,items:maskCards(rowMaskOptions(r),r.at)};
}
function modifierTip(owner){
  const {index,layer:id}=owner.closest(".frame-marks").dataset;
  const layer=timelineLayers.get(+index)?.find(l=>String(l.id)===id&&l.drawing);
  if(!layer)return null;
  const local=localModifierRows(frameModifiers(+index),layer,+track.children[+index].dataset.row);
  const rows=owner.dataset.item==null?local:local.slice(+owner.dataset.item,+owner.dataset.item+1);
  if(!rows.length)return null;
  return {title:owner.dataset.tipTitle,preview:modifierThumbnail(+index),items:rows.map(modifierCard)};
}
function maskLine(description,open=null){
  const line=open?action("",open):node("small","");
  line.className="mod-mask";
  line.dataset.kind="mask";
  line.append(modIcon("mask"),node("span",description));
  return line;
}
function maskedModifier(owner,mask,name){
  const box=node("div","","mod-masked");
  box.setAttribute("role","group");
  box.setAttribute("aria-label",name);
  box.append(owner,mask);
  return box;
}
function modifierLibrary(prefix,count,browse,choose){
  const tabs=el(prefix+"Tabs"),catalog=el(prefix+"Catalog"),cards=el(prefix+"Cards");
  const applied=el(prefix==="fx"?"fxStack":"modApplied");
  const total=cards.childElementCount;
  if(!total)browse=false;
  if(!tabs.childElementCount){
    for(const [suffix,label,panel,tip] of [
      ["Added",tr("modifiers.added"),applied,tr("modifiers.masks_belong_to_their_effects_and_are")],
      ["Add",tr("modifiers.available"),catalog,tr("modifiers.choose_a_new_effect_or_add_a")]
    ]){
      const b=node("button",label);
      b.id=prefix+suffix;b.type="button";b.dataset.tip=tip;
      b.setAttribute("aria-controls",panel.id);
      b.append(node("span",""));
      tabs.append(b);
    }
  }
  const [added,add]=tabs.children;
  added.lastElementChild.textContent=count;
  add.lastElementChild.textContent=total;
  added.setAttribute("aria-pressed",String(!browse));
  add.setAttribute("aria-pressed",String(browse));
  add.disabled=!total;
  applied.hidden=browse;catalog.hidden=!browse;
  added.onclick=()=>choose(false);
  add.onclick=()=>choose(true);
}
function removeModifierButton(name,remove,immediate=false){
  const button=action("",()=>{
    if(!immediate)return remove();
    const rect=button.getBoundingClientRect();
    const confirm=action(tr("modifiers.remove_effect_from_frame"),()=>{closeMenus();return remove();});
    confirm.className="fx-danger";
    openMenu("modRemoveMenu",rect.left,rect.bottom,[node("strong",name),confirm]);
  });
  button.className="mod-remove";
  button.setAttribute("aria-label",(tr("modifiers.delete_effect")+" ")+name);
  button.dataset.tip=tr("modifiers.remove")+name+tr("modifiers.with_its_mask_and_keys")+(immediate?"":(" "+tr("modifiers.press_ctrl_z_to_undo_before_applying")));
  if(immediate)button.setAttribute("aria-haspopup","menu");
  button.append(modIcon("remove"));
  return button;
}
const noiseRules=(tr("modifiers.requires_at_least_two_visible_frames_of")+" ")+
  tr("modifiers.each_pass_processes_the_previous_result_additional");
function repeatModifier(kind,run){
  const b=action("+",run);
  b.className="mod-repeat";
  b.dataset.tip=tr("modifiers.add_another")+modCatalog[kind][0]+tr("modifiers.effect_with_separate_settings_and_masks")+
    (kind==="denoise"?" "+noiseRules:kind==="crop"?(" "+tr("modifiers.repeated_scaling_may_soften_detail")):"");
  b.setAttribute("aria-label",(tr("modifiers.another_effect")+" ")+modCatalog[kind][0]);
  return b;
}
function visibilityTargets(targets,create){
  targets.append(node("strong",tr("modifiers.opacity_mask")));
  for(const lane of [null,...laneLayout.lanes]){
    const options=lane==null?{target:"frame"}:{target:"overlay",lane};
    const b=action(lane==null?tr("modifier.full_frame"):laneTitle(lane),()=>create(options));
    b.dataset.tip=lane==null?tr("modifiers.set_opacity_to_0_inside_a_contour"):
      tr("modifiers.hide_an_area_on_this_track_with");
    b.dataset.target=lane==null?"frame":"lane";
    b.prepend(modIcon("mask"));
    targets.append(b);
  }
}
function modifierCards(cards,edit,{used,canDenoise,disabled=()=>false}){
  cards.replaceChildren();
  for(const [kind,[title,hint]] of Object.entries(modCatalog)){
    if(kind==="curve"||used.has(kind)||kind==="denoise"&&!canDenoise)continue;
    const b=action("",()=>{if(b.isConnected&&!cards.hidden)edit(kind);});
    b.className="mod-card";b.dataset.kind=kind;b.dataset.tip=hint;
    b.disabled=disabled(kind);
    if(kind==="denoise")b.dataset.tip=noiseRules;
    b.append(modIcon(kind),node("strong",title),node("small",kind==="denoise"&&savedNoise().enabled?tr("modifiers.override_project_filter_in_this_range"):hint));
    cards.append(b);
  }
}
function modifierMenu(display,readOnly,dialog,back,selectPatch,lane,column=display,omitted=false){
  const cards=el("modCards"),stack=el("modStack"),targets=el("modMaskTargets");
  cards.replaceChildren();stack.replaceChildren();targets.replaceChildren();targets.hidden=true;
  const chunks=effectScope(column),indices=effectPositions(chunks);
  el("modRange").textContent=omitted?tr("modifiers.image_skipped_by_timing"):indices.length>1?(tr("modifiers.output")+" ")+spanName(indices[0]+1,indices.at(-1)+1):tr("modifiers.single_frame");
  const inventory=omitted?{rows:[],existing:new Map()}:frameModifiers(display),{existing,rows}=inventory;
  const used=new Set(effectsOnRange(chunks).map(([,g])=>g.kind));
  const canDenoise=canAddNoise(indices);
  function launch(kind,draw=false,values=null,id=null,extra={}){
    if(readOnly)return;
    const saved=existing.get(id);
    if(timingDraft?.dirty){el("modRange").textContent=tr("modifiers.finish_timing");return;}
    dialog.close();
    try{
      openEffect(kind,saved?.id,saved?.at??Math.max(0,indices.indexOf(display)),{chunks,back,draw,values,lane,...extra});
    }catch(err){back();throw err;}
  }
  function maskTargets(){
    targets.hidden=!targets.hidden;
    if(targets.hidden)return;
    targets.replaceChildren();
    visibilityTargets(targets,options=>launch("opacity",true,null,null,{initialOptions:options,lane:options.lane}));
    targets.append(node("strong",tr("group_editor.restrict_effect_to_mask")));
    for(const kind of Object.keys(state.effect_schema.types)){
      if(used.has(kind)||kind==="denoise"&&!canDenoise)continue;
      const b=action(modCatalog[kind][0],()=>launch(kind,true));
      targets.append(b);
    }
    for(const row of rows)if(row.g){
      const b=action(row.title,()=>launch(row.kind,true,null,row.id,{addMask:true}));
      b.dataset.tip=row.range+(" "+tr("modifiers.add_a_contour_to_this_effect"));
      targets.append(b);
    }
    for(const r of rows)if(r.kind==="layer"&&r.patch&&!r.patch.points.length)
      targets.append(action(r.title,()=>selectPatch(r.lane)));
  }
  function edit(kind){
    if(kind==="mask")return maskTargets();
    if(kind==="curve"){
      dialog.close();
      return openCurveSettings(indices[0]+1,indices.at(-1)+1,back);
    }
    launch(kind);
  }
  const disabled=kind=>readOnly||kind==="curve"&&exposureAtCell(display)<0;
  modifierCards(cards,edit,{used,canDenoise,disabled});
  const choose=browse=>{
    targets.hidden=true;
    modifierLibrary("mod",rows.length,browse,choose);
  };
  choose(!rows.length&&!readOnly&&copiedEffects?.project!==scene);
  for(const r of rows){
    const row=node("div","","mod-applied");
    row.classList.toggle("mod-off",!r.enabled);
    const open=()=>r.patch?selectPatch(r.lane):r.g?launch(r.kind,false,null,r.id):edit(r.kind);
    const detail=node("small",r.detail);
    if(r.range)detail.append(node("span",r.range,"mod-range"));
    const button=r.g||r.patch||r.kind==="curve"?action("",open):node("div","");
    button.className="mod-card mod-current";button.dataset.kind=r.kind;
    if(button.tagName==="BUTTON"){
      button.disabled=disabled(r.kind);
      setTip(button,()=>({...modifierCard(r),title:r.title,
        footer:r.patch?tr("modifiers.edit_image_contour_and_opacity"):tr("modifiers.edit_settings")}));
      button.setAttribute("aria-label",r.title);
    }
    button.append(modIcon(r.kind),node("strong",r.title),detail);
    if(r.mask){
      const lines=document.createDocumentFragment();
      const layers=maskLayers(rowMaskOptions(r));
      for(const [maskIndex,layer] of layers.entries()){
        const {title,meta,text}=maskCard(layer,maskIndex,layers.length,r.at);
        if(!text)continue;
        const description=layers.length>1?[title,meta,text].filter(Boolean).join(" / "):text;
        const mask=maskLine(description,r.inherited?null:r.patch?open:()=>launch(r.kind,true,null,r.id,{maskIndex}));
        if(mask instanceof HTMLButtonElement){
          mask.disabled=readOnly;
          setTip(mask,()=>maskTip(layer,maskIndex,layers.length,r.at,localTitle(r)));
          mask.setAttribute("aria-label",(tr("modifiers.mask")+" ")+r.title+" / "+description);
        }
        lines.append(mask);
      }
      row.append(maskedModifier(button,lines,r.title));
    }else row.append(button);
    if(r.g){
      row.dataset.effect=r.id;
      const toggle=action("⏻",()=>editStack(dialog,"toggle_effect",{id:r.id}));
      toggle.setAttribute("aria-label",(r.enabled?tr("effect_brackets.disable"):tr("effect_brackets.enable"))+" / "+r.title);
      toggle.disabled=readOnly;toggle.className="mod-power";
      toggle.setAttribute("aria-pressed",String(r.enabled));
      toggle.dataset.tip=(r.enabled?tr("effect_brackets.disable"):tr("effect_brackets.enable"))+(" "+tr("modifiers.throughout_the_range"));
      const actions=stackButtons(r,rows,dialog,readOnly);
      if(!readOnly&&isFrameEffect(r.g)){
        actions.append(repeatModifier(r.kind,()=>launch(r.kind,false,null,null,{lane:r.g.options?.lane})));
      }
      row.append(actions,toggle);
      if(!readOnly&&isFrameEffect(r.g)){
        row.append(removeModifierButton(r.title,()=>editStack(dialog,"remove_effect",{id:r.id}),true));
      }
    }
    stack.append(row);
  }
  if(!rows.length)stack.append(node("small",tr("modifiers.no_modifiers_on_this_frame"),"mod-empty"));
  setupClipboard(rows,chunks,dialog,readOnly);
  return {...inventory,editCrop:values=>launch("crop",false,values,inventory.cropId)};
}

function modifierOptions(at){
  const clean=previewContours(fx.options);
  const {track,label,lane_track,shape_keys,feather_keys,extra_masks,...options}=clean;
  if(lane_track)options.lane=lane_track[at]??"inactive";
  if(options.mask)options.mask=maskAt(clean,at);
  if(extra_masks)options.extra_masks=extra_masks.map(o=>({mode:o.mode,invert:o.invert,mask:maskAt(o,at)}));
  return options;
}
function setModifierView(view){
  fx.view=view;
  const crop=view==="framing";
  el("fxFraming").checked=crop;
  el("fxStage").dataset.mode=view;
  el("fxBox").hidden=!crop;
  el("fxContour").hidden=!fx.drawing||crop;
  layoutModifier();
}
function divider(surface,priority=()=>false){
  if(surface.divider)return surface.divider;
  const line=node("div","","wipe-line"),labels=node("div","","wipe-labels");
  for(const name of [tr("layer.before"),tr("layer.after")]){
    const wrap=node("div","");wrap.append(node("span",name));labels.append(wrap);
  }
  line.tabIndex=0;line.setAttribute("role","slider");line.setAttribute("aria-label",tr("modifiers.divider_position"));
  line.setAttribute("aria-valuemin","0");line.setAttribute("aria-valuemax","100");
  surface.append(labels,line);
  let percent=50,pointer=null,offset=0;
  function refresh(){
    line.setAttribute("aria-valuenow",percent.toFixed(2));
    const captions=[...labels.querySelectorAll("span")].map(s=>s.textContent);
    syncWipe(surface,line,...captions);
  }
  Object.defineProperty(line,"value",{get:()=>percent,set:v=>{percent=Math.max(0,Math.min(100,v));refresh();}});
  function near(e){
    if(line.hidden)return false;
    const r=surface.getBoundingClientRect();
    const held=pointer===e.pointerId;
    if(held&&r.width)line.value=(e.clientX-r.left-offset)*100/r.width;
    const on=held||Math.abs(e.clientX-r.left-r.width*percent/100)<=9&&!priority(e);
    surface.classList.toggle("wipe-active",on);
    return on;
  }
  surface.addEventListener("pointermove",e=>{if(pointer!==null||!e.buttons)near(e);},true);
  surface.addEventListener("pointerdown",e=>{
    if(line.hidden||e.button||!near(e))return;
    e.stopPropagation();e.preventDefault();pointer=e.pointerId;
    const r=surface.getBoundingClientRect();
    offset=e.clientX-r.left-r.width*percent/100;
    line.focus({preventScroll:true});line.setPointerCapture(pointer);
    if(e.detail===2)line.value=50;
  },true);
  surface.addEventListener("dblclick",e=>{
    if(!near(e))return;
    e.stopPropagation();line.value=50;
  },true);
  line.onlostpointercapture=()=>{pointer=null;};
  surface.addEventListener("pointerleave",()=>{
    if(pointer===null)surface.classList.remove("wipe-active");
  });
  line.onkeydown=e=>{
    const step=(e.shiftKey?10:1)*100/Math.max(1,surface.getBoundingClientRect().width);
    const jump={ArrowLeft:percent-step,ArrowRight:percent+step,Home:0,End:100};
    if(e.key in jump){e.preventDefault();e.stopPropagation();line.value=jump[e.key];}
  };
  line.show=visible=>{
    if(visible===!line.hidden)return;
    line.hidden=labels.hidden=!visible;
    surface.classList.remove("wipe-active");
    if(visible)refresh();
  };
  line.show(false);
  return surface.divider=line;
}
function editingWipe(surface,source,{priority,context,onSplit}={}){
  const line=divider(surface,e=>surface.wipePriority?.(e));
  surface.wipePriority=e=>e.target.closest(".crop-grip,.crop-rotate")||priority?.(e);
  const old=surface.querySelector(".wipe-source");
  if(old){old.onload=old.onerror=null;old.remove();}
  const dialog=surface.closest("dialog"),head=dialog.querySelector(".inspector-head");
  head.querySelector(".edit-compare")?.remove();
  const bar=node("div","","edit-compare"),toggle=node("button",tr("modifiers.before_after")),choices=node("select","");
  toggle.type="button";
  const help=tr("modifiers.the_left_side_shows_the_selected_before");
  toggle.dataset.tip=help;
  const label=node("label",tr("layer.before")),single=node("span","");
  choices.setAttribute("aria-label",tr("modifiers.what_to_show_on_the_before_side"));
  const before=node("img","","wipe-source");before.alt=tr("modifiers.before_edit");before.draggable=false;
  let active=false,mode=null;
  function describe(){
    const next=context?.()??"effect";
    if(mode===next)return;
    mode=next;
    const previous=active&&choices.value;
    choices.replaceChildren();
    const omitted={
      effect:[tr("modifiers.without_this_effect"),tr("modifiers.only_this_effect_is_disabled")],
      layer:[tr("modifiers.without_overlay"),tr("modifiers.final_edit_without_the_selected_overlay_all")],
      crop:[tr("modifiers.without_transform"),tr("modifiers.show_this_frame_without_the_selected_transform")],
      curve:[tr("modifiers.without_curves"),tr("modifiers.tone_curves_for_this_frame_are_disabled")]
    }[mode];
    const options=[];
    if(omitted)options.push(["without",...omitted]);
    if(mode!=="overview"&&mode!=="crop")options.push(["saved",tr("modifiers.saved_edit"),tr("modifiers.all_applied_edits_excluding_the_draft_in")]);
    options.push(["raw",tr("frame_settings.source_frame"),tr("modifiers.original_clip_without_edits_or_replacements")]);
    for(const [key,name] of options)choices.add(new Option(name,key));
    if(options.some(([key])=>key===previous))choices.value=previous;
    single.hidden=options.length>1;
    choices.hidden=!single.hidden;
    single.textContent=options[0][1];
    single.tabIndex=0;
    label.setAttribute("aria-label",tr("modifiers.what_to_show_on_the_before_side"));
    setTip(label,()=>({title:tr("modifiers.what_to_show_on_the_before_side"),items:options.map(([key,title,text])=>({
      title,text,active:options.length>1&&choices.value===key
    }))}));
  }
  function display(visible){
    before.hidden=!visible;
    line.show(visible);
    if(visible)surface.dataset.guides=prefs.guides;
    else delete surface.dataset.guides;
    onSplit?.(visible);
  }
  before.onerror=()=>{display(false);toggle.dataset.tip=tr("modifiers.could_not_load_the_before_frame_choose");};
  before.onload=()=>{toggle.dataset.tip=help;display(active);};
  surface.append(before);label.append(choices,single);bar.append(toggle,label);
  let views=head.querySelector(".inspector-views");
  if(!views){
    views=node("div","","inspector-views");
    const modes=head.querySelector(".editor-modes");
    head.firstElementChild.after(views);
    if(modes)views.append(modes);
  }
  views.prepend(bar);
  function refresh(){
    describe();
    toggle.setAttribute("aria-pressed",String(active));
    const url=active&&source(choices.value);
    const changed=url&&before.src!==new URL(url,location.href).href;
    display(!!url&&!changed&&!!before.naturalWidth);
    if(changed)before.src=url;
  }
  toggle.onclick=()=>{active=!active;refresh();};
  choices.onchange=()=>{active=true;refresh();};
  line.value=50;refresh();
  dialog.editDivider=line;
  return {refresh};
}
function syncWipe(surface,slider,left=tr("layer.before"),right=tr("layer.after")){
  const pct=Number(slider.value);
  surface.style.setProperty("--split",pct+"%");
  const display=Math.round(pct*10)/10;
  slider.setAttribute("aria-valuetext",pct===0?(tr("modifiers.only")+" ")+right:pct===100?(tr("modifiers.only")+" ")+left:
    left+" "+display+"%, "+right+" "+Math.round((100-pct)*10)/10+"%");
}
function layoutModifier(){
  if(!fx)return;
  const img=el("fxOriginal"),stage=el("fxStage"),surface=el("fxSurface");
  if(!img.naturalWidth||!stage.clientWidth||!fxValues())return;
  surface.viewport=state.slots[effectFrame(fx.at).slot].meta.viewport;
  sizeCropSurface(surface,stage,img.naturalWidth/img.naturalHeight,fx.view==="framing"?fxValues():null);
  if(fx.view==="framing")displayBox();
  drawContour();
}
let fxContourEditor;
function maskPoints(at=fx.at){return maskAt(activeMask(fx),at)?.points??[];}
function selectContour(index,change=null){
  stopEffect();
  fx.maskIndex=index;
  fxContourEditor.reset();
  fx.keyList=null;
  fx.drawing=!!fx.options.mask;
  if(typeof fx.field==="string")fx.field=fx.field.split("/")[0]+(index?"/"+index:"");
  setModifierView(fx.drawing||fx.kind!=="crop"?"result":"framing");
  if(change)updateEffect(change);
  else{effectKeys();fxControls();}
}
function syncContourControls(){
  const layers=maskLayers(fx.options),current=activeMask(fx);
  const select=el("fxMaskIndex"),mode=el("fxMaskMode");
  if(select.options.length!==layers.length){
    select.replaceChildren(...layers.map((_,i)=>new Option((tr("modifier.mask")+" ")+(i+1),String(i))));
  }
  select.value=String(fx.maskIndex);
  select.disabled=fx.tracking||layers.length<2;
  el("fxMaskAdd").disabled=fx.tracking||maskIncomplete(fx.options);
  el("fxMaskAdd").dataset.tip=maskIncomplete(fx.options)?tr("group_editor.finish_or_delete_the_open_contour"):
    tr("modifiers.add_an_independent_contour_with_3_to");
  el("fxMaskModeRow").hidden=!fx.maskIndex;
  mode.disabled=!!fx.tracking;
  mode.value=current.mode??"add";
  el("fxClearMask").textContent=layers.length>1?(tr("modifiers.remove_mask")+" ")+(fx.maskIndex+1):tr("modifier.remove_mask");
  el("fxClearMask").dataset.tip=layers.length>1?tr("modifiers.delete_only_the_selected_contour_and_its"):tr("modifiers.apply_the_effect_without_a_region_restriction");
}
function drawContour(){
  const c=el("fxContour");
  if(c.hidden||!fx||!c.clientWidth||!fx.options.mask)return;
  c.width=c.clientWidth*devicePixelRatio;c.height=c.clientHeight*devicePixelRatio;
  fxContourEditor.paint(c.getContext("2d"));
}
function updateModifier(){
  if(!fx.playing)syncEffectTransport();
  const owner=activeMask(fx),mask=maskAt(owner,fx.at),n=mask?.points.length??0;
  if(mask){
    syncContourControls();
    el("fxFeather").value=mask.feather??0;
    el("fxSmooth").checked=!!mask.smooth;
    el("fxInvert").checked=!!owner.invert;
  }
  fx.history?.sync();
  const frame=effectFrame(fx.at);
  const tracked=owner.track;
  const stopped=tracked&&!tracked[fx.at]&&!frame.hidden;
  el("fxMaskTools").hidden=!!fx.group&&!mask;
  if(fx.group)syncEffectGroup();
  el("fxMaskFields").hidden=!mask;
  el("fxDraw").textContent=fx.drawing?tr("modifiers.hide_contour"):mask?tr("modifiers.show_contour"):tr("modifiers.add_mask");
  el("fxDraw").setAttribute("aria-pressed",String(fx.drawing));
  el("fxDraw").dataset.tip=mask?tr("modifiers.contour_visibility_affects_preview_only_the_mask"):tr("modifiers.place_points_around_the_detail_and_click");
  el("fxDeletePoint").disabled=!fx.drawing||!n||fx.tracking;
  el("fxClearMask").disabled=el("fxCalculate").disabled=!!fx.tracking;
  el("fxFeatherValue").textContent=fxNum(mask?.feather??0)+" px";
  el("fxTrackMask").hidden=fx.positions.length<2;
  el("fxTrackMask").disabled=n<3||frame.hidden||fx.tracking;
  el("fxSam").disabled=!!fx.tracking||!!fx.onPair;
  el("fxMaskReport").textContent=stopped?tr("modifiers.tracking_lost_showing_the_nearest_known_contour"):tracked?
    (tr("modifiers.tracked")+" ")+Object.keys(tracked).length+(" "+tr("diagnostics.of")+" ")+fx.positions.filter((_,i)=>!effectFrame(i).hidden).length+(" "+tr("diagnostics.frames")):
    n<3?tr("modifiers.place_at_least_three_points_and_close"):(tr("modifiers.points")+" ")+n+(fx.positions.length<2?"":owner.shape_keys?.length>1?(" "+tr("modifiers.shape_keys")+" ")+owner.shape_keys.length:(" "+tr("modifiers.one_contour_for_the_entire_range")));
  setComparisonAvailability(el("fxDialog"),fx.pending||fx.tracking?tr("keyframes.wait_for_the_edit_calculation"):
    fx.group&&!fx.entry?tr("modifiers.add_an_effect_to_compare"):missingEffectPreview()?tr("keyframes.no_preview_ready"):
    maskIncomplete(fx.options)?tr("group_editor.finish_or_delete_the_open_contour"):"");
  if(!fx.playing)syncApply(el("fxApply"),effectSnapshot()!==fx.initial,
    !(el("fxDialog").querySelector("#fxFields input:invalid,#fxList input:invalid")||
      (fx.group?!fx.stackToken||!fx.group.length&&!fx.originalIds.length||fx.group.some(incompleteEntry):maskIncomplete(fx.options)||fx.kind==="lightmap"&&!fx.options.map||
      fx.kind==="denoise"&&(!fx.noiseToken||fx.visibleCount<2))),fx.tracking||fx.pending);
  if(fx.kind==="opacity"){
    const lane=effectLane(fx,fx.at),whole=fx.options.target==="frame";
    const region=fx.options.extra_masks?.length?tr("modifiers.inside_the_combined_mask"):n>=3?(owner.invert?tr("modifiers.outside_mask"):tr("keyframes.inside_mask")):tr("modifiers.across_the_full_frame");
    const value=fxValues()[0];
    const missing=!whole&&!timelineLayers.get(fx.positions[fx.at])?.some(l=>l.lane===lane&&l.drawing);
    const hint=el("fxOpacityHint");
    hint.hidden=!missing&&(value>0||maskIncomplete(fx.options))&&n<3;
    hint.textContent=missing?tr("modifiers.the_track_is_empty_at_this_position"):
      value===0?region+(whole?(" "+tr("modifiers.the_image_is_black")):(" "+tr("modifiers.the_selected_layer_is_hidden"))):
      region+(" "+tr("modifiers.the_specified_opacity_applies"));
  }
  if(!fx.playing)layoutModifier();
}
function toggleMask(){
  fx.drawing=!fx.drawing;
  fxContourEditor.reset();
  if(fx.drawing&&!fx.options.mask)fx.maskIndex=appendContour(fx.options);
  else if(!fx.drawing&&!maskPoints().length)return selectContourAfterRemoval();
  setModifierView("result");
  updateModifier();
}
function selectContourAfterRemoval(){
  removeContour(fx.options,fx.maskIndex);
  selectContour(Math.min(fx.maskIndex,fx.options.extra_masks?.length??0),tr("modifiers.remove_mask_2"));
}
function prepareModifierOptions(entry=fx){
  const {kind,id,options}=entry;
  if(kind==="crop"){
    options.border??=id?"edge":"mirror";
    const defaults=state.effect_schema.types.crop.fields.map(f=>f[3]);
    const expand=v=>[...v,...defaults.slice(v.length)];
    for(const key of entry.keys)key.values=expand(key.values);
    if(entry===fx&&fx.config.values)fx.config.values=expand(fx.config.values);
  }
  if(kind==="denoise"){
    const visible=fx.positions.map((_,at)=>at).filter(at=>!effectFrame(at).hidden);
    const first=visible[0]??0;
    if(entry===fx){
      fx.visibleCount=visible.length;
      if(visible.length&&effectFrame(fx.at).hidden)fx.at=visible.find(at=>at>=fx.at)??visible.at(-1);
    }
    entry.options={method:"anchor",anchor:first,protect:true,trend:true,loop:false,...options};
  }else if(!id&&laneLayout.lanes.includes(fx.config.lane))options.lane=fx.config.lane;
  if(kind==="opacity"&&!options.target){
    const lane=options.lane??fx.positions.map(i=>timelineLayers.get(i)?.findLast(l=>l.patch&&l.contributes)?.lane).find(id=>id!=null);
    options.target=lane==null?"frame":"overlay";
    if(lane!=null)options.lane=lane;
  }
}
function initTarget(){
  const target=el("fxTarget"),lanes=laneLayout.lanes;
  const saved=fx.options.lane_track;
  target.replaceChildren(new Option(tr("modifier.full_frame"),"frame"));
  if(saved)target.add(new Option(tr("modifiers.original_frame_links"),"track"));
  lanes.forEach((lane,i)=>target.add(new Option(laneTitle(lane),String(i))));
  const index=lanes.indexOf(fx.options.lane);
  if(fx.options.lane!=null&&index<0)target.add(new Option(tr("effect_brackets.track_removed"),"-1"));
  target.value=saved?"track":fx.options.lane==null?"frame":String(index);
  target.onchange=()=>{
    delete fx.options.lane;delete fx.options.lane_track;
    if(target.value==="track")fx.options.lane_track=saved;
    else if(target.value!=="frame")fx.options.lane=lanes[+target.value];
    if(fx.kind==="opacity")fx.options.target=target.value==="frame"?"frame":"overlay";
    updateEffect();
  };
}
function noiseLabel(opts,values){
  const [first,reference,strength]=values.map(fxNum);
  const method=opts?.method??"anchor";
  const text=method==="ffmpeg"?"ATADenoise":method==="previous"?(tr("modifiers.threshold")+" ")+first:(tr("modifiers.thresholds")+" ")+first+" / "+reference;
  return text+(tr("modifiers.strength")+" ")+strength+"%";
}
function noiseDraft(d){
  if(d.kind!=="denoise")return {};
  const options=previewContours(d.options);
  return {project:d.project,media:d.media,id:d.id,chunks:d.chunks,options,
    project_scope:!!d.config.projectPreset,protect_seams:d.config.projectPreset?.protect_seams};
}
function initNoise(){
  const active=fx.kind==="denoise";
  el("noiseTools").hidden=!active;
  el("fxTargetRow").hidden=active;
  el("fxOutputTarget").hidden=!active;
  if(active)el("noiseHint").before(el("fxFields"));
  else el("fxBorderRow").before(el("fxFields"));
  if(!active)return;
  const o=fx.options,method=el("noiseMethod"),reference=el("noiseAnchor");
  const preset=fx.config.projectPreset;
  el("noiseScope").hidden=false;
  el("noiseScope").dataset.tip=noiseRules;
  if(preset){
    el("noiseScope").textContent=tr("modifiers.each_clip_uses_its_own_reference_project");
  }else{
    const positions=new Set(fx.positions);
    const spans=Object.entries(laneLayout.effects??{}).filter(([id,g])=>
      g.enabled&&g.kind==="denoise"&&!fx.originalIds?.includes(id)).flatMap(([,g])=>{
        const range=effectPositions(g.chunks);
        if(!range.some(i=>positions.has(i))||range.some(i=>i==null))return [];
        return [outputFrame(range[0]).label+" → "+outputFrame(range.at(-1)).label];
      });
    el("noiseScope").textContent=(spans.length?(tr("modifiers.other_passes_in_range")+" ")+spans.join(", ")+". ":"")+
      (savedNoise().enabled?(tr("modifiers.overrides_project_filter")+" "):"")+tr("modifiers.0_strength_skips_only_this_pass");
    el("noiseScope").dataset.tip=noiseRules+(" "+tr("modifiers.to_reorder_passes_with_different_ranges_open"));
  }
  el("noiseSeamsRow").hidden=!preset;
  if(preset){
    el("noiseSeams").checked=preset.protect_seams;
    el("noiseSeams").onchange=e=>{preset.protect_seams=e.target.checked;updateEffect();};
  }
  reference.replaceChildren();
  for(const [at,index] of fx.positions.entries()){
    const f=effectFrame(at);
    if(!f.hidden)reference.add(new Option(sourceLabel(f.slot,f.pos)+(" "+tr("comparison_view.symbol")+" ")+(index+1),at));
  }
  if(reference.options.length){
    const closest=[...reference.options].sort((a,b)=>Math.abs(+a.value-o.anchor)-Math.abs(+b.value-o.anchor))[0];
    reference.value=closest.value;
    if(+closest.value!==o.anchor)closest.textContent+=(" "+tr("modifiers.nearest_visible"));
  }
  reference.onchange=()=>{o.anchor=+reference.value;updateEffect();};
  method.value=o.method;
  function refresh(){
    el("noiseReference").hidden=!!preset||o.method!=="anchor";
    syncNoiseFields("noise",fx.inputs,o.method);
  }
  method.onchange=()=>{o.method=method.value;refresh();updateEffect();};
  for(const [id,flag] of [["noiseTrend","trend"],["noiseProtect","protect"],["noiseLoop","loop"]]){
    const input=el(id);
    input.checked=o[flag];
    input.onchange=()=>{o[flag]=input.checked;updateEffect();};
  }
  refresh();
}
function initModifier(){
  const crop=fx.kind==="crop",map=fx.kind==="lightmap";
  el("fxBorderRow").hidden=!crop;
  if(crop)el("fxBorder").value=fx.options.border;
  el("fxMapTools").hidden=!map;
  el("fxMapReport").textContent=fx.options.label??tr("modifiers.compare_with_a_frame_in_a_similar");
  el("fxRef").max=track.childElementCount;
  let i=fx.positions[fx.at];
  for(let n=0;n<track.childElementCount;n++){
    i=(i-1+track.childElementCount)%track.childElementCount;
    if(exposureAtCell(i)>=0)break;
  }
  el("fxRef").value=i+1;
  if(crop)el("transformRef").value=i+1;
  el("fxOpacityHint").hidden=fx.kind!=="opacity";
  el("fxParameters").dataset.kind=fx.kind;
  el("fxParamTitle").replaceChildren(modIcon(fx.kind),fx.entry?groupName(fx.entry):fx.spec.title);
  el("fxParamTitle").dataset.tip=fx.kind==="denoise"?noiseRules:modCatalog[fx.kind][1];
  el("fxMaskTitle").replaceChildren(modIcon("mask"),tr("modifier.mask"));
  el("fxAnimation").hidden=!!fx.config.projectPreset||fx.positions.length<2;
  initTarget();
  initNoise();
  const owner=activeMask(fx);
  el("fxSmooth").checked=owner.mask?.smooth??true;
  el("fxFeather").value=owner.mask?.feather??8;
  el("fxInvert").checked=!!owner.invert;
  el("fxInvert").parentElement.lastChild.textContent=fx.kind==="denoise"?(" "+tr("modifiers.exclude_region")):(" "+tr("modifier.invert"));
  fx.drawing=!!fx.options.mask;
  setModifierView(crop&&!fx.drawing?"framing":"result");
  if(fx.config.draw&&!fx.drawing)toggleMask();
  el("fxDialog").querySelector("section").scrollTop=0;
  if(fx.config.draw){
    el("fxMaskTools").hidden=false;
    el("fxMaskTools").scrollIntoView({block:"nearest"});
  }
}
async function modifierRequest(path,data,context=fx){
  return requestStudio(path,{media:context.media,kind:context.kind,effect_id:context.id,...data},context.project);
}
async function calculateMap(){
  const d=fx,anchor=effectFrame(fx.at),index=Number(el("fxRef").value)-1;
  const target=track.children[index]?.dataset;
  if(!target||index===anchor.index||exposureAtCell(index)<0)throw Error(tr("modifiers.choose_a_different_visible_frame_on_the"));
  d.tracking=true;stopEffect();updateModifier();el("fxStatus").textContent=tr("modifiers.matching_images");
  try{
    const res=await modifierRequest("color-map",{base:[anchor.slot,anchor.pos],reference:[target.slot,+target.position],radius:+el("fxRadius").value});
    if(d!==fx)return;
    d.options.map=res.map;
    d.options.label=tr("comparison_view.symbol_2")+(anchor.index+1)+(" "+tr("modifiers.through"))+(index+1)+("   "+tr("modifiers.coverage")+" ")+res.coverage+"%";
    el("fxMapReport").textContent=d.options.label;
    el("fxStatus").textContent="";updateEffect(tr("modifiers.color_map_2"));
  }finally{if(d===fx){d.tracking=false;updateModifier();}}
}
async function trackMask(){
  const d=fx;
  stopEffect();d.tracking=true;updateModifier();
  el("fxStatus").textContent=tr("modifiers.tracking_contour");
  const frames=d.positions.map((_,i)=>{
    const f=effectFrame(i);
    return f.hidden?null:[f.slot,f.pos];
  });
  try{
    const owner=activeMask(d),current=maskAt(owner,d.at);
    const result=await modifierRequest("track-mask",{frames,at:d.at,mask:current});
    if(d!==fx)return;
    owner.mask={...owner.mask,points:current.points,handles:current.handles};
    owner.track=result.track;delete owner.shape_keys;
    updateEffect(tr("modifiers.track_contour"));
    el("fxStatus").textContent=result.stops.length?(tr("modifiers.tracking_lost_at")+" ")+result.stops.map(i=>d.positions[i]+1).join(", ")+tr("modifiers.holding_the_last_known_contour_from_here"):tr("modifiers.contour_tracked");
  }finally{if(d===fx){d.tracking=false;updateModifier();}}
}
function bindModifiers(){
  el("fxFraming").onchange=e=>{
    fx.drawing=false;
    setModifierView(e.target.checked?"framing":"result");
    updateModifier();
  };
  const canvas=el("fxContour");
  el("fxDraw").onclick=toggleMask;
  el("fxMaskIndex").onchange=e=>selectContour(Number(e.target.value));
  el("fxMaskAdd").onclick=()=>selectContour(appendContour(fx.options),tr("group_editor.add_mask"));
  el("fxMaskMode").replaceChildren(...Object.entries(maskOperations).map(([v,name])=>new Option(name,v)));
  el("fxMaskMode").onchange=e=>{activeMask(fx).mode=e.target.value;updateEffect(tr("modifiers.mask_operation"));};
  el("fxBorder").onchange=e=>{fx.options.border=e.target.value;updateEffect();};
  el("fxCalculate").onclick=()=>{if(!fx.tracking)calculateMap().catch(fxError);};
  el("fxTrackMask").onclick=()=>trackMask().catch(fxError);
  bindMaskControls("fx",{
    remove:()=>fxContourEditor.remove(),
    smooth:value=>{activeMask(fx).mask.smooth=value;updateEffect(tr("frame_settings.contour_bend"));},
    invert:value=>{activeMask(fx).invert=value;updateEffect(tr("frame_settings.invert_mask"));},
    feather:value=>{changeFeather(activeMask(fx),fx.config.projectPreset?0:fx.at,value);updateEffect(tr("frame_settings.feather"));},
    clear:selectContourAfterRemoval
  });
  fxContourEditor=bindContour(canvas,{
    read:()=>maskAt(activeMask(fx),fx.at),enabled:()=>!!fx?.drawing&&!fx.tracking&&!fx.playing,
    render:drawContour,message:text=>el("fxStatus").textContent=text,
    change:(m,op)=>{
      writeShape(activeMask(fx),fx.config.projectPreset?1:fx.positions.length,fx.at,m,op);
      updateEffect(op?.kind==="delete"?tr("frame_settings.delete_point"):op?tr("frame_settings.insert_point"):tr("frame_settings.mask_contour"));
    }
  });
  observeLayout(layoutModifier,el("fxStage"));
}
bindModifiers();
