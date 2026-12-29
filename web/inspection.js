"use strict";

const comparisonMetrics={
  delta:[tr("inspection.rgb_threshold"),tr("diagnostics.out_of_255"),8,255,1],
  residual:[tr("compare.rgb_residual"),tr("diagnostics.out_of_255"),8,255,1],
  light:[tr("inspection.brightness_difference"),tr("diagnostics.out_of_255"),4,255,1],
  chroma:[tr("inspection.chroma_difference"),"Lab a, b",3,361,.1],
  edges:[tr("inspection.edge_tolerance"),tr("inspection.map_pixels"),2,32,1],
  flow:[tr("inspection.motion_threshold"),tr("library.px"),.35,100,.01],
  prediction:[tr("inspection.prediction_error"),tr("library.px"),0,100,.01]
};
function rgbReference(row){
  if(!row||row.options?.method==="ffmpeg"||!(row.values?.[2]>0))return null;
  // Match Python round() on interpolated keys, including half-integers.
  const n=row.values[0],floor=Math.floor(n);
  const value=n-floor===.5?floor+floor%2:Math.round(n);
  return {value,scope:row.id==="@project"?tr("studio.project"):tr("history.scope")};
}
function noiseReference(point){
  if(point.raw||point.asset||point.layer||point.preview?.draft_effect==="denoise")return null;
  if(point.preview?.noise_preview)return draftReference();
  const stack=state.slots[point.key]?.meta.effects?.[point.pos]?._stack;
  return rgbReference(stack?.findLast(row=>row.kind==="denoise"));
}
function draftReference(){
  return rgbReference({id:fx.config.projectPreset?"@project":fx.id,values:fxValues(),options:fx.options});
}
const comparisonHints={
  delta:tr("inspection.highlight_pixels_where_at_least_one_rgb"),
  residual:tr("inspection.rgb_difference_after_motion_alignment_the_threshold"),
  light:tr("inspection.minimum_brightness_difference_after_alignment_and_smoothing"),
  chroma:tr("inspection.distance_between_colors_on_the_lab_a"),
  edges:tr("inspection.search_radius_for_a_matching_edge_on"),
  flow:tr("inspection.show_arrows_for_shifts_above_the_threshold"),
  prediction:tr("inspection.show_prediction_errors_at_or_above_the")
};
/** @param {Record<string,number>} manual */
function thresholdControl(id,onChange,manual={}){
  const root=el(id),label=node("label"),range=node("input"),number=node("input"),unit=node("span");
  const reset=node("button");
  range.type="range";number.type="number";range.id=id+"Range";label.htmlFor=range.id;
  reset.type="button";
  root.replaceChildren(label,reset,range,number,unit);
  let method,reference;
  function show(view,link=null,initial=null){
    method=view;
    root.hidden=!comparisonMetrics[view];
    if(root.hidden)return;
    reference=view==="delta"?link:null;
    const [name,units,base,max,step]=comparisonMetrics[view];
    const locked=!!reference&&manual[view]==null;
    label.textContent=name;unit.textContent=units;
    const tip={title:name,text:comparisonHints[view],fields:[[tr("diagnostics.range"),"0 … "+max+(units===tr("diagnostics.out_of_255")?"":" "+units)]],
      state:locked?(tr("inspection.noise_reduction_threshold")+" ")+reference.scope:"",
      footer:locked?tr("inspection.click_the_lock_to_adjust_the_threshold"):""};
    for(const field of [label,range,number])setTip(field,tip);
    number.setAttribute("aria-label",name+" ("+units+")");
    for(const input of [range,number]){
      input.min=0;input.max=max;input.step=step;input.disabled=locked;
    }
    range.value=manual[view]??reference?.value??initial??base;
    if(document.activeElement!==number||number.valueAsNumber!==+range.value)number.value=range.value;
    reset.textContent=locked?"🔒 "+reference.scope:reference?tr("inspection.from_noise_reduction"):tr("inspection.reset");
    reset.dataset.tip=locked?tr("inspection.neighbor_threshold_from_noise_reduction_click_to"):
      reference?tr("inspection.link_the_threshold_to_noise_reduction_again"):tr("inspection.restore_original_threshold");
    reset.hidden=!reference&&manual[view]==null;
    reset.classList.toggle("linked",locked);
  }
  function edit(value){
    manual[method]=value;
    show(method,reference);
    onChange(method);
  }
  range.oninput=()=>edit(+range.value);
  number.oninput=()=>{if(number.value!==""&&number.validity.valid)edit(number.valueAsNumber);};
  number.onblur=()=>{number.value=range.value;};
  number.onkeydown=e=>{if(e.key==="Enter")number.blur();};
  reset.onclick=()=>{
    closeTip();
    if(reference&&manual[method]==null)edit(+range.value);
    else{delete manual[method];onChange(method);}
  };
  return {show,value:()=>+range.value,thresholds:()=>{
    const {delta,...limits}=manual;
    return limits;
  }};
}
const editorModes=new WeakMap();
function bindEditorModes(dialog,openComparison){
  const nav=dialog.querySelector(".editor-modes");
  const session={manual:{},edit:action(tr("inspection.editing"),()=>session.exit?.()),
    compare:action(tr("inspection.comparison"),()=>{if(!session.exit)openComparison();})};
  editorModes.set(dialog,session);
  nav.replaceChildren(session.edit,session.compare);
  session.edit.dataset.tip=tr("inspection.adjust_settings_on_the_frame_use_before");
  setComparisonAvailability(dialog,"");
  setEditorMode(dialog,null);
}
function setComparisonAvailability(dialog,reason){
  const {compare}=editorModes.get(dialog);
  compare.disabled=!!reason;
  compare.dataset.tip=reason||tr("inspection.open_detailed_comparison_with_side_by_side");
}
function setEditorMode(dialog,exit){
  const session=editorModes.get(dialog);
  session.exit=exit;
  session.edit.setAttribute("aria-pressed",String(!exit));
  session.compare.setAttribute("aria-pressed",String(!!exit));
  dialog.toggleAttribute("data-comparing",!!exit);
  dialog._history?.sync();
}
const heatSpan=48;
function showDifference(readout,stats,limit){
  const fmt=n=>n.toLocaleString(studioConfig.language,{maximumFractionDigits:3});
  const rows=[
    [tr("inspection.changed_area"),fmt(stats.percent)+"%",tr("inspection.share_of_pixels_where_the_difference_in")],
    [tr("inspection.maximum_difference"),stats.max+(" "+tr("diagnostics.out_of_255")),tr("inspection.the_largest_change_in_a_single_rgb")],
    [tr("diagnostics.mean_difference"),fmt(stats.mean)+(" "+tr("diagnostics.out_of_255")),tr("inspection.average_of_the_largest_rgb_channel_difference")]
  ];
  readout.replaceChildren(...rows.map(([name,value,hint])=>{
    const row=node("div","","difference-row");
    row.append(node("span",name),node("strong",value));
    row.tabIndex=0;setTip(row,{title:name,meta:value,text:hint});
    return row;
  }));
  const legend=el("pairLegend");
  legend.hidden=!el("pairHeat").checked||limit===255;
  legend.firstElementChild.textContent=(tr("inspection.above")+" ")+limit;
  legend.lastElementChild.textContent=Math.min(255,limit+heatSpan)+(limit+heatSpan<255?(" "+tr("inspection.and_above")):"");
  legend.style.setProperty("--heat-end",Math.min(1,(255-limit)/heatSpan));
}
function paintDelta(canvas,before,after,limit=8,heat=true){
  const w=after.naturalWidth,h=after.naturalHeight;
  canvas.width=w;canvas.height=h;
  const ctx=canvas.getContext("2d",{willReadFrequently:true});
  ctx.drawImage(before,0,0,w,h);
  const a=ctx.getImageData(0,0,w,h).data;
  ctx.drawImage(after,0,0);
  const image=ctx.getImageData(0,0,w,h),b=image.data;
  let count=0,max=0,sum=0;
  for(let i=0;i<a.length;i+=4){
    const d=Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]));
    max=Math.max(max,d);
    sum+=d;
    if(d<=limit){b[i+3]=0;continue;}
    count++;
    const amount=Math.min(1,(d-limit)/heatSpan);
    const alpha=heat ? .18+.82*Math.sqrt(amount) : 1;
    b[i]=heat?255:78;b[i+1]=heat?220-165*amount:230;b[i+2]=heat?65-35*amount:205;
    b[i+3]=255*alpha;
  }
  ctx.putImageData(image,0,0);
  return {percent:100*count/(w*h),max,mean:sum/(w*h)};
}

