"use strict";

function timingWindowModel(d,start){
  const source=d.last-d.first+1,count=d.drawings.length;
  const length=d.pin-d.first;
  return {source,count,length,frames:timingSequence(d),end:start+count,
    pin:start+length+1,shift:source-count,tail:length-count};
}

function timingRails(d,start,seek,inspect){
  const viewport=el("timingViewport"),rows=el("timingRows"),controls=el("timingChoices");
  const original=el("timingBefore"),timed=el("timingAfter");
  let upper,lower,link,distribution,model,previous="";
  function layout(){
    if(link)layoutTimingLink(link,timed);
  }
  const stopLayout=observeLayout(layout,rows);
  function clear(){
    upper?.dispose();lower?.dispose();
    link?.remove();link=null;
    controls.replaceChildren();
  }
  function update(next,change){
    model=next;
    const signature=d.drawings.join(",")+"/"+d.pin+"/"+d.delta;
    if(previous===signature)return;
    previous=signature;
    distribution=timingDistribution(d,0);
    const left=viewport.scrollLeft;
    clear();
    el("timingTransport").style.setProperty("--count",String(model.length));
    // Both rows use source coordinates. Repeated exposures only affect playback.
    const items=Array.from({length:model.length},(_,i)=>{
      const index=start+i,label=frameAddress(index).label;
      const title=label+(" "+tr("timing_dialog.position")+" ")+(index+1);
      const cell=overlayAt(d.lane,index)??track.children[index];
      return {label,title,tip:title,url:cell?.querySelector("img")?.src,hidden:false};
    });
    const group=items.slice(0,model.source).map((item,i)=>{
      const src=d.first+i,positions=distribution.get(src)??[];
      const button=timingDrawingButton(d,src,positions.length,change);
      button.setAttribute("aria-label",button.dataset.tip+" / "+item.label);
      controls.append(button);
      const tip=positions.length?item.label+(" "+tr("timing_dialog.timeline")+" ")+(start+positions[0]+1)+
        (positions.length>1?(" "+tr("timing_dialog.exposures")+" ")+positions.length:""):item.label+(" "+tr("timing_dialog.skipped_compare_with_original"));
      return {...item,tip,title:tip,hidden:!positions.length};
    });
    upper=filmstrip(timed,viewport,group,i=>{
      const at=distribution.get(d.first+i)?.[0];
      if(d.enabled===false)seek(i);
      else if(at==null)inspect(i);
      else seek(at);
    },i=>group[i]);
    // Arrow keys step through playback positions, including repeated exposures.
    timed.onkeydown=null;
    group.forEach((v,i)=>timed.children[i].classList.toggle("fx-skipped",v.hidden));
    lower=filmstrip(original,viewport,items,seek,i=>items[i]);
    if(model.shift){
      link=timingLink(d,0,model.length,"dialog");
      rows.append(link);
      layout();
    }
    viewport.scrollLeft=left;
  }
  function select(i){
    upper.select(d.enabled!==false&&i<model.count?model.frames[i]-d.first:-1);
    lower.select(i);
  }
  return {update,select,dispose(){stopLayout();clear();}};
}

function timingTransport(){
  if(!el("timingPlay")){
    const bar=el("fxPlay").parentElement.cloneNode(true);
    bar.children[0].id="timingPlay";bar.children[1].id="timingLoop";
    el("timingTransport").querySelector(".timing-side").prepend(bar);
    for(const id of ["timingBefore","timingAfter"])bindFilmstripPan(el(id),el("timingViewport"));
  }
  return {play:control("timingPlay",HTMLButtonElement),loop:control("timingLoop",HTMLButtonElement)};
}

