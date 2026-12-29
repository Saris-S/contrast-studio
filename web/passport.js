"use strict";

const passportDrafts=new Map();
function syncPassport(){
  const fields=state.passports?.[scene]??{},goal=el("passportGoal");
  goal.textContent=fields.goal?.value??(Object.keys(fields).length?tr("passport.no_goal_set"):tr("passport.no_requirements_recorded_yet"));
  goal.dataset.tip=goal.textContent;
  el("openPassport").disabled=!!trial||!!disabledGroups.size;
}
function passportValue(name,value){
  if(name==="loop")return value?tr("passport.yes"):tr("passport.no");
  return String(value??"");
}
function passportField(form,data,name,draft){
  const [title,tip]=state.passportSchema.fields[name],saved=data.fields[name];
  const initial=draft?.value??saved?.value??"",row=node("div","","passport-field");
  const caption=node("label",title),source=node("select");
  caption.dataset.tip=tip;
  source.setAttribute("aria-label",(tr("passport.source")+" ")+title);
  source.dataset.tip=tr("passport.origin_of_this_requirement_change_it_when");
  source.add(new Option(tr("timing.source"),""));source.options[0].disabled=true;
  for(const [key,text] of Object.entries(state.passportSchema.sources))source.add(new Option(text,key));
  source.value=draft?.source??saved?.source??"";
  const technical=name in data.actual;
  let input;
  if(name==="exports"){
    input=node("div","","passport-files");
    const choices={project:tr("passport.full_sequence"),...data.clips};
    for(const id of initial)if(!(id in choices))choices[id]=(tr("passport.removed_instance")+" ")+id.slice(0,8);
    for(const [id,label] of Object.entries(choices)){
      const option=node("label"),box=node("input");
      box.type="checkbox";box.value=id;box.checked=initial.includes(id);
      option.append(box,node("span",label));input.append(option);
    }
    input.setAttribute("role","group");input.setAttribute("aria-label",title);
  }else{
    if(name==="loop"){
      input=node("select");
      input.add(new Option(tr("passport.not_set"),""));input.add(new Option(tr("passport.yes"),"true"));input.add(new Option(tr("passport.no"),"false"));
    }else{
      input=node(technical?"input":"textarea");
      input.maxLength=technical?32:1200;input.placeholder=technical?tr("passport.not_set_2"):tip;
      if(!technical)input.rows=2;
    }
    input.id="brief-"+name;caption.htmlFor=input.id;input.value=String(initial);
  }
  row.append(caption,source,input);
  if(technical){
    const value=data.actual[name];
    const actual=node("small",value==null?tr("passport.no_data"):(tr("passport.on_timeline")+" ")+passportValue(name,value));
    if(data.mismatches.includes(name)){actual.className="outdated";actual.dataset.tip=tr("passport.saved_requirement_differs_from_the_timeline");}
    row.append(actual);
  }
  form.append(row);
  return ()=>{
    let value=name==="exports"?[...input.querySelectorAll("input:checked")].map(b=>b.value).sort():input.value.trim();
    if(name==="loop"&&value!=="")value=value==="true";
    const empty=value===""||Array.isArray(value)&&!value.length;
    if(!empty&&!source.value)source.value="user";
    return {value,source:source.value,empty};
  };
}

async function openPassport(){
  const project=scene,dialog=el("passportDialog"),form=el("passportForm"),save=el("savePassport");
  const status=el("passportStatus"),button=el("openPassport");
  const data=await get("/api/passport?"+new URLSearchParams({project,rev:state.revision}));
  if(project!==scene||dialog.open)return;
  status.textContent="";
  el("passportTitle").textContent=(tr("passport.brief")+" ")+displayLabel(state.assemblies?.[scene]?.name??names[scene]??scene);
  const fields={},draft=passportDrafts.get(project);
  if(draft)status.textContent=tr("passport.draft_restored_check_it_against_the_current");
  for(const [id,title,keys] of [
    ["briefIntent",tr("passport.goal_and_constraints"),["goal","intent","constraints","features","transitions"]],
    ["briefTargets",tr("timing.result"),["delivery","size","fps","seconds","loop","audio","exports"]]
  ]){
    const group=el(id);group.replaceChildren(node("legend",title));
    for(const name of keys)fields[name]=passportField(group,data,name,draft?.[name]);
  }
  function changes(){
    const changed={};
    for(const [name,read] of Object.entries(fields)){
      const row=read(),old=data.fields[name];
      if(row.empty?!old:old?.source===row.source&&String(old.value)===String(row.value))continue;
      changed[name]=row;
    }
    return changed;
  }
  function remember(){
    const patch=changes(),dirty=Object.keys(patch).length>0;
    if(dirty)passportDrafts.set(project,patch);else passportDrafts.delete(project);
    syncApply(save,dirty);
    return patch;
  }
  form.oninput=remember;remember();
  form.onsubmit=async event=>{
    event.preventDefault();
    const patch=remember();
    if(!Object.keys(patch).length)return;
    const latest=state.passports?.[project]??{};
    if(scene!==project||Object.keys(patch).some(k=>JSON.stringify(latest[k])!==JSON.stringify(data.fields[k]))){
      status.textContent=tr("passport.the_same_fields_have_changed_reopen_the");return;
    }
    const fields=Object.fromEntries(Object.entries(patch).map(([k,row])=>[k,row.empty?null:{value:row.value,source:row.source}]));
    save.disabled=true;form.inert=true;status.textContent=tr("passport.saving");
    try{
      await mutate("passport",{project,fields});
      passportDrafts.delete(project);
      dialog.close();button.focus({preventScroll:true});
    }catch(err){status.textContent=err.message;save.disabled=false;}
    finally{form.inert=false;}
  };
  el("passportTabs").querySelector('[data-pane="briefTargets"]').textContent=
    tr("settings.settings_and_files")+(data.mismatches.length?" ("+data.mismatches.length+")":"");
  showPreferences("passportDialog");
}
function bindPassport(){
  bindPanelTabs(el("passportTabs"),"loop-passport-tab");
  el("openPassport").onclick=()=>openPassport().catch(error);
}

