"use strict";

function sourceThumb(i,slot=scene,raw=0,layer=null,pos=i){
  const img=new Image();img.alt="";img.loading="lazy";img.draggable=false;
  img.src=frameUrl({key:slot,i,raw,layer,pos},96)+"&donor=1";return img;
}
function restoreReplacement(first,slot=scene){
  return mutate("remove-picture",{i:first-1},slot);
}
function pickSource(target,slot=scene,displayIndex=target,initialAsset=null,lane=null){
  const d=state.slots[slot],first=target+1,current=d.plan.edit_donors?.[target]??d.plan.indices[planIndex(d.plan,target)]??d.recipe.holds?.[target];
  const ref=slot+"/"+d.meta.id+"/"+target;
  const patch=laneLayout.patches?.[lane]?.[ref];
  const base=track.children[displayIndex], adding=lane!==null&&!patch&&laneLayout.lanes[+base.dataset.row]!==lane;
  function applySource(body){
    if(lane===null)return mutate("picture-source",body,slot);
    return timelineEdit("patch",{lane,frames:[ref],points:patch?.points??[],opacity:patch?.opacity??1,
      invert:!!patch?.invert,smooth:patch?.smooth??false,handles:patch?.handles??[],feather:patch?.feather??0,note:patch?.note??"",
      image:body.asset,source_frame:body.frame,source_slot:body.source_slot});
  }
  choose(displayIndex);
  el("sourceHeading").textContent=(adding?(tr("report.add_frame")+" "):(tr("source_picker.replacement_for")+" "))+sourceLabel(slot,target)+" / "+(lane===null?names[slot]:laneTitle(lane));
  const select=el("sourceSet"),query=el("sourceQuery"),input=el("pictureFile"),remove=el("removeReplacement");
  const pageSize=24;
  let page=0;
  select.replaceChildren();
  const clips=new Set();
  function group(title,options){
    if(!options.length)return;
    const g=document.createElement("optgroup");g.label=title;
    for(const [id,label] of options)g.append(option(id,label));
    select.append(g);
  }
  const parts=projectParts(scene);
  group(tr("source_picker.on_project_timeline"),parts.map(({key},i)=>{
    clips.add(key);return ["clip/"+key,names[key]+(parts.length>1?(tr("source_picker.clip")+" ")+(i+1):"")];
  }));
  const sections=projectSections();
  for(const section of sections){
    group(sections.length>1?(tr("source_picker.clip_projects")+" ")+section.name:tr("source_picker.clip_projects_2"),
      section.items.filter(p=>!p.assembly&&!clips.has(p.key)).map(p=>["clip/"+p.key,p.title]));
  }
  group(tr("frame_settings.source_videos"),Object.entries(state.resources).filter(([,a])=>a.kind==="video").map(([id,a])=>["video/"+id,a.name]));
  group(tr("source_picker.images"),[["art/",tr("source_picker.all_images")]]);
  const asset=state.resources[initialAsset];
  select.value=asset?(asset.kind==="video"?"video/"+initialAsset:"art/"):"clip/"+slot;
  query.value=asset?.kind==="art"?displayLabel(asset.name):"";
  remove.hidden=lane===null?(current==null||current===target)&&!d.recipe.art_frames?.[target]&&!d.recipe.repairs[target]:!patch;
  remove.onclick=()=>{
    sourcePicker.close();
    const result=lane===null?restoreReplacement(first,slot):timelineEdit("remove_patch",{lane,frames:[ref]});
    result?.catch(error);
  };
  el("uploadPicture").onclick=()=>input.click();
  input.value="";
  input.onchange=async()=>{
    const file=input.files[0];if(!file)return;
    try{
      const data=await importResource(file,"art");
      sourcePicker.close();await refresh(data);
      await applySource({i:target,asset:data.imported_asset});
    }catch(err){error(err);}
  };
  function render(){
    const [kind,id]=select.value.split("/"),filter=displayLabel(query.value).trim().toLocaleLowerCase();
    const images=kind==="art",clip=state.slots[id],video=state.resources[id];
    query.placeholder=images?tr("source_picker.image_name"):tr("source_picker.frame_number");
    let list;
    if(images)list=Object.entries(state.resources).filter(([,a])=>a.kind==="art"&&displayLabel(a.name).toLocaleLowerCase().includes(filter)).sort((a,b)=>a[1].name.localeCompare(b[1].name,"ru"));
    else{
      const count=kind==="clip"?clip.meta.count:video.count;
      list=filter?(/^\d+$/.test(filter)&&+filter>=1&&+filter<=count?[+filter-1]:[]):Array.from({length:count},(_,i)=>i);
    }
    const pages=Math.max(1,Math.ceil(list.length/pageSize));page=Math.max(0,Math.min(page,pages-1));
    const grid=el("sourceChoices");grid.classList.toggle("image-choices",images);
    const buttons=list.slice(page*pageSize,(page+1)*pageSize).map(value=>{
      const b=node("button","");let body;
      if(images){
        const [key,a]=value;
        const label=displayLabel(a.name);
        b.append(assetThumb(key),node("span",label));b.dataset.tip=label;body={i:target,asset:key};
      }else{
        const i=value,label=kind==="clip"?sourceLabel(id,i):String(i+1);
        const reset=lane===null&&kind==="clip"&&id===slot&&i===target;
        b.setAttribute("aria-label",reset?(tr("source_picker.restore_source_frame")+" ")+first:(tr("source_picker.use_frame")+" ")+(i+1));
        b.setAttribute("aria-pressed",String(kind==="clip"&&id===slot&&i===current));
        const donor=kind==="clip"?clip.plan.indices[planIndex(clip.plan,i)]??(Number.isInteger(clip.recipe.holds?.[i])?clip.recipe.holds[i]:i):i;
        b.append(kind==="clip"?sourceThumb(reset?i:donor,id,Number(reset),reset?"base":null,i):assetThumb(id,i),node("span",label));
        body=kind==="clip"?{i:target,source_slot:id,frame:i}:{i:target,asset:id,frame:i};
      }
      b.onclick=()=>{sourcePicker.close();applySource(body)?.catch(error);};
      return b;
    });
    grid.replaceChildren(...(buttons.length?buttons:[node("p",images?tr("source_picker.no_images_found"):tr("source_picker.frame_not_found"),"muted")]));
    el("sourcePages").hidden=pages<2;el("sourcePage").textContent=(page+1)+" / "+pages;
    el("sourcePrev").disabled=page===0;el("sourceNext").disabled=page===pages-1;
  }
  select.onchange=()=>{page=0;query.value="";render();};
  query.oninput=()=>{page=0;render();};
  el("sourcePrev").onclick=()=>{page--;render();};el("sourceNext").onclick=()=>{page++;render();};
  page=asset?0:Math.floor(target/pageSize);
  render();sourcePicker.showModal();select.focus();
}
