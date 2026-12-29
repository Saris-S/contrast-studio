"use strict";

// Field identity is shared by the bracket, draft editor and parameter menu.
function curveFields(d){
  const fields=state.effect_schema.types[d.kind].fields;
  const rows=d.keys[0].values.map((_,i)=>{
    const [name,min,max,base,unit]=fields[i];
    return {i,name,min,max,base,unit,lane:numericLane(d.keys,i)};
  });
  const layers=maskLayers(d.options);
  for(const [maskIndex,o] of layers.entries()){
    if(o.mask.points.length<3||d.config?.projectPreset)continue;
    const suffix=maskIndex?"/"+maskIndex:"",label=layers.length>1?" "+(maskIndex+1):"";
    rows.push({i:"shape_keys"+suffix,maskIndex,name:tr("modifier.contour")+label,lane:o.shape_keys??[{at:0,ease:"linear"}],discrete:true});
    rows.push({i:"feather_keys"+suffix,maskIndex,name:tr("modifier.feather")+label,min:0,max:128,base:0,unit:" px",
      lane:o.feather_keys??[{at:0,ease:"linear",values:[o.mask.feather??0]}]});
  }
  return rows;
}
function visibleCurveFields(d){
  const rows=curveFields(d);
  return d.kind==="denoise"?rows.filter(row=>noiseInputActive(row.i,d.options?.method??"anchor")):rows;
}
function curveRange(row){
  if(row.discrete)return [0,1];
  if(row.min===0&&row.max===100)return [0,100];
  let low=Infinity,high=-Infinity;
  for(const k of row.lane){low=Math.min(low,k.values[0]);high=Math.max(high,k.values[0]);}
  const pad=Math.max((high-low)*.12,.5);
  return [Math.max(row.min,low-pad),Math.min(row.max,high+pad)];
}
// x is a frame centre. A hold has a vertical edge at the destination key.
function curvePath(lane,start,end,y){
  const point=(at,v)=>(at-start+.5)+","+y(v);
  let path="M"+point(start,sampleChannel(lane,start)[0]);
  for(let i=1;i<lane.length;i++){
    const a=lane[i-1],b=lane[i],left=Math.max(a.at,start),right=Math.min(b.at,end);
    if(right<=left)continue;
    const v=a.values[0],w=b.values[0];
    if(a.ease==="hold")path+=" L"+point(right,v);
    const n=["hold","linear"].includes(a.ease)?1:32;
    for(let j=1;j<=n;j++){
      const at=left+(right-left)*j/n;
      path+=" L"+point(at,at===b.at?w:v+(w-v)*tween(a.ease,(at-a.at)/(b.at-a.at)));
    }
  }
  if(end>lane.at(-1).at)path+=" L"+point(end,lane.at(-1).values[0]);
  return path;
}
const curveRowHeight=66;
// The labels use the first clear space on the guide, leaving frame centres intact.
function curveLabelOffset(points,width,height,labelWidth){
  let x=0;
  for(const dot of points){
    const y=parseFloat(dot.style.top)/100;
    if(Math.abs(y-.5)*height>12)continue;
    const center=parseFloat(dot.style.left)*width/100;
    if(center-8>=x+3+labelWidth)break;
    x=center+7;
  }
  return x+labelWidth+7<=width?x:0;
}
function curveScale(graph,row,low,high,points){
  if(row.discrete)return;
  const tick=(value,position)=>node("span",traceNumber(value)+row.unit,"key-bound "+position);
  const midline=node("div","","key-midline"),middle=tick((low+high)/2,"middle");
  midline.append(middle,node("i","","key-guide"));
  graph.prepend(tick(high,"high"),midline,tick(low,"low"));
  new ResizeObserver(([entry])=>{
    const {width,height}=entry.contentRect;
    if(!width)return;
    const offset=curveLabelOffset(points,width,height,middle.offsetWidth);
    midline.style.setProperty("--gap-start",offset+"px");
  }).observe(graph);
}

// Adjacent keys share the area halfway between their centres, including the space above and below.
function nearestCurvePoint(points,percent){
  let lo=0,hi=points.length-1;
  while(lo<hi){
    const i=(lo+hi)>>1;
    const split=(parseFloat(points[i].style.left)+parseFloat(points[i+1].style.left))/2;
    if(percent<split)hi=i;
    else lo=i+1;
  }
  return points[lo];
}

