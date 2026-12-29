"use strict";

const extraReasons={texture:tr("workflow.texture_and_grain"),geometry:tr("workflow.geometry"),tone:tr("workflow.light_and_contrast"),sharpness:tr("workflow.detail_loss"),pause:tr("workflow.little_movement"),
  jump:tr("workflow.jump"),coverage:tr("workflow.uncertain_alignment"),pixel:tr("workflow.local_brightness"),detail:tr("workflow.edge_contrast")};

function reviewDetails(kind,r){
  if(kind==="texture"){
    const t=r.pixel.texture;
    const fmt=v=>v.toLocaleString(studioConfig.language,{maximumFractionDigits:1});
    const lines=[],fields=[];
    if(t.signals.includes("pattern"))lines.push(tr("workflow.fine_texture_changed"));
    if(t.signals.includes("loss"))lines.push(tr("workflow.fine_detail_decreased"));
    if(t.signals.includes("increase"))lines.push(tr("workflow.fine_detail_increased"));
    if(t.similarity!=null){
      fields.push([tr("workflow.similarity"),fmt(t.similarity*100)+"%"]);
      if(t.baseline!=null)fields.push([tr("workflow.neighbors"),fmt(t.baseline*100)+"%"]);
    }else lines.push(tr("workflow.too_few_stable_regions_to_compare_texture"));
    if(t.gainDb!=null)fields.push([tr("workflow.change_in_detail_energy"),fmt(t.gainDb)+(" "+tr("workflow.db"))]);
    return {text:lines.join("\n"),fields};
  }
  if(kind==="geometry"){
    const g=r.geometry;
    return {fields:[[tr("workflow.scale"),(g.scale*100).toFixed(2)+"%"],[tr("crop_handles.rotation"),g.angle+"°"],
      [tr("workflow.shift_x_y"),g.dx+" / "+g.dy+" px"],[tr("workflow.measurement_width"),reviewReport.analysisWidth+" px"],
      [tr("workflow.corner_deviation"),g.perspectivePct+"%"]]};
  }
  if(kind==="tone")return {fields:[[tr("workflow.brightness_change"),r.brightness+(" "+tr("diagnostics.out_of_255"))],[tr("workflow.contrast_change"),r.contrast+(" "+tr("diagnostics.out_of_255"))]]};
  if(kind==="detail")return {text:r.detail.reason};
  if(kind==="seam")return {text:tr("workflow.clip_join_check_continuity")};
  if(kind==="loop")return {text:tr("workflow.end_to_start_transition")};
  if(kind==="flow")return {text:(tr("workflow.dis_optical_flow_spike_to")+" ")+r.metrics.dis+" px."};
  if(kind==="importance")return {text:(tr("workflow.importance_relative_to_adjacent_images")+" ")+r.metrics.importance+"%."};
  if(kind==="sharpness")return {text:(tr("workflow.laplacian_detail")+" ")+Math.round(r.detailRatio*100)+tr("workflow.of_previous_level_possible_blur")};
  if(kind==="pixel")return {text:(tr("workflow.local_brightness_change")+" ")+r.regions.pixel.change+tr("workflow.at_full_resolution")};
  if(kind==="coverage")return {text:tr("workflow.too_few_matches_check_visually")};
  if(kind==="pause"||kind==="jump")return {text:extraReasons[kind]+(tr("workflow.mean_difference")+" ")+r.mad+(" "+tr("workflow.out_of_255"))};
  return {text:reviewText(kind,r.regions[kind])};
}
function reviewReason(kind,r){
  const {text,fields=[]}=reviewDetails(kind,r);
  const lines=fields.map(row=>row.join(" "));
  if(text)lines.unshift((reviewTypes[kind]?reviewTypes[kind]+" / ":"")+text);
  return lines.join("\n");
}
function noiseSummary(d){
  if(!d)return "";
  const pct=a=>a.map(v=>v.toFixed(2)+"%");
  const [a,b]=pct(d.before),[c,f]=pct(d.after);
  return (tr("workflow.noise_reduction_preview")+" ")+noiseOrigin(d)+(" "+tr("workflow.changed")+" ")+a+" → "+c+(" "+tr("workflow.pixels_rgb_change_above")+" ")+d.threshold+(" "+tr("workflow.out_of_255_in")+" ")+b+" → "+f+(" "+tr("workflow.pixels"));
}
function historyRange(){
  if(mode!=="after"||!track.children[selected]?.dataset.ref)return null;
  const outputs=drawingScope(tempBrace?tempBrace[0]-1:selected);
  return outputs.length?{positions:outputs.map(i=>i+1)}:null;
}
function historyHits(row,scope){
  if(!scope||row.project!==scene)return false;
  return row.spans?.some(([clip,a,b])=>{
    const from=frameIndex(clip+"/"+a)+1,to=frameIndex(clip+"/"+b)+1;
    return from&&to&&scope.positions.some(n=>n>=from&&n<=to);
  });
}
function journal(limit=30){
  if(!state||el("historyPane").hidden)return;
  const resolved=syncOpenReviews();
  const box=el("journal"),scope=el("historyScope").value,range=historyRange();
  const kind=el("historyKinds").querySelector('[aria-pressed="true"]').dataset.kind;
  const past=[...(state.journal??[]),...(state.project_log??[]).filter(r=>!r.event)];
  const entries=[...past.map(r=>({...r,project:r.project??r.slot,title:r.text,kind:"operation",
    spans:r.frame==null?[]:[[r.slot+"/"+r.source,r.frame,r.frame]]})),...(state.decisions??[])]
    .reverse().filter(r=>(scope==="all"||scope==="project"&&r.project===scene||scope==="range"&&historyHits(r,range))
                          &&(kind==="all"||kind===r.kind))
    .sort((a,b)=>b.time.localeCompare(a.time));
  box.replaceChildren();
  if(scope==="range"){
    box.append(node("small",range?(tr("workflow.output")+" ")+range.positions[0]+(range.positions.length>1?" … "+range.positions.at(-1)+" ("+range.positions.length+")":""):
      tr("workflow.select_a_frame_or_bracket_on_the"),"muted"));
  }
  if(!entries.length)box.append(node("p",tr("workflow.no_matching_entries_yet"),"muted"));
  for(const entry of entries.slice(0,limit)){
    const row=node("article","","log "+entry.kind);
    const title={accepted:tr("history.accepted"),rejected:tr("history.rejected"),review:resolved.has(entry.id)?tr("workflow.issue_resolved"):tr("history.needs_review")}[entry.outcome]??
      (entry.kind==="decision"?tr("workflow.decision"):tr("modifier.operation"));
    const name=displayLabel(state.assemblies?.[entry.project]?.name??names[entry.project]??tr("studio.project"));
    const author=entry.author==="human"?tr("workflow.human"):entry.author==="ai"?tr("quality.ai"):tr("workflow.unknown_author");
    row.append(node("time",title+" / "+author+" / "+new Date(entry.time).toLocaleString(studioConfig.language)+(scope==="all"?" / "+name:"")),
      node("strong",displayLabel(entry.title)));
    for(const [field,prefix] of [["note",""],["reason",tr("history.reason")],["alternatives",tr("workflow.alternatives")],["verification",tr("workflow.verification")],["revisit",tr("history.revisit_when")]]){
      if(entry[field]&&entry[field]!==entry.title)row.append(node("p",(prefix?prefix+" / ":"")+displayLabel(entry[field])));
    }
    if(entry.outcome==="review"&&entry.project===scene&&!resolved.has(entry.id)){
      row.append(action(tr("workflow.record_reply"),()=>chooseReview(entry.id)));
    }
    if(entry.resolves){
      const source=state.decisions.find(r=>r.id===entry.resolves);
      if(source)row.append(node("small",tr("workflow.reply_to_issue")+source.title+"»"));
    }
    if(entry.operations?.length){
      const steps=foldingSection("record/"+(entry.id??entry.time)+"/"+entry.title);
      steps.append(node("summary",(tr("workflow.operations")+" ")+entry.operations.length));
      for(const text of entry.operations)steps.append(node("p",displayLabel(text)));
      row.append(steps);
    }
    if(entry.check)row.append(node("p",(tr("workflow.changed_frames")+" ")+entry.check.changed+(tr("workflow.findings")+" ")+entry.check.warnings.length));
    const bounds=entry.check?.boundaries;
    if(bounds&&(bounds.checked||bounds.required)){
      const line=node("small",(tr("workflow.boundaries_checked")+" ")+bounds.checked+(" "+tr("diagnostics.of")+" ")+(bounds.checked+bounds.unchecked.length));
      setTip(line,{title:tr("workflow.repair_boundaries"),meta:bounds.checked+(" "+tr("diagnostics.of")+" ")+(bounds.checked+bounds.unchecked.length),
        text:bounds.unchecked.length?(tr("workflow.unchecked_at_positions")+" ")+bounds.unchecked.join(", "):tr("workflow.every_changed_position_has_a_verification_region")});
      row.append(line);
    }
    if(entry.stale_since)row.append(node("p",(tr("workflow.the_edit_changed_after_verification_revision")+" ")+entry.stale_since+".","outdated"));
    const index=entry.project===scene&&mode==="after"?decisionPosition(entry):-1;
    if(index>=0){
      const column=outputColumn(index),label=frameAddress(column).label;
      row.append(action(label+(" "+tr("frame_settings.output")+" ")+(index+1),()=>jumpOutput(index)));
      if(timelineExposure(column,index)===index)row.append(action(tr("compare.source_and_edit"),()=>openFramePair(column,["raw","result"].map(value=>({index:column,output:index,value})))));
    }else if(entry.frame!=null&&state.slots[entry.project]?.meta.id===entry.source){
      row.append(action((tr("studio.frame")+" ")+(entry.frame+1),()=>inspect(entry.project,entry.frame,false)));
    }
    if(entry.project===scene&&entry.batch&&state.batches?.[scene]?.[entry.batch]){
      row.append(action(tr("workflow.go_to_group"),()=>{
        el("report").open=true;
        const group=[...el("batchReports").children].find(d=>d.dataset.batch===entry.batch);
        if(group){group.open=true;group.scrollIntoView({block:"nearest"});}
      }));
    }
    box.append(row);
  }
  if(entries.length>limit)box.append(action(tr("inspector.show_more"),()=>journal(limit+30)));
}
const decisionDrafts=new Map();
let decisionProject;
function syncOpenReviews(){
  const rows=state.decisions??[],resolved=new Set(rows.map(r=>r.resolves).filter(Boolean));
  const open=rows.filter(r=>r.project===scene&&r.outcome==="review"&&!resolved.has(r.id));
  const select=el("resolveReview"),value=select.value;
  select.replaceChildren(new Option(tr("workflow.new_decision"),""),
    ...open.map(r=>new Option(r.title+(" "+tr("workflow.version")+" ")+r.revision,r.id)));
  if(open.some(r=>r.id===value))select.value=value;
  el("resolveRow").hidden=!open.length;
  reviewScope();
  return resolved;
}
function reviewScope(){
  const form=el("decisionForm"),id=el("resolveReview").value;
  const entry=state.decisions?.find(r=>r.id===id);
  form.elements.namedItem("scope").parentElement.hidden=!!id;
  const outcome=form.elements.namedItem("outcome");
  outcome.querySelector('[value="review"]').disabled=!!id;
  if(id&&outcome.value==="review")outcome.value="accepted";
  el("resolveNote").textContent=entry?.note??"";
  el("resolveNote").hidden=!id;
}
function chooseReview(id){
  el("resolveReview").value=id;reviewScope();
  el("decisionEditor").open=true;
  el("decisionEditor").scrollIntoView({block:"start"});
  el("decisionForm").elements.namedItem("title").focus({preventScroll:true});
}
function switchDecisionDraft(){
  if(scene===decisionProject)return;
  const form=el("decisionForm");
  if(decisionProject)decisionDrafts.set(decisionProject,Object.fromEntries(new FormData(form)));
  form.reset();
  syncOpenReviews();
  for(const [key,value] of Object.entries(decisionDrafts.get(scene)??{}))form.elements.namedItem(key).value=value;
  reviewScope();
  decisionProject=scene;
}
function bindJournal(){
  const kinds=el("historyKinds"),form=el("decisionForm");
  el("resolveReview").onchange=reviewScope;
  for(const button of kinds.children)button.onclick=()=>{
    for(const item of kinds.children)item.setAttribute("aria-pressed",String(item===button));
    journal();
  };
  el("historyScope").onchange=()=>journal();

  form.onsubmit=async event=>{
    event.preventDefault();
    const data=Object.fromEntries(new FormData(form)),range=!data.resolves&&data.scope==="range"?historyRange():{};
    if(!range)return error(Error(tr("workflow.select_a_frame_or_bracket_on_the")));
    const project=scene,submit=form.querySelector("button");
    submit.disabled=true;
    try{
      await mutate("decision",{project,...data,...range});
      decisionDrafts.delete(project);
      if(project===scene){
        form.reset();
        el("dockBody").scrollTop=0;
        el("historyScope").value="project";kinds.querySelector('[data-kind="decision"]').click();
      }
    }catch(err){error(err);}
    finally{submit.disabled=false;}
  };
}
function batchPosition(cmd){
  const ref=cmd.frames?.[0]?.split(":").at(-1);
  const clip=cmd.chunks?.[0]?.[0]??cmd.clip??ref?.slice(0,ref.lastIndexOf("/"));
  const at=cmd.chunks?.[0]?.[1]??cmd.i??(cmd.first!=null?cmd.first-Number(["cut","restore"].includes(cmd.op)):Number(ref?.split("/").at(-1)));
  return clip?decisionPosition({spans:[[clip,at,at]]}):-1;
}
function renderBatches(){
  const wrap=el("batchReports");
  wrap.replaceChildren();
  for(const token of disabledGroups){
    if(token.startsWith("batch:")&&!token.startsWith("batch:"+scene+":"))
      wrap.append(action(tr("workflow.finish_previewing_another_project"),()=>toggleGroup(token,true)));
  }
  for(const [id,g] of Object.entries(state.batches?.[scene]??{}).reverse()){
    const item=foldingSection("batch/"+scene+"/"+id),head=node("summary",g.name),check=g.check;
    const token="batch:"+scene+":"+id,preview=disabledGroups.has(token);
    const compare=action(preview?tr("workflow.back_to_edit"):g.enabled?tr("workflow.preview_without_group"):tr("workflow.preview_with_group"),
      ()=>toggleGroup(token,preview));
    if(preview)item.open=true;
    item.dataset.batch=id;
    compare.dataset.tip=tr("workflow.preview_the_whole_group_without_recording_a");
    const toggle=action(g.enabled?tr("workflow.disable"):tr("effect_brackets.enable"),async()=>{
      toggle.disabled=true;
      try{await mutate("batch",{key:scene,revision:state.revision,op:"toggle_batch",id,enabled:!g.enabled});}
      finally{toggle.disabled=false;}
    });
    toggle.setAttribute("aria-pressed",String(g.enabled));
    toggle.dataset.tip=tr("workflow.toggle_this_group_in_the_project_and");
    head.prepend(node("small",(preview?(tr("drawing_review.preview")+" "):"")+(g.enabled?(tr("workflow.on")+" "):(tr("workflow.off")+" "))));
    toggle.disabled=disabledGroups.size>0;
    item.append(head,node("p",g.note),compare,toggle);
    if(check)item.append(node("p",(tr("timeline.frames")+" ")+check.before.frames+" → "+check.after.frames+
      (tr("workflow.changed_2")+" ")+check.changed+(tr("workflow.review_flags")+" ")+check.warnings.length));
    if(check?.warnings.length){
      const alerts=foldingSection("alerts/"+scene+"/"+id);
      alerts.append(node("summary",tr("workflow.what_to_recheck")));
      for(const row of check.warnings){
        const label={detail:tr("workflow.detail_loss"),jump:tr("workflow.jump_to_neighbor"),seam:tr("workflow.jump_at_join"),
          seam_geometry:tr("workflow.join_geometry"),surroundings:tr("workflow.shift_outside_mask"),outside_time:tr("workflow.outside_specified_range")}[row.loss];
        if(row.frame)alerts.append(action((tr("comparison_view.symbol_2")+" ")+row.frame+" / "+(label??((tr("keyframes.outside_mask")+" ")+row.outside+(" "+tr("library.px")))),()=>jumpOutput(row.frame-1)));
        else alerts.append(node("p",({seconds:tr("timing.duration"),visible:tr("workflow.visible_frames"),frames:tr("workflow.frame_count")}[row.unexpected]??tr("workflow.verification"))+(" "+tr("workflow.expected")+" ")+row.expected));
      }
      item.append(alerts);
    }
    for(const step of g.steps){
      const idx=step.spans?.length?decisionPosition(step):batchPosition(step.command);
      const entry=idx<0?node("p",step.title):action((tr("comparison_view.symbol_2")+" ")+(idx+1)+" / "+step.title,()=>jumpOutput(idx));
      item.append(entry);
    }
    wrap.append(item);
  }
  if(!wrap.children.length)wrap.append(node("p",tr("workflow.no_batch_edits_in_this_project_yet")));
}

