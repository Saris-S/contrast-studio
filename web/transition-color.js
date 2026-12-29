"use strict";

const colorDialog=el("colorDialog");
let colorSession=null, colorRequest=0, colorAnimation=0;

function drawColorFrame(){
  const s=colorSession;
  const index=s.preview.windows[s.edge][s.offset];
  const frame=s.preview.frames[index];
  const images=s.images.get(index);
  const image=(s.after&&images.after)||images.before;
  const canvas=el("colorCanvas");
  if(canvas.width!==image.width||canvas.height!==image.height){
    canvas.width=image.width;canvas.height=image.height;
  }
  canvas.getContext("2d").drawImage(image,0,0);
  el("colorFrame").textContent=(tr("studio.frame")+" ")+frame.number;
}
function advanceColor(now){
  const s=colorSession;
  if(!s||!s.playing)return;
  const window=s.preview.windows[s.edge];
  const elapsed=(now-s.started)/1000;
  const t=elapsed%s.period;
  let offset=0, end=s.preview.frames[window[0]].time;
  while(offset+1<window.length&&t>=end)end+=s.preview.frames[window[++offset]].time;
  if(offset!==s.offset){s.offset=offset;drawColorFrame();}
  colorAnimation=requestAnimationFrame(advanceColor);
}
function colorPlayback(playing){
  const s=colorSession;
  cancelAnimationFrame(colorAnimation);
  s.playing=playing;
  el("colorPlay").textContent=playing?tr("layer.pause"):tr("quality.repeat");
  if(playing){
    const window=s.preview.windows[s.edge];
    s.period=window.reduce((v,i)=>v+s.preview.frames[i].time,0);
    const offset=window.slice(0,s.offset).reduce((v,i)=>v+s.preview.frames[i].time,0);
    s.started=performance.now()-offset*1000;
    colorAnimation=requestAnimationFrame(advanceColor);
  }
}
async function openColorReview(first,last,saved=false){
  if(trial||disabledGroups.size||mode!=="after")throw Error(tr("transition_color.open_the_current_edit_to_match_colors"));
  const request=++colorRequest,project=scene,revision=state.revision;
  closeMenus();stop();
  el("colorReview").hidden=true;
  el("colorStatus").textContent=(tr("transition_color.matching_visible_frames")+" ")+first+"-"+last+"…";
  colorDialog.showModal();
  try{
    const preview=await get("/api/transition-color?"+new URLSearchParams({project,first,last,rev:revision,saved:Number(saved)}));
    if(request!==colorRequest)return;
    const images=new Map();
    await Promise.all(Object.entries(preview.frames).map(async ([i,frame])=>{
      const pair={};
      for(const key of ["before","after"]){
        if(!frame[key])continue;
        const img=new Image();img.src=frame[key];await img.decode();pair[key]=img;
      }
      images.set(Number(i),pair);
    }));
    if(request!==colorRequest)return;
    colorSession={preview,images,project,revision,first,last,edge:0,offset:0,playing:false,after:false};
    el("colorStatus").textContent=(tr("history.scope")+" ")+first+"-"+last+(tr("tone_curves.visible_frames")+" ")+preview.count+
      (tr("transition_color.references")+" ")+preview.anchors.join((" "+tr("comparison_view.and")+" "));
    const describe=(sample)=>{
      const rgb=sample.rgb?.map((g,i)=>"RGB"[i]+" "+((g-1)*100).toLocaleString(studioConfig.language,{signDisplay:"exceptZero",maximumFractionDigits:1})+"%").join(", ");
      return (tr("studio.frame")+" ")+sample.frame+(tr("transition_color.region_match")+" ")+sample.coverage+"%"+(rgb?", "+rgb:"");
    };
    if(saved)el("colorEvidence").textContent=preview.title;
    else{
      const ends=preview.samples.length===1?preview.samples:[preview.samples[0],preview.samples.at(-1)];
      el("colorEvidence").textContent=ends.map(describe).join("\n")+"\n"+(preview.issue||tr("transition_color.correction_is_limited_to_10_per_channel"));
    }
    el("colorEdge").value="0";el("colorBefore").setAttribute("aria-pressed","true");
    el("colorAfter").setAttribute("aria-pressed","false");
    el("colorApply").hidden=saved;el("colorApply").disabled=!!preview.issue;el("colorAfter").disabled=!!preview.issue;
    el("colorReview").hidden=false;
    drawColorFrame();colorPlayback(true);
  }catch(err){if(request===colorRequest)el("colorStatus").textContent=err.message;}
}
el("matchColor").onclick=()=>openColorReview(...(tempBrace??[selected+1,selected+1])).catch(error);
el("reviewColor").onclick=()=>openColorReview(...(tempBrace??[selected+1,selected+1]),true).catch(error);
el("colorClose").onclick=()=>colorDialog.close();
colorDialog.onclose=()=>{++colorRequest;cancelAnimationFrame(colorAnimation);colorSession=null;};
el("colorPlay").onclick=()=>colorPlayback(!colorSession.playing);
el("colorEdge").onchange=()=>{
  colorSession.edge=Number(el("colorEdge").value);colorSession.offset=0;
  drawColorFrame();colorPlayback(colorSession.playing);
};
for(const id of ["colorBefore","colorAfter"])el(id).onclick=()=>{
  colorSession.after=id==="colorAfter";
  for(const other of ["colorBefore","colorAfter"])el(other).setAttribute("aria-pressed",String(other===id));
  drawColorFrame();
};
el("colorApply").onclick=async ()=>{
  const {project,first,last,revision}=colorSession;
  el("colorApply").disabled=true;
  try{
    if(scene!==project||state.revision!==revision)throw Error(tr("transition_color.the_edit_changed_close_this_window_and"));
    await mutate("transition-color",{project,first,last,revision});
    colorDialog.close();
  }catch(err){el("colorStatus").textContent=err.message;}
};
