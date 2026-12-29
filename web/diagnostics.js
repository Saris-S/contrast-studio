"use strict";

let reviewReport=null,reviewKey="",reviewRequest=0;
const reviewTypes={motion:tr("diagnostics.motion_prediction"),brighter:tr("diagnostics.brightening"),darker:tr("diagnostics.darkening"),chroma:tr("compare.chroma"),edges:tr("compare.edges"),residual:tr("compare.rgb_residual"),delta:tr("compare.rgb_difference")};
function syncReview(){
  const key=analysisContextKey();
  if(key===reviewKey)return;
  if(scene!==qcData?.project){reviewFilter="";activeGrade="";findingFilter="all";findingPage=0;}
  reviewKey=key;reviewRequest++;reviewReport=null;qcData=null;qcByOutput.clear();qcFindings.clear();
  qcSummary();qcMethods();
  const disabled=mode!=="after"||!sequence.length||!!trial||!!disabledGroups.size||!!timingDraft?.dirty;
  el("reviewRun").disabled=disabled;
  el("openPixelAudit").disabled=disabled;
  el("analysisScope").textContent=(tr("diagnostics.version")+" ")+state.revision+" / "+(el("reviewLoop").checked?tr("diagnostics.loop_enabled"):tr("diagnostics.loop_disabled"));
  if(disabled)el("reviewStatus").textContent=tr("diagnostics.return_to_the_saved_edit");
  else loadQuality(false);
}
async function loadQuality(run){
  const id=++reviewRequest,status=el("reviewStatus"),project=scene,rev=state.revision;
  const loop=+el("reviewLoop").checked,scope=exportScope();
  el("reviewRun").disabled=run;
  status.textContent=run?tr("diagnostics.checking_the_edit_and_preparing_graphs"):tr("diagnostics.loading_assessments");
  try{
    const path=run?"/api/review-spots":"/api/quality";
    const payload=await get(path+"?"+new URLSearchParams({project,rev,full:1,loop,...scope}));
    if(id!==reviewRequest||scene!==project||rev!==state.revision)return;
    if(scope.clip!==exportScope().clip)return loadQuality(false);
    const {report,...quality}=run?payload.quality:payload;
    const data=run?payload:report;
    qcData=quality;
    qcByOutput=new Map(quality.frames.map(row=>[row.number,row]));
    if(data){
      reviewReport={...data,project,rev,quality};
      if(data.traces){
        ++traceRequest;
        if(editorPrefs.getItem("traceRun")===null)el("traceRun").checked=true;
        traceData=data.traces;
        traceKey=analysisContextKey();
        el("traceState").textContent=(tr("diagnostics.from_the_full_review")+" ")+traceData.length+(" "+tr("diagnostics.frames"));
        paintTraces();
      }
      status.textContent=(tr("diagnostics.transitions")+" ")+data.rows.length+(tr("diagnostics.to_review")+" ")+data.issues.length+".";
      status.dataset.tip=noiseSummary(data.denoise);
    }else{
      status.textContent=tr("diagnostics.this_version_has_not_been_checked_yet");
      delete status.dataset.tip;
      requestTraces();
    }
    qcIssues();qcMethods();qcSummary();
    if(vision)decorate();else{renderMotionTracks();verdict();}
  }catch(err){if(id===reviewRequest)status.textContent=err.message;}
  finally{if(id===reviewRequest)el("reviewRun").disabled=false;}
}
function reviewedPixels(project,rev,loop,percent){
  const context=reviewReport?.context,info=reviewReport?.pixelAudit;
  if(!info||context?.project!==project||context.revision!==rev||context.loop!==loop||info.threshold!==percent)return null;
  return {...info,pairs:reviewReport.rows.map(r=>r.pixel)};
}
function reviewText(kind,r){
  if(!r)return tr("diagnostics.no_local_findings");
  const [x,y,w,h]=r.box;
  const at="X "+x+", Y "+y+(tr("diagnostics.region")+" ")+w+" × "+h;
  const vec=xy=>xy.map(n=>n.toLocaleString(studioConfig.language)).join(" / ");
  if(kind==="motion")return (tr("diagnostics.shift_x_y_px_prediction")+" ")+vec(r.predicted)+("\n"+tr("diagnostics.lk_measurement")+" ")+vec(r.measured)+"\n"+at;
  if(kind==="edges")return (tr("diagnostics.edge_changes")+" ")+r.pixels+(" "+tr("diagnostics.px_on_the_map")+"\n")+at;
  const unit=kind==="chroma"?(" "+tr("diagnostics.in_lab_a_b")):(" "+tr("diagnostics.out_of_255"));
  return (tr("diagnostics.mean_difference")+" ")+r.value.toLocaleString(studioConfig.language)+unit+"\n"+at;
}
function reviewItemsFor(filter){
  const data=reviewReport;
  if(filter==="top")return data.issues;
  if(filter==="textureMissing")return data.rows.flatMap((r,index)=>r.pixel?.texture?.similarity===null?[{index,reasons:["texture"]}]:[]);
  if(filter==="importance")return data.rows.flatMap((r,index)=>r.metrics?.importance!=null?[{index,reasons:["importance"]}]:[])
    .sort((a,b)=>data.rows[b.index].metrics.importance-data.rows[a.index].metrics.importance);
  const defs=Object.values(qcData.methods).find(group=>group[filter])[filter].slice(1);
  const items=data.issues.flatMap(item=>{
    const reasons=item.reasons.filter(k=>defs.includes(k));
    return reasons.length?[{index:item.index,reasons}]:[];
  });
  if(filter==="texture")items.sort((a,b)=>data.rows[b.index].pixel.texture.score-data.rows[a.index].pixel.texture.score);
  return items;
}
function listReview(count=6,focus=null){
  const data=reviewReport;
  if(!data)return;
  const list=el("reviewItems"),filter=reviewFilter;
  const label=n=>qcLabel(n).split((" "+tr("comparison_view.symbol")))[0];
  const items=reviewItemsFor(filter).slice();
  if(focus)items.sort((a,b)=>Number(data.rows[b.index].to===focus)-Number(data.rows[a.index].to===focus));
  const texture=data.pixelAudit?.texture;
  const missing=filter==="textureMissing";
  list.replaceChildren();
  if(filter==="texture"||missing){
    const info=node("small",texture?
      (tr("diagnostics.similarity_measured_on")+" ")+texture.measured+(" "+tr("diagnostics.of")+" ")+data.rows.length+(" "+tr("diagnostics.transitions_jumps")+" ")+texture.shortlist.length+".":
      tr("diagnostics.comparison_needs_two_visible_frames"));
    info.dataset.tip=tr("diagnostics.fine_detail_is_compared_in_still_regions");
    list.append(info);
  }
  for(const {index,reasons} of items.slice(0,count)){
    const r=data.rows[index],card=node("article","");
    const blocks=reasons.includes("texture")?r.pixel.texture:null;
    const coverage=blocks?(tr("diagnostics.stable_blocks")+" ")+blocks.blocks+(" "+tr("diagnostics.of")+" ")+texture.totalBlocks:(tr("diagnostics.dis_coverage")+" ")+r.coverage+"%";
    card.append(node("strong",label(r.from)+" → "+label(r.to)),
      node("small",(tr("comparison_view.symbol_2")+" ")+r.from+" → "+r.to+" / "+coverage));
    if(r.seam){
      if(r.geometry.reliable&&!reasons?.includes("geometry"))card.append(node("small",reviewReason("geometry",r)));
      if(!r.geometry.reliable)card.append(node("small",tr("diagnostics.too_few_points_to_measure_geometry")));
      const tile=r.sectors?.[0];
      if(tile)card.append(node("small",(tr("diagnostics.largest_brightness_shift_within_a_sector")+" ")+tile.jump_pct+"%"));
    }
    for(const k of reasons){
      const spot=r.regions[k];
      const reason=node("p",reviewReason(k,r));
      if(k==="texture")reason.dataset.tip=(tr("diagnostics.similarity_is_compared_with_the_median_of")+" ")+texture.requiredBlocks+".";
      card.append(reason);
      if(spot){
        const rect=spot.box.map((v,i)=>v/(i%2?data.height:data.width));
        const replay=action(tr("diagnostics.region_replay"),()=>openAuditedRegion(scene,state.revision,r.to,rect,false,true,data.loop));
        replay.dataset.tip=tr("diagnostics.zoom_in_on_the_change_and_replay");
        card.append(replay);
      }
      if(filter!=="textureMissing"){
        const prior=qcData.findings.find(f=>f.to===r.to&&f.from===r.from&&f.kind===k);
        qcNote(card,prior);
        card.append(qcForm({from:r.from,to:r.to,kind:k},prior,qcData.statuses));
      }
    }
    card.append(action(tr("review.go_to_timeline"),()=>jumpOutput(r.to-1)),action(tr("diagnostics.compare"),()=>{
      const pair=[r.from,r.to].map(n=>({index:outputColumn(n-1),value:"result",output:n-1}));
      openFramePair(pair[1].index,pair);
    }));
    list.append(card);
  }
  if(!items.length&&filter!=="texture")list.append(node("p",tr("diagnostics.no_findings_match_this_filter")));
  el("reviewMore").hidden=count>=items.length;
  el("reviewMore").onclick=()=>listReview(count+6,focus);
}
function bindReview(){
  el("reviewCompare").onclick=()=>el("compareFrames").click();
  el("reviewRun").onclick=()=>loadQuality(true);
  el("reviewExport").onclick=()=>{
    if(!reviewReport)return;
    const link=node("a","");
    link.download="review-"+scene+"-"+state.revision+".json";
    link.href=URL.createObjectURL(new Blob([JSON.stringify(reviewReport,null,2)],{type:"application/json"}));
    link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  };
}