// Keep the readout in the top layer so narrow brackets and scrollports never clip it.
let liveCurve=null,activeCurvePoint=null;
function highlightCurvePoint(next){
  if(next===activeCurvePoint)return;
  activeCurvePoint?.classList.remove("key-near");
  next?.classList.add("key-near");
  activeCurvePoint=next;
}
function hideCurveReading(){
  highlightCurvePoint(null);
  if(!liveCurve)return;
  if(liveCurve.matches(":popover-open"))liveCurve.hidePopover();
  liveCurve=null;
}
function curveReading(plot,row,atPointer,points){
  plot.dataset.reading="";
  const box=node("div","","curve-reading");
  box.popover="manual";
  const details=node("span","","curve-info"),field=metricReading();
  box.append(details,field.row);
  plot.append(box);
  const close=()=>{if(liveCurve===box)hideCurveReading();};
  let last=null;
  function show(at,x,y,point){
    if(last!==at){
      const index=row.lane.findLastIndex(k=>k.at<=at);
      const key=row.lane[index],end=index===row.lane.length-1;
      const mode=end?"":state.effect_schema.easing[key.ease];
      const removed=plot.querySelector('.key-removed[data-at="'+at+'"]');
      details.textContent=[row.name,removed?tr("key_graphs.removed"):mode].filter(Boolean).join(" / ");
      if(row.discrete)field.update(at===key.at?tr("key_graphs.shape_key"):end?tr("key_graphs.preserve_shape"):tr("key_graphs.between_keys"),"");
      else{
        const value=sampleChannel(row.lane,at)[0];
        const diff=at?traceDelta(sampleChannel(row.lane,at-1)[0],value):"";
        field.update(traceNumber(value)+row.unit,diff?diff+(row.unit==="%"?(" "+tr("key_graphs.pp")):row.unit):"");
      }
      last=at;
    }
    if(liveCurve!==box){
      hideCurveReading();closeTip();
      box.showPopover();liveCurve=box;
    }
    highlightCurvePoint(point);
    const w=box.offsetWidth,h=box.offsetHeight;
    box.style.left=Math.max(5,Math.min(x+12,innerWidth-w-5))+"px";
    box.style.top=(y-h>14?y-h-12:y+16)+"px";
  }
  plot.onpointerenter=plot.onpointermove=e=>{
    if(e.buttons||e.pointerType==="touch"){close();return;}
    const dot=e.target.closest(".key-point");
    const rect=plot.getBoundingClientRect();
    const nearest=dot??nearestCurvePoint(points,100*(e.clientX-rect.left)/rect.width);
    show(dot?+dot.dataset.at:atPointer(e,rect),e.clientX,e.clientY,nearest);
  };
  plot.addEventListener("focusin",e=>{
    if(!e.target.matches(".key-point:focus-visible"))return;
    const rect=e.target.getBoundingClientRect();
    show(+e.target.dataset.at,rect.right,rect.top,e.target);
  });
  plot.addEventListener("focusout",close);
  plot.onpointerleave=plot.onpointerdown=close;
}
function curvePlot(row,start,end,positions,open,editable=false){
  const plot=node("div","","key-plot"),count=end-start+1;
  const [low,high]=curveRange(row);
  const x=at=>100*(at-start+.5)/count+"%";
  const y=v=>row.discrete?50:100*(high-v)/(high-low);
  const describe=(at,v)=>outputFrame(positions[at]).label+" / "+row.name+
    (row.discrete?"":" "+fxNum(v)+row.unit);
  const atPointer=(e,rect=plot.getBoundingClientRect())=>{
    return start+railFrameAt(e.clientX,rect,count);
  };
  const graph=node("div","","key-graph");
  plot.append(graph);
  const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
  svg.setAttribute("viewBox","0 0 "+count+" 100");
  svg.setAttribute("preserveAspectRatio","none");
  const addPath=(lane,cls)=>{
    const path=document.createElementNS(svg.namespaceURI,"path");
    path.setAttribute("class",cls);
    path.setAttribute("d",curvePath(lane,start,end,y));
    svg.append(path);
    return path;
  };
  graph.append(svg);
  const line=row.discrete?null:addPath(row.lane,"key-line");
  if(editable&&fx.plan)addPath(numericLane(fx.plan.keys,row.i),"key-proposal");
  const label=node("span",row.name,"key-name");
  plot.append(label);
  const points=[];
  plot.classList.toggle("key-discrete",!!row.discrete);
  if(editable){
    plot.oncontextmenu=e=>openEffectMenu(e,atPointer(e),row.i);
    plot.ondblclick=e=>{
      if(fx.pending||e.target.closest("button"))return;
      const at=atPointer(e);
      if(!row.lane.some(k=>k.at===at)){fxSeek(at);togglePose(row.i);}
    };
  }
  if(!editable)plot.onclick=e=>{e.stopPropagation();if(!e.target.closest("button"))open(atPointer(e));};
  const kept=editable&&fx.plan?new Set(numericLane(fx.plan.keys,row.i).map(k=>k.at)):null;
  for(const [index,k] of row.lane.entries()){
    if(k.at<start||k.at>end)continue;
    const value=k.values?.[0],dot=action("",()=>{
      if(!editable||row.discrete)return open(k.at);
      const input=el("fxList").querySelector('[data-at="'+k.at+'"] input');
      if(!input)return open(k.at);
      hideCurveReading();
      el("fxCurveTools").scrollIntoView({block:"nearest"});
      input.scrollIntoView({block:"nearest"});
      input.focus({preventScroll:true});
      input.select();
    });
    dot.className="key-point";dot.dataset.at=k.at;
    if(kept&&!kept.has(k.at))dot.classList.add("key-removed");
    dot.style.left=x(k.at);dot.style.top=y(value)+"%";
    const caption=describe(k.at,value)+(index+1<row.lane.length?" / "+state.effect_schema.easing[k.ease]:"");
    dot.setAttribute("aria-label",caption);
    if(editable)dot.setAttribute("aria-description",row.discrete?
      tr("key_graphs.drag_to_move_in_time_right_click"):
      tr("key_graphs.click_to_enter_an_exact_value_drag"));
    if(editable)bindCurvePoint(dot,row,index,graph,line,{x,y,low,high,end,describe,label});
    points.push(dot);
    graph.append(dot);
  }
  curveScale(graph,row,low,high,points);
  curveReading(plot,row,atPointer,points);
  return plot;
}
function changingCurve(row){
  return row.lane.length>1&&(row.discrete||row.lane.some(k=>k.values[0]!==row.lane[0].values[0]));
}
// Hidden groups should not build SVGs or allocate controls until first shown.
const pendingCurves=new WeakMap();
function bracketCurves(brace,g,id,positions,start,end){
  const rows=visibleCurveFields(g).filter(changingCurve);
  if(!rows.length)return;
  const box=node("div","","bracket-curves");
  box.style.setProperty("--curve-height",curveRowHeight+"px");
  for(const row of rows){
    box.append(curvePlot(row,start,end,positions,at=>openEffect(g.kind,id,at,{field:row.i,maskIndex:row.maskIndex})));
  }
  brace.append(box);
  brace.dataset.graphRows=String(rows.length);
}
function moveCurvePoint(row,from,at,value){
  if(typeof row.i==="number"){
    const values=[...sampleNumbers(fx.keys,at)],key=fx.keys.find(k=>k.at===from);
    const mode=key.eases?.[row.i]??key.ease;
    if(at!==from){
      key.fields=numericFields(key).filter(i=>i!==row.i);
      if(key.eases)delete key.eases[row.i];
      if(!key.fields.length)fx.keys.splice(fx.keys.indexOf(key),1);
    }
    values[row.i]=value;
    writeNumbers(fx.keys,at,values,[row.i]);
    const target=fx.keys.find(k=>k.at===at);
    if((target.eases?.[row.i]??target.ease)!==mode)(target.eases??={})[row.i]=mode;
  }else if(row.discrete){
    maskLayers(fx.options)[row.maskIndex].shape_keys.find(k=>k.at===from).at=at;
  }else{
    const owner=maskLayers(fx.options)[row.maskIndex];
    if(from!==at)owner.feather_keys.find(k=>k.at===from).at=at;
    changeFeather(owner,at,value);
  }
  fx.at=at;
  updateEffect((tr("key_graphs.key")+" ")+row.name);
}
function bindCurvePoint(dot,row,index,graph,line,scale){
  const {x,y,low,high,end,describe,label}=scale;
  const key=row.lane[index],from=key.at,initial=key.values?.[0];
  let drag=null;
  dot.onpointerdown=e=>{
    if(e.button||fx.pending||fx.onPair||fx.tracking)return;
    stopEffect();
    dot.setPointerCapture(e.pointerId);
    drag={at:from,value:initial,x:e.clientX,y:e.clientY,rect:graph.getBoundingClientRect()};
  };
  dot.onpointermove=e=>{
    if(!drag)return;
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
    const left=index?row.lane[index-1].at+1:0,right=index?(row.lane[index+1]?.at??end+1)-1:0;
    drag.at=Math.min(right,Math.max(left,from+Math.round(dx*(end+1)/drag.rect.width)));
    if(!row.discrete){
      const v=initial-dy*(high-low)/drag.rect.height;
      const rounded=row.maskIndex!=null||fx.kind==="curves"||fx.kind==="denoise"?Math.round(v):fxNum(v);
      drag.value=Math.abs(dy)<2?initial:Math.max(low,Math.min(high,rounded));
      const lane=row.lane.slice();
      lane[index]={...key,at:drag.at,values:[drag.value]};
      line.setAttribute("d",curvePath(lane,0,end,y));
    }
    dot.style.left=x(drag.at);dot.style.top=y(drag.value)+"%";
    label.textContent=describe(drag.at,drag.value);
  };
  dot.onpointerup=()=>{
    if(!drag)return;
    const {at,value}=drag;drag=null;
    if(at!==from||value!==initial)moveCurvePoint(row,from,at,value);
  };
  dot.onpointercancel=()=>{drag=null;drawDraftCurve();};
}

