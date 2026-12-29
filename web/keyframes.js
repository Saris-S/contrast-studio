"use strict";

// Each chunk addresses one occurrence, including both halves of a wrapped selection.
function effectPositions(chunks){
  const result=[];
  for(const [clip,a,b] of chunks){
    for(let i=a;i<=b;i++){const index=frameIndex(clip+"/"+i);result.push(index<0?undefined:index);}
  }
  return result;
}
function effectScope(display=selected){
  const chunks=[];
  for(const i of drawingScope(display)){
    const ref=track.children[i].dataset.ref;
    if(!ref)throw Error(tr("keyframes.open_the_project_edit"));
    const clip=ref.slice(0,ref.lastIndexOf("/")),pos=Number(ref.split("/").at(-1));
    const prev=chunks.at(-1);
    if(prev&&prev[0]===clip&&prev[2]+1===pos)prev[2]=pos;
    else chunks.push([clip,pos,pos]);
  }
  return chunks;
}
const fxNum=x=>Number(x.toFixed(3));
function effectLabel(kind,values){
  const parts=values.map(fxNum);
  if(kind==="denoise")return parts[0]+" / "+parts[1]+"   "+parts[2]+"%";
  if(kind==="crop")return parts[0]+"%  X"+parts[1]+"  Y"+parts[2]+(parts[3]?"  "+parts[3]+"°":"")+
    (parts.slice(4,6).some(v=>v!==100)?"  "+parts[4]+"×"+parts[5]:"")+
    (parts.slice(14).some(Boolean)?("  "+tr("keyframes.perspective")):"")+(parts.slice(10,14).some(Boolean)?("  "+tr("keyframes.crop")):"");
  if(kind==="opacity"||kind==="lightmap")return parts[0]+"%";
  const fields=state.effect_schema.types[kind].fields;
  if(kind==="curves")return parts.flatMap((v,i)=>v===fields[i][3]?[]:[fields[i][0]+" "+v]).join(", ")||tr("keyframes.unchanged");
  const short=[tr("keyframes.b"),tr("keyframes.c"),tr("keyframes.s"),"R","G","B"];
  return parts.map((v,i)=>v===fields[i][3]?"":(short[i]??fields[i][0])+" "+v+"%").filter(Boolean).join("  ")||tr("keyframes.unchanged");
}
function revealsLowerLayer(kind,values,options){
  return kind==="opacity"&&values[0]===0&&options?.mask&&!options.invert&&options.target!=="frame";
}
function effectLane(g,at){
  return g.options?.lane_track?g.options.lane_track[at]:g.options?.lane;
}
function scopedEffectLabel(g,values){
  if(g.kind==="denoise")return noiseLabel(g.options,values);
  const label=effectLabel(g.kind,values);
  if(!g.options?.mask||g.kind!=="opacity")return label;
  return (g.options.invert?(tr("keyframes.outside_mask")+" "):(tr("keyframes.inside_mask")+" "))+label;
}
function showEffectValues(output,inspection){
  const ref=track.children[output]?.dataset,box=el("fxReadout");
  const values=mode==="after"&&!inspection&&state.slots[ref?.slot]?.meta.effects?.[ref?.position];
  box.hidden=!values;
  el("stackTitle").hidden=!values;
  if(!values)return;
  box.replaceChildren();
  const ordered=stackOrder(values._stack.map((g,i)=>({g:{...g,order:i},
    patchTarget:state.slots[ref.slot].meta.patch_lanes?.[ref.position]?.includes(g.options?.lane)})));
  for(const {g:{id,kind,values:v,options}} of ordered){
    const row=node("div","");
    let note="";
    const target=timelineLayers.get(output)?.find(l=>l.lane===options?.lane);
    if(options&&"lane" in options&&!target?.drawing){
      row.append(node("dt",state.effect_schema.types[kind].title),node("dd",tr("keyframes.no_frame_on_this_track")));
    }else if(target?.visibility){
      row.append(node("dt",target.title),node("dd",target.visibility));
    }else if(revealsLowerLayer(kind,v,options)){
      note=tr("keyframes.the_selected_layer_is_0_visible_inside");
      row.append(node("dt",state.effect_schema.types[kind].title),node("dd",tr("keyframes.hidden_inside_mask")));
      if(target)note+=" "+(layerRelation(target)??"");
    }else row.append(node("dt",state.effect_schema.types[kind].title),node("dd",scopedEffectLabel({kind,options},v)));
    const group=laneLayout.effects?.[id];
    const positions=group&&(!running||options?.mask)?effectPositions(group.chunks):[];
    const at=positions.indexOf(output);
    markMasked(row.firstChild,modifierMask(options,Math.max(0,at)));
    row.dataset.kind=kind;
    setTip(row,()=>({title:state.effect_schema.types[kind].title,icon:modPath(kind),text:note,
      fields:effectValues(kind,v,true),items:maskCards(options,Math.max(0,at))}));
    if(id==="@project"){
      const link=action(tr("studio.project"),()=>showPreferences("projectPane","projectNoise"));
      link.dataset.tip=tr("keyframes.open_project_noise_reduction_settings");
      row.firstChild.append(link);
    }else if(group&&!running){
      const span=(tr("comparison_view.symbol_2")+" ")+(positions[0]+1)+(positions.length>1?" → "+(positions.at(-1)+1):"");
      const scope=kind==="denoise"?tr("history.scope"):target?.title??tr("modifier.full_frame");
      const link=action(scope+" / "+span,()=>openEffect(kind,id,at));
      link.disabled=at<0||positions.includes(undefined)||!!trial||!!disabledGroups.size||!!timingDraft?.dirty;
      link.dataset.tip=tr("keyframes.open_settings_and_keys_for_this_modifier");
      row.firstChild.append(link);
    }else row.firstChild.append(node("small",kind==="denoise"?tr("history.scope"):target?.title??tr("modifier.full_frame")));
    row.tabIndex=0;
    box.append(row);
  }
}
let fx=null;
function currentKey(){return fx.keys.find(k=>k.at===fx.at);}
function defaultValues(){return fx.spec.fields.map(f=>f[3]);}
let effectLoop=true;
function missingEffectPreview(){
  return fx.group?!fx.stackToken:fx.kind==="denoise"&&!fx.noiseToken;
}
function syncEffectTransport(){
  const play=el("fxPlay"),loop=el("fxLoop");
  const reason=fx.analysisBlocked?tr("keyframes.choose_divider_side_by_side_or_rgb"):
    fx.pending||fx.tracking?tr("keyframes.calculating_edit"):missingEffectPreview()?tr("keyframes.no_preview_ready"):"";
  play.disabled=!!reason||fx.positions.length<2;
  syncPreviewButtons(play,loop,fx.playing,effectLoop,reason);
}
function stopEffect(){
  if(!fx)return;
  if(fx.playing)el("fxStatus").textContent="";
  fx.playing=false;
  cancelAnimationFrame(fx.animation);
  syncEffectTransport();
}
function fxError(err){el("fxStatus").textContent=err.message;}
function fxValues(){return sampleNumbers(fx.keys,fx.at);}
function canAddNoise(positions){
  if(positions.length<2)return false;
  let visible=0;
  for(const index of positions)if(!outputFrame(index).hidden&&++visible===2)return true;
  return false;
}
function effectFrame(at){return outputFrame(fx.positions[at]);}
function previewParameters(at,after){
  if(fx.stackToken)return new URLSearchParams({stack_preview:fx.stackToken,before:after?"0":"1"});
  const query=new URLSearchParams({draft_effect:fx.kind});
  if(fx.config.projectPreset)query.set("project_scope","1");
  if(after&&fx.kind==="denoise"){
    query.delete("draft_effect");
    query.set("noise_preview",fx.noiseToken);
    return query;
  }
  if(fx.id)query.set("effect_id",fx.id);
  const order=laneLayout.effects?.[fx.id]?.order;
  if(order!=null)query.set("effect_order",order);
  if(after&&(fx.kind!=="lightmap"||fx.options.map)&&!(fx.options.mask?.points.length<3)){
    query.set("values",JSON.stringify(fx.samples[at]??sampleNumbers(fx.keys,at)));
    query.set("options",JSON.stringify(modifierOptions(at)));
  }
  return query;
}
function previewURL(at,after,width=0){
  const {slot,pos,i}=effectFrame(at);
  const query=new URLSearchParams({slot,pos,i,w:width,media_rev:fx.media});
  return "/api/frame?"+query+"&"+previewParameters(at,after);
}
function showEffectPair(pair){
  el("fxStage").removeAttribute("data-loading");
  for(const [i,id] of ["fxOriginal","fxResult"].entries()){
    const image=pair[i],previous=el(id);
    if(previous===image)continue;
    image.id=id;image.alt=previous.alt;image.draggable=false;
    previous.replaceWith(image);
  }
  el("fxSurface").style.aspectRatio=pair[0].naturalWidth+"/"+pair[0].naturalHeight;
  fx.onPair?.(pair);
  fx.wipe?.refresh();
  layoutModifier();
}
function previewEffect(){
  const draft=fx,at=fx.at,request=++fx.request;
  fx.onPair?.(false);
  if(missingEffectPreview())return;
  const pair=[false,true].map(after=>{
    const url=previewURL(at,after);
    let image=draft.images.get(url);
    if(!image){
      image=new Image();image.src=url;
      draft.images.set(url,image);
      if(draft.images.size>48)draft.images.delete(draft.images.keys().next().value);
    }
    return image;
  });
  Promise.all(pair.map(img=>img.decode())).then(()=>{
    if(fx!==draft||fx.request!==request)return;
    showEffectPair(pair);
  }).catch(()=>{
    if(fx!==draft||fx.request!==request)return;
    const message=tr("keyframes.could_not_load_comparison_frame");
    if(fx.onPair)fx.onPair(false,message);
    else fxError(Error(message));
  });
}
function displayBox(){
  if(fx.kind!=="crop")return;
  placeCropBox(el("fxBox"),fxValues());
}
let effectStrip=null;
function disposeEffectStrip(){
  effectStrip?.dispose();effectStrip=null;
}
function buildEffectStrip(){
  disposeEffectStrip();
  const strip=el("fxFrames"),count=fx.positions.length;
  el("fxTransport").hidden=count<2;
  if(count<2)return;
  el("fxTransport").style.setProperty("--count",count);
  el("fxSeek").style.setProperty("--rail-scroll","0px");
  el("fxRail").dataset.kind=fx.kind;
  const items=fx.positions.map((_,at)=>{
    const frame=effectFrame(at),label=frame.label;
    const tip=label+(" "+tr("comparison_view.symbol")+" ")+(frame.index+1)+(frame.hidden?(" "+tr("comparison_view.skipped")):"");
    return {label,title:tip,tip,hidden:frame.hidden};
  });
  effectStrip=filmstrip(strip,el("fxSeek"),items,fxSeek,at=>({
    url:previewURL(at,false,96),hidden:items[at].hidden
  }));
}
function selectEffectFrame(){
  if(!effectStrip)return;
  effectStrip.select(fx.at,undefined,!el("fxRail").classList.contains("scrubbing"));
  el("fxRail").style.setProperty("--playhead",100*(fx.at+.5)/fx.positions.length+"%");
  el("fxDots").style.setProperty("--key-position",100*fx.at/(fx.positions.length-1)+"%");
  el("fxGraph").querySelector("[data-current]")?.removeAttribute("data-current");
  el("fxGraph").querySelector('.key-point[data-at="'+fx.at+'"]')?.setAttribute("data-current","");
}
function fxControls(){
  const values=fxValues();
  const frame=effectFrame(fx.at);
  selectEffectFrame();
  el("fxCurrent").textContent=frame.label+(frame.hidden?(" "+tr("keyframes.hidden")):"");
  if(fx.config.projectPreset&&localNoiseAt(frame.slot,frame.pos))el("fxCurrent").textContent+=(" "+tr("keyframes.local_bracket"));
  const transitions=visibleCurveFields(fx).flatMap(({lane})=>lane.slice(0,-1).filter(k=>k.at===fx.at));
  el("fxEaseGroup").hidden=transitions.length<2;
  const ease=el("fxEase");
  const mixed=new Set(transitions.map(k=>k.ease)).size>1;
  if(mixed&&!ease.querySelector('option[value=""]'))ease.add(Object.assign(option("",tr("keyframes.mixed")),{disabled:true}));
  if(!mixed)ease.querySelector('option[value=""]')?.remove();
  ease.value=mixed?"":transitions[0]?.ease??"linear";
  for(const [i,inputs] of fx.inputs.entries()){
    for(const input of inputs){
      if(input!==document.activeElement||input.type==="range")input.value=fxNum(values[i]);
    }
  }
  el("fxList").querySelector(".fx-active")?.classList.remove("fx-active");
  el("fxList").querySelector('[data-at="'+fx.at+'"]')?.classList.add("fx-active");
  displayBox();
  updateModifier();
}
function fxSeek(at){
  if(!fx)return;
  if(fx.pending){fx.seek=at;return;}
  stopEffect();
  if(at!==fx.at)fxContourEditor.reset();
  fx.at=Math.min(fx.positions.length-1,Math.max(0,at));
  fxControls();previewEffect();
}
function openEffectMenu(event,at,field=null){
  event.preventDefault();
  if(!fx||fx.pending||fx.tracking||fx.onPair||fx.group&&!fx.entry)return;
  if(fx.playing)fxSeek(fx.at);
  const items=[],index=fx.positions[at];
  if(fx.positions.length>1){
    const channel=field===null?null:channels().find(c=>c.i===field);
    const keyed=channel?channel.lane.some(k=>k.at===at):poseTimes(fx).includes(at);
    items.push(node("strong",outputFrame(index).label+" / "+(channel?.name??fx.spec.title)));
    const label=channel?tr("keyframes.delete_parameter_key"):tr("keyframes.delete_keys_on_frame");
    const toggle=menuAction(keyed?label:tr("keyframes.add_key"),!at?tr("keyframes.the_initial_key_defines_the_starting_state"):
      channel?tr("keyframes.change_only_the_parameter")+channel.name+"».":tr("keyframes.for_all_parameters_on_this_frame_you"),()=>{
        closeMenus();
        fxSeek(at);
        togglePose(field);
        el("fxFrames").children[at]?.focus({preventScroll:true});
      });
    toggle.setAttribute("aria-label",toggle.textContent);
    toggle.disabled=!at;
    items.push(toggle);
  }
  if(fx.id||fx.entry){
    const remove=menuAction(tr("effect_brackets.delete_effect"),tr("keyframes.remove_this_effect_its_mask_and_its"),()=>{
      closeMenus();
      if(fx.group)return removeGroupEntry();
      return saveEffect(true);
    });
    remove.className="fx-danger";
    remove.setAttribute("aria-label",remove.textContent);
    if(items.length)items.push(node("hr",""));
    items.push(remove);
  }
  const rect=event.currentTarget.getBoundingClientRect();
  const pointer=event.type==="contextmenu"&&(event.clientX||event.clientY);
  openMenu("fxKeyMenu",pointer?event.clientX:rect.left,pointer?event.clientY:rect.bottom,items);
}
function effectKeys(){
  const dots=el("fxDots");
  dots.replaceChildren();
  resetCurvePlan();drawDraftCurve();
  if(fx.config.projectPreset||fx.positions.length<2||fx.expanded||fx.group&&!fx.entry)return;
  for(const at of poseTimes(fx)){
    const k=fx.keys.find(k=>k.at===at)??{at};
    const caption=outputFrame(fx.positions[at]).label+"  "+keyCaption(fx,at);
    const dot=action("◆",()=>fxSeek(at));
    dot.style.left=100*at/Math.max(1,fx.positions.length-1)+"%";
    dot.setAttribute("aria-label",caption);
    setTip(dot,()=>({title:outputFrame(fx.positions[at]).label,icon:modPath(fx.kind),text:keyCaption(fx,at),
      footer:(at?(tr("keyframes.drag_to_move_the_key")+" "):"")+tr("keyframes.right_click_for_key_actions")}));
    if(at)bindKeyDrag(dot,k);
    dots.append(dot);
    dot.oncontextmenu=event=>openEffectMenu(event,at);
  }
}
function bindKeyDrag(dot,key){
  let at=null;
  dot.onpointerdown=e=>{
    if(e.button||fx.pending||fx.onPair)return;
    stopEffect();dot.setPointerCapture(e.pointerId);
    at=key.at;
  };
  dot.onpointermove=e=>{
    if(at===null)return;
    const rect=el("fxDots").getBoundingClientRect(),times=poseTimes(fx),i=times.indexOf(key.at);
    const pos=Math.round((e.clientX-rect.left)/rect.width*(fx.positions.length-1));
    at=Math.max(times[i-1]+1,Math.min((times[i+1]??fx.positions.length)-1,pos));
    dot.style.left=100*at/(fx.positions.length-1)+"%";
    el("fxStatus").textContent=(tr("keyframes.key_on_frame")+" ")+effectFrame(at).label;
  };
  dot.onpointerup=()=>{
    if(at===null)return;
    el("fxStatus").textContent="";
    if(at!==key.at){
      const from=key.at;
      for(const lane of poseLanes(fx)){
        const k=lane.find(k=>k.at===from);
        if(k)k.at=at;
      }
      fx.at=at;
      updateEffect();
    }
    at=null;
  };
  dot.onpointercancel=()=>{at=null;effectKeys();};
}
async function sampleEffect(draft){
  if(fx!==draft)return;
  const job=draft.jobs.start();
  const serial=++draft.serial;
  draft.pending=true;syncEffectTransport();
  try{
    const resp=await fetch("/api/effect-samples",{signal:job.signal,method:"POST",headers:{"X-Contrast-Studio":"1","Content-Type":"application/json"},
      body:JSON.stringify({kind:draft.kind,keys:draft.keys,count:draft.positions.length,
        ...(draft.group?{project:draft.project,media:draft.media,chunks:draft.chunks,stack:groupCommand(true)}:noiseDraft(draft))})});
    const data=await resp.json();
    if(fx!==draft||serial!==draft.serial)return;
    if(!resp.ok)throw Error(data.error);
    if(draft.group){
      if(!data.token)throw Error(tr("keyframes.restart_the_editor_to_edit_groups"));
      draft.stackToken=data.token;
      el("fxStatus").textContent="";
    }
    draft.samples=data.samples??data;
    draft.noiseToken=data.token;
    if(draft.kind==="denoise")el("fxStatus").textContent=draft.visibleCount<2?tr("keyframes.the_range_needs_at_least_two_visible"):"";
    el("fxDialog").querySelector("section").inert=false;
    draft.pending=false;
    const at=draft.seek??draft.at;
    draft.seek=null;
    fxSeek(at);
  }catch(err){
    if(fx===draft&&serial===draft.serial){
      fx.pending=false;fxError(err);
      if(fx.group||fx.kind==="denoise"){fx.noiseToken=null;fx.stackToken=null;updateModifier();}
      syncEffectTransport();
    }
  }
}
function updateEffect(label=tr("keyframes.modifier_settings")){
  fx.history?.record(label);
  stopEffect();
  ++fx.serial;
  fx.jobs.cancel();
  ++fx.request;
  fx.pending=true;
  effectKeys();fxControls();
  clearTimeout(fx.timer);
  setComparisonAvailability(el("fxDialog"),tr("keyframes.wait_for_the_edit_calculation"));
  const draft=fx;
  fx.timer=setTimeout(()=>sampleEffect(draft),fx.kind==="denoise"?160:35);
}
function setValues(values){
  const before=fxValues(),changed=values.map((_,i)=>i).filter(i=>before[i]!==values[i]);
  if(!changed.length)return;
  if(fx.config.projectPreset){
    for(const k of fx.keys)k.values=values;
    fx.samples=fx.positions.map(()=>values);
  }else writeNumbers(fx.keys,fx.at,values,changed);
  updateEffect(changed.map(i=>fx.spec.fields[i][0]).join(", "));
}
function setFieldValue(i,v){
  const values=[...fxValues()];
  values[i]=v;
  if(fx.kind==="crop"&&(i===4||i===5)&&el("transformLock").checked)values[9-i]=v;
  setValues(values);
}
function buildEffectInputs(){
  const container=el("fxFields");
  container.replaceChildren();
  transformInputs();
  let section=container;
  fx.inputs=fx.spec.fields.map(([label,min,max,base,unit],i)=>{
    const changed=field=>{
      if(!field.validity.valid){el("fxApply").disabled=true;return;}
      setFieldValue(i,field.valueAsNumber);
    };
    const restore=field=>{
      if(!fx)return;
      const invalid=!field.validity.valid;
      field.value=fxNum(fxValues()[i]);
      if(invalid)updateModifier();
    };
    if(fx.kind==="denoise")return noiseField(section,i,changed,restore);
    const group={0:tr("keyframes.position_and_scale"),6:tr("keyframes.pivot_and_skew"),10:tr("keyframes.cropping"),14:tr("keyframes.perspective_corners")}[i];
    if(fx.kind==="curves"&&i%3===0){
      section=node("details","");
      section.open=i===0||fx.keys.some(k=>k.values.slice(i,i+3).some((v,j)=>v!==fx.spec.fields[i+j][3]));
      section.append(node("summary",label.split(" / ")[0]));container.append(section);
    }
    if(fx.kind==="crop"&&group){
      section=node("details","");
      section.open=i===0;
      const title=node("summary",group);
      section.append(title);container.append(section);
    }
    const row=node("label",fx.kind==="curves"?label.split(" / ")[1]:label);
    const pair=numericPair(row,label+" "+unit,min,max,fx.kind==="curves"?1:.01,changed,restore);
    row.append(unit);section.append(row);
    if(fx.kind==="crop"||fx.kind==="curves"){
      const reset=action("↺",()=>{
        const values=[...fxValues()];values[i]=base;
        if(fx.kind==="crop"&&(i===4||i===5)&&el("transformLock").checked)values[9-i]=base;
        setValues(values);
      });
      reset.dataset.tip=(tr("keyframes.reset")+" ")+label;
      reset.setAttribute("aria-label",reset.dataset.tip);row.append(reset);
    }
    return pair;
  });
}
function effectData(){
  if(fx.group)return {group:captureGroup()};
  return {keys:fx.keys,options:fx.options,protect:fx.config.projectPreset?.protect_seams};
}
function restoreEffect({keys,options,protect,group}){
  if(group){
    const uid=fx.entry?.uid;
    if(document.activeElement?.closest("#fxFields,#fxList"))document.activeElement.blur();
    fx.group=group;
    activateGroupEntry(group.find(r=>r.uid===uid)??group[0]);
    return;
  }
  const hadMask=!!fx.options.mask;
  fx.keys=keys;fx.options=options;
  fx.maskIndex=Math.min(fx.maskIndex,options.extra_masks?.length??0);
  fx.keyList=null;
  if(fx.config.projectPreset)fx.config.projectPreset.protect_seams=protect;
  fxContourEditor.reset();
  if(!!options.mask!==hadMask||options.mask?.points.length<3){
    fx.drawing=!!options.mask;setModifierView("result");
  }
  el("fxBorder").value=options.border??"edge";
  el("fxMapReport").textContent=options.label??"";
  initTarget();initNoise();
  if(document.activeElement?.closest("#fxFields,#fxList"))document.activeElement.blur();
  fx.seek=null;
  updateEffect();
}
function poseLanes(d){
  return [d.keys,...[d.options,...(d.options?.extra_masks??[])].flatMap(o=>[o?.shape_keys,o?.feather_keys])].filter(Boolean);
}
function isConstantEffect(g){
  const options=g.options??{};
  if([options,...(options.extra_masks??[])].some(o=>Object.keys(o.track??{}).length))return false;
  if(options.lane_track?.some(lane=>lane!==options.lane_track[0]))return false;
  return poseLanes(g).every(keys=>keys.every(k=>{
    const base=keys[0].values;
    return k.values.length===base.length&&numericFields(k).every(i=>k.values[i]===base[i]);
  }));
}
function poseTimes(d){return [...new Set(poseLanes(d).flatMap(keys=>keys.map(k=>k.at)))].sort((a,b)=>a-b);}
function keyCaption(d,at){
  const k=d.keys.find(key=>key.at===at),parts=[];
  if(k?.fields&&k.fields.length<k.values.length){
    const fields=state.effect_schema.types[d.kind].fields;
    for(const i of k.fields)parts.push(fields[i][0]+" "+fxNum(k.values[i])+(fields[i][4]??""));
  }else if(k)parts.push(scopedEffectLabel(d,k.values));
  const layers=maskLayers(d.options);
  for(const [index,o] of layers.entries()){
    const prefix=layers.length>1?(tr("modifier.mask")+" ")+(index+1)+" / ":"";
    if(o.shape_keys?.some(k=>k.at===at))parts.push(prefix+tr("modifier.contour"));
    if(o.feather_keys?.some(k=>k.at===at))parts.push(prefix+(tr("keyframes.edge")+" ")+fxNum(maskAt(o,at).feather)+" px");
  }
  return parts.join(" / ");
}
function channels(){return curveFields(fx);}
function togglePose(field=null){
  const at=fx.at;
  if(!at)return;
  const values=fxValues(),rows=channels().filter(c=>field===null||c.i===field);
  const remove=rows.some(c=>c.lane.some(k=>k.at===at));
  for(const {i,maskIndex} of rows){
    if(typeof i==="number"){
      if(!remove)writeNumbers(fx.keys,at,values,[i]);
      else{
        const k=currentKey();
        if(!k)continue;
        k.fields=numericFields(k).filter(v=>v!==i);
        if(k.eases)delete k.eases[i];
        if(!k.fields.length)fx.keys.splice(fx.keys.indexOf(k),1);
      }
    }else{
      const o=maskLayers(fx.options)[maskIndex],name=i.split("/")[0];
      if(remove){
        if(o[name])o[name]=o[name].filter(k=>k.at!==at);
        if(o[name]?.length===1)delete o[name];
      }else if(name==="shape_keys")writeShape(o,fx.positions.length,at,maskAt(o,at));
      else changeFeather(o,at,maskAt(o,at).feather??0);
    }
  }
  updateEffect(remove?tr("keyframes.delete_key"):tr("keyframes.add_key_2"));
}
// One row per key of the selected parameter. Keep its controls mounted while typing.
function keyValueInput(row,at,label){
  const input=node("input");
  const integer=row.maskIndex!=null||fx.kind==="curves"||fx.kind==="denoise";
  Object.assign(input,{type:"number",required:true,min:row.min,max:row.max,step:integer?1:"any"});
  input.setAttribute("aria-label",row.name+" / "+label+" "+row.unit);
  setTip(input,{title:row.name,meta:label,fields:[[tr("diagnostics.range"),row.min+" … "+row.max+row.unit]]});
  input.onfocus=()=>{if(fx.at!==at||fx.playing)fxSeek(at);input.select();};
  input.oninput=()=>{
    if(!input.validity.valid){el("fxApply").disabled=true;return;}
    if(fx.at!==at)fxContourEditor.reset();
    fx.at=at;fx.seek=null;
    if(row.maskIndex!=null){
      changeFeather(maskLayers(fx.options)[row.maskIndex],at,input.valueAsNumber);
      updateEffect(tr("frame_settings.feather"));
    }else if(fxValues()[row.i]===input.valueAsNumber)updateModifier();
    else setFieldValue(row.i,input.valueAsNumber);
  };
  input.onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();input.blur();}};
  input.onblur=()=>{
    if(!fx||!input.isConnected)return;
    const key=channels().find(c=>c.i===row.i)?.lane.find(k=>k.at===at);
    if(key)input.value=fxNum(key.values[0]);
    updateModifier();
  };
  return input;
}
function buildKeyList(row){
  const list=el("fxList"),signature=JSON.stringify([row.i,...row.lane.map(k=>k.at)]);
  if(fx.keyList!==signature){
    fx.keyList=signature;
    const header=node("div","","key-columns");
    header.append(node("span",tr("studio.frame")),node("span",row.discrete?tr("keyframes.shape"):tr("keyframes.value")+(row.unit?", "+row.unit.trim():"")),node("span",tr("review.transition")));
    header.dataset.tip=tr("keyframes.interpolation_determines_how_the_parameter_changes_up");
    list.replaceChildren(header);
    for(const [index,{at}] of row.lane.entries()){
      const label=outputFrame(fx.positions[at]).label;
      const line=node("div","","key-columns");
      line.dataset.at=at;
      const seek=action(label,()=>fxSeek(at));
      seek.dataset.tip=(tr("keyframes.go_to_key")+" ")+label+tr("keyframes.right_click_for_key_actions_2");
      seek.oncontextmenu=e=>openEffectMenu(e,at,row.i);
      line.append(seek,row.discrete?node("span",tr("modifier.contour")):keyValueInput(row,at,label));
      if(index+1<row.lane.length){
        const ease=node("select");
        ease.setAttribute("aria-label",(tr("keyframes.interpolation")+" ")+row.name+" / "+label);
        for(const [v,title] of Object.entries(state.effect_schema.easing))ease.add(option(v,title));
        ease.onchange=()=>{
          if(typeof row.i==="number")(fx.keys.find(k=>k.at===at).eases??={})[row.i]=ease.value;
          else maskLayers(fx.options)[row.maskIndex][row.i.split("/")[0]].find(k=>k.at===at).ease=ease.value;
          if(fx.at!==at)fxContourEditor.reset();
          fx.at=at;fx.seek=null;
          updateEffect((tr("keyframes.interpolation_2")+" ")+row.name);
        };
        line.append(ease);
      }else line.append(node("span",tr("keyframes.to_end")));
      list.append(line);
    }
  }
  row.lane.forEach((key,index)=>{
    const line=list.children[index+1],value=line.children[1],ease=line.lastElementChild;
    line.classList.toggle("fx-active",key.at===fx.at);
    if(!row.discrete&&value!==document.activeElement)value.value=fxNum(key.values[0]);
    if(ease instanceof HTMLSelectElement)ease.value=key.ease;
  });
}
function effectSnapshot(){
  return JSON.stringify(effectData());
}
function prepareDraftFields(fresh){
  const {kind,config}=fx;
  fx.keys??=[{at:0,values:defaultValues(),ease:"linear"}];
  control("fxTolerance",HTMLInputElement).value="0";
  fxContourEditor.reset();
  if(kind==="denoise"&&fresh){
    const preset=config.projectPreset??savedNoise();
    if(config.projectPreset||preset.enabled){
      fx.options=structuredClone(preset.options);
      for(const k of fx.keys)k.values=[...preset.values];
    }
  }
  prepareModifierOptions();
}
function openEffect(kind,id=null,at=0,config={}){
  if(trial||disabledGroups.size||mode!=="after")return;
  if(fx&&!el("fxDialog").open)disposeEffectDraft();
  if(timingDraft?.dirty)throw Error(tr("keyframes.apply_or_close_the_timing_preview_first"));
  const saved=laneLayout.effects?.[id];
  const chunks=saved?.chunks??config.chunks??effectScope();
  const positions=effectPositions(chunks);
  if(!positions.length)throw Error(tr("keyframes.this_image_has_no_exposures_restore_it"));
  if(positions.some(i=>i==null))throw Error(tr("keyframes.a_clip_in_the_bracket_is_unavailable"));
  if(kind==="denoise"&&!saved&&!config.projectPreset&&!canAddNoise(positions))
    throw Error(tr("keyframes.select_a_range_with_at_least_two"));
  stop();
  fx={kind,id,chunks,positions,at,spec:state.effect_schema.types[kind],media:state.media_revision,config,
    field:config.field,expanded:config.field!=null||editorPrefs.getItem("effectGraph")!=="off",
    keys:saved?structuredClone(saved.keys):null,initial:null,history:null,visibleCount:0,wipe:null,
    options:structuredClone(saved?.options??config.initialOptions??{}),point:-1,maskIndex:config.maskIndex??0,
    project:scene,jobs:requestOwner(),images:new Map(),request:0,serial:0,samples:[]};
  const last=positions.length-1;
  prepareDraftFields(!saved);
  initEffectGroup();
  fx.initial=effectSnapshot();
  if(kind==="denoise"&&!saved&&(!config.projectPreset||
     JSON.stringify(config.projectPreset)!==JSON.stringify(savedNoise())))fx.initial=null;
  const history=bindDraftHistory(el("fxDialog"),el("fxApply"),effectData,restoreEffect,()=>!!fx?.tracking||!!fx?.onPair||busyEdit);
  fx.history=history;
  if(config.initialOptions&&kind==="opacity"&&!saved){
    fx.keys[0].values=[0];
    appendContour(fx.options);
    history.record(tr("keyframes.opacity_mask"));
  }
  if(config.addMask&&fx.options.mask&&!maskIncomplete(fx.options)){
    fx.maskIndex=appendContour(fx.options);
    history.record(tr("group_editor.add_mask"));
  }
  if(config.values){
    const original=fxValues();
    writeNumbers(fx.keys,at,config.values,config.values.map((_,i)=>i).filter(i=>original[i]!==config.values[i]));
    history.record(tr("keyframes.transform"));
  }
  el("fxDialog").classList.toggle("project-noise",!!config.projectPreset);
  el("fxTitle").textContent=config.projectPreset?tr("keyframes.project_noise_reduction"):fx.group?tr("modifier.group_modifiers"):fx.spec.title;
  el("fxScope").textContent=last?effectFrame(0).label+" → "+effectFrame(last).label+
    (kind==="denoise"&&!fx.group?(" "+tr("keyframes.visible")+" ")+fx.visibleCount:(" "+tr("keyframes.frames")+" ")+positions.length):(tr("studio.frame")+" ")+(positions[0]+1);
  el("fxMore").hidden=(!id&&!last)||!!config.projectPreset;
  el("fxStatus").textContent="";
  el("fxApply").disabled=true;
  el("fxApply").textContent=!fx.group&&saved?.enabled===false?tr("keyframes.save_disabled"):tr("timing.apply");
  if(config.projectPreset)el("fxApply").textContent=config.projectPreset.enabled?tr("keyframes.apply_to_project"):tr("keyframes.save_disabled");
  el("fxEase").replaceChildren(...Object.entries(state.effect_schema.easing).map(([v,name])=>option(v,name)));
  el("fxStage").setAttribute("data-loading","");
  for(const image of ["fxOriginal","fxResult"])el(image).removeAttribute("src");
  buildEffectInputs();buildEffectStrip();effectKeys();
  el("fxBack").hidden=!config.back;
  el("fxDialog").returnValue="";
  bindEditorModes(el("fxDialog"),compareEffect);
  el("fxDialog").showModal();
  el("fxSeek").scrollLeft=0;
  fx.wipe=editingWipe(el("fxSurface"),choice=>{
    const f=effectFrame(fx.at);
    if(choice==="without")return el("fxOriginal").getAttribute("src");
    return frameUrl({key:f.slot,pos:f.pos,i:choice==="raw"?f.pos:f.i,raw:Number(choice==="raw")},0)+"&on_canvas=1";
  },{priority:e=>fxContourEditor.hit(e)});
  initModifier();
  el("fxDialog").querySelector("section").inert=!fxValues();
  if(fxValues())fxControls();
  sampleEffect(fx);
}
function disposeEffectDraft(){
  stopEffect();clearTimeout(fx?.timer);fx?.jobs.cancel();fx=null;
  disposeEffectStrip();
}
async function saveEffect(remove){
  const d=fx;
  if(busyEdit||!d||(remove?(!d.id||d.config.projectPreset):el("fxApply").disabled))return;
  if(scene!==d.project||state.media_revision!==d.media||trial||disabledGroups.size){
    fxError(Error(tr("keyframes.the_edit_changed_reopen_this_range")));return;
  }
  stopEffect();
  try{
    if(d.config.projectPreset){
      await commitProjectNoise({...d.config.projectPreset,options:d.options,values:d.keys[0].values});
    }else if(d.group){
      await timelineEdit("effect_stack",{chunks:d.chunks,...groupCommand()});
    }else{
      await timelineEdit(remove?"remove_effect":"effect",{kind:d.kind,id:d.id,chunks:d.chunks,keys:d.keys,options:d.options});
    }
    if(d===fx)el("fxDialog").close();
  }catch(err){if(d===fx)fxError(err);else error(err);}
}
async function playEffect(){
  const d=fx;
  if(!d||d.playing||el("fxPlay").disabled)return;
  d.playing=true;
  syncEffectTransport();
  const frames=[];
  let length=0;
  for(let i=0;i<d.positions.length;i++){
    const f=effectFrame(i);
    if(f.hidden)continue;
    frames.push({at:i,start:length,urls:[previewURL(i,false),previewURL(i,true)]});
    length+=f.duration*1000;
  }
  if(!length){stopEffect();fxError(Error(tr("keyframes.no_visible_frames_in_this_range")));return;}
  const token=++d.request;
  const active=()=>fx===d&&d.playing&&token===d.request;
  try{await preparePreview(frames,active,text=>{el("fxStatus").textContent=text;});}
  catch{if(active()){stopEffect();fxError(Error(tr("keyframes.could_not_prepare_playback")));}return;}
  if(!active())return;
  el("fxStatus").textContent="";
  playPreview(d,frames,length,active,()=>effectLoop,images=>{showEffectPair(images);fxControls();},fxSeek);
}
function bindEffectScrub(){
  const rail=el("fxRail"),view=el("fxSeek");
  let drag=null,animation=0;
  function finish(e){
    if(!drag||(e&&e.pointerId!==drag.id))return;
    cancelAnimationFrame(animation);
    animation=0;
    drag=null;
    rail.classList.remove("scrubbing");
  }
  function seek(){
    const bounds=view.getBoundingClientRect();
    const x=Math.max(bounds.left,Math.min(drag.x,bounds.right-1));
    const at=railFrameAt(x,rail.getBoundingClientRect(),fx.positions.length);
    if(at!==(fx.seek??fx.at)||fx.playing)fxSeek(at);
  }
  function followEdge(now){
    animation=0;
    if(!drag||!fx)return;
    const {left,right}=view.getBoundingClientRect();
    const speed=Math.min(0,drag.x-left-12)+Math.max(0,drag.x-right+12);
    if(!speed)return;
    const previous=view.scrollLeft;
    const elapsed=Math.max(0,Math.min(50,now-drag.time));
    drag.time=now;
    view.scrollLeft+=Math.sign(speed)*Math.min(1.2,.22+Math.abs(speed)/60)*elapsed;
    if(previous!==view.scrollLeft)seek();
    if(speed<0?view.scrollLeft>0:view.scrollLeft+view.clientWidth<view.scrollWidth)
      animation=requestAnimationFrame(followEdge);
  }
  rail.onpointerdown=e=>{
    if(!fx||drag||e.button||!e.isPrimary||e.target.closest(".key-point,#fxDots button"))return;
    if(e.shiftKey&&e.target.closest("#fxFrames"))return;
    // Keep graph double clicks on the plot, even when crossing a key.
    (e.target.closest(".key-plot")??rail).setPointerCapture(e.pointerId);
    drag={id:e.pointerId,x:e.clientX,time:performance.now()};
    rail.classList.add("scrubbing");
    hideCurveReading();
    seek();
  };
  rail.onpointermove=e=>{
    if(!drag||drag.id!==e.pointerId||e.clientX===drag.x)return;
    drag.x=e.clientX;
    seek();
    if(!animation&&view.scrollWidth>view.clientWidth){
      drag.time=performance.now();
      animation=requestAnimationFrame(followEdge);
    }
  };
  rail.onpointerup=rail.onpointercancel=rail.onlostpointercapture=finish;
  el("fxDialog").addEventListener("close",()=>finish());
  bindFilmstripPan(el("fxFrames"),view,e=>e.shiftKey);
}
function bindEffects(){
  bindCurveTools();
  const rail=node("div","");
  rail.id="fxTrack";
  track.before(rail,el("timingHeadings"));
  const outlines=node("div","");
  outlines.id="fxOutlines";
  outlines.setAttribute("aria-hidden","true");
  el("editMarks").before(outlines);
  bindBracketFocus(rail);
  bindBracketFocus(el("timingHeadings"));
  // The range controls and timing toolbar can change height independently.
  observeLayout(alignEffectGuides,rail,el("groupTrack"),el("frameRuler"));
  const button=action(tr("keyframes.modifiers"),()=>{
    const index=tempBrace?tempBrace[0]-1:Math.max(0,selected);
    const {slot,position}=track.children[index].dataset;
    openFrameSettings(slot,+position,index,"base");
  });
  button.id="createModifier";button.className="fx-create fx-crop";
  button.dataset.tip=tr("keyframes.transform_masks_color_and_noise_reduction_ctrl");
  el("pickedCount").before(button);
  bindCropSurface();
  bindEffectScrub();
  el("fxSeek").onscroll=e=>e.currentTarget.style.setProperty("--rail-scroll",e.currentTarget.scrollLeft+"px");
  el("fxMore").onclick=event=>openEffectMenu(event,fx.at);
  el("fxLoop").onclick=()=>{effectLoop=!effectLoop;syncEffectTransport();};
  el("fxEase").onchange=e=>{
    for(const lane of poseLanes(fx)){
      const k=lane.find(k=>k.at===fx.at);
      if(k){k.ease=e.target.value;delete k.eases;}
    }
    updateEffect(tr("keyframes.key_interpolation"));
  };
  el("fxReset").onclick=()=>setValues(defaultValues());
  el("fxCopy").onclick=()=>{
    const values=fxValues();
    fx.keys=[{at:0,values:[...values],ease:"linear"}];
    for(const o of maskLayers(fx.options)){
      o.mask=maskAt(o,fx.at);
      delete o.track;delete o.shape_keys;delete o.feather_keys;
    }
    updateEffect();
  };
  el("fxPlay").onclick=()=>{if(fx.playing)fxSeek(fx.at);else playEffect().catch(fxError);};
  el("fxBack").onclick=()=>el("fxDialog").close();
  el("fxCancel").onclick=()=>el("fxDialog").close("dismiss");
  el("fxApply").onclick=()=>saveEffect(false);
  el("fxDialog").onclose=()=>{
    // A queued close event can arrive after a different effect has opened.
    if(el("fxDialog").open)return;
    const back=fx?.config.back;
    closeMenus();
    disposeEffectDraft();
    if(back&&el("fxDialog").returnValue!=="dismiss")back();
  };
  el("fxDialog").onkeydown=e=>{
    if(e.defaultPrevented||e.target.closest("input,select,textarea,[contenteditable=true]"))return;
    const next=railStep(e.key,fx.at,fx.positions.length);
    if(next!==null){e.preventDefault();fxSeek(next);}
    if(e.code==="Space"&&!e.target.closest("button,summary")){e.preventDefault();el("fxPlay").click();}
  };
}
