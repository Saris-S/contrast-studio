"use strict";

const collapsedSections=new Set();
function foldingSection(id){
  const block=node("details");
  block.open=!collapsedSections.has(id);
  block.ontoggle=()=>{
    if(block.open)collapsedSections.delete(id);
    else collapsedSections.add(id);
  };
  return block;
}
// Only explicit object choices live here. Selection, preview and edits stay with the timeline.
let propertyTarget=null,propertyKey="",lastObject="";
function focusProperties(kind,id=null){
  const updateBrackets=propertyTarget?.kind==="effect"||kind==="effect";
  propertyTarget=kind?{kind,id,project:scene}:null;
  propertyKey="";
  if(updateBrackets)alignEffectGuides();
  if(kind)updateDockContext();
}
function showGroupProperties(kind,id=null){
  if(kind==="effect"&&propertyTarget?.kind===kind&&propertyTarget.id===id&&propertyTarget.project===scene){
    focusProperties(null);
    updateDockContext();
    return;
  }
  if(kind==="effect"&&timingDraft&&!timingDraft.dirty)closeTimingSelection();
  focusProperties(kind,id);
  showPreferences("framePane");
}
function inspectorObject(){
  if(!state||!laneLayout)return null;
  if(propertyTarget?.project!==scene)propertyTarget=null;
  const target=propertyTarget?.project===scene?propertyTarget:null;
  if(target){
    const {kind,id}=target;
    if(kind==="lane"&&laneLayout.lanes.includes(id))return target;
    if(kind==="effect"&&laneLayout.effects?.[id])return target;
    if(kind==="part"&&state.assemblies[scene]?.parts[id])return target;
    if(kind==="timing"&&timingDraft?.key===scene)return target;
    if(kind==="range")return target;
    propertyTarget=null;
  }
  if(!inspectedCell&&(tempBrace||cellRange||picked.size>1||range[0]!==range[1]))return {kind:"range"};
  return track.children[selected]?.getAttribute("data-slot")?{kind:"frame",...activeFrame()}:{kind:"project"};
}
function bindPanelTabs(nav,storageKey){
  const buttons=[...nav.querySelectorAll("[data-pane]")];
  const saved=editorPrefs.getItem(storageKey)?.replace(/^report$/,"historyPane");
  const positions=new Map(),viewport=nav.closest(".preferences-body")??el("dockBody");
  let current;
  function activate(button){
    if(current)positions.set(current,viewport.scrollTop);
    for(const tab of buttons){
      tab.setAttribute("aria-pressed",String(tab===button));
      el(tab.dataset.pane).hidden=tab!==button;
    }
    current=button;
    if(button.dataset.pane==="historyPane"&&state)journal();
    if(button.dataset.pane==="framePane"&&state)updateDockContext();
    if(button.dataset.pane==="markerPane"&&state)markerPanel.sync();
    viewport.scrollTop=positions.get(button)??0;
    editorPrefs.setItem(storageKey,button.dataset.pane);
  }
  for(const button of buttons){
    button.setAttribute("aria-controls",button.dataset.pane);
    button.onclick=()=>activate(button);
  }
  activate(buttons.find(b=>b.dataset.pane===saved)??buttons[0]);
}
function showPreferences(id,section){
  const dialog=el(id);
  const pane=el("sections").querySelector('[data-pane="'+id+'"]');
  if(pane instanceof HTMLButtonElement)pane.click();
  else if(dialog instanceof HTMLDialogElement&&!dialog.open){stop();closeMenus();dialog.showModal();}
  const body=pane?el("dockBody"):dialog.querySelector(".preferences-body");
  if(!section){body.scrollTop=0;return;}
  const block=el(section);
  if(block instanceof HTMLDetailsElement)block.open=true;
  const field=block.querySelector("summary,input,select,button");
  if(field instanceof HTMLElement)field.focus({preventScroll:true});
  block.scrollIntoView({block:"start"});
}
function showCutProperties(){
  el("objectTab").click();
  focusProperties("range");
  const block=control("cutSelection",HTMLDetailsElement);
  block.open=true;el("selectionHeading").focus();
  block.scrollIntoView({block:"start"});
}
const canvasDrafts=new Map();
function syncCanvas(cfg){
  const first=state.slots[projectParts(scene)[0]?.key]?.meta;
  const size=cfg?.canvas?.size,draft=canvasDrafts.get(scene);
  el("canvasMode").value=draft?.mode??(size?"custom":"auto");
  el("canvasFields").hidden=el("canvasMode").value!=="custom";
  el("canvasMode").options[0].textContent=first?(tr("inspector.auto")+" ")+Math.ceil(first.width/2)*2+"×"+Math.ceil(first.height/2)*2:tr("library.match_first_clip");
  el("canvasMode").dataset.tip=tr("inspector.auto_uses_the_first_clip_s_resolution");
  el("canvasWidth").value=draft?.width??size?.[0]??Math.ceil((first?.width??720)/2)*2;
  el("canvasHeight").value=draft?.height??size?.[1]??Math.ceil((first?.height??1080)/2)*2;
  el("canvasFit").value=draft?.fit??cfg?.canvas?.fit??"contain";
  el("applyCanvas").disabled=!draft;
}
function syncProjectOptions(){
  const cfg=state.timelines?.[scene]?.options;
  syncPassport();
  markerPanel.sync();
  syncCanvas(cfg);
  syncExportClips();
  control("exportCrf",HTMLSelectElement).value=String(cfg?.crf??16);
  control("reviewLoop",HTMLInputElement).checked=cfg?.loop??false;
  el("projectOptionsStatus").textContent=canvasDrafts.has(scene)?tr("inspector.canvas_pending"):"";
  syncTraces();
}
async function saveProjectOptions(applySize=false){
  const project=scene,loop=control("reviewLoop",HTMLInputElement),crf=control("exportCrf",HTMLSelectElement);
  const options={loop:loop.checked,crf:Number(crf.value)};
  if(applySize){
    const dims=[el("canvasWidth"),el("canvasHeight")],custom=el("canvasMode").value==="custom";
    if(custom&&!dims.every(input=>input.reportValidity()))return;
    options.canvas={fit:el("canvasFit").value,...(custom?{size:dims.map(input=>input.valueAsNumber)}:{})};
  }
  loop.disabled=crf.disabled=el("canvasOptions").disabled=true;
  const status=el("projectOptionsStatus");
  status.textContent=tr("inspector.saving");
  try{
    await timelineEdit("project_options",options);
    if(applySize)canvasDrafts.delete(project);
    if(scene===project){
      syncProjectOptions();
      if(!canvasDrafts.has(project))status.textContent=tr("inspector.saved");
    }
  }catch(err){
    if(scene===project){syncProjectOptions();status.textContent=err.message;}
  }finally{loop.disabled=crf.disabled=el("canvasOptions").disabled=false;}
}
function bindInspector(){
  bindPassport();
  markerPanel.bind();
  bindPanelTabs(el("faqTabs"),"contrast-help-tab");
  bindPanelTabs(el("sections"),"contrast-inspector-tab");
  for(const [button,dialog,block] of [
    ["reviewOptions","projectPane","checkOptions"],
    ["studioSettings","studioPreferences"],
    ["openHelp","faq"],["openMethods","studioPreferences","methodSettings"]
  ])el(button).onclick=()=>{
    if(el("viewOptions").matches(":popover-open"))el("viewOptions").hidePopover();
    showPreferences(dialog,block);
  };
  for(const button of document.querySelectorAll(".preferences [data-close]"))button.addEventListener("click",()=>button.closest("dialog").close());
  el("editShortcuts").onclick=()=>{control("studioPreferences",HTMLDialogElement).close();el("shortcutHelp").click();};
  control("reviewLoop",HTMLInputElement).onchange=control("exportCrf",HTMLSelectElement).onchange=()=>saveProjectOptions();
  el("canvasOptions").oninput=()=>{
    canvasDrafts.set(scene,{mode:el("canvasMode").value,width:el("canvasWidth").value,
      height:el("canvasHeight").value,fit:el("canvasFit").value});
    el("canvasFields").hidden=el("canvasMode").value!=="custom";
    el("applyCanvas").disabled=false;
    el("projectOptionsStatus").textContent=tr("inspector.canvas_pending");
  };
  el("applyCanvas").onclick=()=>saveProjectOptions(true);
  for(const id of ["bindFrames","unbindFrames","createTiming","createModifier"]){
    const control=el(id);
    if(!(control instanceof HTMLButtonElement))continue;
    const link=menuAction(control.textContent,control.dataset.tip??control.textContent,()=>{
      if(id==="createModifier"&&!tempBrace)startTempBrace(...range);
      control.click();
    });
    link.dataset.command=id;
    const refresh=()=>{link.disabled=control.disabled;};
    new MutationObserver(refresh).observe(control,{attributes:true,attributeFilter:["hidden","disabled"]});
    refresh();el("selectionCommands").append(link);
  }
}
function propertyFields(host,heading,values){
  const card=node("section","","inspector-card"),dl=node("dl","","frame-fields");
  for(const [label,value] of values){
    const row=node("div");row.append(node("dt",label),node("dd",String(value)));dl.append(row);
  }
  card.append(node("h2",heading),dl);host.append(card);
  return card;
}
function objectProperties(box,{kind,id}){
  const edit=(card,label,fn,tip=label)=>{
    const button=menuAction(label,tip,fn);button.disabled=!!trial||!!disabledGroups.size;
    card.append(button);return button;
  };
  if(kind==="project")return;
  if(kind==="lane"){
    const muted=laneLayout.mute.includes(id),solo=laneLayout.solo.includes(id);
    const card=propertyFields(box,laneTitle(id),[[tr("inspector.in_edit"),muted?tr("inspector.muted"):solo?tr("inspector.solo"):laneLayout.solo.length?tr("inspector.muted_by_another_track_s_solo_setting"):tr("frame_settings.enabled")]]);
    for(const [op,label,on] of [["mute",tr("inspector.mute"),muted],["solo",tr("inspector.solo"),solo]])
      edit(card,label,()=>timelineEdit(op,{lane:id})).setAttribute("aria-pressed",String(on));
    return;
  }
  if(kind==="part"){
    const part=state.assemblies[scene].parts[id];
    const clips=(part.clips??[part.project]).flatMap(key=>projectParts(key));
    const slots=clips.map(p=>state.slots[p.key]).filter(Boolean);
    const card=propertyFields(box,(tr("inspector.clip")+" ")+(id+1),[
      [tr("timing.source"),names[part.project]??displayLabel(state.assemblies[part.project]?.name)],
      [tr("library.track"),laneTitle(part.lane)],[tr("diagnostics.frames_2"),slots.reduce((n,s)=>n+s.plan.positions.length,0)],
      [tr("timing.duration"),sec(slots.reduce((n,s)=>n+s.plan.duration,0))]]);
    edit(card,tr("inspector.sequence_contents"),()=>showPreferences("projectPane","arranger"));return;
  }
  if(kind==="timing"){
    const d=timingDraft,start=timingIndex(d.clip,d.first),m=timingWindowModel(d,start);
    const card=propertyFields(box,(tr("inspector.timing")+" ")+laneTitle(d.lane),[
      [tr("inspector.status"),d.dirty?tr("inspector.draft"):d.enabled===false?tr("inspector.disabled"):tr("inspector.enabled")],
      [tr("history.scope"),spanName(start+1,start+m.source)],[tr("inspector.speed"),timingSpeed(d)?timingSpeed(d)+"%":tr("inspector.one_position")],
      [tr("inspector.source_frames"),m.source],[tr("inspector.in_output"),m.count],[tr("timing.group_end"),m.end],[tr("timing.pin_from_frame"),m.pin]]);
    const button=edit(card,tr("inspector.edit_timing"),()=>openTimingDialog(d,button));return;
  }
  const g=laneLayout.effects[id],positions=effectPositions(g.chunks),missing=positions.some(i=>i==null);
  const card=propertyFields(box,modCatalog[g.kind][0],[
    [tr("modifier.region"),g.options.lane_track?tr("effect_brackets.by_frame"):g.options.lane!=null?laneTitle(g.options.lane):compositeScope(g.options)],
    [tr("history.scope"),missing?tr("inspector.clip_removed"):spanName(positions[0]+1,positions.at(-1)+1)],
    [tr("inspector.keys"),poseTimes(g).length],
    ...(g.options.mask?[[tr("modifier.mask"),modifierMask(g.options,Math.max(0,positions.indexOf(selectedOutput)))]]:[]),
    [tr("inspector.status"),g.enabled?tr("inspector.enabled"):tr("inspector.disabled")]]);
  if(!missing){
    edit(card,tr("modifier.group_modifiers"),()=>openEffect(g.kind,id,Math.max(0,positions.indexOf(selectedOutput))));
    edit(card,g.enabled?tr("effect_brackets.disable"):tr("effect_brackets.enable"),()=>timelineEdit("toggle_effect",{id}));
  }
}
function showFrameProperties(info){
  const {slot,position,ref}=/** @type {HTMLElement} */ (track.children[selected]).dataset;
  const pos=Number(position),note=info.cell?.dataset.note;
  const layer=info.id==="base"?"base":"edits";
  const patch=laneLayout.patches?.[info.id]?.[ref];
  const comment=patch?patch.note:state.slots[slot].comments?.[layer]?.[pos]??note;
  el("frameNote").textContent=comment??"";
  const write=control("writeFrameNote",HTMLButtonElement);
  write.textContent=comment?tr("inspector.edit_comment"):tr("help.add_comment");
  const editPatch=()=>openFrameSettings(slot,pos,selected,info.id,true);
  write.onclick=()=>patch?editPatch():editComment(slot,pos,layer,note);
  write.disabled=running||!!trial||!!disabledGroups.size;
  write.parentElement.hidden=!!running;
  const box=el("localModifiers");box.replaceChildren();
  if(selectedOutput>=0&&mode==="after"&&info.cell&&!running){
    const display=inspectedCell?selected:selectedOutput;
    const layer={id:info.id,lane:info.lane,row:laneLayout.lanes.indexOf(info.lane)};
    for(const row of localModifierRows(frameModifiers(display),layer,+track.children[display].dataset.row)){
      const button=menuAction("",row.detail,()=>openLocalModifier(display,layer,row));
      button.dataset.kind=row.kind;
      button.setAttribute("aria-label",localTitle(row));
      button.append(modIcon(row.kind),node("span",localTitle(row)),node("small",row.enabled?tr("inspector.edit"):tr("settings.off")));
      markMasked(button,row.mask);
      setTip(button,()=>modifierCard(row));
      button.disabled=!!trial||!!disabledGroups.size;
      box.append(button);
    }
  }
  if(!box.childElementCount)box.append(node("span",running?tr("inspector.playback"):inspectedCell?tr("inspector.separate_preview"):tr("inspector.no_local_edits"),"scope-note"));
}
function updateDockContext(){
  const obj=inspectorObject();
  if(!obj)return;
  control("openDrawing",HTMLButtonElement).disabled=mode!=="after"||!!trial||!!timingDraft?.dirty||selectedOutput<0||exposureAtCell(selectedOutput)<0;
  const {kind,id}=obj,host=el("objectProperties"),badge=el("frameVisibility");
  const hasFrame=track.children[selected]?.getAttribute("data-slot");
  const info=kind==="frame"?obj:hasFrame?activeFrame():null;
  badge.hidden=!info?.text;
  if(info){
    badge.dataset.state=info.state;badge.textContent=info.text;
    badge.dataset.tip=info.tip+(inspectedCell?(" "+tr("inspector.temporary_preview_leaves_the_edit_unchanged")):"");
    el("motionFrame").textContent=frameAddress(selected).label+(" "+tr("comparison_view.symbol")+" ")+(selected+1);
    const layer=[inspectedCell?tr("settings.preview"):null,mode==="before"?tr("comparison_view.source"):info.lane!=null?laneTitle(info.lane):null,
      info.timing?tr("timing.timing"):null,!inspectedCell&&selectedOutput>=0&&selectedOutput!==selected?(tr("inspection.output")+" ")+(selectedOutput+1):null];
    el("contextLayer").textContent=layer.filter(Boolean).join(" / ");
  }
  const tabTitle={frame:tr("studio.frame"),lane:tr("library.track"),project:tr("inspector.selection"),range:tr("inspector.selection"),part:tr("markers.clip"),timing:tr("inspector.group"),effect:tr("inspector.group")}[kind];
  if(el("objectTab").textContent!==tabTitle)el("objectTab").textContent=tabTitle;
  if(el("framePane").hidden)return;
  el("frameCard").hidden=kind!=="frame";
  el("singleTools").hidden=kind!=="range";
  host.hidden=kind==="range"||kind==="frame";
  if(lastObject!==kind){lastObject=kind;el("dockBody").scrollTop=0;}
  if(kind==="range"){
    const cells=hasLayerSelection(),[a,b]=range;
    const spread=cells&&!tempBrace&&propertyTarget?.kind!=="range";
    for(const button of el("selectionCommands").querySelectorAll("button"))
      button.hidden=button.dataset.command==="createModifier"?spread:!cells;
    el("cutSelection").hidden=spread;
    el("singleTools").querySelector(".clip-settings").toggleAttribute("hidden",spread);
    el("selectionTitle").textContent=cells?(tr("inspector.selected_cells")+" ")+picked.size:a===b?(tr("drawing_review.position")+" ")+a:(tr("history.scope")+" ")+a+" → "+b;
    for(const button of el("selectionActions").querySelectorAll("button")){
      if(!button.dataset.edit)continue;
      const invalid=cells&&["previous","next"].includes(button.dataset.edit);
      button.disabled=invalid||!!trial;
      if(invalid)button.dataset.tip=tr("inspector.select_a_continuous_range_to_replace_it");
      else if(button.dataset.help)delete button.dataset.tip;
    }
    propertyKey="";return;
  }
  const d=kind==="timing"?timingDraft:null;
  if(running&&kind==="frame"&&propertyKey==="playback")return;
  const key=[scene,state.revision,kind,id,kind==="frame"?selected:null,kind==="frame"||kind==="effect"?selectedOutput:null,
    mode,!!inspectedCell,!!running,!!trial,disabledGroups.size,d?.drawings.length,d?.pin,d?.dirty].join("/");
  if(propertyKey===key)return;
  propertyKey=running&&kind==="frame"?"playback":key;
  if(kind==="frame")showFrameProperties(obj);
  else{host.replaceChildren();objectProperties(host,obj);}
}