function drawDraftCurve(){
  const plot=el("fxGraph"),field=control("fxCurveField",HTMLSelectElement);
  plot.replaceChildren();
  const enabled=fx.positions.length>1&&!fx.config.projectPreset&&(!fx.group||!!fx.entry);
  el("fxCurveTools").hidden=!enabled;
  const expanded=enabled&&fx.expanded;
  plot.hidden=!expanded;el("fxDots").hidden=expanded;
  control("fxExpanded",HTMLInputElement).checked=expanded;
  el("fxCurvePanel").hidden=!expanded;
  if(!enabled){el("fxList").replaceChildren();return;}
  const rows=visibleCurveFields(fx);
  const row=rows.find(c=>c.i===fx.field)??rows.find(changingCurve)??rows[0];
  if(row.i!==fx.field)control("fxTolerance",HTMLInputElement).value="0";
  fx.field=row.i;
  const kind=typeof row.i==="number"?fx.kind:"mask";
  el("fxAnimation").dataset.kind=kind;
  el("fxRail").dataset.kind=kind;
  el("fxKeysTitle").replaceChildren(modIcon(kind),tr("modifier.keyframes"));
  buildKeyList(row);
  field.replaceChildren(...rows.map(c=>option(String(c.i),c.name+" ("+c.lane.length+")")));
  field.value=String(row.i);
  if(!expanded)return;
  const canReduce=typeof row.i==="number"&&row.lane.length>=3;
  el("fxReduce").hidden=!canReduce;
  el("fxReduceUnit").textContent=row.unit||tr("key_graphs.units");
  el("fxUsePlan").hidden=!fx.plan||fx.plan.before===fx.plan.after;
  plot.append(curvePlot(row,0,fx.positions.length-1,fx.positions,fxSeek,true));
}
function resetCurvePlan(){
  fx.plan=null;
  fx.planRequest=null;
  el("fxPlanStatus").textContent="";
  control("fxPreviewPlan",HTMLButtonElement).disabled=false;
}
async function previewCurvePlan(){
  const input=control("fxTolerance",HTMLInputElement);
  if(!input.reportValidity())return;
  const token=fx.planRequest={};
  const status=el("fxPlanStatus");
  status.textContent=tr("key_graphs.checking_every_frame");
  control("fxPreviewPlan",HTMLButtonElement).disabled=true;
  try{
    const response=await fetch("/api/effect-samples",{method:"POST",
      headers:{"X-Contrast-Studio":"1","Content-Type":"application/json"},
      body:JSON.stringify({kind:fx.kind,keys:fx.keys,count:fx.positions.length,
        simplify:fx.field,tolerance:input.valueAsNumber})});
    const plan=await response.json();
    if(fx?.planRequest!==token)return;
    if(!response.ok||!plan.keys)throw Error(plan.error||tr("key_graphs.update_the_editor"));
    fx.plan=plan;
    const diff=plan.error>0&&plan.error<.001?"<0,001":String(fxNum(plan.error)).replace(".",",");
    status.textContent=plan.before===plan.after?tr("key_graphs.no_redundant_keys_at_this_tolerance"):
      (tr("inspector.keys")+" ")+plan.before+" → "+plan.after+(tr("key_graphs.max_deviation")+" ")+diff+
      (el("fxReduceUnit").textContent==="%"?(" "+tr("key_graphs.pp")):" "+el("fxReduceUnit").textContent)+tr("key_graphs.the_dashed_line_shows_the_new_curve");
    drawDraftCurve();
  }catch(err){
    if(fx?.planRequest===token)status.textContent=err.message;
  }finally{
    if(fx?.planRequest===token)control("fxPreviewPlan",HTMLButtonElement).disabled=false;
  }
}
function bindCurveTools(){
  document.addEventListener("scroll",hideCurveReading,true);
  window.addEventListener("resize",hideCurveReading);
  document.addEventListener("keydown",event=>{if(event.key==="Escape")hideCurveReading();});
  const mode=control("curveView",HTMLSelectElement);
  mode.value=editorPrefs.getItem("curveView")==="expanded"?"expanded":"short";
  const visibility=control("curveVisibility",HTMLSelectElement);
  const legacy=editorPrefs.getItem("showKeys");
  const saved=editorPrefs.getItem(visibility.id);
  visibility.value=saved==="never"||saved==="always"?saved:
    saved===null&&["yes","on"].includes(legacy)?"always":"selected";
  visibility.onchange=()=>{
    hideCurveReading();
    editorPrefs.setItem(visibility.id,visibility.value);
    alignEffectGuides();
    updateTimingLinks();
  };
  mode.onchange=()=>{
    hideCurveReading();
    editorPrefs.setItem("curveView",mode.value);
    syncCurveView();
    renderEffects();
    updateTimingLinks();
  };
  syncCurveView();
  control("fxExpanded",HTMLInputElement).onchange=()=>{
    fx.expanded=control("fxExpanded",HTMLInputElement).checked;
    editorPrefs.setItem("effectGraph",fx.expanded?"on":"off");
    effectKeys();
  };
  control("fxCurveField",HTMLSelectElement).onchange=()=>{
    const row=channels().find(c=>String(c.i)===control("fxCurveField",HTMLSelectElement).value);
    fx.field=row.i;
    if(row.maskIndex!=null&&row.maskIndex!==fx.maskIndex)selectContour(row.maskIndex);
    control("fxTolerance",HTMLInputElement).value="0";resetCurvePlan();drawDraftCurve();
  };
  control("fxTolerance",HTMLInputElement).oninput=()=>{resetCurvePlan();drawDraftCurve();};
  control("fxPreviewPlan",HTMLButtonElement).onclick=previewCurvePlan;
  el("fxUsePlan").onclick=()=>{
    if(!fx.plan||fx.tracking||fx.onPair)return;
    fx.keys=fx.plan.keys;
    updateEffect(tr("key_graphs.simplify_graph"));
  };
}
function syncCurveView(){
  const expanded=control("curveView",HTMLSelectElement).value==="expanded";
  document.body.classList.toggle("expanded-curves",expanded);
  for(const id of ["curveView","curveVisibility"])
    control(id,HTMLSelectElement).disabled=!control("showEffects",HTMLInputElement).checked;
}
