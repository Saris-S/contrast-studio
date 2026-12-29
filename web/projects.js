"use strict";
const methods={
  importance:[tr("projects.opencv_importance"),tr("projects.opencv_estimates_the_effect_of_skipping_this")],
  cv:[tr("projects.cv_join"),tr("projects.opencv_compares_lab_color_and_edges_with")],
  lk:[tr("projects.lk_error_cv"),tr("projects.lucas_kanade_tracks_points_this_value_is")],
  dis:[tr("projects.dis_flow_cv"),tr("projects.opencv_dense_inverse_search_actual_displacement_in")]
};
const prefs={calc:{importance:true,cv:true,lk:true,dis:true},show:{importance:true,cv:true,lk:true,dis:true},width:240,history:3,overlay:false};
try{
  const saved=JSON.parse(editorPrefs.getItem("motion-preferences")||"{}");
  for(const k of ["calc","show"])Object.assign(prefs[k],saved[k]);
  for(const k of ["width","history","overlay","guides"])if(saved[k]!=null)prefs[k]=saved[k];
}catch{}
const disabledGroups=new Set(),motionCache=new Map();
let motionRows=[],motionTicket=0,motionContext="",previewGeneration=0;
let localLoop=null;
function savePrefs(){editorPrefs.setItem("motion-preferences",JSON.stringify(prefs));}
function previewUrl(path){
  if(!disabledGroups.size)return path;
  return path+(path.includes("?")?"&":"?")+new URLSearchParams({without:[...disabledGroups].join(",")});
}
function projectParts(key,lane=null){
  if(state.slots[key])return [{key,lane:lane??1}];
  return (state.assemblies[key]?.parts??[]).flatMap(p=>(p.clips??[p.project]).flatMap(k=>projectParts(k,lane??p.lane)));
}
function sourceLabel(key,index,fallback){
  if(state.resources?.[key]?.kind==="video")return displayLabel(state.resources[key].name)+(" "+tr("comparison_view.symbol_2"))+(index+1);
  const slot=state.slots[key];
  const order=slot?.owner?projectParts(slot.owner).findIndex(p=>p.key===key)+1:1;
  return (fallback??("C"+Math.max(1,order)+"."))+(index+1);
}
function loopEnabled(key){
  return !!state.timelines?.[state.slots[key]?.owner??key]?.options?.loop;
}
function option(value,label){return new Option(displayLabel(label),value);}
function renderAssemblySeams(){
  localLoop=null;groupSpans=[];updateGroupButton();el("endSeamLoop").hidden=true;
  el("assemblySeams").hidden=!state.assemblies[scene]||!frameTimes.length;
  const seams=el("assemblySeamList");seams.replaceChildren();
  if(!state.assemblies[scene]||!frameTimes.length)return;
  const active=sequence.filter(seg=>seg.span>0);
  for(const [i,b] of active.entries()){
    const a=active[(i+active.length-1)%active.length];
    if(!i&&!loopEnabled(scene))continue;
    const last=a.d.plan.indices.at(-1),first=b.d.plan.indices[0],j=indexAt(frameTimes,b.start);
    const label=sourceLabel(a.key,last)+" → "+sourceLabel(b.key,first);
    const row=node("div","","seam-row");
    const jump=action(label,()=>jumpOutput(playbackCells[j]??j));jump.dataset.tip=tr("projects.jump_to_the_first_frame_after_the");
    const compare=action(tr("timeline.frames"),()=>openFramePair(playbackCells[j]??j));
    compare.dataset.tip=tr("projects.compare_frames_at_the_join_and_highlight");
    const loop=action(tr("projects.loop"),()=>{
      stop();const before=Math.min(.45,a.span),after=Math.min(.45,b.span);
      localLoop={start:(b.start-before+total)%total,length:before+after};
      updateGroupButton();
      cursor=localLoop.start;el("endSeamLoop").hidden=false;return play();
    });loop.dataset.tip=tr("projects.repeat_up_to_0_45_s_on");
    row.append(jump,compare,loop);seams.append(row);
  }
  el('assemblySeams').hidden=!seams.childElementCount;
}
function activeMethods(){return Object.keys(methods).filter(k=>prefs.calc[k]&&k!=="importance");}
function motionKey(){return JSON.stringify([scene,state.media_revision,[...disabledGroups].sort(),activeMethods(),prefs.width,prefs.history]);}
function motionPath(){
  return "/api/motion?"+new URLSearchParams({project:scene,media_rev:state.media_revision,methods:activeMethods().join(","),width:prefs.width,history:prefs.history});
}
async function analysisData(path,{cachedOnly=false,force=false}={}){
  const url=new URL(previewUrl(path),location.href);
  const key=new URL(url);
  const project=url.searchParams.get("project")??url.searchParams.get("slot");
  const inputs=projectParts(project).map(part=>state.slots[part.key].edit_hash);
  inputs.push(loopEnabled(project));
  if(url.pathname!=="/api/motion"&&state.slots[project]?.owner){
    const parts=projectParts(state.slots[project].owner),i=parts.findIndex(p=>p.key===project);
    if(i>=0)for(const j of [-1,1])inputs.push(state.slots[parts[(i+j+parts.length)%parts.length].key].edit_hash);
  }
  key.searchParams.delete("media_rev");
  key.searchParams.set("sources",JSON.stringify(inputs));
  key.searchParams.sort();
  const cache=await window.caches?.open("contrast-frame-analysis-v1").catch(()=>null);
  if(cache&&!force){
    const saved=await cache.match(key);
    if(saved)return saved.json();
    if(url.pathname==="/api/motion"&&state.assemblies[project]){
      const previousKey=new URL(key);
      previousKey.searchParams.set("methods","importance,"+key.searchParams.get("methods"));
      const previous=await cache.match(previousKey);
      if(previous)return previous.json();
    }
    const legacy=new URL(url);
    legacy.searchParams.set("sources",JSON.stringify(Object.entries(state.slots).filter(([,d])=>!d.owner).map(([slot,d])=>[slot,d.meta.id])));
    legacy.searchParams.sort();
    const previous=await cache.match(legacy);
    if(previous){await cache.put(key,previous.clone());return previous.json();}
  }
  if(cachedOnly)return null;
  const response=await fetch(url);
  if(!response.ok)throw Error((await response.json().catch(()=>({}))).error||tr("projects.could_not_load_analysis"));
  const data=await response.json();
  if(cache){
    try{
      await cache.put(key,new Response(JSON.stringify(data)));
      const keys=await cache.keys();
      await Promise.all(keys.slice(0,Math.max(0,keys.length-96)).map(old=>cache.delete(old)));
    }catch{error(Error(tr("projects.calculation_finished_but_the_result_could_not")));}
  }
  return data;
}
function updateMotionContext(){
  syncTraces();
  renderInstanceLinks();
  ++motionTicket;motionContext=motionKey();motionRows=motionCache.get(motionContext)??[];
  const enabled=(state.slots[scene]||state.assemblies[scene])&&sequence.length&&mode==="after"&&!trial&&
    (activeMethods().length||prefs.calc.importance);
  if(!enabled)motionRows=[];
  el("runMotion").disabled=!enabled;
  el("motionStatus").textContent=motionRows.length?(tr("projects.positions_measured")+" ")+motionRows.length:enabled?tr("projects.ready_to_calculate"):"";
  renderMotionTracks();motionVerdict();
  if(enabled&&!motionRows.length&&activeMethods().length){
    const ticket=motionTicket;
    analysisData(motionPath(),{cachedOnly:true}).then(data=>{
      if(ticket!==motionTicket||!data)return;
      motionRows=data.frames;motionCache.set(motionContext,motionRows);
      el("motionStatus").textContent=(tr("projects.analysis_restored_for")+" ")+motionRows.length+(" "+tr("projects.positions"));
      renderMotionTracks();motionVerdict();drawVectors();
    }).catch(error);
  }
}
function motionRow(index){
  if(index<0)return null;
  return motionRows[exposureAtCell(index)];
}
function motionValue(k,v){return v==null?tr("passport.no_data"):Number(v).toLocaleString(studioConfig.language,{maximumFractionDigits:1})+(["cv","importance"].includes(k)?"%":" px");}
function metricColor(k,v,index){
  if(v==null)return "";
  if(k==="importance")return importanceColor(v);
  const j=exposureAtCell(index);
  const width=state.slots[track.children[index]?.dataset.slot]?.meta.width??1;
  const neighbours=new Set(),n=motionRows.length;
  for(let delta=-4;delta<=4;delta++){
    let p=j+delta;
    if(loopEnabled(scene)&&n)p=(p%n+n)%n;
    if(p!==j&&motionRows[p]?.[k]!=null)neighbours.add(p);
  }
  if(neighbours.size<3)return "var(--muted)";
  const values=[...neighbours].map(i=>motionRows[i][k]).sort((a,b)=>a-b);
  const middle=(values[Math.floor((values.length-1)/2)]+values[Math.floor(values.length/2)])/2;
  const floor=k==="cv"?10:width*.005;
  const excess=100*Math.max(0,v-middle)/(middle+floor);
  if(excess>140)return "#ff887e";
  if(excess>85)return "#f3ca81";
  return "hsl(190 24% "+(61+30*v/(6+v))+"%)";
}
function metricValue(k,i){
  if(k!=="importance")return motionRow(i)?.[k];
  const frame=visionKey===scene+"/"+state.media_revision?vision?.frames[i]:null;
  return frame?.visible?importance(frame.score):null;
}
function renderMotionTracks(){
  const wrap=el("motionTracks"),labels=el("metricLabels");labels.replaceChildren();
  const old=new Map([...wrap.children].map(line=>[line.dataset.method??"quality",line]));
  const lineFor=(key,cls)=>{
    const line=old.get(key)??node("div","",cls);
    old.delete(key);
    while(line.childElementCount>track.childElementCount)line.lastElementChild.remove();
    if(!line.parentNode)wrap.append(line);
    return line;
  };
  const visible=el("metricsExpanded").checked?Object.keys(methods).filter(k=>prefs.calc[k]&&prefs.show[k]&&track.childElementCount&&mode==="after"&&(state.slots[scene]||state.assemblies[scene])):[];
  labels.hidden=!laneLayout?.lanes.length&&!track.childElementCount;
  const grades=track.childElementCount&&el("showGrades").checked;
  const staleEnabled=mode==="after"&&el("showStale").checked&&qcData?.counts.stale;
  const showQuality=grades||staleEnabled;
  if(showQuality){
    const title=node("span",grades?tr("help.ai_quality"):tr("timeline.ai_assessments"));title.tabIndex=0;
    title.dataset.tip=[grades?tr("projects.good_image_uncertain_defect_a_dash_indicates"):"",staleEnabled?tr("projects.the_edit_changed_click_to_open_the"):""].filter(Boolean).join(" ");
    const line=lineFor("quality","quality-track");line.setAttribute("aria-label",title.textContent);
    line.style.gridTemplateColumns="repeat("+track.childElementCount+",minmax(0,1fr))";
    for(const [i,frame] of Array.from(track.children).entries()){
      const ref=frame.dataset,q=visibleReview(state.slots[ref.slot],ref.position,ref.picture,i);
      const grade=grades&&q&&!q.stale?q.quality:"unknown",excluded=mode==="after"&&exposureAtCell(i)<0;
      const stale=!!(staleEnabled&&!excluded&&q?.stale);
      const assessed=!excluded&&Object.hasOwn(qualityNames,grade);
      const signature=JSON.stringify([ref.slot,ref.position,grade,excluded,q?.reason,stale,grades]);
      const prev=line.children[i];
      if(prev?.dataset.signature===signature)continue;
      const mark=stale?"↻":grades&&!excluded?({good:"✓",uncertain:"?",bad:"!"}[grade]??"-"):"";
      const cell=node(assessed||stale?"button":"span",mark);
      cell.dataset.signature=signature;
      if(excluded)cell.className="excluded";
      cell.dataset.index=i;cell.dataset.grade=grade;
      if(stale){
        cell.type="button";
        cell.dataset.alert="stale";
        setTip(cell,{title:tr("help.ai_assessment"),meta:qcLabel(i+1),state:tr("projects.outdated_after_edit"),
          icon:"M4 5v6h6M4 11a8 8 0 1 1 2 7",text:q.reason?(tr("projects.before_edit")+" ")+q.reason:"",
          footer:tr("projects.open_for_another_review")});
        cell.setAttribute("aria-label",qcLabel(i+1)+(" "+tr("projects.outdated_ai_assessment")));
      }else if(assessed){
        cell.type="button";
        cell.setAttribute("aria-label",(tr("projects.ai_assessment")+" ")+qcLabel(i+1));
        setTip(cell,{title:tr("help.ai_assessment"),meta:qcLabel(i+1),state:qualityNames[grade],
          text:q.reason?.trim()||tr("projects.assessment_without_comment")});
      }
      cell.onclick=stale?()=>qcJumpStale(i):()=>{jumpOutput(i);if(assessed)scheduleTip(cell,true);};
      if(prev)prev.replaceWith(cell);else line.append(cell);
    }
    labels.append(title);
  }
  for(const k of visible){
    const line=lineFor(k,"metric-track");line.dataset.method=k;
    const units=k==="lk"||k==="dis"?", px":"";
    const title=node("span",methods[k][0]+units);title.dataset.tip=methods[k][1];title.tabIndex=0;labels.append(title);
    line.setAttribute("aria-label",methods[k][0]);line.style.gridTemplateColumns="repeat("+track.childElementCount+",minmax(0,1fr))";
    for(let i=0;i<track.childElementCount;i++){
      const v=metricValue(k,i);
      const excluded=exposureAtCell(i)<0;
      const value=excluded?"":v==null?"-":Number(v).toLocaleString(studioConfig.language,{maximumFractionDigits:1})+(["cv","importance"].includes(k)?"%":"");
      const color=excluded||v==null?"":metricColor(k,v,i);
      const heading=excluded?"":methods[k][0]+" / "+qcLabel(i+1);
      const prev=line.children[i],signature=[value,excluded,color,heading].join("/");
      if(prev?.dataset.signature===signature)continue;
      const cell=node("span",value);
      cell.dataset.signature=signature;cell.dataset.index=i;
      if(excluded)cell.className="excluded";
      else{
        if(color)cell.style.setProperty("--metric-color",color);
        setTip(cell,{title:methods[k][0],meta:qcLabel(i+1),state:motionValue(k,v),text:methods[k][1]});
      }
      cell.onclick=()=>jumpOutput(i);
      if(prev)prev.replaceWith(cell);else line.append(cell);
    }
  }
  const alerts=qcMarkers(labels,lineFor);
  for(const line of old.values())line.remove();
  const order=[...(showQuality?["quality"]:[]),...visible,...(alerts?["alerts"]:[])];
  for(const [i,key] of order.entries()){
    const line=key==="quality"?wrap.querySelector(".quality-track:not(.qc-alerts)"):wrap.querySelector('[data-method="'+key+'"]');
    if(line&&wrap.children[i]!==line)wrap.insertBefore(line,wrap.children[i]??null);
  }
  markerPanel.renderLane(labels);
  renderLaneHeaders(labels);
  labels.style.paddingBottom=(strip.offsetHeight-strip.clientHeight)+"px";
}
function motionVerdict(){
  if(!state)return;
  const row=motionRow(selectedOutput),box=el("motionValues");box.replaceChildren();
  verdict();
  for(const k of Object.keys(methods).filter(k=>prefs.calc[k])){
    const line=node("div");line.tabIndex=0;
    const excluded=selectedOutput>=0&&exposureAtCell(selectedOutput)<0;
    const v=metricValue(k,selectedOutput),value=node("dd",excluded?tr("projects.excluded_from_calculation"):v==null&&!row?tr("projects.no_calculation"):motionValue(k,v));
    value.style.color=metricColor(k,v,selectedOutput);line.append(node("dt",methods[k][0]),value);box.append(line);
    setTip(line,{title:methods[k][0],state:value.textContent,text:methods[k][1],color:value.style.color});
  }
  if(prefs.calc.lk&&row?.points!=null){
    const reverse=node("div");reverse.dataset.tip=tr("projects.backward_prediction_in_pixels_using_frames_after");
    reverse.append(node("dt",tr("projects.lk_from_following_frames")),node("dd",motionValue("lk",row.lk_back)));box.append(reverse);
    const line=node("div");line.dataset.tip=tr("projects.share_of_points_that_passed_the_backward");
    line.append(node("dt",tr("projects.reliable_points")),node("dd",row.points+" ("+row.coverage+"%)"));box.append(line);
  }
}
function drawVectors(){
  const canvas=el("vectorOverlay"),img=el("after").firstElementChild;
  const row=motionRow(selectedOutput);
  canvas.hidden=!prefs.overlay||!row||!img.naturalWidth||mode!=="after";
  if(canvas.hidden)return;
  const ratio=Math.min(img.clientWidth/img.naturalWidth,img.clientHeight/img.naturalHeight);
  const w=canvas.width=Math.max(1,Math.round(img.naturalWidth*ratio)),h=canvas.height=Math.max(1,Math.round(img.naturalHeight*ratio));
  const ctx=canvas.getContext("2d");ctx.lineWidth=1.5;
  function arrow(x,y,dx,dy,color){
    const a=x*w,b=y*h,c=a+dx*w,d=b+dy*h,angle=Math.atan2(d-b,c-a);
    if(Math.hypot(c-a,d-b)<.6)return;
    ctx.strokeStyle=color;ctx.beginPath();ctx.moveTo(a,b);ctx.lineTo(c,d);
    for(const sign of [-1,1]){ctx.moveTo(c,d);ctx.lineTo(c-4*Math.cos(angle+sign*.55),d-4*Math.sin(angle+sign*.55));}ctx.stroke();
  }
  if(prefs.calc.dis)for(const [x,y,u,v] of row.field??[])arrow(x,y,u,v,"#82e5a9");
  if(prefs.calc.lk)for(const [x,y,u,v,a,b] of row.vectors??[]){arrow(x,y,u,v,"#74d4ff");arrow(x,y,a,b,"#ff9c67");}
}
async function runMotion(){
  const ticket=++motionTicket,key=motionKey(),button=el("runMotion");button.disabled=true;
  el("motionStatus").textContent=tr("projects.calculating");
  try{
    if(prefs.calc.importance)await syncAnalysis(true);
    if(!activeMethods().length){updateMotionContext();el("motionStatus").textContent=tr("projects.importance_recalculated");return;}
    const data=await analysisData(motionPath(),{force:true});
    if(ticket!==motionTicket||key!==motionKey())return;
    if(motionCache.size>=6)motionCache.delete(motionCache.keys().next().value);
    motionCache.set(key,data.frames);updateMotionContext();drawVectors();
  }catch(err){if(ticket===motionTicket){el("motionStatus").textContent=tr("projects.calculation_interrupted");button.disabled=false;error(err);}}
}
async function toggleGroup(id,on){
  if(on)disabledGroups.delete(id);else disabledGroups.add(id);
  const ticket=++previewGeneration;
  stop();
  let fresh;
  try{fresh=await get("/api/state");}
  catch(err){
    if(ticket===previewGeneration){if(on)disabledGroups.add(id);else disabledGroups.delete(id);}
    throw err;
  }
  if(ticket!==previewGeneration)return;
  // Force a new image and analysis context even though the saved edit revision is unchanged.
  const restore={project:scene,mode,revision:-1};
  state={...state,media_revision:-1};visionKey="";await refresh(fresh,restore);
}
function assetThumb(id,frame=0){
  const img=new Image();img.loading="lazy";img.alt="";img.draggable=false;
  img.src="/api/asset-thumb?"+new URLSearchParams({id,i:frame});return img;
}
async function importResource(file,kind,processing={}){
  if(disabledGroups.size)throw Error(tr("projects.enable_report_blocks_before_importing"));
  const opts={rev:state.revision,name:file.name,kind,...processing};
  const res=await fetch("/api/resource?"+new URLSearchParams(opts),{method:"POST",headers:{"X-Contrast-Studio":"1"},body:file});
  const data=await res.json();if(!res.ok)throw Error(data.error);return data;
}
function processingDescription(asset){
  if(!asset?.processing)return "";
  const {parent,filters,observation}=asset.processing;
  return [displayLabel(state.resources[parent]?.name??parent),"FFmpeg - "+filters,observation].filter(Boolean).join(" → ");
}
function renderProcessedSources(){
  const ids=new Set();
  for(const {key} of projectParts(scene)){
    const clip=state.slots[key];
    ids.add(clip.meta.id);
    for(const [asset] of Object.values(clip.recipe.foreign_frames??{}))ids.add(asset);
  }
  const list=el("processedSourceList");list.replaceChildren();
  for(const id of ids){
    const asset=state.resources[id];
    if(!asset?.processing)continue;
    list.append(node("p",displayLabel(asset.name)+" - "+processingDescription(asset)));
    ids.add(asset.processing.parent);
  }
  el("processedSources").hidden=!list.childElementCount;
}
function resourceUsage(){
  const usage=new Map();
  function add(asset,project){
    if(!asset)return;
    if(!usage.has(asset))usage.set(asset,new Set());
    usage.get(asset).add(displayLabel(state.assemblies[project]?.name??names[project]??project));
  }
  for(const [key,d] of Object.entries(state.slots)){
    const project=d.owner??key;
    add(d.meta.id,project);
    for(const entries of [d.recipe.art_frames,d.recipe.repairs])
      for(const image of Object.values(entries??{}))add(image,project);
  }
  for(const [project,layout] of Object.entries(state.timelines??{})){
    for(const lane of Object.values(layout.patches??{}))
      for(const patch of Object.values(lane))add(patch.image,project);
  }
  return usage;
}
function renderAssets(){
  const usage=resourceUsage();
  const list=el("assetList"),query=displayLabel(el("assetQuery").value).trim().toLocaleLowerCase(),filter=el("assetKind").value;
  const assets=Object.entries(state.resources).filter(([,a])=>displayLabel(a.name+" "+processingDescription(a)).toLocaleLowerCase().includes(query)).sort((a,b)=>a[1].name.localeCompare(b[1].name,"ru"));
  list.replaceChildren();
  for(const [type,title] of [["video",tr("library.videos")],["art",tr("library.images")]]){
    const rows=assets.filter(([,a])=>a.kind===type);
    if(!rows.length||filter&&filter!==type)continue;
    const section=foldingSection("asset/"+type);
    section.append(node("summary",title+" ("+rows.length+")"));
    for(const [id,a] of rows){
      const line=node("button","","asset");
      const caption=node("span",displayLabel(a.name));
      const projects=[...(usage.get(id)??[])];
      if(projects.length){
        const label=projects.length>1?(tr("projects.projects")+" ")+projects.length:projects[0];
        const info=node("small",label,"usage");
        setTip(info,{title:tr("projects.used_in_projects"),meta:String(projects.length),
          items:projects.map(title=>({title,icon:modPath("layer")}))});
        caption.append(info);
      }
      if(a.processing)caption.append(node("small",processingDescription(a),"processing-note"));
      line.type="button";line.append(assetThumb(id),caption);
      if(type==="video")line.append(node("small",a.count+(" "+tr("inspector.frames"))));
      line.dataset.tip=tr("projects.choose_replacement_from_asset")+displayLabel(a.name)+tr("projects.for_the_current_frame");
      line.onclick=()=>{
        const ref=track.children[selected]?.dataset;
        if(!ref?.slot)return error(Error(tr("projects.open_a_project_containing_frames_to_place")));
        if(trial||disabledGroups.size)return error(Error(tr("projects.return_to_the_saved_edit_to_choose")));
        pickSource(+ref.position,ref.slot,selected,id);
      };
      section.append(line);
    }
    list.append(section);
  }
  if(!list.children.length)list.append(node("p",tr("projects.no_assets_found"),"muted"));
}
function libraryUI(){
  const fill=(id,values)=>{
    const s=el(id),old=s.value;s.replaceChildren(...values.map(([k,v])=>option(k,v)));if(values.some(([k])=>k===old))s.value=old;
  };
  projectPicker.sync();
  reportEvents();
  const assets=Object.entries(state.resources);fill("projectAsset",[["",tr("projects.empty_sequence")],...assets.filter(([,v])=>v.kind==="video").map(([k,v])=>[k,v.name])]);
  fill("variantParent",[["",tr("projects.choose_a_source")],...assets.filter(([,v])=>v.kind==="video").map(([k,v])=>[k,v.name])]);
  renderProcessedSources();
  renderAssets();
  const assembly=state.assemblies[scene];el("arranger").hidden=!assembly;
  if(assembly){
    fill("partLane",laneLayout.lanes.map(id=>[String(id),laneTitle(id)]));
    el("addPart").disabled=!laneLayout.lanes.length;
    const list=el("partsList");list.replaceChildren();
    assembly.parts.forEach((p,i)=>{
      const title=laneLayout.lanes.includes(p.lane)?laneTitle(p.lane):tr("effect_brackets.track_removed");
      const row=node("div","","part");
      const select=menuAction(title+" / "+(names[p.project]??displayLabel(state.assemblies[p.project]?.name)),
        tr("projects.go_to_clip_properties_in_the_sequence"),()=>{
          el("objectTab").click();
          focusProperties("part",i);
        });
      select.className="part-select";row.append(select);
      for(const [op,label,tip] of [["earlier","↑",tr("projects.move_earlier")],["later","↓",tr("projects.move_later")],["remove","×",tr("projects.remove_instance_from_sequence")]]){
        const b=action(label,()=>mutate("project",{op,key:scene,index:i}));b.dataset.tip=tip;b.setAttribute("aria-label",tip);
        b.disabled=(op==="earlier"&&i===0)||(op==="later"&&i===assembly.parts.length-1);row.append(b);
      }list.append(row);
    });
  }
  const groups=el("reportGroups");groups.replaceChildren();
  renderBatches();
  for(const [id,g] of Object.entries(state.report_groups)){
    if(state.slots[g.slot]?.meta.id!==g.source)continue;
    const label=node("label"),check=document.createElement("input");check.type="checkbox";check.checked=!disabledGroups.has(id);
    label.dataset.tip=tr("projects.toggle_a_block_in_preview_enable_all");
    check.onchange=()=>toggleGroup(id,check.checked).catch(error);label.append(check,node("span",names[g.slot]+" / "+displayLabel(g.name)));groups.append(label);
  }
}
function reportEvents(){
  const list=el("groupEvents"),key=el("groupSlot").value;
  const old=new Set([...list.selectedOptions].map(o=>o.value));
  const events=Object.entries(state.edit_events).filter(([,v])=>v.slot===key&&v.source===state.slots[key]?.meta.id).reverse();
  list.replaceChildren(...events.map(([id,v])=>option(id,tr("comparison_view.symbol_2")+(v.order+1)+" "+v.name)));
  for(const o of list.options)o.selected=old.has(o.value);
}
function bindTimelineView(){
  const view=el("viewOptions");
  function anchorMenu(){
    const top=el("viewOptionsButton").getBoundingClientRect().top;
    view.style.setProperty("--view-bottom",Math.max(8,innerHeight-top+6)+"px");
  }
  view.addEventListener("beforetoggle",anchorMenu);
  window.addEventListener("resize",()=>{if(view.matches(":popover-open"))anchorMenu();});
  function apply(){
    const show=id=>control(id,HTMLInputElement).checked;
    for(const [name,id] of Object.entries({effects:"showEffects",timing:"showTiming",grades:"showGrades",notes:"showNotes"}))
      document.body.classList.toggle("hide-"+name,!show(id));
    for(const [name,id] of Object.entries({contours:"showContours",details:"showDetails"}))
      document.body.classList.toggle("show-"+name,show(id));
    for(const input of view.querySelectorAll(".view-nested:not([id]) input"))input.disabled=!show("showEffects");
    el("showContours").disabled=!show("showEffects")&&!show("showTiming");
    syncCurveView();
  }
  for(const input of view.querySelectorAll("input[type=checkbox]")){
    const stored=editorPrefs.getItem(input.id);
    if(stored!=null)input.checked=stored==="yes"||stored==="on";
    input.onchange=()=>{
      editorPrefs.setItem(input.id,input.checked?"yes":"off");
      apply();
      if(input.id==="showCuts")renderBraces();
      else if(["metricsExpanded","showGrades","showStale","showFindings","showMarkers"].includes(input.id))renderMotionTracks();
      else if(input.id==="traceRun")requestTraces();
      else if(input.id==="traceJoinValues")paintTraces();
      else if(["showTiming","showEffects"].includes(input.id)){
        alignEffectGuides();
        updateTimingLinks();
      }
    };
  }
  apply();
}
function initProjectUI(){
  const guides=el("guideVisibility");
  if(![...guides.options].some(o=>o.value===prefs.guides))prefs.guides="both";
  guides.value=prefs.guides;
  guides.onchange=()=>{prefs.guides=guides.value;savePrefs();};
  bindTimelineView();
  el("endSeamLoop").onclick=()=>{localLoop=null;stop();el("endSeamLoop").hidden=true;};
  const label=node("label",tr("projects.actions_from_history")),list=document.createElement("select");
  list.id="groupEvents";list.multiple=true;list.size=4;label.append(list);
  label.dataset.tip=tr("projects.ctrl_click_one_or_more_actions_an");
  el("groupName").closest("label").before(label);el("groupSlot").onchange=reportEvents;
  if(!editorPrefs.getItem("motion-preferences"))prefs.show.importance=editorPrefs.getItem("showImportance")!=="off";
  const grid=el("methodGrid");for(const h of [tr("library.method"),tr("projects.calculate")])grid.append(node("strong",h));
  for(const [k,[label,tip]] of Object.entries(methods)){
    const name=node("label",label);name.dataset.tip=tip;name.htmlFor="calc-"+k;
    const calc=document.createElement("input"),show=document.createElement("input");
    calc.type=show.type="checkbox";calc.id="calc-"+k;show.id="show-"+k;
    calc.checked=prefs.calc[k];show.checked=prefs.show[k];show.disabled=!calc.checked;
    grid.append(name,calc);
    const option=node("label","");option.dataset.tip=tip;
    option.append(show,label);el("metricChoices").append(option);
    show.onchange=()=>{
      prefs.show[k]=show.checked;savePrefs();
      const master=control("metricsExpanded",HTMLInputElement);
      if(show.checked&&!master.checked)master.click();
      else renderMotionTracks();
    };
    calc.onchange=()=>{
      prefs.calc[k]=calc.checked;show.disabled=!calc.checked;savePrefs();
      if(!state)return;
      updateMotionContext();if(k==="importance"){visionKey="";syncAnalysis();}
      motionVerdict();drawVectors();
    };
  }
  for(const [id,k] of [["motionHistory","history"],["motionWidth","width"]]){
    el(id).value=prefs[k];el(id).onchange=()=>{prefs[k]=+el(id).value;savePrefs();if(state){updateMotionContext();drawVectors();}};
  }
  const canvas=document.createElement("canvas");canvas.id="vectorOverlay";canvas.hidden=true;
  el("after").insertBefore(canvas,el("after").lastElementChild);observeLayout(drawVectors,el("after"));
  el("motionOverlay").checked=prefs.overlay;el("motionOverlay").onchange=()=>{prefs.overlay=el("motionOverlay").checked;savePrefs();drawVectors();};
  el("metricsExpanded").addEventListener("change",()=>{
    if(!el("metricsExpanded").checked||Object.keys(methods).some(k=>prefs.show[k]&&prefs.calc[k]))return;
    for(const k of Object.keys(methods))if(prefs.calc[k])el("show-"+k).checked=prefs.show[k]=true;
    savePrefs();renderMotionTracks();
  });
  el("runMotion").onclick=runMotion;
  bindJournal();
  projectPicker.bind();
  el("createProject").onclick=async()=>{try{
    const old=new Set([...Object.keys(state.slots),...Object.keys(state.assemblies)]);
    await mutate("project",{op:"create",name:el("projectName").value,asset:el("projectAsset").value,
      folder:control("projectFolder",HTMLSelectElement).value});
    const key=[...Object.keys(state.slots),...Object.keys(state.assemblies)].find(k=>!old.has(k));
    if(key){el("projectName").value="";openLibraryProject(key);}
  }catch(err){error(err);}};
  el("addPart").onclick=()=>mutate("project",{op:"append",key:scene,project:el("partProject").value,lane:el("partLane").value}).catch(error);
  el("addReportGroup").onclick=()=>mutate("project",{op:"report",key:el("groupSlot").value,name:el("groupName").value,field:el("groupField").value,
    events:[...el("groupEvents").selectedOptions].map(o=>o.value)}).catch(error);
  el("assetQuery").oninput=renderAssets;el("assetKind").onchange=renderAssets;
  el("variantFile").onchange=async()=>{
    const input=el("variantFile"),file=input.files[0];
    if(!file)return;
    try{
      const parent=el("variantParent").value,filters=el("variantFilters").value.trim();
      if(!parent||!filters)throw Error(tr("projects.choose_the_source_asset_and_specify_ffmpeg"));
      input.disabled=true;
      await refresh(await importResource(file,"video",{parent,filters,observation:el("variantObservation").value.trim()}));
      el("variantFilters").value="";el("variantObservation").value="";
    }catch(err){error(err);}finally{input.value="";input.disabled=false;}
  };
  el("assetFile").onchange=async()=>{
    const input=el("assetFile"),files=[...input.files];
    try{
      input.disabled=true;
      for(const file of files)await refresh(await importResource(file,file.type.startsWith("image/")?"art":"video"));
    }catch(err){error(err);}finally{input.value="";input.disabled=false;}
  };
}
