"use strict";
(() => {
  const dialog=el("pixelDialog"), canvas=el("pixelCanvas"), select=el("pixelPairs");
  let report, project, revision, request=0, drawRequest=0;
  let displayedAfter=true;
  const regionSelect=el("pixelRegion");
  const label=n=>{const p=report.pictures[n];return sourceLabel(p.slot,p.pos);};
  const selectedPair=()=>select.value===""?null:report?.pairs[Number(select.value)];
  function list(){
    const filter=el("pixelFilter").value;
    select.replaceChildren();
    const ids=filter==="top"?report.shortlist.map(n=>report.pairs.findIndex(r=>r.to===n)):report.pairs.map((_,i)=>i);
    ids.forEach(i=>{
      const row=report.pairs[i];
      const seam=row.from>=row.to||report.pictures[row.from].slot!==report.pictures[row.to].slot;
      if((filter==="seams"&&!seam)||(filter==="flags"&&!row.regions.length))return;
      const title=label(row.from)+" → "+label(row.to)+(tr("pixel_audit.regions")+" ")+row.regions.length;
      select.add(new Option(title,String(i)));
    });
    changePair();
  }
  function changePair(){
    regionSelect.replaceChildren();
    const row=selectedPair();
    (row?.regions??[]).forEach((r,i)=>regionSelect.add(new Option(tr("comparison_view.symbol_2")+(i+1)+"  "+(r.change>0?"+":"")+r.change+"%, "+r.pixels+(" "+tr("library.px")),String(i))));
    regionSelect.disabled=!row?.regions.length;
    el("pixelLoop").disabled=regionSelect.disabled;
    paint(true);
  }
  function repeatRegion(index){
    const row=selectedPair(),region=row?.regions[index];
    if(!region)return;
    const [x,y,w,h]=region.box;
    regionSelect.value=String(index);
    openAuditedRegion(project,revision,row.to,[x/report.width,y/report.height,w/report.width,h/report.height],
      el("pixelMask").checked,el("pixelBoxes").checked,report.loop);
  }
  canvas.onclick=event=>{
    if(!displayedAfter||!el("pixelBoxes").checked)return;
    const rect=canvas.getBoundingClientRect(),row=selectedPair();
    const x=(event.clientX-rect.left)*canvas.width/rect.width,y=(event.clientY-rect.top)*canvas.height/rect.height;
    let chosen=-1,area=Infinity;
    row?.regions.forEach((region,i)=>{
      const [a,b,w,h]=region.box;
      if(x>=a&&x<a+w&&y>=b&&y<b+h&&w*h<area){chosen=i;area=w*h;}
    });
    if(chosen>=0)repeatRegion(chosen);
  };
  async function paint(after){
    const ticket=++drawRequest, row=selectedPair();
    displayedAfter=after;
    el("pixelMask").disabled=el("pixelBoxes").disabled=!after||!row;
    for(const id of ["pixelPrev","pixelNext","pixelJump"])el(id).disabled=!row;
    el("pixelPrev").setAttribute("aria-pressed",String(!after));
    el("pixelNext").setAttribute("aria-pressed",String(after));
    canvas.hidden=true;
    if(!row){el("pixelDetails").textContent=tr("pixel_audit.no_transitions_match_this_filter");return;}
    const p=report.pictures[after?row.to:row.from];
    el("pixelDetails").textContent=(tr("pixel_audit.coverage")+" ")+row.coverage+(tr("pixel_audit.regions_2")+" ")+row.regions.length+"."+
      (row.regions.length?("\n"+tr("pixel_audit.largest_by_area_and_change")+" ")+row.regions.slice(0,5).map(r=>(r.change>0?"+":"")+r.change+"%, "+r.pixels+(" "+tr("library.px"))).join("\n"):"");
    try{
      const image=new Image();
      image.src=previewUrl("/api/frame?"+new URLSearchParams({slot:p.slot,i:p.source,pos:p.pos,rev:revision}));
      await image.decode();
      if(ticket!==drawRequest||!dialog.open)return;
      canvas.width=image.width;canvas.height=image.height;canvas.hidden=false;
      const ctx=canvas.getContext("2d");ctx.drawImage(image,0,0);
      if(after&&el("pixelMask").checked){
        const mask=new Image();mask.src=pixelMaskUrl(project,row.to,revision,report.loop);
        await mask.decode();
        if(ticket!==drawRequest||!dialog.open)return;
        ctx.drawImage(mask,0,0,canvas.width,canvas.height);
      }
      if(after&&el("pixelBoxes").checked)for(const region of row.regions){
        ctx.strokeStyle=region.change>0?"#ffd45a":"#62d5ff";
        ctx.lineWidth=Math.max(1,image.width/400);ctx.strokeRect(...region.box);
      }
    }catch{if(ticket===drawRequest)el("pixelDetails").textContent=tr("pixel_audit.could_not_show_the_frame_check_for");}
  }
  async function run(){
    if(!el("pixelPercent").reportValidity())return;
    const ticket=++request;
    project=scene;revision=state.revision;
    el("pixelResults").hidden=true;el("pixelRun").disabled=true;
    el("pixelStatus").textContent=tr("pixel_audit.checking_all_visible_transitions_at_original_resolution");
    try{
      const loop=el("reviewLoop").checked,percent=el("pixelPercent").valueAsNumber;
      const cached=reviewedPixels(project,revision,loop,percent);
      const result=cached??await get("/api/pixel-audit?"+new URLSearchParams({project,rev:revision,percent,loop:+loop}));
      if(ticket!==request||!dialog.open)return;
      report=result;
      el("pixelStatus").textContent=(cached?tr("inspector.technical_analysis"):tr("pixel_audit.brightness_check"))+" / "+(loop?tr("diagnostics.loop_enabled"):tr("diagnostics.loop_disabled"))+" / "+result.width+" × "+result.height+(tr("pixel_audit.transitions")+" ")+result.pairs.length+
        (tr("pixel_audit.flagged")+" ")+result.pairs.filter(r=>r.regions.length).length+
        (tr("pixel_audit.threshold")+" ")+result.threshold+(tr("pixel_audit.from")+" ")+result.min_pixels+(" "+tr("pixel_audit.pixels")+" ")+result.seconds+(" "+tr("pixel_audit.s"));
      el("pixelFilter").value=result.pairs.some(r=>r.from>=r.to||report.pictures[r.from].slot!==report.pictures[r.to].slot)?"seams":"top";
      el("pixelResults").hidden=false;list();
    }catch(err){if(ticket===request)el("pixelStatus").textContent=err.message;}
    finally{if(ticket===request)el("pixelRun").disabled=false;}
  }
  el("openPixelAudit").onclick=()=>{
    if(mode!=="after"||trial){error(Error(tr("pixel_audit.open_the_current_edit_for_final_checks")));return;}
    stop();closeMenus();dialog.showModal();run();
  };
  el("pixelRun").onclick=run;
  el("pixelPercent").oninput=()=>{
    ++request;++drawRequest;
    el("pixelRun").disabled=false;el("pixelResults").hidden=true;
    el("pixelStatus").textContent=tr("pixel_audit.threshold_changed_recalculate_brightness");
  };
  el("pixelClose").onclick=()=>dialog.close();
  dialog.onclose=()=>{request++;drawRequest++;el("pixelRun").disabled=false;report=null;};
  el("pixelFilter").onchange=list;select.onchange=changePair;
  el("pixelLoop").onclick=()=>repeatRegion(Number(regionSelect.value));
  for(const id of ["pixelBoxes","pixelMask"])el(id).onchange=()=>paint(displayedAfter);
  el("pixelPrev").onclick=()=>paint(false);el("pixelNext").onclick=()=>paint(true);
  el("pixelJump").onclick=()=>{
    const row=selectedPair();dialog.close();
    if(row&&scene===project&&state.revision===revision)jumpOutput(row.to-1);
  };
})();