function showDeliveryChecks(data,parent){
  const block=qcGroup(tr("passport.readiness"),parent);
  const labels={passed:tr("passport.passed"),recorded:tr("passport.recorded"),missing:tr("passport.no_data"),incomplete:tr("passport.incomplete"),review:tr("passport.check"),
    mismatch:tr("passport.mismatches_found"),unknown:tr("passport.not_set_3"),matched:tr("passport.matches_settings"),stale:tr("passport.outdated"),unchecked:tr("passport.unchecked"),failed:tr("passport.deviations")};
  const target=qcButton(tr("passport.brief_2"),labels[data.checks.requirements],openPassport);
  target.dataset.tip=tr("passport.check_numeric_requirements_and_deliverables_review_creative");
  block.append(target);
  function line(title,status,tip){
    const row=node("div","","delivery-state");
    row.append(node("span",title),node("strong",status));row.tabIndex=0;
    setTip(row,{title,state:status,text:tip});block.append(row);
  }
  line(tr("inspector.technical_analysis"),labels[data.checks.technical],tr("passport.coverage_of_transitions_and_decisions_on_cv"));
  line(tr("passport.visual_review"),labels[data.checks.visual],tr("passport.current_assessments_of_all_output_frames_and"));
  line(tr("help.export"),labels[data.checks.export],tr("passport.latest_file_for_the_selected_scope_and"));
  const statuses={current:tr("passport.ready"),stale:tr("passport.outdated"),missing:tr("passport.no_decision")};
  for(const sign of [data.timeline,data.exportReview]){
    if(!sign)continue;
    const scope=sign.target==="timeline"?tr("inspection.timeline"):"MP4";
    const note=who=>state.decisions.find(r=>r.id===sign[who+"Event"])?.note;
    line(scope+(" "+tr("passport.ai")),statuses[sign.ai],note("ai")||tr("passport.the_agent_signs_off_after_visually_inspecting"));
    line(scope+(" "+tr("passport.acceptance")),sign.human==="current"?tr("history.accepted"):statuses[sign.human],
      note("human")||tr("passport.your_decision_on_this_version_the_agent"));
    if(!sign.eligible||sign.human==="current")continue;
    const accept=action(sign.target==="timeline"?tr("passport.accept_edit"):tr("passport.accept_mp4"),async()=>{
      if(scene!==data.project||state.revision!==data.revision)throw Error(tr("passport.checks_are_outdated_refresh_the_results"));
      const note=sign.target==="timeline"?tr("passport.i_accept_this_timeline"):(tr("passport.i_accept_this_file")+" ")+data.exportInfo.path;
      await mutate("accept",{project:scene,clip:sign.clip,target:sign.target,stamp:sign.stamp,note});
    });
    accept.dataset.tip=(tr("passport.record_your_acceptance_in_history")+" ")+(sign.target==="timeline"?tr("passport.timeline_without_export"):data.exportInfo.path);
    block.append(accept);
  }
  for(const delivery of data.deliverables){
    const option=[...el("exportClip").options].find(o=>(o.value||"project")===delivery.scope);
    const item=qcButton(option?.textContent??tr("passport.instance_removed"),
      delivery.ai==="current"?tr("passport.complete"):labels[delivery.state],()=>{
        el("exportClip").value=option.value;el("exportClip").dispatchEvent(new Event("change"));
      });
    item.disabled=!option||option.disabled;
    item.dataset.tip=tr("passport.use_this_file_as_the_export_and");
    block.append(item);
  }
}