function transformInputs(){
  const tools=el("transformTools");
  tools.hidden=fx.kind!=="crop";
  if(tools.hidden)return;
  el("transformRef").max=track.childElementCount;
  el("transformLock").checked=fx.keys.every(k=>k.values[4]===k.values[5]);
  el("transformMatchInfo").textContent="";
  el("transformMatch").onclick=estimateTransform;
  el("transformLock").onchange=()=>{
    if(!el("transformLock").checked)return;
    const values=[...fxValues()];
    values[5]=values[4];setValues(values);
  };
}
async function estimateTransform(){
  const draft=fx,at=fx.at,info=el("transformMatchInfo"),button=el("transformMatch");
  const area=el("transformArea").value;
  const region={top:{rect:[0,0,1,.33]},bottom:{rect:[0,.67,1,.33]},sides:{rect:[.16,0,.68,1],invert:true},
    mask:fx.options.mask?{points:maskPoints()}:null}[area];
  if(area==="mask"&&!region){info.textContent=tr("workflow.draw_a_contour_first");return;}
  button.disabled=true;info.textContent=tr("workflow.finding_stable_points");
  try{
    const result=await requestStudio("geometry",{revision:state.revision,first:+el("transformRef").value,last:fx.positions[at]+1,
      region,effect:fx.id,perspective:el("transformPerspective").checked});
    if(fx!==draft||fx.at!==at)return;
    if(!result.reliable)throw Error(result.reason||tr("workflow.unreliable_match_choose_another_region"));
    setValues(result.values);
    setModifierView("result");
    info.textContent=(tr("workflow.draft")+" ")+result.points+(" "+tr("workflow.points_scale")+" ")+(result.scale*100).toFixed(2)+"%, X "+result.dx+
      ", Y "+result.dy+(" "+tr("workflow.px_rotation")+" ")+result.angle+"°. "+(result.model==="perspective"?tr("workflow.perspective_included"):tr("workflow.no_perspective"));
  }catch(err){info.textContent=err.message;}
  finally{button.disabled=false;}
}

// Same inverse sampling quadrilateral as geometry.quad, in canvas percentages.
function transformQuad(v,ratio){
  const [zoom,x,y,angle,sx,sy,px,py,kx,ky,l,t,r,b,...offsets]=[...v,...[100,50,50,0,100,100,50,50,...Array(14).fill(0)].slice(v.length)];
  const rad=Math.PI/180,c=Math.cos(angle*rad),s=Math.sin(angle*rad);
  return [[l,t],[100-r,t],[100-r,100-b],[l,100-b]].map(([u,w],i)=>{
    const a=(u-50)*10000/zoom/sx,d=(w-50)*10000/zoom/sy;
    const h=a+d*Math.tan(kx*rad)/ratio-(px-50),j=d+a*Math.tan(ky*rad)*ratio-(py-50);
    return [x+px-50+c*h-s*j/ratio+offsets[i*2],y+py-50+s*h*ratio+c*j+offsets[i*2+1]];
  });
}
