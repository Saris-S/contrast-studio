"use strict";

function checkedInstances(){
  return [...el("linkTargets").querySelectorAll("input:checked:not(:disabled)")].map(box=>box.value);
}
function refreshLinkButtons(){
  const targets=checkedInstances(),links=laneLayout.instance_links??{};
  el("linkAdd").disabled=!targets.some(id=>!links[id]);
  el("linkUpdate").disabled=!targets.length;
  el("linkDetach").disabled=!targets.some(id=>links[id]);
  el("linkInfo").textContent=tr("instance_links.linking_remembers_the_selection_changes_are_copied");
  el("linkUpdate").textContent=tr("library.update");
}
function renderInstanceLinks(sourcesOnly=false){
  const panel=el("linkPanel"),select=el("linkSource"),list=el("linkTargets");
  if(sourcesOnly&&panel.hidden)return;
  if(!sourcesOnly)panel.hidden=true;
  if(mode!=="after"||!state.assemblies[scene]||trial||disabledGroups.size)return;
  const links=laneLayout.instance_links??{},parts=projectParts(scene);
  let start=0;
  const options=parts.map(({key},i)=>{
    const d=state.slots[key],first=start+1;
    start+=d.meta.count;
    return {key,asset:d.meta.id,title:(i+1)+". "+displayLabel(names[key])+(" "+tr("comparison_view.symbol")+" ")+first+"-"+start};
  });
  const originals=projectSections().flatMap(section=>section.items.filter(p=>!p.assembly).map(({key,caption})=>({
    key,asset:state.slots[key].meta.id,title:(section.id?section.name:tr("studio.project"))+" / "+caption})));
  const available=[...options,...originals].filter(o=>!links[o.key]&&options.some(t=>t.key!==o.key&&t.asset===o.asset));
  if(!available.length)return;
  const selectedSource=select.value;
  select.replaceChildren(...available.map(o=>new Option(o.title,o.key)));
  select.value=available.find(o=>o.key===selectedSource)?.key??available.find(o=>Object.values(links).includes(o.key))?.key??available[0].key;
  if(sourcesOnly&&select.value===selectedSource)return;
  const source=available.find(o=>o.key===select.value);
  if(select.dataset.project!==scene||source.key!==selectedSource)el("linkFull").checked=false;
  select.dataset.project=scene;
  panel.hidden=false;list.replaceChildren();
  for(const target of options){
    if(target.asset!==source.asset||target.key===source.key)continue;
    const label=node("label"),box=node("input");
    box.type="checkbox";box.value=target.key;
    box.checked=links[target.key]===source.key;
    box.disabled=!!links[target.key]&&!box.checked||Object.values(links).includes(target.key);
    box.onchange=refreshLinkButtons;
    label.append(box,node("span",target.title));
    if(box.checked)label.append(node("small",tr("instance_links.linked")));
    if(box.disabled)label.append(node("small",tr("instance_links.other_link")));
    list.append(label);
  }
  el("linkFull").onchange=refreshLinkButtons;
  refreshLinkButtons();
}
async function applyLinks(op){
  const targets=checkedInstances(),info=el("linkInfo"),button=el("linkUpdate"),full=el("linkFull").checked;
  if(op==="sync_instances"&&button.textContent===tr("library.update")){
    button.textContent=(tr("modifier.apply_to")+" ")+targets.length;
    info.textContent=tr("instance_links.images_color_overlays_and_local_effects_will")+(full?tr("instance_links.visibility_and_timing"):"")+tr("instance_links.shared_brackets_across_joins_are_preserved_press");
    return;
  }
  try{
    await timelineEdit(op,{source:el("linkSource").value,targets,full});
    info.textContent=op==="sync_instances"?(tr("instance_links.updated")+" ")+targets.length:op==="unlink_instances"?tr("instance_links.unlinked"):tr("instance_links.link_saved");
  }catch(err){info.textContent=err.message;}
}
