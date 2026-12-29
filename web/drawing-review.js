"use strict";
function pixelMaskUrl(project,target,revision,loop){
  const query=new URLSearchParams({project,target,rev:revision});
  if(loop!=null)query.set("loop",String(+loop));
  return previewUrl("/api/pixel-mask?"+query);
}
const {openAuditedRegion,reviewReplacement}=(() => {
  const dialog=control("drawingDialog",HTMLDialogElement), canvas=control("drawingCanvas",HTMLCanvasElement), ctx=canvas.getContext("2d");
  let active=null, generation=0, repeat=true;
  const play=el("drawingPlay"),loop=el("drawingLoop");
  play.append(el("fxPlay").firstElementChild.cloneNode(true));
  loop.append(el("fxLoop").firstElementChild.cloneNode(true));
  const setText=(id,value)=>{el(id).textContent=value;};
  const pressed=(id,value)=>el(id).setAttribute("aria-pressed",String(value));
  const name=f=>sourceLabel(f.slot,f.pos);
  const currentRect=s=>s.measured ? s.measured.rows[s.index]?.rect : s.rect;
  function paint(){
    const s=active;
    if(!s?.frames)return;
    const f=s.frames[s.index], img=s.after&&s.index===s.anchor?s.candidate||f.image:f.before||f.image;
    const region=currentRect(s);
    let crop=[0,0,1,1];
    if(s.zoom&&s.rect){
      // Use the anchor viewport when tracking is lost.
      const [x,y,w,h]=region||s.rect;
      const span=Math.min(1,Math.max(s.audit ? .1 : 0,w*1.55,h*1.55));
      crop=[Math.min(1-span,Math.max(0,x+w/2-span/2)),Math.min(1-span,Math.max(0,y+h/2-span/2)),span,span];
    }
    s.crop=crop;
    if(canvas.width!==f.image.width||canvas.height!==f.image.height){
      canvas.width=f.image.width;canvas.height=f.image.height;
    }
    const [x,y,w,h]=crop;
    ctx.drawImage(img,x*img.width,y*img.height,w*img.width,h*img.height,0,0,canvas.width,canvas.height);
    if(s.audit){
      const actual=s.index!==s.anchor||(!s.candidate&&s.after)||(!f.replaced&&!s.after);
      const show=control("drawingMask",HTMLInputElement).checked&&actual;
      control("drawingMask",HTMLInputElement).disabled=!actual;
      const mask=s.masks?.get(f.number);
      if(show&&mask)ctx.drawImage(mask,x*mask.width,y*mask.height,w*mask.width,h*mask.height,0,0,canvas.width,canvas.height);
      setText("drawingMaskStatus",show&&!mask?(s.maskError||tr("drawing_review.loading_mask")):!actual?tr("drawing_review.the_mask_is_available_in_the_current"):"");
    }
    if(region&&(!s.audit||control("drawingBox",HTMLInputElement).checked&&s.index===s.anchor)){
      const [rx,ry,rw,rh]=region;
      ctx.strokeStyle="#ffdb79";ctx.lineWidth=2*canvas.width/Math.max(1,canvas.clientWidth);
      ctx.strokeRect((rx-x)/w*canvas.width,(ry-y)/h*canvas.height,rw/w*canvas.width,rh/h*canvas.height);
    }
    setText("drawingPosition",name(f));
    s.rail?.select(s.index);
    if(s.tableRows)s.tableRows.forEach((row,i)=>row.classList.toggle("current",i===s.index));
    control("drawingMeasure",HTMLButtonElement).disabled=!s.rect||s.busy;
    control("drawingZoom",HTMLButtonElement).disabled=!s.rect;control("drawingReset",HTMLButtonElement).disabled=!s.rect;
    control("drawingB",HTMLButtonElement).disabled=!s.frames[s.anchor].replaced&&!s.candidate;
    pressed("drawingA",!s.after);pressed("drawingB",s.after);pressed("drawingZoom",s.zoom);
  }
  function playback(on){
    const s=active;
    if(!s)return;
    cancelAnimationFrame(s.animation);
    s.playing=on;
    syncPreviewButtons(play,loop,on,repeat);
    if(!on)return;
    s.at=s.index;
    playPreview(s,s.frames,s.period,()=>active===s&&s.playing,()=>repeat,
      ()=>{s.index=s.at;paint();},seek);
  }
  function seek(i){playback(false);active.index=i;paint();}
  function resetRect(){
    const s=active;s.request++;s.measured=null;s.rect=null;s.zoom=false;s.busy=false;s.tableRows=null;
    el("drawingTable").replaceChildren();setText("drawingStats","");paint();
  }
  async function decode(src){const img=new Image();img.src=src;await img.decode();return img;}
  async function loadMasks(s){
    if(!s?.audit||s.loading)return;
    s.loading=true;s.maskError="";
    try{
      for(const f of [s.frames[s.index],...s.frames]){
        if(active!==s||!control("drawingMask",HTMLInputElement).checked)return;
        if(s.masks.has(f.number))continue;
        const img=await decode(pixelMaskUrl(s.project,f.number,s.rev,s.wrap));
        s.masks.set(f.number,img);
        if(active===s)paint();
      }
    }catch{if(active===s){s.maskError=tr("drawing_review.could_not_load_the_mask");paint();}}
    finally{s.loading=false;}
  }
  async function open(radius,old=null){
    const token=++generation;
    playback(false);active?.rail?.dispose();active=null;stop();closeMenus();
    const replacing=!!old?.replacing;
    el("drawingTransport").hidden=true;
    el("drawingTitle").textContent=replacing?tr("compare.replacement_in_motion"):tr("layer.region_tracking");
    el("replacementControls").hidden=!replacing;
    el("regionControls").hidden=replacing;
    el("drawingReturn").hidden=!control("pixelDialog",HTMLDialogElement).open&&!replacing;
    if(!dialog.open)dialog.showModal();
    el("drawingBody").hidden=true;setText("drawingStatus",tr("drawing_review.loading_nearby_frames"));
    try{
      if(trial||mode!=="after")throw Error(tr("drawing_review.open_the_current_edit_to_compare_images"));
      const target=old?.target??selectedOutput+1,project=old?.project??scene,rev=old?.rev??state.revision;
      const query=new URLSearchParams({project,target,radius,rev});
      query.set("loop",String(+(old?.wrap??control("reviewLoop",HTMLInputElement).checked)));
      const url="/api/drawing-review?"+query;
      const {frames}=await get(url);
      const fetchImage=(f,i,base)=>decode(previewUrl("/api/frame?"+new URLSearchParams({slot:f.slot,i,pos:f.pos,...(base?{layer:"base"}:{}),rev})));
      const anchor=frames.findIndex(f=>f.number===target);
      await Promise.all(frames.map(async(f,i)=>{
        f.image=await fetchImage(f,f.source,false);
        if(i===anchor&&f.replaced)f.before=await fetchImage(f,f.pos,true);
      }));
      if(token!==generation)return;
      let period=0;
      frames.forEach((f,i)=>{f.at=i;f.start=period;period+=1000*f.time;});
      active={url,frames,anchor,rail:null,index:anchor,period,replacing,target,project,rev,audit:old?.audit,wrap:old?.wrap,masks:new Map(),request:0,rect:old?.rect,zoom:!!old?.zoom,
        candidate:old?.candidate,after:old?.after??true};
      const f=frames[anchor];
      setText("drawingTarget",(tr("studio.frame")+" ")+name(f)+(tr("drawing_review.repeat")+" ")+name(frames[0])+" - "+name(frames.at(-1)));
      setText("drawingVariant",old?.candidate?old.variant:f.replaced?tr("drawing_review.replacement_from_the_current_edit"):tr("drawing_review.no_active_replacement_try_an_image_file"));
      control("drawingRadius",HTMLSelectElement).value=String(radius);el("drawingBody").hidden=false;setText("drawingStatus","");
      el("drawingOverlays").hidden=!active.audit;
      el("drawingTable").replaceChildren();setText("drawingStats","");
      el("drawingTransport").hidden=false;
      const rail=el("drawingRail");
      active.rail=filmstrip(rail,rail,frames.map(f=>({label:name(f),tip:(tr("drawing_review.position")+" ")+f.number,title:name(f)})),
        seek,i=>({url:frames[i].image.src}));
      playback(false);paint();
      if(active.audit){
        playback(true);
        if(control("drawingMask",HTMLInputElement).checked)loadMasks(active);
      }
    }catch(err){if(token===generation)setText("drawingStatus",err.message);}
  }
  function showTable(s){
    const table=document.createElement("table"), head=table.createTHead().insertRow();
    for(const [title,tip] of [[tr("studio.frame"),tr("drawing_review.show_frame")],[tr("drawing_review.light"),tr("drawing_review.mean_brightness_0_255")],["P90",tr("drawing_review.threshold_of_the_brightest_10_of_the")],[tr("drawing_review.sharp"),(tr("drawing_review.laplacian_variance_at_width")+" ")+s.measured.proxyWidth+(" "+tr("drawing_review.px_depends_on_contrast_and_texture"))],["ΔX/Y",tr("drawing_review.center_displacement_from_the_selected_frame_in")],[tr("drawing_review.reference"),tr("drawing_review.lk_is_the_proportion_of_matching_points")]]){
      const th=document.createElement("th");th.textContent=title;th.dataset.tip=tip;th.tabIndex=0;head.append(th);
    }
    const body=table.createTBody();
    const fmt=n=>n.toLocaleString(studioConfig.language,{maximumFractionDigits:1});
    s.tableRows=s.frames.map((f,i)=>{
      const r=s.measured.rows[i],row=body.insertRow(),btn=document.createElement("button");
      btn.textContent=name(f);btn.onclick=()=>seek(i);row.insertCell().append(btn);
      if(!r){const cell=row.insertCell();cell.colSpan=5;cell.textContent=tr("drawing_review.region_lost");return row;}
      for(const value of [fmt(r.light),fmt(r.p90),fmt(r.sharp),fmt(r.dx)+" / "+fmt(r.dy),r.support==null?"-":r.method+" "+r.support+"%"])
        row.insertCell().textContent=value;
      return row;
    });
    el("drawingTable").replaceChildren(table);
  }
  control("drawingMeasure",HTMLButtonElement).onclick=async()=>{
    const s=active,id=++s.request;s.busy=true;paint();setText("drawingStats",tr("drawing_review.tracking_region"));
    try{
      const measured=await get(s.url+"&rect="+s.rect.join(","));
      if(active!==s||id!==s.request)return;
      s.measured=measured;showTable(s);
      setText("drawingStats",(tr("drawing_review.visible_edit_brightness_0_255_sharpness_at")+" ")+measured.proxyWidth+(" "+tr("drawing_review.px_displacement_in_pixels")));
    }catch(err){if(active===s&&id===s.request)setText("drawingStats",err.message);}
    finally{if(active===s&&id===s.request){s.busy=false;paint();}}
  };
  function point(event){
    const box=canvas.getBoundingClientRect();
    return [(event.clientX-box.left)/box.width,(event.clientY-box.top)/box.height].map(n=>Math.max(0,Math.min(1,n)));
  }
  canvas.onpointerdown=event=>{
    if(!active||active.replacing||event.button!==0)return;
    // First click reanchors the view when the displayed pose or magnification differs.
    const anchorView=active.index===active.anchor&&!active.zoom;
    seek(active.anchor);active.zoom=false;paint();
    if(!anchorView){setText("drawingStats",tr("drawing_review.reference_frame_open_draw_a_region"));return;}
    resetRect();active.drag=point(event);canvas.setPointerCapture(event.pointerId);
  };
  canvas.onpointermove=event=>{
    const s=active;if(!s?.drag)return;
    const [x,y]=point(event),[a,b]=s.drag;
    s.rect=[Math.min(x,a),Math.min(y,b),Math.abs(x-a),Math.abs(y-b)];paint();
  };
  canvas.onpointerup=event=>{
    if(!active?.drag)return;
    canvas.onpointermove(event);active.drag=null;
    if(Math.min(...active.rect.slice(2))<.003)resetRect();
  };
  canvas.onpointercancel=()=>{if(active?.drag){active.drag=null;resetRect();}};
  el("openDrawing").onclick=()=>open(3);
  control("drawingRadius",HTMLSelectElement).onchange=()=>open(Number(control("drawingRadius",HTMLSelectElement).value),{...active,variant:el("drawingVariant").textContent});
  el("drawingA").onclick=()=>{active.after=false;paint();};
  control("drawingB",HTMLButtonElement).onclick=()=>{active.after=true;paint();};
  el("drawingLoad").onclick=()=>control("drawingFile",HTMLInputElement).click();
  control("drawingFile",HTMLInputElement).onchange=async event=>{
    const s=active,file=control("drawingFile",HTMLInputElement).files[0];control("drawingFile",HTMLInputElement).value="";if(!file||!s)return;
    const url=URL.createObjectURL(file);
    try{
      const img=await decode(url);if(active!==s)return;
      const base=s.frames[s.anchor].image;
      if(img.width!==base.width||img.height!==base.height)throw Error(tr("drawing_review.the_replacement_must_match_the_frame_size")+base.width+" × "+base.height+").");
      s.candidate=img;s.after=true;setText("drawingVariant",(tr("drawing_review.preview")+" ")+file.name);paint();
    }catch(err){if(active===s)setText("drawingVariant",err.message);}
    finally{URL.revokeObjectURL(url);}
  };
  el("drawingPlay").onclick=()=>playback(!active.playing);
  loop.onclick=()=>{repeat=!repeat;syncPreviewButtons(play,loop,active.playing,repeat);};
  dialog.onkeydown=event=>{
    if(!active||!(event.target instanceof Element)||event.target.closest("input,select,textarea,#drawingRail"))return;
    if(event.code==="Space"){event.preventDefault();play.click();}
    if(event.key==="ArrowLeft"||event.key==="ArrowRight"){
      event.preventDefault();seek(Math.min(active.frames.length-1,Math.max(0,active.index+(event.key==="ArrowLeft"?-1:1))));
    }
  };
  control("drawingZoom",HTMLButtonElement).onclick=()=>{active.zoom=!active.zoom;paint();};
  control("drawingReset",HTMLButtonElement).onclick=resetRect;
  control("drawingBox",HTMLInputElement).onchange=paint;
  control("drawingMask",HTMLInputElement).onchange=()=>{paint();if(control("drawingMask",HTMLInputElement).checked)loadMasks(active);};
  el("drawingReturn").onclick=()=>dialog.close();
  el("drawingClose").onclick=()=>{
    dialog.close();
    if(control("pixelDialog",HTMLDialogElement).open)control("pixelDialog",HTMLDialogElement).close();
    if(control("boundaryPair",HTMLDialogElement).open)control("boundaryPair",HTMLDialogElement).close();
  };
  dialog.onclose=()=>{generation++;playback(false);active?.rail?.dispose();active=null;};
  function openAuditedRegion(project,rev,target,rect,showMask,showBox,wrap){
    control("drawingMask",HTMLInputElement).checked=showMask;control("drawingBox",HTMLInputElement).checked=showBox;
    open(3,{project,rev,target,rect,zoom:true,audit:true,after:true,wrap});
  }
  return {openAuditedRegion,reviewReplacement:index=>open(3,{replacing:true,target:index+1})};
})();
