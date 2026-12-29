"use strict";

let qcData=null,qcByOutput=new Map(),qcFindings=new Map(),reviewFilter="",activeGrade="";
const qcDrafts=new Map();
let findingPage=0,findingFilter="all";
function qcGroup(title,parent){
  const block=node("details","","qc-group");
  block.open=true;block.append(node("summary",title));parent.append(block);
  return block;
}
function qcButton(title,value,run){
  const b=action("",run);b.className="qc-choice";
  b.append(node("span",title),node("strong",String(value)));
  return b;
}
function qcLabel(n){
  const ref=track.children[outputColumn(n-1)]?.dataset;
  return ref?sourceLabel(ref.slot,+ref.position)+(" "+tr("comparison_view.symbol")+" ")+n:(tr("comparison_view.symbol_2")+" ")+n;
}
function qcForm(entry,prior,choices){
  const box=node("details","","qc-editor");
  box.append(node("summary",choices?.[prior?.status??prior?.quality]??(prior?tr("quality.edit_entry"):tr("quality.save_assessment"))));
  const select=document.createElement("select");
  if(choices){
    const label=node("label",entry.kind?tr("history.status"):tr("quality.assessment"));
    select.add(new Option(tr("quality.choose_a_value"),""));
    for(const [k,v] of Object.entries(choices))select.add(new Option(v,k));
    select.value=prior?.status??prior?.quality??"";
    label.append(select);box.append(label);
  }
  const label=node("label",tr("quality.observation")),input=document.createElement("textarea");
  input.rows=3;input.value=prior?.reason??"";label.append(input);
  const message=node("output","");
  const revision=qcData.revision,project=qcData.project,loop=qcData.loop;
  const key=JSON.stringify([project,loop,entry.topic,entry.from,entry.to,entry.kind]);
  const basis=JSON.stringify([qcData.media,prior]);
  const draft=qcDrafts.get(key);
  let conflict=!!draft&&draft.basis!==basis;
  const confirm=action(tr("quality.i_reviewed_the_changes"),()=>{
    conflict=false;message.textContent="";confirm.hidden=true;remember();
  });
  confirm.hidden=!conflict;
  if(draft){
    input.value=draft.reason;select.value=draft.choice;box.open=true;
    if(conflict)message.textContent=tr("quality.the_edit_or_entry_changed_check_your");
  }
  const save=action(tr("settings.save"),async()=>{
    if(project!==scene||revision!==state.revision)throw Error(tr("quality.version_changed_reopen_review"));
    save.disabled=true;
    const update={...entry,author:"human",reason:input.value.trim()};
    if(choices)update[entry.kind?"status":"quality"]=select.value;
    const pending=qcDrafts.get(key);
    qcDrafts.delete(key);
    try{await mutate("quality",{project,loop,updates:[update]});}
    catch(err){
      if(pending&&!qcDrafts.has(key))qcDrafts.set(key,pending);
      message.textContent=err.message;validate();
    }
  });
  function validate(){
    save.disabled=conflict||!input.value.trim()||!!choices&&!select.value||
      !prior?.stale&&input.value.trim()===prior?.reason&&(!choices||select.value===(prior?.status??prior?.quality));
  }
  function remember(){
    if(input.value===(prior?.reason??"")&&select.value===(prior?.status??prior?.quality??""))qcDrafts.delete(key);
    else qcDrafts.set(key,{reason:input.value,choice:select.value,basis:conflict?draft.basis:basis});
    validate();
  }
  input.oninput=select.onchange=remember;validate();
  box.append(label,save,message);
  if(conflict)box.append(confirm);
  return box;
}
function qcNote(parent,prior){
  if(!prior)return;
  parent.append(node("small",(prior.author==="human"?tr("quality.manual"):tr("quality.ai"))+(prior.stale?(" "+tr("quality.before_edit")):"")),
    node("p",prior.reason));
}
const exportJobs=new Set();
function showReadiness(){
  const data=qcData?.readiness,target=el("deliverySummary"),check=el("verifyExport");
  target.replaceChildren();
  el("deliveryPanel").hidden=!data;
  el("verifyStatus").textContent="";
  if(!data)return;
  target.append(node("strong",data.next));
  showDeliveryChecks(data,target);
  const review=qcGroup(tr("inspection.timeline"),target);
  const ai=qcButton(tr("quality.frames_reviewed"), (data.frames-data.counts.unknown-data.counts.stale)+" / "+data.frames,()=>{
    el("aiPanel").open=true;el("aiPanel").scrollIntoView({block:"start"});
  });
  ai.dataset.tip=tr("quality.open_image_and_final_composite_assessments");
  review.append(ai);
  const pairs=qcButton(tr("quality.transitions_checked"),data.checked+" / "+data.pairs,()=>{
    el("reviewPanel").open=true;el("reviewPanel").scrollIntoView({block:"start"});
  });
  pairs.dataset.tip=tr("quality.open_technical_analysis_to_check_the_edit");review.append(pairs);
  if(data.topics.length){
    const topics=qcButton(tr("quality.conclusions_to_review"),data.topics.length,()=>{
      const card=el("qualitySummary").querySelector('[data-topic="'+data.topics[0]+'"]');
      if(!card)return;
      el("aiPanel").open=true;
      card.parentElement.open=true;
      if(card.tagName==="DETAILS")card.open=true;
      card.querySelector(".qc-editor").open=true;
      card.scrollIntoView({block:"center"});
      card.querySelector("textarea").focus({preventScroll:true});
    });
    setTip(topics,{title:tr("quality.conclusions_to_review"),items:data.topics.map(k=>({title:qcData.labels[k]})),
      footer:tr("quality.open_first_conclusion")});review.append(topics);
  }
  if(data.issues.length){
    const item=qcButton(tr("quality.unresolved_cv_findings"),data.issues.length,()=>qcJump(data.issues[0].to));
    item.dataset.tip=tr("quality.jump_to_the_first_unresolved_transition");review.append(item);
  }
  if(data.blanks.length){
    const blank=qcButton(tr("quality.blank_output_frames"),data.blanks.length,()=>jumpOutput(data.blanks[0]-1));
    blank.dataset.tip=(tr("quality.black_frames_at_positions")+" ")+data.blanks.join(", ");review.append(blank);
  }
  if(data.openReviews?.length){
    const open=qcGroup((tr("quality.open_issues")+" ")+data.openReviews.length,target);
    for(const row of data.openReviews){
      const b=qcButton(row.title,tr("library.open"),()=>{
        showPreferences("historyPane","decisionEditor");
        chooseReview(row.id);
      });
      setTip(b,{title:row.title,text:row.note,footer:tr("quality.open_issue_in_history")});open.append(b);
    }
  }
  const file=data.exportInfo;
  check.hidden=!file?.current;
  check.disabled=renderingProject||exportJobs.has(scene);
  if(!file)return;
  if(exportJobs.has(scene))el("verifyStatus").textContent=tr("quality.verifying_file");
  const group=qcGroup(tr("quality.latest_mp4")+(file.clip?" / "+el("exportClip").selectedOptions[0].textContent:""),target),result=file.verification;
  const filename=node("small",file.path.split(/[\\/]/).pop());filename.dataset.tip=file.path;group.append(filename);
  if(!file.current){group.append(node("p",tr("quality.the_file_or_edit_changed_render_again")));return;}
  if(!result){group.append(node("p",tr("quality.file_not_checked_yet")));return;}
  const label=node("p",result.ok?tr("quality.technical_checks_passed"):tr("quality.deviations_found"));
  label.dataset.tip=result.report;
  group.append(label,node("small",(tr("timeline.frames")+" ")+result.frames+" / "+result.expectedFrames+"   "+result.seconds.toFixed(3)+(" "+tr("pixel_audit.s"))));
  if(mode==="after"&&!trial&&!disabledGroups.size&&!timingDraft?.dirty){
    const compare=action(tr("quality.compare_export"),()=>{
      const outputs=qcData.frames.filter(frame=>!file.clip||frame.clip===file.clip);
      const local=Math.max(0,outputs.findIndex(frame=>frame.number===selectedOutput+1));
      const output=outputs[local]?.number-1,index=outputColumn(output);
      if(!Number.isInteger(output)||local>=result.frames)return error(Error(tr("quality.no_export_frame")));
      const point=pairPoint(index,false,output);
      const preview={view:"export",output:String(local+1),sha256:result.sha256,exportClip:file.clip??""};
      const title=tr("quality.mp4_verification");
      openFramePair(index,[
        {index,point,value:"result",title,label:tr("playback.current_composite"),badge:tr("inspection.timeline")},
        {index,point:{...point,preview},value:"export",title,label:tr("quality.decoded_frame")+" "+(local+1),badge:"MP4"}
      ]);
    });
    compare.dataset.tip=tr("quality.compare_export_tip");
    group.append(compare);
  }
  const names={image:tr("frame_settings.image"),color:tr("markers.color"),contrast:tr("diagnostics.contrast"),texture:tr("diagnostics.texture"),repeat:tr("quality.repeat"),localFreeze:tr("quality.local_freeze"),
    previous:tr("quality.similar_to_previous_frame"),pts:tr("quality.time"),duration:tr("timing.duration"),size:tr("library.size"),extra:tr("quality.extra_frame"),missing:tr("quality.missing_frame")};
  const more=action(tr("inspector.show_more"),append);
  let shown=0;group.append(more);append();
  function append(){
    for(const f of result.flags.slice(shown,shown+5)){
      const b=qcButton(f.reasons.map(k=>names[k]||k).join(", "),(tr("comparison_view.symbol_2")+" ")+f.output,()=>jumpOutput(f.position-1));
      b.disabled=!f.position;
      setTip(b,{title:tr("quality.mp4_verification"),meta:(tr("studio.frame")+" ")+f.output,
        items:f.reasons.map(k=>({title:names[k]||k})),
        fields:f.area?[[tr("modifier.region"),"X "+f.area[0]+", Y "+f.area[1]],[tr("library.size"),f.area[2]+"×"+f.area[3]+(" "+tr("library.px"))]]:[],
        footer:f.position?(tr("quality.go_to_position")+" ")+f.position+(" "+tr("quality.on_the_timeline")):tr("quality.position_missing_from_the_edit")});
      more.before(b);shown++;
    }
    more.hidden=shown>=result.flags.length;
  }
}
document.getElementById("verifyExport").onclick=async()=>{
  const project=scene,rev=state.revision,scope=exportScope();
  if(exportJobs.has(project)||renderingProject)return;
  exportJobs.add(project);showReadiness();updateRenderButton();
  try{
    const result=await requestStudio("verify-export",{revision:rev,...scope},project);
    if(scene===project&&rev===state.revision&&qcData?.project===project&&scope.clip===exportScope().clip){
      await loadQuality(false);
      if(!result.attached&&scene===project&&rev===state.revision&&scope.clip===exportScope().clip)
        el("verifyStatus").textContent=tr("quality.file_changed_during_verification_the_result_is");
    }
  }catch(err){
    if(scene===project&&rev===state.revision&&scope.clip===exportScope().clip)el("verifyStatus").textContent=err.message;
  }finally{
    exportJobs.delete(project);updateRenderButton();
    if(scene===project){
      el("verifyExport").disabled=false;
      if(el("verifyStatus").textContent===tr("quality.verifying_file"))el("verifyStatus").textContent="";
    }
  }
};
function qcFindingLog(target,findings){
  const log=qcGroup((tr("quality.review_findings")+" ")+findings.length,target);
  const label=node("label",tr("quality.show")),filter=document.createElement("select"),list=node("div","");
  filter.add(new Option(tr("history.all"),"all"));filter.add(new Option(tr("quality.need_review"),"pending"));
  filter.add(new Option(tr("quality.reviewed"),"done"));filter.value=findingFilter;
  label.append(filter);
  const pager=node("div","","qc-pages"),page=node("span","");
  const back=action(tr("modifier.back"),()=>{findingPage--;draw();});
  const next=action(tr("quality.next"),()=>{findingPage++;draw();});
  pager.append(back,page,next);log.append(label,pager,list);
  const pending=f=>f.status==="defect"||f.status==="recheck";
  function draw(){
    const rows=findings.filter(f=>findingFilter==="all"||pending(f)===(findingFilter==="pending"))
      .sort((a,b)=>Number(pending(b))-Number(pending(a))||a.to-b.to);
    const pages=Math.ceil(rows.length/5);
    findingPage=Math.max(0,Math.min(findingPage,pages-1));
    pager.hidden=pages<2;back.disabled=!findingPage;next.disabled=findingPage+1>=pages;
    page.textContent=(findingPage+1)+" / "+pages;
    list.replaceChildren();
    if(!rows.length)list.append(node("small",tr("quality.no_entries_match_this_filter")));
    for(const f of rows.slice(findingPage*5,findingPage*5+5)){
      const item=node("article","","qc-card");item.dataset.finding=f.to;
      item.append(action(qcLabel(f.to),()=>jumpOutput(f.to-1)),node("strong",qcKindName(f.kind)+" / "+qcData.statuses[f.status]));
      qcNote(item,f);
      if(f.from)item.append(qcForm({from:f.from,to:f.to,kind:f.kind},f,qcData.statuses));
      list.append(item);
    }
  }
  filter.onchange=()=>{findingFilter=filter.value;findingPage=0;draw();};
  draw();
}
function qcSummary(focus=null){
  showReadiness();
  const target=el("qualitySummary");target.replaceChildren();
  if(!qcData)return;
  const {counts,frames,topics,labels,grades,findings}=qcData;
  const done=frames.length-counts.unknown-counts.stale;
  const progress=document.createElement("progress");progress.max=frames.length||1;progress.value=done;
  progress.setAttribute("aria-label",tr("quality.frames_reviewed"));
  target.append(node("strong",(tr("quality.reviewed_2")+" ")+done+(" "+tr("diagnostics.of")+" ")+frames.length),progress);
  const group=qcGroup(tr("quality.frame_assessment"),target);
  for(const [k,name] of Object.entries({...grades,unknown:tr("help.not_reviewed"),stale:tr("quality.outdated_assessments")})){
    const b=qcButton(name,counts[k],()=>{activeGrade=activeGrade===k?"":k;qcSummary();});
    b.disabled=!counts[k];b.setAttribute("aria-pressed",String(activeGrade===k));group.append(b);
    if(k!==activeGrade)continue;
    const items=frames.filter(f=>(!f.assessment?"unknown":f.assessment.stale?"stale":f.assessment.quality)===k);
    if(focus)items.sort((a,b)=>Number(b.number===focus)-Number(a.number===focus));
    const more=action(tr("inspector.show_more"),()=>append());let shown=0;group.append(more);
    function append(){
      for(const row of items.slice(shown,shown+6)){
        const card=node("article","","qc-card");
        card.append(action(qcLabel(row.number),()=>jumpOutput(row.number-1)));
        qcNote(card,row.assessment);
        card.append(qcForm({to:row.number},row.assessment,grades));
        more.before(card);shown++;
      }
      more.hidden=shown>=items.length;
    }
    append();
  }
  const topicsBox=qcGroup(tr("quality.motion_assessment"),target);
  for(const [key,title] of Object.entries(labels)){
    const card=key==="summary"?qcGroup(title,target):node("article","","qc-card");
    card.dataset.topic=key;
    if(key!=="summary"){card.append(node("strong",title));topicsBox.append(card);}
    qcNote(card,topics[key]);
    card.append(qcForm({topic:key},topics[key]));
  }
  if(findings.length)qcFindingLog(target,findings);
}
function qcKindName(kind){
  for(const group of Object.values(qcData.methods)){
    for(const [label,...reasons] of Object.values(group))if(reasons.includes(kind))return label;
  }
  return kind;
}
function qcIssues(){
  qcFindings.clear();
  const rows=new Map((reviewReport?.rows||[]).map(row=>[row.to,row]));
  for(const finding of qcData.readiness?.issues??[]){
    const item=qcFindings.get(finding.to)??{row:rows.get(finding.to),reasons:[],issues:[]};
    item.issues.push(finding);
    if(!item.reasons.includes(finding.kind))item.reasons.push(finding.kind);
    qcFindings.set(finding.to,item);
  }
}
function qcJump(n){
  const f=qcFindings.get(n);if(!f)return;
  jumpOutput(n-1);
  showPreferences("analysisPane");
  if(!f.row||!f.row.reasons.some(k=>f.reasons.includes(k))){
    el("aiPanel").open=true;
    findingFilter="pending";
    const rows=qcData.findings.filter(r=>["recheck","defect"].includes(r.status)).sort((a,b)=>a.to-b.to);
    findingPage=Math.floor(rows.findIndex(r=>r.to===n)/5);
    qcSummary();
    const card=el("qualitySummary").querySelector('[data-finding="'+n+'"]');
    if(card){card.parentElement.open=true;card.scrollIntoView({block:"center"});}
    return;
  }
  el("reviewPanel").open=true;
  reviewFilter="top";qcMethods();
  listReview(6,n);
  el("reviewOutput").scrollIntoView({block:"nearest"});
}
function qcMethods(){
  const container=el("reviewMethods"),panel=el("reviewOutput");
  const closed=new Set([...container.querySelectorAll("details:not([open])")].map(d=>d.querySelector("summary").textContent));
  el("reviewPanel").append(panel);panel.hidden=true;container.replaceChildren();
  el("reviewExport").hidden=!reviewReport;
  if(!qcData)return;
  function add(parent,k,label,items,tip){
    const value=items==null?"":k==="importance"?items.length+(" "+tr("quality.edited")):items.length;
    const b=qcButton(label,value,()=>{reviewFilter=reviewFilter===k?"":k;qcMethods();});
    b.dataset.method=k;
    b.dataset.tip=tip||(!reviewReport?tr("quality.run_a_check_to_see_transitions"):tr("quality.number_of_transitions_to_review_open_list"));
    b.disabled=!reviewReport&&k!=="light";
    if(k==="light"&&!reviewReport)b.dataset.tip=tr("quality.open_pixel_brightness_check");
    b.setAttribute("aria-pressed",String(reviewFilter===k));
    parent.append(b);
    if(reviewFilter===k){
      parent.append(panel);panel.hidden=false;
      el("openPixelAudit").hidden=k!=="light";
      el("reviewItems").replaceChildren();el("reviewMore").hidden=true;
      if(reviewReport)listReview();
    }
  }
  if(reviewReport)add(container,"top",tr("quality.all_flagged_transitions"),reviewReport.issues);
  for(const [section,entries] of Object.entries(qcData.methods)){
    const group=qcGroup(section,container);group.open=!closed.has(section);
    for(const [k,[label]] of Object.entries(entries)){
      const items=reviewReport?reviewItemsFor(k):null;
      if(k==="loop"&&!qcData.loop){
        const b=qcButton(label,tr("settings.off"),()=>el("reviewOptions").click());
        b.dataset.tip=tr("quality.open_project_loop_settings");group.append(b);continue;
      }
      add(group,k,label,items,k==="importance"?tr("quality.estimated_contribution_to_motion_a_high_score"):k==="light"?tr("quality.open_light_changes_and_regional_brightness_checks"):"");
      if(k==="texture"&&reviewReport?.pixelAudit?.texture.insufficient)
        add(group,"textureMissing",tr("quality.texture_not_measured"),reviewItemsFor("textureMissing"));
    }
  }
}
function qcJumpStale(i){
  jumpOutput(i);
  showPreferences("analysisPane");
  activeGrade="stale";
  qcSummary(i+1);
  el("aiPanel").open=true;
  el("aiPanel").scrollIntoView({block:"start"});
}
function qcFindingTip(n){
  const found=qcFindings.get(n);
  if(!found)return null;
  const {row,issues}=found;
  const samePair=issues[0].from&&issues.every(item=>item.from===issues[0].from);
  const items=issues.map(({kind,from,status})=>{
    const current=row&&row.from===from&&row.reasons.includes(kind);
    const saved=qcData.findings.find(f=>f.from===from&&f.to===n&&f.kind===kind);
    const title=reviewTypes[kind]??extraReasons[kind]??qcKindName(kind);
    const details=current?reviewDetails(kind,row):{text:tr("quality.no_current_measurement_for_this_transition")};
    const fields=[...(details.fields??[])];
    if(!samePair&&from)fields.unshift([tr("review.transition"),(tr("comparison_view.symbol_2")+" ")+from+" → "+n]);
    if(saved?.reason)fields.push([saved.stale?tr("modifiers.before_edit"):tr("frame_settings.comment"),saved.reason]);
    return {title,meta:qcData.statuses[status]??tr("quality.unresolved"),icon:"M3 19V5m0 14h18M6 14l4-4 4 2 6-7",
      text:details.text,fields};
  });
  return {title:tr("timeline.cv_findings"),meta:samePair?(tr("comparison_view.symbol_2")+" ")+issues[0].from+" → "+n:qcLabel(n),items,
    footer:tr("quality.open_transition_review")};
}
function qcMarkers(labels,lineFor){
  if(mode!=="after"||!qcData||!el("showFindings").checked||!qcFindings.size)return false;
  const line=lineFor("alerts","quality-track qc-alerts");line.dataset.method="alerts";
  line.style.gridTemplateColumns="repeat("+track.childElementCount+",minmax(0,1fr))";
  const title=node("span",tr("timeline.cv_findings"));
  title.tabIndex=0;
  title.dataset.tip=tr("quality.an_exclamation_mark_flags_a_transition_with");
  line.setAttribute("aria-label",title.textContent);
  labels.append(title);
  for(let i=0;i<track.childElementCount;i++){
    const f=qcFindings.get(i+1);
    const tip=f?f.reasons.map(k=>reviewTypes[k]??extraReasons[k]??qcKindName(k)).join(", "):"";
    const prev=line.children[i];
    if(prev?.dataset.signature===tip)continue;
    const cell=tip?action("!",()=>qcJump(i+1)):node("span","");
    cell.dataset.signature=tip;
    if(tip){
      setTip(cell,()=>qcFindingTip(i+1));
      cell.setAttribute("aria-label",qcLabel(i+1)+" / "+tip);cell.dataset.alert="finding";
    }
    if(prev)prev.replaceWith(cell);else line.append(cell);
  }
  return true;
}
