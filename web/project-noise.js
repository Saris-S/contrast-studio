"use strict";

// Only the preset is stored in the timeline. First visible frames and clips follow edits.
let pnKey="",pnRequest=0,pnPairs=[];
function localNoiseAt(slot,pos){
  return state.slots[slot].meta.effects?.[pos]?._stack.some(r=>r.kind==="denoise"&&r.id!=="@project");
}
function savedNoise(){
  return state.timelines?.[scene]?.denoise??{
    enabled:false,protect_seams:true,values:state.effect_schema.types.denoise.fields.map(f=>f[3]),
    options:{method:"anchor",anchor:0,protect:true,trend:true,loop:false}
  };
}
const noiseMethods={
  anchor:{name:tr("project_noise.previous_reference"),hint:tr("project_noise.keep_the_previous_color_while_both_rgb")},
  previous:{name:tr("timeline.previous_frame"),hint:tr("project_noise.rgb_comparison_against_the_previous_result_a")},
  ffmpeg:{name:"FFmpeg / ATADenoise",hint:tr("project_noise.average_up_to_9_frames_within_a")}
};
function initNoiseForm(prefix){
  const field=el(prefix+"Method");
  field.replaceChildren(...Object.entries(noiseMethods).map(([id,m])=>new Option(m.name,id)));
  field.dataset.tip=tr("project_noise.how_to_reduce_small_changes_between_adjacent");
  el(prefix+"Trend").parentElement.dataset.tip=tr("project_noise.preserve_gradual_color_changes_over_several_adjacent");
  el(prefix+"Protect").parentElement.dataset.tip=tr("project_noise.keep_original_pixels_near_significant_motion");
  el(prefix+"Seams").parentElement.dataset.tip=tr("project_noise.fade_the_filter_over_four_visible_frames");
}
function noiseInputActive(index,method){
  return index===0?method!=="ffmpeg":index===1?method==="anchor":true;
}
function syncNoiseFields(prefix,inputs,method){
  inputs.forEach(([slider,number],i)=>{
    const active=noiseInputActive(i,method);
    slider.parentElement.hidden=!active;
    if(!active&&!number.validity.valid)number.value=slider.value;
  });
  el(prefix+"Method").dataset.tip=noiseMethods[method].hint;
  const hint=el(prefix+"Hint");
  hint.hidden=prefix==="noise"&&method!=="anchor";
  hint.textContent=prefix==="pn"&&method==="anchor"?tr("project_noise.reference_first_visible_frame_of_each_clip"):"";
}
function noiseField(section,i,changed,restore){
  const [name,min,max,,unit]=state.effect_schema.types.denoise.fields[i];
  const title=name+(unit?", "+unit:"");
  const row=node("label",title);
  row.dataset.tip=[tr("project_noise.maximum_difference_from_the_previous_result_in"),
    tr("project_noise.maximum_deviation_from_the_reference_in_each"),
    tr("project_noise.proportion_of_filtered_image_in_the_result")][i];
  const pair=numericPair(row,title,min,max,1,changed,restore,true);
  section.append(row);
  return pair;
}
function noiseOrigin(report){
  const p=report.preset;
  if(!p)return "";
  const origin={saved:tr("project_noise.saved_settings"),draft:tr("inspector.draft"),default:tr("project_noise.default_settings")}[report.origin];
  const scope=p.options.extra_masks?.length?(tr("project_noise.masks")+" ")+maskLayers(p.options).length:
    p.options.mask?(p.options.invert?tr("project_noise.outside_mask"):tr("keyframes.inside_mask")):tr("modifier.full_frame");
  return origin+" / "+noiseMethods[p.options.method].name+". "+noiseLabel(p.options,p.values)+
    ". "+scope+(tr("project_noise.join_protection")+" ")+(p.protect_seams?tr("project_noise.on"):tr("project_noise.off"))+(tr("project_noise.project_filter_in_export")+" ")+(savedNoise().enabled?tr("project_noise.on_2"):tr("project_noise.off_2"))+".";
}
function projectNoiseInput(){
  const cfg=structuredClone(savedNoise());
  cfg.enabled=el("pnEnabled").checked;
  cfg.protect_seams=el("pnSeams").checked;
  cfg.values=pnPairs.map(([slider,number],i)=>noiseInputActive(i,el("pnMethod").value)?number.valueAsNumber:slider.valueAsNumber);
  Object.assign(cfg.options,{method:el("pnMethod").value,protect:el("pnProtect").checked,trend:el("pnTrend").checked});
  return cfg;
}
function resetNoiseReport(){
  ++pnRequest;
  el("pnReport").replaceChildren();
  el("pnStatus").textContent="";
}
function noiseChanged(){
  resetNoiseReport();
  const cfg=projectNoiseInput(),method=cfg.options.method;
  syncNoiseFields("pn",pnPairs,method);
  const changed=JSON.stringify(cfg)!==JSON.stringify(savedNoise());
  const invalid=pnPairs.some(([,n],i)=>noiseInputActive(i,method)&&!n.validity.valid);
  syncApply(el("pnApply"),changed,!invalid);
  el("pnReset").disabled=!changed;
  el("pnTest").disabled=el("pnPreview").disabled=invalid||!sequence.length;
  if(invalid)el("pnStatus").textContent=tr("project_noise.enter_a_value_within_the_scale");
  else if(changed)el("pnStatus").textContent=cfg.enabled?tr("project_noise.unsaved_settings"):tr("project_noise.settings_will_be_saved_with_the_filter");
}
function syncProjectNoise(force=false){
  const cfg=savedNoise(),panel=el("projectNoise");
  panel.hidden=!state.slots[scene]&&!state.assemblies[scene];
  el("pnControls").disabled=mode!=="after"||!!trial||!!disabledGroups.size||!!timingDraft?.dirty;
  const key=JSON.stringify([scene,state.media_revision,cfg,sequence.length]);
  if(!force&&pnKey===key)return;
  pnKey=key;
  const o=cfg.options;
  const badge=el("pnBadge");
  badge.classList.toggle("on",cfg.enabled);
  badge.textContent=cfg.enabled?(o.method==="ffmpeg"?"FFmpeg":o.method==="anchor"?cfg.values.slice(0,2).join(" / "):(tr("modifiers.threshold")+" ")+cfg.values[0]):tr("project_noise.off_3");
  el("pnEnabled").checked=cfg.enabled;
  el("pnMethod").value=o.method;
  el("pnTrend").checked=o.trend;
  el("pnProtect").checked=o.protect;
  el("pnSeams").checked=cfg.protect_seams;
  el("pnScope").textContent=(modifierMask(o)||tr("modifier.full_frame"))+
    tr("project_noise.an_active_local_bracket_overrides_project_settings");
  if(!pnPairs.length){
    pnPairs=state.effect_schema.types.denoise.fields.map((_,i)=>{
      return noiseField(el("pnFields"),i,noiseChanged);
    });
  }
  pnPairs.forEach((pair,i)=>pair.forEach(f=>f.value=cfg.values[i]));
  noiseChanged();
}
function showNoiseReport(report){
  const list=el("pnReport"),pct=n=>n.toLocaleString(studioConfig.language,{maximumFractionDigits:3})+"%";
  const label=i=>{
    const d=track.children[i-1].dataset;
    return sourceLabel(d.slot,+d.position);
  };
  const metric=(heading,a,b,at=null)=>{
    const row=node("div","");
    const text=node("strong",pct(a)+" → "+pct(b));
    if(b>a+.01)text.className="pn-rise";
    row.append(at?action(heading,()=>{stop();jumpOutput(at-1);}):node("span",heading),text);
    list.append(row);
  };
  el("pnStatus").textContent=(tr("diagnostics.version")+" ")+state.revision+". "+noiseOrigin(report)+(" "+tr("project_noise.without_project_filter_with_filter_frames")+" ")+report.frames+
    (tr("project_noise.with_local_settings")+" ")+report.overrides+".";
  list.replaceChildren(node("small",tr("project_noise.mean_proportion_of_pixels_that_changed_between")));
  metric(tr("project_noise.any_change"),report.before[0],report.after[0]);
  metric((tr("project_noise.rgb_changes_above")+" ")+report.threshold+(" "+tr("diagnostics.out_of_255")),report.before[1],report.after[1]);
  const seams=report.rows.filter(r=>r.seam);
  if(seams.length)list.append(node("small",(tr("project_noise.joins_with_changes_above")+" ")+report.threshold+(" "+tr("project_noise.rgb_levels_click_to_jump"))));
  for(const s of seams)metric(label(s.from)+" → "+label(s.to),s.before[1],s.after[1],s.to);
  const peak=report.rows.reduce((a,b)=>a.after[1]-a.before[1]>b.after[1]-b.before[1]?a:b);
  if(peak.after[1]>peak.before[1]+.01){
    list.append(node("small",tr("project_noise.largest_increase_check_motion_in_this_range")));
    metric((tr("comparison_view.symbol_2")+" ")+peak.from+" → "+peak.to,peak.before[1],peak.after[1],peak.to);
  }
}
async function checkProjectNoise(preset){
  resetNoiseReport();
  const ticket=pnRequest;
  el("pnStatus").textContent=tr("project_noise.comparing_all_visible_frames_and_joins");
  el("pnTest").disabled=true;
  try{
    const report=await requestStudio("noise-check",{media:state.media_revision,preset});
    if(ticket!==pnRequest)return;
    report.origin=JSON.stringify(preset)!==JSON.stringify(savedNoise())?"draft":state.timelines?.[scene]?.denoise?"saved":"default";
    showNoiseReport(report);
  }catch(err){if(ticket===pnRequest)el("pnStatus").textContent=err.message;}
  finally{if(ticket===pnRequest)el("pnTest").disabled=false;}
}
async function commitProjectNoise(preset){
  if(busyEdit||trial||disabledGroups.size||timingDraft?.dirty)throw Error(tr("project_noise.finish_the_current_edit"));
  const project=scene;
  await timelineEdit("project_noise",{preset});
  if(project!==scene)return;
  syncProjectNoise(true);
  if(preset.enabled&&sequence.length)checkProjectNoise(savedNoise());
}
function previewProjectNoise(){
  const index=drawingOutput(Math.max(0,selected));
  if(index==null){error(Error(tr("project_noise.image_skipped_by_timing_choose_a_visible")));return;}
  const cell=track.children[index]?.dataset;
  if(!cell?.slot)return;
  const chunks=[[cell.slot+"/"+state.slots[cell.slot].meta.id,0,state.slots[cell.slot].meta.count-1]];
  openEffect("denoise",null,+cell.position,{chunks,projectPreset:projectNoiseInput()});
}
function bindProjectNoise(){
  initNoiseForm("pn");
  initNoiseForm("noise");
  for(const id of ["pnEnabled","pnMethod","pnProtect","pnTrend","pnSeams"])el(id).onchange=noiseChanged;
  el("pnApply").onclick=()=>commitProjectNoise(projectNoiseInput()).catch(error);
  el("pnReset").onclick=()=>syncProjectNoise(true);
  el("pnTest").onclick=()=>checkProjectNoise(projectNoiseInput());
  el("pnPreview").onclick=()=>{try{previewProjectNoise();}catch(err){error(err);}};
}