function pairPoint(index,original=false,output=timelineExposure(index)){
  const raw=original||output<0||mode==="before";
  const cell=track.children[raw?index:output].dataset;
  const pos=Number(cell.position);
  return {key:cell.slot,pos,i:raw?pos:Number(cell.picture??pos),raw:Number(raw)};
}

function pairLayers(index,output=timelineExposure(index)){
  if(mode!=="after"||!laneLayout)return [];
  const base=track.children[index];
  const point=output>=0?pairPoint(index,false,output):null;
  const active=point?state.slots[point.key].visibility?.[point.pos]:null;
  return laneLayout.lanes.flatMap((id,row)=>{
    const cell=+base.dataset.row===row?base:overlayAt(id,index);
    const drawing=cell?.dataset.ref&&!cell.hidden?cell:null;
    const processed=active?.[id]!=null;
    if(!drawing&&!processed)return [];
    return [{value:(processed?"lane:":"cell:")+id,id,label:laneTitle(id),cell:drawing,processed}];
  });
}
function pairEffects(point){
  return state.slots[point.key].meta.effects?.[point.pos]?._stack??[];
}
function pickedPair(){
  if(!picked.size||mode!=="after")return [];
  const cells=new Map(allCells().map(cell=>[cell.dataset.ref,cell]));
  const choices=[];
  for(const ref of picked){
    const cell=cells.get(ref);
    if(!cell)continue;
    const index=Number(cell.dataset.index??(+cell.dataset.number-1));
    const layer=pairLayers(index).find(entry=>entry.cell===cell);
    if(layer)choices.push({index,value:layer.value});
  }
  return choices.length>2?[choices[0],choices.at(-1)]:choices;
}
function settingsPair(index,initial){
  const layers=pairLayers(index);
  const target=layers.find(l=>initial==="base"?l.cell===track.children[index]:String(l.id)===String(initial));
  const selection=pickedPair();
  if(!target)return [];
  if(selection.length===2&&selection.some(p=>p.index===index&&p.value===target.value))return selection;
  const other=layers[layers.indexOf(target)+1]??layers[layers.indexOf(target)-1];
  return [other,target].filter(Boolean).map(({value})=>({index,value}));
}
function pairSource(index,value,variants=[],output){
  const variant=variants.find(v=>v.index===index&&v.value===value);
  if(variant)return variant.point;
  output??=timelineExposure(index);
  if(value==="raw")return pairPoint(index,true);
  if(mode!=="after")return null;
  if(value.startsWith("cell:")){
    const id=value.slice(5);
    if(!pairLayers(index,output).some(l=>String(l.id)===id&&l.cell))return null;
    return {...pairPoint(index,true),raw:0,preview:{view:"cell",lane:id}};
  }
  if(output<0)return null;
  const point=pairPoint(index,false,output);
  if(value==="result")return point;
  if(value.startsWith("omit:")){
    const id=value.slice(5);
    const lanes=state.slots[point.key].meta.patch_lanes?.[point.pos]??[];
    if(!lanes.some(l=>String(l)===id))return null;
    return {...point,preview:{omit_patch:id}};
  }
  if(value.startsWith("without:")){
    const effect=pairEffects(point).find(row=>row.id===value.slice(8));
    if(!effect)return null;
    const preview={draft_effect:effect.kind,effect_id:effect.id};
    if(effect.id==="@project")preview.project_scope="1";
    return {...point,preview};
  }
  const [role,lane]=value.split(":");
  if(["lane","contribution"].includes(role)&&state.slots[point.key].visibility?.[point.pos]?.[lane]){
    return {...point,preview:{view:role==="lane"?"layer":"contribution",lane}};
  }
  return null;
}
function samePairFrame(positions,sources,outputs=[]){
  const [a,b]=positions,[left,right]=sources;
  return a===b&&left===right&&(left==="raw"||left.startsWith("cell:")||outputs[0]===outputs[1]);
}
function pairSequence(positions,sources,variants=[],outputs=[]){
  const [left,right]=sources,result=left==="result";
  if(result&&!outputs.length)outputs=positions.map(i=>timelineExposure(i));
  const [a,b]=result?outputs:positions;
  const pair=positions.map((i,k)=>pairSource(i,sources[k],variants,outputs[k]));
  if(left!==right||b<=a||pair.some(p=>p.preview))return pair;
  if((result?adjacentOutput(a,1):a+1)!==b)return pair;
  for(let i=a;pair.length<5&&i>0;){
    const n=result?adjacentOutput(i,-1):i-1;
    if(n<0||n>=i)break;
    const point=result?pairPoint(outputColumn(n),false,n):pairSource(n,left);
    if(!point)break;
    pair.unshift(point);i=n;
  }
  for(const p of pair){
    const {meta,plan}=state.slots[p.key];
    const j=planIndex(plan,p.pos);
    p.duration=result&&j>=0?(plan.times[j+1]??plan.duration)-plan.times[j]:(meta.times[p.pos+1]??meta.duration)-meta.times[p.pos];
  }
  return pair;
}
function predictionHint(positions,sources,points,outputs=positions){
  const [left,right]=sources;
  const [a,b]=left==="result"?outputs:positions;
  if(a===b)return tr("inspection.both_frames_are_at_the_same_position");
  if(left!==right)return tr("inspection.the_frames_use_different_sources_set_a");
  if(points.some(p=>p.preview))return tr("inspection.prediction_needs_a_sequence_of_frames_choose");
  if(b<a)return tr("inspection.frame_b_comes_before_a_swap_the");
  const next=left==="result"?adjacentOutput(a,1):a+1;
  if(b!==next)return tr("inspection.the_frames_are_not_consecutive_choose_the")+(next>a?(" "+tr("inspection.at_position")+" ")+(next+1):"")+".";
  if(points.length<3)return tr("inspection.motion_prediction_needs_another_frame_before_a");
  return "";
}
function pairExplanation(mode){
  return {
    side:tr("inspection.show_two_images_side_by_side_with"),
    split:tr("inspection.drag_the_divider_across_the_image_to"),
    delta:tr("inspection.larger_color_changes_appear_brighter_a_threshold"),
    flow:tr("inspection.teal_arrows_show_dis_displacement_from_a"),
    prediction:tr("inspection.orange_shows_motion_predicted_from_preceding_steps"),
    residual:tr("inspection.orange_shows_where_at_least_one_rgb"),
    edges:tr("inspection.teal_marks_new_lines_and_orange_marks"),
    light:tr("inspection.in_b_orange_regions_became_brighter_and"),
    chroma:tr("inspection.pink_marks_shifts_in_lab_a_and")
  }[mode];
}
function pairStats(view,row,data){
  const fmt=n=>n.toLocaleString(studioConfig.language,{maximumFractionDigits:3});
  const lines=[];
  if(view==="prediction")return [(tr("inspection.p90_error")+"   ")+fmt(row.lk)+(" "+tr("library.px")),row.points+(" "+tr("inspection.points_history_steps")+" ")+row.history,(tr("inspection.errors_shown")+" ")+row.count+(" "+tr("inspection.up_to_12_arrows"))+fmt(row.gain)];
  if(view==="flow")lines.push((tr("inspection.p95_shift")+"   ")+fmt(row.p95)+(" "+tr("library.px")),(tr("inspection.arrows")+" ")+row.count+(" "+tr("inspection.scale"))+fmt(row.gain));
  else{
    lines.push(row.percent==null?tr("inspection.no_reliable_matches"):fmt(row.percent)+tr("inspection.of_checked_area"));
    if(view==="light"||view==="edges")lines.push((view==="light"?tr("inspection.brighter_darker"):tr("inspection.new_missing"))+"   "+fmt(row.positive)+" / "+fmt(row.pixels-row.positive)+(" "+tr("library.px")));
  }
  lines.push((tr("inspection.matched")+" ")+fmt(data.coverage)+tr("inspection.of_frame"));
  if(data.scale<1)lines.push((tr("inspection.map_scale")+" ")+fmt(data.scale*100)+"%");
  return lines;
}
async function pairBitmap(encoded,type="jpeg"){
  const img=new Image();
  img.src="data:image/"+type+";base64,"+encoded;
  await img.decode();return img;
}
function paintPairMap(canvas,img,unreliable){
  canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;
  const ctx=canvas.getContext("2d",{willReadFrequently:true});
  if(!unreliable){ctx.drawImage(img,0,0);return;}
  ctx.drawImage(unreliable,0,0);
  const mask=ctx.getImageData(0,0,canvas.width,canvas.height).data;
  ctx.clearRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(img,0,0);
  const map=ctx.getImageData(0,0,canvas.width,canvas.height);
  for(let i=0;i<mask.length;i+=4)if(mask[i]){
    map.data[i]=141;map.data[i+1]=81;map.data[i+2]=199;map.data[i+3]=255;
  }
  ctx.putImageData(map,0,0);
}
function editVariants(index,key,pos,i,params,title){
  return params.map((preview,k)=>({index,value:k?"draftOn":"draftOff",title,label:k?tr("inspection.with_current_edit"):tr("inspection.without_this_edit"),
    point:{key,pos,i,raw:0,preview}}));
}
function effectVariants(){
  const {index,slot,pos,i}=effectFrame(fx.at);
  const params=[false,true].map(after=>Object.fromEntries(previewParameters(fx.at,after)));
  return editVariants(index,slot,pos,i,params,fx.spec.title);
}
function compareEffect(){
  if(!fx||fx.pending||missingEffectPreview()||fx.group&&!fx.entry)return;
  stopEffect();
  openFramePair(fx.positions[fx.at],effectVariants(),{effect:fx});
}
function pairImageUrl(point,width=0){
  if(point.asset){
    const path=width?"/api/asset-thumb":state.resources[point.asset]?.kind==="video"?"/api/asset-frame":"/api/art";
    return path+"?"+new URLSearchParams({id:point.asset,i:point.i,...(width?{}:{full:1})});
  }
  return frameUrl(point,width,timingFrameQuery(point))+(point.preview?"&"+new URLSearchParams(point.preview):"");
}
function pairRail(name,options,resolve,choose){
  const rail=node("div","","pair-rail"),heading=node("div","","pair-source"),title=node("strong",(tr("studio.frame")+" ")+name);
  const source=node("select"),label=node("label",tr("library.track")),details=node("div","","pair-details");
  const frameName=node("b"),position=node("b");
  source.id="pairLayer"+name;label.htmlFor=source.id;
  source.setAttribute("aria-label",(tr("inspection.frame_track")+" ")+name);
  const layerTip={title:(tr("inspection.frame_track")+" ")+name,items:[
    {title:tr("comparison_view.image_2"),text:tr("inspection.cell_content_before_modifiers")},
    {title:tr("comparison_view.processing_2"),text:tr("inspection.image_with_track_edits")},
    {title:tr("comparison_view.visible_portion_2"),text:tr("inspection.what_remains_after_masking_opacity_and_occlusion")},
    {title:tr("timeline.edit"),text:tr("inspection.combined_result_of_all_tracks")}
  ]};
  setTip(label,layerTip);setTip(source,layerTip);
  const repeat=node("select");
  repeat.setAttribute("aria-label",(tr("inspection.output_position")+" ")+name);
  repeat.dataset.tip=tr("inspection.this_image_appears_several_times_each_occurrence");
  title.append(repeat);
  title.dataset.tipTitle=(tr("studio.frame")+" ")+name;
  title.dataset.tip=name==="A"?tr("inspection.first_frame_motion_and_alignment_maps_use"):tr("inspection.second_frame_the_direct_rgb_difference_uses");
  const caption=node("span",tr("studio.name")),place=node("span",tr("inspection.timeline_position"));
  caption.dataset.tipTitle=frameName.dataset.tipTitle=tr("studio.name");
  place.dataset.tipTitle=position.dataset.tipTitle=tr("inspection.timeline_position");
  caption.dataset.tip=frameName.dataset.tip=tr("inspection.frame_label_within_the_source_clip_a");
  place.dataset.tip=position.dataset.tip=tr("inspection.position_on_the_project_timeline_including_skipped");
  details.append(caption,frameName,place,position);
  rail.setAttribute("role","group");rail.setAttribute("aria-label",(tr("inspection.timeline")+" ")+name);
  heading.append(title,label,source,details);
  el("pair"+name).replaceChildren(heading,rail);
  const items=options.map(text=>({title:text,tip:(tr("studio.frame")+" ")+name+" / "+text,label:text.split(" / ")[0]}));
  const strip=filmstrip(rail,rail,items,choose,(index,value)=>{
    const p=value&&resolve(index,value);
    return {url:p&&pairImageUrl(p,96),hidden:timelineExposure(index)<0};
  });
  bindFilmstripPan(rail);
  function select(index,layer,output){
    const outputs=mode==="after"?drawingOutputs(index):[];
    repeat.hidden=outputs.length<2||layer==="raw"||layer.startsWith("cell:");
    repeat.replaceChildren(...outputs.map(n=>new Option((tr("inspection.output")+" ")+(n+1),n)));
    repeat.value=output;
    repeat.onchange=()=>choose(index,layer,+repeat.value);
    frameName.textContent=items[index].label;
    position.textContent=index+1;
    source.onchange=()=>choose(index,source.value);
    strip.select(index,layer);
  }
  return {...strip,source,select};
}
function nearestAvailable(at,count,hasFrame){
  for(let distance=1;distance<count;distance++){
    for(const i of [at-distance,at+distance])if(i>=0&&i<count&&hasFrame(i))return i;
  }
  return null;
}