let disposeTimingSession;
function openTimingDialog(seed,gear){
  const dialog=control("timingDialog",HTMLDialogElement);
  if(dialog.open||busyEdit)return;
  // A native close event may still be queued when the same dialog reopens.
  disposeTimingSession?.();
  stop();closeMenus();closeTip();
  const d=timingDraftFor(seed),start=timingIndex(d.clip,d.first);
  if(start<0)return;
  const slot=d.clip.split("/")[0],plan=state.slots[slot].plan;
  const enabled=d.enabled!==false;
  const apply=control("timingApply",HTMLButtonElement),remove=control("timingRemove",HTMLButtonElement);
  const close=control("timingClose",HTMLButtonElement);
  const speed=control("timingSpeed",HTMLInputElement),rate=control("timingRate",HTMLInputElement);
  const finish=control("timingEnd",HTMLInputElement),pin=control("timingPin",HTMLInputElement);
  const {play,loop}=timingTransport();
  const stage=el("timingStage"),figures=Array.from(stage.querySelectorAll("figure"));
  const message=el("timingMessage"),rails=timingRails(d,start,seek,i=>{player.at=i;view(true);});
  const views=[el("timingResult"),el("timingCompare")];
  const limit=timingLimit(d);
  const player={at:0,animation:0};
  let model,serial=0,playing=false,repeat=true,comparing=false,saving=false;
  const label=i=>frameAddress(start+i).label;
  const write=text=>{message.textContent=text;};
  const snapshot=()=>({pin:d.pin,drawings:d.drawings,delta:d.delta});
  const history=bindDraftHistory(dialog,apply,snapshot,value=>{
    Object.assign(d,value);timingChanged(d);update();
  },()=>saving||!enabled);
  function transport(){
    play.disabled=saving||model.length<2||!enabled;
    syncPreviewButtons(play,loop,playing,repeat,enabled?"":tr("timing_dialog.enable_the_group_on_the_main_timeline"));
    apply.disabled=saving||!enabled||!(d.dirty||seed.dirty);
    remove.disabled=close.disabled=saving;
    history.sync();
  }
  function stopPreview(){
    ++serial;cancelAnimationFrame(player.animation);
    playing=false;transport();write("");
  }
  function select(){
    const i=player.at;
    rails.select(i);
    const prefix=(tr("comparison_view.symbol_2")+" ")+(start+i+1)+" / ";
    figures[0].querySelector("figcaption").textContent=(tr("timing.original")+"   ")+prefix+label(i);
    figures[1].querySelector("figcaption").textContent=(comparing?(tr("timing.timing")+"   "):"")+prefix+label(enabled?model.frames[i]-d.first:i);
  }
  function urls(i){
    const pos=d.first+i;
    const point={key:slot,raw:0,i:pos,pos};
    const request=timingRequest(d);
    const url=drawings=>frameUrl(point,0,JSON.stringify({...request,drawings}));
    const original=()=>url(chooseDrawings(d.first,d.last,model.source));
    const result=enabled?url(d.drawings):original();
    return comparing?[original(),result]:[result];
  }
  function show(images){
    images.forEach((image,i)=>{
      const canvas=figures[comparing?i:1].querySelector("canvas");
      if(canvas.width!==image.naturalWidth)canvas.width=image.naturalWidth;
      if(canvas.height!==image.naturalHeight)canvas.height=image.naturalHeight;
      canvas.getContext("2d").drawImage(image,0,0);
    });
    select();
  }
  async function seek(i){
    if(saving||!dialog.open)return;
    player.at=Math.max(0,Math.min(model.length-1,i));
    stopPreview();
    const token=serial;
    select();
    try{
      const images=await Promise.all(urls(player.at).map(async url=>{
        const img=new Image();img.src=url;await img.decode();return img;
      }));
      if(token===serial&&dialog.open)show(images);
    }catch{
      if(token!==serial||!dialog.open)return;
      for(const canvas of stage.querySelectorAll("canvas"))canvas.width=1;
      write(tr("timing_dialog.could_not_load_frame_check_range_and"));
    }
  }
  async function togglePlay(){
    if(play.disabled)return;
    if(playing){seek(player.at);return;}
    const token=++serial;
    playing=true;transport();
    const active=()=>dialog.open&&playing&&token===serial;
    let length=0;
    const frames=model.frames.map((_,at)=>{
      const index=planIndex(plan,d.first+at);
      const entry={at,start:length,urls:urls(at)};
      length+=index<0?1000/plan.rate:1000*((plan.times[index+1]??plan.duration)-plan.times[index]);
      return entry;
    });
    try{await preparePreview(frames,active,write);}
    catch{if(active()){stopPreview();write(tr("timing_dialog.could_not_load_range"));}return;}
    if(!active())return;
    write("");
    playPreview(player,frames,length,active,()=>repeat,show,seek);
  }
  function view(compare){
    comparing=compare;
    views.forEach((b,i)=>b.setAttribute("aria-pressed",String(i===Number(compare))));
    figures[0].hidden=!compare;
    seek(player.at);
  }
  function countChange(i,direction){
    if(saving)return;
    if(!adjustDrawing(d,i,direction)){write(tr("timing_dialog.no_room_before_the_pinned_position_remove"));return;}
    player.at=d.drawings.indexOf(i);
    if(player.at<0)player.at=i-d.first;
    update();
  }
  function update(){
    model=timingWindowModel(d,start);
    history.record(tr("timing_dialog.timing"));
    speed.value=timingSpeed(d);
    speed.placeholder=tr("timing_dialog.1_frame");
    rate.min=String(Math.max(1,Math.floor(100*(model.source-1)/Math.max(1,exposureBudget(d)-1))));
    rate.max=String(Math.min(100*(model.source-1),Math.max(300,Number(speed.value)||0)));
    rate.value=speed.value||rate.max;
    finish.min=String(start+1);finish.max=String(start+exposureBudget(d));
    finish.value=String(model.end);
    pin.min=String(start+model.source+1);pin.max=String(start+limit-d.first+1);pin.value=String(model.pin);
    pin.disabled=!enabled||pin.min===pin.max;
    el("timingCount").textContent=model.source+" → "+model.count;
    el("timingDuration").textContent=sec(model.source/plan.rate)+" → "+sec(model.count/plan.rate);
    const span=el("timingSpan");
    span.textContent=model.shift?String(model.end+1)+" - "+(model.pin-1):tr("passport.no");
    el("timingShift").textContent=(model.shift>0?"+":"")+model.shift+(" "+tr("inspector.frames"));
    rails.update(model,countChange);
    seek(player.at);
  }
  function resize(value){
    if(!enabled||saving)return;
    if(Number.isFinite(value)&&value>0)resizeTiming(d,value);
    update();
  }
  speed.onchange=()=>resize(1+100*(d.last-d.first)/speed.valueAsNumber);
  rate.oninput=()=>{
    if(!enabled||saving)return;
    if(resizeTiming(d,1+100*(d.last-d.first)/rate.valueAsNumber))update();
  };
  rate.onchange=()=>{rate.value=speed.value||rate.max;};
  finish.onchange=()=>resize(finish.valueAsNumber-start);
  pin.onchange=()=>{
    if(!enabled||saving)return;
    if(pin.value)d.pin=Math.max(d.last+1,Math.min(limit,Math.round(pin.valueAsNumber)-start+d.first-1));
    resizeTiming(d,Math.min(d.drawings.length,exposureBudget(d)));
    timingChanged(d);update();
  };
  views[0].onclick=()=>view(false);
  views[1].onclick=()=>view(true);
  play.onclick=togglePlay;
  loop.onclick=()=>{repeat=!repeat;transport();};
  async function save(deleting){
    if(saving||busyEdit)return;
    if(seed.rev!=null&&seed.rev!==state.revision){write(tr("timing_dialog.the_project_changed_reopen_settings"));return;}
    saving=true;stopPreview();
    dialog.querySelector("section").inert=true;
    try{
      if(deleting){
        await timelineEdit("remove_timing",{id:d.id});
        timingDraft=null;renderTiming();
      }else{
        d.dirty=true;
        await applyTiming(d);
      }
      timingNotice();dialog.close();
    }catch(err){
      saving=false;timingChanged(d);transport();write(err.message);
    }finally{dialog.querySelector("section").inert=false;}
  }
  apply.onclick=()=>save(false);
  remove.onclick=()=>save(true);
  close.onclick=()=>dialog.close();
  dialog.oncancel=event=>{if(saving)event.preventDefault();};
  dialog.onkeydown=event=>{
    if(event.defaultPrevented||event.target.closest("input,select,textarea"))return;
    if(event.code==="Space"&&!event.target.closest("button")){event.preventDefault();togglePlay();return;}
    const i=railStep(event.key,player.at,model.length);
    if(i!=null){event.preventDefault();seek(i);}
  };
  disposeTimingSession=()=>{
    disposeTimingSession=null;
    ++serial;cancelAnimationFrame(player.animation);rails.dispose();history.dispose();
    for(const canvas of stage.querySelectorAll("canvas"))canvas.width=1;
  };
  dialog.onclose=()=>{
    if(dialog.open)return;
    disposeTimingSession?.();
    const target=gear.isConnected?gear:el("timingHeadings").querySelector(".timing-active .timing-gear");
    target?.focus({preventScroll:true});
  };
  el("timingTitle").textContent=(tr("inspector.timing")+" ")+label(0)+" → "+label(d.last-d.first);
  el("timingScope").textContent=laneTitle(d.lane)+(enabled?"":(" "+tr("timing_dialog.off")));
  el("timingStart").textContent=String(start+1);
  remove.hidden=!d.id;
  for(const field of [speed,rate,finish])field.disabled=!enabled;
  for(const button of views)button.disabled=!enabled;
  player.at=selected>=start&&selected<start+d.pin-d.first?selected-start:0;
  figures[0].hidden=true;
  views[0].setAttribute("aria-pressed","true");views[1].setAttribute("aria-pressed","false");
  dialog.showModal();update();
  play.focus({preventScroll:true});
}