const traceDefs=[
  [tr("compare.brightness"),"#ffd286",tr("diagnostics.mean_frame_brightness_from_0_to_255")," / 255"],
  [tr("markers.color"),"#c7a6ff",tr("diagnostics.change_in_mean_color_on_the_a")," Lab",true],
  [tr("compare.motion"),"#70deca",tr("diagnostics.95th_percentile_of_farneback_flow_length_measured"),(" "+tr("diagnostics.px_frame")),true],
  [tr("diagnostics.contrast"),"#f5a67c",tr("diagnostics.spread_of_brightness_across_the_frame"),(" "+tr("diagnostics.out_of_255"))],
  [tr("diagnostics.sharpness"),"#9ab9ff",tr("diagnostics.laplacian_variance_at_up_to_240_px"),""],
  [tr("diagnostics.texture"),"#c9dc81",tr("diagnostics.similarity_of_fine_details_in_stable_regions"),"",true]
];
let traceKey="",traceData=null,traceRequest=0;
function analysisContextKey(){
  return JSON.stringify([scene,state.revision,el("reviewLoop").checked,mode,!!trial,disabledGroups.size,!!timingDraft?.dirty]);
}
function syncTraces(){
  syncProjectNoise();
  syncReview();
  const key=analysisContextKey();
  if(traceKey===key)return;
  ++traceRequest;
  traceKey=key;
  traceData=null;
  traceView=null;tracePointer=null;
  el("tracePanel").hidden=el("traceLabels").hidden=true;
  el("traceRun").disabled=el("openPixelAudit").disabled;
  el("traceState").textContent=el("traceRun").disabled?tr("diagnostics.return_to_the_saved_edit_2"):"";
}
let traceView=null,tracePointer=null;
function traceReading(rows,index,column,loop){
  const value=rows[index]?.[column];
  if(value==null)return ["-",""];
  const prev=index===0&&loop&&rows.length>1?rows.at(-1):rows[index-1];
  const before=prev?.[column];
  return [traceNumber(value),before==null?"":traceDelta(before,value)];
}
// Try both sides of each marker before shifting a column away from its marker.
function tracePositions(width,x,y,a,b){
  const clamp=(left,size)=>Math.max(3,Math.min(left,width-size-3));
  const options=(at,size)=>[at+9,at-size-9].filter(v=>v>=3&&v+size<=width-3);
  const preferred=(at,size)=>options(at,size)[0]??clamp(at+9,size);
  const fixed=x==null?[]:options(x,a).reverse();
  if(y==null)return [x==null?null:fixed[0]??preferred(x,a),null];
  if(x==null||width<a+b+10)return [null,preferred(y,b)];
  for(const p of fixed){
    for(const h of options(y,b)){
      if((p+a+4<=h||h+b+4<=p)&&(y<p||y>p+a)&&(x<h||x>h+b))return [p,h];
    }
  }
  // At a viewport edge both readouts may have to sit on the same side.
  const h=preferred(y,b);
  if(h+b+4+a<=width-3)return [h+b+4,h];
  if(h-a-4>=3)return [h-a-4,h];
  return x<y?[3,a+7]:[width-a-3,width-a-b-7];
}
function metricReading(){
  const row=node("div","","metric-reading"),value=node("b"),delta=node("small");
  row.append(value,delta);
  return {row,update(text,diff){
    value.textContent=text;
    delta.textContent=diff;
    delta.dataset.sign=diff.startsWith("+")?"plus":diff.startsWith("-")?"minus":"";
  }};
}
function traceColumn(panel,lines,role){
  const box=node("div","","trace-readings "+role);
  const fields=lines.map(({color})=>{
    const field=metricReading();
    field.row.style.color=color;
    box.append(field.row);
    return field;
  });
  panel.append(box);
  let last=null,lastJoin=false;
  return {box,update(index,rows,loop,join){
    if(last===index&&lastJoin===join)return;
    last=index;lastJoin=join;
    fields.forEach((field,j)=>{
      const [v,d]=traceReading(rows,index,lines[j].column,loop);
      field.update(join&&v!=="-"?"↦ "+v:v,d);
    });
  }};
}
function traceCursor(index){
  if(!traceData||!traceView||traceView.panel.hidden)return;
  const {panel,positions,rows,loop,pinned,hover,badges}=traceView;
  const bounds=panel.getBoundingClientRect(),width=strip.clientWidth;
  const step=bounds.width/track.childElementCount,start=strip.scrollLeft;
  const center=i=>(i+.5)*step-start;
  const x=center(index);
  const fixed=index>=0&&x>=0&&x<=width?x:null;
  const local=tracePointer==null?-1:tracePointer-bounds.left-start;
  const over=local>=0&&local<width?Math.floor((local+start)/step):-1;
  const moving=over>=0&&over!==index?center(over):null;
  panel.style.setProperty("--playhead",fixed==null?"-10px":(x+start)+"px");
  panel.style.setProperty("--hover",moving==null?"-10px":(moving+start)+"px");
  if(fixed!=null)pinned.update(positions.get(index),rows,loop,false);
  if(moving!=null){
    const sample=positions.get(over);
    hover.update(sample??traceView.gaps.get(over),rows,loop,sample==null);
  }
  const a=pinned.box.offsetWidth,b=hover.box.offsetWidth;
  const [p,h]=tracePositions(width,fixed,moving,a,b);
  const place=(box,left)=>{
    box.style.visibility=left==null?"hidden":"visible";
    if(left!=null)box.style.left=(left+start)+"px";
  };
  place(pinned.box,p);place(hover.box,h);
  for(const {badge,left,right} of badges){
    const covers=(pos,size)=>pos!=null&&left<start+pos+size+3&&right>start+pos-3;
    badge.classList.toggle("trace-covered",covers(p,a)||covers(h,b));
  }
}
// Consecutive rendered frames can straddle a cut. A missing measurement
// instead ends the series, even if the next frame is in the same clip.
function traceSegments(rows,column,segmentAt){
  const paths={solid:[],joins:[]},ends=new Set(),points=new Map();
  let prev=null;
  for(const row of rows){
    const i=row[0],value=row[column];
    if(value==null){
      if(prev!=null)ends.add(prev);
      prev=null;
      continue;
    }
    points.set(i,value);
    if(prev==null)ends.add(i);
    else if(i!==prev+1||segmentAt(i)!==segmentAt(prev)){
      ends.add(prev);ends.add(i);
      paths.joins.push([prev,i]);
    }else{
      const run=paths.solid.at(-1);
      if(run?.at(-1)===prev)run.push(i);
      else paths.solid.push([prev,i]);
    }
    prev=i;
  }
  if(prev!=null)ends.add(prev);
  return {paths,ends,points};
}
const traceFormat=new Intl.NumberFormat(studioConfig.language,{maximumFractionDigits:3});
function traceNumber(v){return traceFormat.format(v);}
function traceDelta(a,b){
  const delta=Number((b-a).toFixed(3));
  return (delta>0?"+":"")+traceNumber(delta);
}
function traceJoinText(a,b,pair){
  return pair?traceNumber(b):"Δ "+traceDelta(a,b);
}
function traceJoinLeft(a,b,width,min,max){
  const left=(a+b-width)/2;
  return left>=min&&left+width<=max?left:null;
}
function layoutTraceJoins(){
  const panel=el("tracePanel");
  if(panel.hidden)return;
  const step=panel.clientWidth/track.childElementCount;
  const badges=[...panel.querySelectorAll(".trace-join-value")].filter(b=>b instanceof HTMLElement);
  const widths=badges.map(b=>b.offsetWidth);
  traceView.badges=[];
  panel.style.setProperty("--trace-viewport",Math.max(0,strip.clientWidth-6)+"px");
  badges.forEach((badge,j)=>{
    const {from,to,prev,next}=badge.dataset;
    const x=i=>(Number(i)+.5)*step;
    const left=traceJoinLeft(x(from),x(to),widths[j],x(prev)+5,x(next)-5);
    badge.style.visibility=left==null?"hidden":"visible";
    if(left!=null){
      badge.style.left=left+"px";
      traceView.badges.push({badge,left,right:left+widths[j]});
    }
  });
  traceCursor(selectedOutput);
}
function paintTraces(){
  const panel=el("tracePanel"),labels=el("traceLabels"),count=track.childElementCount;
  if(!traceData||!count||!el("traceRun").checked){
    panel.hidden=labels.hidden=true;
    traceView=null;tracePointer=null;
    return;
  }
  panel.replaceChildren();labels.replaceChildren();
  const lines=[],positions=new Map(),gaps=new Map();
  traceData.forEach(([i],j)=>{
    positions.set(i,j);
    if(j)for(let pos=traceData[j-1][0]+1;pos<i;pos++)gaps.set(pos,j);
  });
  const showJoins=control("traceJoinValues",HTMLInputElement).checked;
  const segmentAt=i=>assemblyCells[i]?.seg??track.children[i]?.getAttribute("data-slot");
  for(const [k,[name,color,help,unit,pair]] of traceDefs.entries()){
    if(!el("trace"+k).checked)continue;
    const {points,paths,ends}=traceSegments(traceData,k+1,segmentAt);
    if(!points.size)continue;
    const low=Math.min(...points.values()),high=Math.max(...points.values());
    const line=node("div","","trace-line");
    line.style.color=color;
    line.dataset.trace=k;
    const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.setAttribute("viewBox","0 0 "+count+" 40");
    svg.setAttribute("preserveAspectRatio","none");
    const y=i=>high===low?20:32-24*(points.get(i)-low)/(high-low);
    for(const [type,runs] of Object.entries(paths)){
      if(!runs.length)continue;
      const path=document.createElementNS(svg.namespaceURI,"path");
      path.setAttribute("class","trace-"+type);
      path.setAttribute("d",runs.map(run=>run.map((i,j)=>(j?"L":"M")+(i+.5)+" "+y(i)).join(" ")).join(" "));
      svg.append(path);
    }
    line.append(svg);
    for(const i of ends){
      const dot=node("i","","trace-dot");
      dot.dataset.index=i;
      dot.style.left=(i+.5)*100/count+"%";
      dot.style.top=y(i)*2.5+"%";
      line.append(dot);
    }
    lines.push({column:k+1,color});
    if(showJoins){
      const midpoint=([a,b])=>(a+b)/2;
      for(const [j,join] of paths.joins.entries()){
        const [a,b]=join;
        const badge=node("span",traceJoinText(points.get(a),points.get(b),pair),"trace-join-value");
        badge.style.setProperty("--join-y",(y(a)+y(b))*1.25+"%");
        // Reserve half the distance to the adjacent label on each side.
        const prev=j?(midpoint(paths.joins[j-1])+midpoint(join))/2:-.5;
        const next=j+1<paths.joins.length?(midpoint(join)+midpoint(paths.joins[j+1]))/2:count-.5;
        Object.assign(badge.dataset,{from:a,to:b,prev,next});
        line.append(badge);
      }
    }
    const label=node("span",name);
    label.style.color=color;label.tabIndex=0;
    setTip(label,{title:name,color,text:help,fields:[
      [tr("diagnostics.range"),traceNumber(low)+" … "+traceNumber(high)+unit],
      [tr("diagnostics.second_value"),tr("diagnostics.change_since_the_previous_visible_frame")],
      ["↦",tr("diagnostics.measurement_after_hidden_positions")],
      [tr("diagnostics.dashed_line"),tr("diagnostics.join_or_transition_over_hidden_positions")],
      [tr("diagnostics.gap"),tr("diagnostics.no_measurement")]
    ],footer:tr("diagnostics.hold_the_left_mouse_button_to_hide")});
    labels.append(label);
    panel.append(line);
  }
  panel.hidden=labels.hidden=!lines.length;
  if(panel.hidden)return;
  traceView={panel,rows:traceData,positions,gaps,loop:el("reviewLoop").matches(":checked"),badges:[],
    pinned:traceColumn(panel,lines,"trace-pinned"),hover:traceColumn(panel,lines,"trace-hover")};
  layoutTraceJoins();
}
function bindTraces(){
  const panel=node("div");panel.id="tracePanel";panel.hidden=true;
  el("groupTrack").before(panel);
  panel.onpointermove=event=>{tracePointer=event.clientX;traceCursor(selectedOutput);};
  panel.onpointerleave=()=>{tracePointer=null;traceCursor(selectedOutput);};
  panel.onclick=event=>jumpOutput(frameAtPointer(event.clientX));
  strip.addEventListener("scroll",()=>traceCursor(selectedOutput));
  const labels=node("div");labels.id="traceLabels";labels.hidden=true;
  el("metricLabels").before(labels);
  el("linkSource").onchange=()=>{el("linkFull").checked=false;renderInstanceLinks();};
  for(const [id,op] of [["linkAdd","link_instances"],["linkUpdate","sync_instances"],["linkDetach","unlink_instances"]]){
    el(id).onclick=()=>applyLinks(op);
  }
  traceDefs.forEach(([title,color,help],k)=>{
    const label=node("label"),box=node("input");
    box.type="checkbox";box.id="trace"+k;box.checked=true;
    label.style.color=color;setTip(label,{title,color,text:help});
    box.checked=editorPrefs.getItem(box.id)!=="off";
    box.onchange=()=>{editorPrefs.setItem(box.id,box.checked?"on":"off");paintTraces();};
    label.append(box,title);el("traceChoices").append(label);
  });
  bindReview();
  bindProjectNoise();
}
async function requestTraces(){
  if(traceData||!el("traceRun").checked){paintTraces();return;}
  if(el("traceRun").disabled)return;
  const id=++traceRequest,status=el("traceState");
  status.textContent=tr("diagnostics.calculating_graphs");
  try{
    const rows=await get("/api/traces?"+new URLSearchParams({project:scene,media_rev:state.media_revision,loop:+el("reviewLoop").checked}));
    if(id!==traceRequest)return;
    traceData=rows;
    status.textContent=(tr("diagnostics.frames_2")+" ")+rows.length;
    paintTraces();
  }catch(err){if(id===traceRequest)status.textContent=err.message;}
}
