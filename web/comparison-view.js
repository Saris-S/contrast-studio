"use strict";

function openFramePair(right,choices=[],{effect=null,layers:laneChoices=[]}={}){
  if(!track.children[right]?.hasAttribute("data-slot"))return;
  stop();closeMenus();closeTip();
  const shell=control("boundaryPair",HTMLDialogElement),editor=el("pairEditor"),images=el("boundaryImages"),canvas=control("pairCanvas",HTMLCanvasElement);
  const host=/** @type {HTMLDialogElement & {editDivider?: {value:number, hidden:boolean}, maskPreview?: Function}} */ (
    document.querySelector("#fxDialog[open],#frameSettings[open]")??shell);
  const nested=host!==shell,session=editorModes.get(host)??{manual:{}};
  const fixed=choices.some(v=>v.point);
  const context=el("pairContext"),heat=control("pairHeat",HTMLInputElement);
  el("pairTimelines").hidden=fixed;
  context.hidden=!fixed;
  el("pairLayers").hidden=laneChoices.length!==2;
  const surface=el("pairSurface"),halves=surface.querySelectorAll(".pair-half");
  if(nested){
    host.querySelector(".inspector-head").after(editor);
    setEditorMode(host,cancel);
  }
  const status=el("pairStatus"),split=divider(surface);
  const contours=[0,1].map(()=>node("canvas","","analysis-contour"));
  const showGuide=control("pairContour",HTMLInputElement);
  const defaultGuides=prefs.guides;
  showGuide.checked=session.guide??(defaultGuides!=="none");
  function guide(){
    const m=effect?maskAt(activeMask(effect),effect.at):fixed?host.maskPreview?.():null;
    const crop=effect?.kind==="crop"&&effect.view==="framing"?fxValues():null;
    el("pairContourRow").hidden=!m?.points.length&&!crop;
    const visibility=defaultGuides==="none"?"both":defaultGuides;
    const map=images.hidden&&view!=="split";
    for(const [side,layer] of contours.entries()){
      layer.remove();
      if(!pair||el("pairContourRow").hidden||!showGuide.checked)continue;
      if(map?side!==1:!guideVisible(visibility,side))continue;
      const parent=map?stage:images.hidden?halves[side]:images.children[side];
      const image=pair[side];
      parent.append(layer);
      layer.width=image.naturalWidth;layer.height=image.naturalHeight;
      const ctx=layer.getContext("2d");
      const size=layer.width/Math.max(1,Math.min(parent.clientWidth,parent.clientHeight*layer.width/layer.height));
      if(crop){
        const points=transformQuad(crop,layer.width/layer.height).map(([x,y])=>[x/100,y/100]);
        paintShape(ctx,{points},new Set(),size);
      }
      if(m?.points.length)paintShape(ctx,m,new Set(),size,null,side===0);
    }
  }
  showGuide.onchange=guide;
  const mask=control("pairMask",HTMLInputElement),readout=el("pairReadout");
  const stage=el("pairStage"),zoom=el("pairZoom");
  const art=el("pairArt"),opacity=control("pairOpacity",HTMLInputElement),gray=control("pairGray",HTMLInputElement);
  function updateBackdrop(){
    art.style.opacity=String(opacity.valueAsNumber/100);
    art.style.filter=gray.checked?"grayscale(1)":"none";
    el("pairAmount").textContent=opacity.value+"%";
  }
  opacity.oninput=gray.onchange=updateBackdrop;
  updateBackdrop();
  let scale=1;
  function setZoom(value){
    scale=value;zoom.textContent=value+"×";
    stage.classList.toggle("zoomed",scale>1);
    stage.style.setProperty("--pair-scale",String(scale));
    stage.style.setProperty("--pair-x","50%");
    stage.style.setProperty("--pair-y","50%");
  }
  setZoom(session.zoom??1);
  if(session.origin){
    stage.style.setProperty("--pair-x",session.origin[0]);
    stage.style.setProperty("--pair-y",session.origin[1]);
  }
  zoom.onclick=()=>setZoom(scale===4?1:scale*2);
  stage.onpointermove=event=>{
    if(scale===1||event.buttons)return;
    const box=!surface.hidden?surface:images.hidden?stage:(event.target instanceof Element&&event.target.closest("#boundaryImages>div"));
    if(!box)return;
    const rect=box.getBoundingClientRect();
    const position=(v,size)=>Math.max(0,Math.min(100,v/size*100))+"%";
    stage.style.setProperty("--pair-x",position(event.clientX-rect.left,rect.width));
    stage.style.setProperty("--pair-y",position(event.clientY-rect.top,rect.height));
  };
  const buttons=Array.from(el("pairMethods").querySelectorAll("button"));
  for(const button of buttons)button.dataset.tip=pairExplanation(button.dataset.view);
  const prediction=buttons.find(b=>b.dataset.view==="prediction");
  const positions=[],outputs=[],sources=[],frames=[],layers=[],cache=new Map();
  let variants=choices.filter(v=>v.point);
  const options=Array.from(track.children,(_,i)=>{
    return frameAddress(i).label+(" "+tr("comparison_view.symbol")+" ")+(i+1)+(timelineExposure(i)<0?(" "+tr("comparison_view.skipped")):"");
  });
  let view=session.view??"split",pair=null,request=0,paint=0,controller=null,manualView=nested,points=[];
  const notice=el("pairNotice");
  let timer,edgeRadius,predictionReason="";
  const threshold=thresholdControl("pairThreshold",method=>{
    if(method==="delta"){draw();return;}
    ++paint;clearTimeout(timer);
    readout.replaceChildren();canvas.width=1;
    status.textContent=tr("comparison_view.updating_map");
    timer=setTimeout(draw,180);
  },session.manual);
  function predictionState(reason){
    predictionReason=reason;
    prediction.dataset.tip=reason||pairExplanation("prediction");
    prediction.setAttribute("aria-description",prediction.dataset.tip);
  }
  const editLine=host.editDivider;
  split.value=editLine&&!editLine.hidden?editLine.value:session.split??50;
  mask.checked=session.mask??false;
  const labelsForPair=()=>fixed&&variants.every(v=>v.badge)?variants.map(v=>v.badge):
    fixed||nested&&positions[0]===positions[1]&&sources[0]==="raw"&&sources[1]==="result"?[tr("layer.before"),tr("layer.after")]:["A","B"];
  function syncDivider(){
    const labels=labelsForPair();
    surface.querySelectorAll(".wipe-labels span").forEach((span,i)=>span.textContent=labels[i]);
    syncWipe(surface,split,...labels);
  }
  function change(side,index,value=sources[side],preferred=positions[side]===index?outputs[side]:undefined){
    const output=timelineExposure(index,preferred);
    outputs[side]=output;
    positions[side]=index;
    const select=layers[side];
    select.replaceChildren();
    for(const v of variants)if(v.index===index)select.add(new Option(v.label,v.value));
    if(mode==="after"&&timelineExposure(index)>=0){
      select.add(new Option(tr("timeline.edit"),"result"));
      const point=pairPoint(index,false,output),{key,pos}=point;
      for(const [order,effect] of pairEffects(point).entries()){
        const title=state.effect_schema.types[effect.kind]?.title??effect.kind;
        select.add(new Option((tr("comparison_view.without_edit")+" ")+title+(" "+tr("comparison_view.symbol_2")+" ")+(order+1),"without:"+effect.id));
      }
      for(const lane of state.slots[key].meta.patch_lanes?.[pos]??[])
        select.add(new Option(tr("comparison_view.edit_without_layer")+laneTitle(lane)+"»","omit:"+lane));
    }
    select.add(new Option(tr("comparison_view.source"),"raw"));
    for(const entry of pairLayers(index,output)){
      if(entry.cell)select.add(new Option((tr("comparison_view.image")+" ")+entry.label,"cell:"+entry.id));
      if(entry.processed){
        select.add(new Option((tr("comparison_view.processing")+" ")+entry.label,"lane:"+entry.id));
        select.add(new Option((tr("comparison_view.visible_portion")+" ")+entry.label,"contribution:"+entry.id));
      }
    }
    if(![...select.options].some(o=>o.value===value)){
      const lane=laneLayout?.lanes.find(id=>value.endsWith(":"+id));
      const role={omit:tr("comparison_view.edit_without_layer_2"),cell:tr("comparison_view.image_2"),lane:tr("comparison_view.processing_2"),contribution:tr("comparison_view.visible_portion_2")};
      const title=variants.find(v=>v.value===value)?.label??(value==="result"?tr("timeline.edit"):
        value.startsWith("without:")?tr("comparison_view.without_edit_2"):role[value.split(":")[0]]+" / "+laneTitle(lane));
      select.add(new Option(title+(" "+tr("comparison_view.no_frame")),value));
    }
    select.value=value;
    sources[side]=select.value;
    frames[side].select(index,select.value,output);
  }
  async function analyse(points,signal,thresholds){
    const timing=points.map(timingFrameQuery).find(Boolean);
    const response=await fetch(previewUrl("/api/frame-compare"),{method:"POST",signal,
      headers:{"X-Contrast-Studio":"1","Content-Type":"application/json"},
      body:JSON.stringify({revision:state.revision,points,overlay:true,thresholds,timing:timing?JSON.parse(timing):null})});
    const result=await response.json();
    if(!response.ok||!result.maps)throw Error(result.error||tr("comparison_view.frame_comparison_failed"));
    return result;
  }
  function previewCopy(image){
    const copy=image.cloneNode();
    copy.removeAttribute("id");
    copy.draggable=false;
    return copy;
  }
  async function draw(){
    clearTimeout(timer);
    const token=++paint,method=view;
    const blocked=method==="prediction"&&!!predictionReason;
    const analytical=!["side","split","delta"].includes(method);
    notice.hidden=!blocked;
    notice.querySelector("p").textContent=blocked?predictionReason:"";
    images.hidden=view!=="side"&&!blocked;
    canvas.hidden=!images.hidden||view==="split";
    el("pairBackdrop").hidden=canvas.hidden;
    el("pairHeatTools").hidden=method!=="delta";
    if(effect){
      effect.analysisBlocked=analytical;
      syncEffectTransport();
    }
    art.hidden=canvas.hidden||!pair;
    stage.classList.toggle("map-view",!canvas.hidden);
    surface.hidden=view!=="split"||!pair;
    split.show(view==="split"&&!!pair);
    if(pair&&view==="split")sizeCropSurface(surface,stage,pair[1].naturalWidth/pair[1].naturalHeight);
    guide();
    const link=view==="delta"?(noiseReference(points.at(-1))??noiseReference(points.at(-2))):null;
    threshold.show(blocked?null:view,link,view==="edges"?edgeRadius:null);
    el("pairUncertain").hidden=true;
    readout.replaceChildren();
    for(const button of buttons)button.setAttribute("aria-pressed",String(method===button.dataset.view));
    if(!pair)return;
    const [a,b]=pair,w=b.naturalWidth,h=b.naturalHeight;
    const different=a.naturalWidth!==w||a.naturalHeight!==h;
    status.textContent="";
    if(!images.hidden)return;
    if(!art.hidden){
      const source=view==="delta"?b:a;
      if(art.querySelector("img")?.src!==source.src)art.replaceChildren(previewCopy(source));
    }
    if(analytical){
      const limits=threshold.thresholds(),key=JSON.stringify(limits);
      canvas.width=1;
      const unavailable=text=>{
        canvas.width=1;
        status.textContent="";
        readout.textContent=text;
        delete readout.dataset.tip;
      };
      status.textContent=tr("comparison_view.matching_frames");
      try{
        if(!cache.has(key)){
          if(cache.size>=3)cache.delete(cache.keys().next().value);
          cache.set(key,analyse(points,controller.signal,limits));
        }
        const data=await cache.get(key);
        if(token!==paint)return;
        if(limits.edges==null)edgeRadius=data.maps.edges.radius;
        if(method==="edges")threshold.show(method,null,edgeRadius);
        if(points.length>=3)predictionState(data.maps.prediction?"":tr("comparison_view.too_few_details_could_be_tracked_in"));
        if(method==="prediction"&&predictionReason){draw();return;}
        const row=data.maps[method];
        if(!row){unavailable(tr("comparison_view.not_enough_stable_points_for_prediction"));return;}
        const show=mask.checked&&method!=="prediction";
        const [img,invalid]=await Promise.all([pairBitmap(row.image,"png"),show?pairBitmap(data.invalid,"png"):null]);
        if(token!==paint)return;
        paintPairMap(canvas,img,invalid);
        readout.replaceChildren(...pairStats(method,row,data).map(line=>node("div",line)));
        readout.dataset.tipTitle=buttons.find(b=>b.dataset.view===method)?.textContent||tr("help.frame_comparison");
        readout.dataset.tip=method==="prediction"||method==="flow"?pairExplanation(method):
          tr("comparison_view.changes_are_measured_only_on_matched_pixels");
        el("pairUncertain").hidden=method==="prediction";
        status.textContent=different?tr("comparison_view.frame_b_resized_to_match_frame_a"):"";
      }catch(error){
        if(token===paint){cache.delete(key);unavailable(error.message);}
      }
      return;
    }
    if(view==="delta"){
      delete readout.dataset.tip;
      showDifference(readout,paintDelta(canvas,a,b,threshold.value(),heat.checked),threshold.value());
    }else{
      syncDivider();
    }
    if(different)status.textContent=tr("comparison_view.frame_a_resized_to_match_frame_b");
  }
  async function loadPair(provided=null){
    const labels=positions.map(i=>options[i].split(" / ")[0]);
    const name=positions[0]===positions[1]?labels[0]:labels.join((" "+tr("comparison_view.and")+" "));
    el("pairTitle").textContent=(tr("comparison_view.frame_comparison")+" ")+name;
    if(fixed){
      const caption=name+(" "+tr("comparison_view.symbol")+" ")+(positions[0]+1)+" / "+variants[0].title;
      context.replaceChildren(node("strong",caption),...variants.map((v,i)=>{
        const row=node("div",labelsForPair()[i]);
        row.append(node("span",v.label));
        return row;
      }));
    }
    const motion=control("pairMotion",HTMLButtonElement),target=timelineExposure(positions[1],outputs[1]);
    motion.hidden=fixed||nested;
    motion.disabled=target<0||mode!=="after"||!!trial;
    motion.dataset.tip=motion.disabled?tr("comparison_view.choose_a_visible_frame_b_in_the"):tr("comparison_view.check_the_replacement_at_b_alongside_its");
    motion.onclick=()=>reviewReplacement(target);
    const same=samePairFrame(positions,sources,outputs);
    control("pairSwap",HTMLButtonElement).disabled=same;
    control("pairOriginal",HTMLButtonElement).disabled=timelineExposure(positions[1])<0||mode==="before";
    const missing=positions.map((i,k)=>pairSource(i,sources[k],variants,outputs[k])?null:k).filter(k=>k!==null);
    const blocked=same||missing.length>0;
    el("pairTools").hidden=blocked;
    const message=el("pairSame");
    message.hidden=!blocked;
    message.replaceChildren();
    if(same&&!missing.length)message.append(node("p",tr("comparison_view.both_selections_point_to_the_same_frame")));
    for(const k of missing){
      const i=positions[k],source=sources[k],label=layers[k].selectedOptions[0].textContent.replace((" "+tr("comparison_view.no_frame")),"");
      message.append(node("p",(tr("studio.frame")+" ")+["A","B"][k]+" / "+label+(tr("comparison_view.at_position")+" ")+(i+1)+(" "+tr("comparison_view.there_is_no_image_from_this_source"))));
      const next=nearestAvailable(i,options.length,n=>pairSource(n,source,variants));
      if(next!==null)message.append(action((tr("comparison_view.go_to")+" ")+options[next],()=>{change(k,next);loadPair();}));
    }
    status.hidden=blocked;
    const token=++request;
    controller?.abort();cache.clear();clearTimeout(timer);++paint;
    pair=null;images.replaceChildren();canvas.width=1;
    readout.replaceChildren();art.replaceChildren();
    if(blocked){
      surface.hidden=canvas.hidden=images.hidden=true;split.show(false);guide();
      stage.classList.remove("map-view");
      art.hidden=false;art.style.opacity="1";art.style.filter="none";
      const available=missing.length?1-missing[0]:0;
      if(missing.includes(available))return;
      const img=new Image();
      img.alt=labels[available]+" / "+layers[available].selectedOptions[0].textContent;
      img.onerror=()=>{
        if(token!==request)return;
        status.hidden=false;status.textContent=tr("comparison_view.frame_unavailable");
      };
      img.src=pairImageUrl(pairSource(positions[available],sources[available],variants,outputs[available]));
      art.replaceChildren(img);
      return;
    }
    updateBackdrop();
    edgeRadius=null;
    points=pairSequence(positions,sources,variants,outputs);
    predictionState(fixed?tr("comparison_view.prediction_requires_consecutive_frames_from_one_source"):predictionHint(positions,sources,points,outputs));
    if(!manualView)view=positions[0]===positions[1]?"delta":"residual";
    controller=new AbortController();draw();
    status.textContent=tr("comparison_view.loading_frames");
    if(provided===false)return;
    try{
      const fresh=provided??await Promise.all(positions.map(async(index,side)=>{
        const p=pairSource(index,sources[side],variants,outputs[side]);
        const image=new Image();
        image.alt=options[index]+" / "+(fixed?variants[side].label:layers[side].selectedOptions[0].textContent);
        image.src=pairImageUrl(p);
        await image.decode();return image;
      }));
      if(token!==request||!host.open)return;
      pair=fresh;images.replaceChildren(...pair.map((img,side)=>{
        halves[side].replaceChildren(previewCopy(img));
        const box=node("div","");
        box.append(previewCopy(img),node("span",labelsForPair()[side]+" / "+options[positions[side]].split(" / ")[0]));
        return box;
      }));draw();
    }catch{if(token===request)status.textContent=tr("comparison_view.frame_unavailable_choose_another_frame_or_reopen");}
  }
  function setVariants(items,provided=null){
    variants=items;
    for(const [side,v] of items.entries()){
      positions[side]=v.index;sources[side]=v.value;
    }
    loadPair(provided);
  }
  if(!fixed){
    for(const [side,name] of ["A","B"].entries()){
      const frame=pairRail(name,options,(index,value)=>pairSource(index,value,variants,index===positions[side]?outputs[side]:undefined),
        (index,value,output)=>{change(side,index,value,output);loadPair();});
      frames.push(frame);layers.push(frame.source);
    }
    const initial=mode==="after"&&timelineExposure(right)>=0?"result":"raw";
    const selectedPair=session.pair??choices;
    const last=selectedPair.at(-1)??{index:right,value:initial};
    const result=last.value==="result";
    const left=result?adjacentOutput(last.output??timelineExposure(last.index),-1):last.index-1;
    const first=selectedPair.length===2?selectedPair[0]:left<0?{index:last.index,value:"raw"}:
      {index:result?outputColumn(left):left,value:last.value,output:result?left:undefined};
    change(0,first.index,first.value,first.output);change(1,last.index,last.value,last.output);
    el("pairSwap").onclick=()=>{
      const [a,b]=positions,[x,y]=sources,[p,q]=outputs;
      change(0,b,y,q);change(1,a,x,p);loadPair();
    };
    el("pairOriginal").onclick=()=>{
      change(0,positions[1],"raw",outputs[1]);change(1,positions[1],"result");
      manualView=view==="prediction";loadPair();
    };
    el("pairLayers").onclick=()=>{
      laneChoices.forEach((v,k)=>change(k,v.index,v.value));
      loadPair();
    };
  }
  for(const button of buttons)button.onclick=()=>{
    manualView=true;view=button.dataset.view;
    if(effect?.playing){fxSeek(effect.at);return;}
    draw();
  };
  mask.onchange=heat.onchange=()=>draw();
  const stopLayout=observeLayout(()=>{
    if(pair&&!surface.hidden)sizeCropSurface(surface,stage,pair[1].naturalWidth/pair[1].naturalHeight);
    if(pair)guide();
  },stage);
  function cleanup(){
    ++request;++paint;clearTimeout(timer);controller?.abort();pair=null;cache.clear();stopLayout();
    frames.forEach(frame=>frame.dispose());
    images.replaceChildren();art.replaceChildren();halves.forEach(half=>half.replaceChildren());canvas.width=1;
    host.removeEventListener("cancel",cancel);host.removeEventListener("close",cleanup);
    editor.onkeydown=null;
    contours.forEach(layer=>layer.remove());session.guide=showGuide.checked;split.show(false);
    if(nested){
      const origin=["--pair-x","--pair-y"].map(key=>stage.style.getPropertyValue(key));
      Object.assign(session,{zoom:scale,split:split.value,view,origin,mask:mask.checked});
      if(editLine&&!editLine.hidden)editLine.value=split.value;
      if(!fixed)session.pair=positions.map((index,k)=>({index,output:outputs[k],value:sources[k]}));
      if(effect){
        effect.onPair=null;
        effect.analysisBlocked=false;
        syncEffectTransport();
      }
      shell.append(editor);
      setEditorMode(host,null);
      if(host.open){
        session.edit.focus({preventScroll:true});
        if(effect?.playing)fxSeek(effect.at);
        if(effect)layoutModifier();
      }
    }
  }
  function cancel(event){
    event?.preventDefault();closeTip();
    if(nested)cleanup();else host.close();
  }
  editor.onkeydown=e=>{if(!effect)e.stopPropagation();};
  el("closeBoundary").onclick=()=>host.close("dismiss");
  host.addEventListener("cancel",cancel);
  host.addEventListener("close",cleanup);
  if(!nested)host.showModal();
  if(effect)effect.onPair=(images,error)=>{
    setVariants(effectVariants(),images);effect.history.sync();
    if(error)status.textContent=error;
  };
  if(effect)effect.history.sync();
  if(fixed)setVariants(variants);
  else{frames.forEach(f=>f.reveal());loadPair();}
}
