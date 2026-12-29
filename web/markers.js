"use strict";

const markerPanel=(()=>{
  const sessions=new Map();
  let view=null,loading=0,writing=false,cancelDrag=null;
  const $=key=>el("marker"+key);
  const fields=["Kind","Target","First","Last","Icon","Color","Label","Value","Metadata"];
  const colors={gold:tr("markers.gold"),sky:tr("markers.blue"),mint:tr("markers.mint"),rose:tr("markers.rose"),violet:tr("markers.violet"),slate:tr("markers.gray")};
  const icons={pin:tr("markers.pin"),flag:tr("markers.flag"),star:tr("markers.star"),eye:tr("markers.eye"),cut:tr("markers.cut"),sound:tr("markers.sound")};
  const kinds={point:tr("markers.point"),range:tr("markers.range")};
  const listBlock=()=>control("markerListBlock",HTMLDetailsElement);
  function session(){
    if(!sessions.has(scene))sessions.set(scene,{edit:null});
    return sessions.get(scene);
  }
  const current=()=>view&&view.project===scene&&view.revision===state.revision;
  const available=()=>state&&(state.assemblies[scene]||state.slots[scene])&&mode==="after"&&!trial&&!disabledGroups.size&&!timingDraft?.dirty;
  const take=id=>view?.clips.find(c=>c.clip===id);
  const interval=kind=>kind==="range";
  const address=cue=>cue.error?"!":cue.first+(cue.first===cue.last?"":"-"+cue.last);
  const eventInfo=cues=>markerTip(cues,view,session().edit?.id);
  const describe=c=>c?c.ordinal+". "+c.name:"";
  const selectedLocal=id=>(take(id)?.positions.indexOf(selectedOutput+1)??-1)+1;
  function editBlock(){
    if(!current()||!available()||writing||busyEdit)return tr("markers.wait_for_the_timeline_to_update");
    const edit=session().edit;
    if(edit?.stale)return tr("markers.the_timeline_changed_reopen_this_marker");
    if(edit?.dirty||edit&&!edit.id)return tr("markers.save_or_close_the_marker_form_first");
    return "";
  }
  function bindMarker(button,item){
    const {cues}=item;
    const labels=cues.map(c=>markerTitle(c)+" / "+address(c));
    button.setAttribute("aria-label",describe(take(cues[0].clip))+" / "+labels.join(", "));
    const range=cues.some(c=>interval(c.kind));
    const help=[cues.length>1?tr("markers.click_again_to_cycle_through_markers"):"",
      range?tr("markers.drag_an_edge_to_resize_or_the"):tr("markers.drag_to_move_this_marker"),
      tr("markers.right_click_for_marker_actions")].filter(Boolean).join(" ");
    setTip(button,()=>({
      ...eventInfo(cues),footer:editBlock()||help
    }));
    button.onclick=()=>{
      openMarker(cues);
      if(cues.length>1&&button.matches(":hover,:focus-visible"))scheduleTip(button,true);
    };
    button.onpointerdown=event=>{
      if(event.button!==0||!event.isPrimary||cancelDrag)return;
      const source=view;
      cancelDrag=startMarkerDrag(event,view,item,session().edit?.id,editBlock(),next=>{
        cancelDrag=null;
        if(!next)return;
        const reason=editBlock();
        if(source!==view||reason){error(Error(reason||tr("markers.markers_changed_try_moving_it_again")));return;}
        return save({upsert:[markerPayload(next)]},true).catch(error);
      });
    };
  }
  function feedback(text,bad=false){
    $("Status").textContent=text;
    $("Status").classList.toggle("marker-error",bad);
  }
  function report(err){
    if(!$("Editor").hidden)$("FormError").textContent=err.message;
    else feedback(err.message,true);
  }
  function position(){
    if(!current()||$("Pane").hidden||running)return;
    const here=selectedLocal(session().edit?.Target);
    for(const key of ["SetFirst","SetLast"])setDisabled($(key),!here||inspectedCell?tr("markers.select_an_output_frame_in_this_clip"):"");
    for(const row of $("List").querySelectorAll("button")){
      const n=selectedLocal(row.dataset.clip);
      row.classList.toggle("at-frame",!!n&&+row.dataset.a<=n&&n<=+row.dataset.b);
    }
  }
  function renderLane(labels){
    cancelDrag?.();
    if($("Menu").matches(":popover-open"))$("Menu").hidePopover();
    renderMarkerTrack(current()&&available()?view:null,labels,bindMarker,contextMenu,session().edit?.id);
  }
  function redrawLane(){
    el("metricLabels").querySelector(".marker-headings")?.remove();
    const labels=el("metricLabels"),headers=labels.querySelector(".lane-headers");
    renderLane(labels);
    if(headers)labels.prepend(headers);
    labels.style.paddingBottom=(strip.offsetHeight-strip.clientHeight)+"px";
  }
  function controls(){
    const availableFrames=current()&&view.clips.some(c=>c.frames);
    $("New").disabled=!availableFrames||writing||!!session().edit;
    $("Export").disabled=!current()||writing||!view.events.length;
    $("Save").disabled=writing||!current()||session().edit?.stale||!availableFrames;
    $("Delete").disabled=writing||!current()||session().edit?.stale;
  }
  function signature(id){
    return JSON.stringify([view.clips,view.events.find(c=>c.id===id)]);
  }
  async function sync(force=false){
    if(writing&&!force&&view?.project===scene)return;
    const ticket=++loading,project=scene,rev=state.revision;
    if(!available()||(!state.markerProjects?.includes(scene)&&$("Pane").hidden&&!$("Tab").matches('[aria-pressed="true"]')&&!session().edit)){
      view=null;$("ListBlock").hidden=true;redrawLane();
      feedback(available()?"":tr("markers.select_a_saved_project_in_the_edited"));
      return;
    }
    if(!force&&current()){position();return;}
    if(view?.project!==project){view=null;$("ListBlock").hidden=true;feedback(tr("markers.loading_markers"));}
    controls();
    try{
      const data=await get("/api/markers?"+new URLSearchParams({project,rev}));
      if(ticket!==loading||scene!==project||state.revision!==rev)return;
      view=data;
      const mem=session(),edit=mem.edit;
      if(edit&&edit.rev!==rev){
        if(edit.signature===signature(edit.id))edit.rev=rev;
        else if(edit.id&&!edit.dirty){
          const cue=view.events.find(c=>c.id===edit.id);
          mem.edit=cue?editorValues(cue,cue.clip):null;
        }else edit.stale=true;
      }
      $("ListBlock").hidden=false;
      feedback("");
      renderList();renderEditor();redrawLane();
    }catch(err){
      if(ticket!==loading||scene!==project)return;
      view=null;$("ListBlock").hidden=true;feedback(err.message,true);redrawLane();
    }
  }
  function renderList(){
    $("Count").textContent=String(view.events.length);
    $("List").replaceChildren(...view.events.map(cue=>{
      const row=action("",()=>openEditor(cue));
      row.dataset.kind=cue.color;row.dataset.id=cue.id;row.dataset.clip=cue.clip;
      row.dataset.a=cue.first;row.dataset.b=cue.last;
      row.classList.toggle("marker-error",!!cue.error);
      row.setAttribute("aria-pressed",String(session().edit?.id===cue.id));
      const detail=node("div","");
      detail.append(node("strong",markerTitle(cue)),node("small",cue.error||describe(take(cue.clip))));
      row.append(studioIcon(markerIcons[cue.icon]),detail,node("b",address(cue)));
      setTip(row,()=>eventInfo([cue]));
      return row;
    }));
    position();
  }
  function openMarker(cues){
    el("markerTab").click();
    const activeId=session().edit?.id;
    const cue=cues[(cues.findIndex(c=>c.id===activeId)+1)%cues.length];
    openEditor(cue);
  }
  function contextMenu(event,items,row){
    event.preventDefault();
    if(cancelDrag||!current())return;
    closeTip();
    const anchor=event.target.closest("button")?.getBoundingClientRect();
    const keyboard=anchor&&!event.clientX&&!event.clientY;
    const x=keyboard?anchor.left+anchor.width/2:event.clientX,y=keyboard?anchor.bottom:event.clientY;
    const column=frameAtPointer(x)+1,source=view;
    const target=markerTarget(view,column);
    const frames=target?.frames.filter(n=>!outputFrame(target.clip.positions[n-1]-1).hidden)??[];
    const destination=target?.clip;
    const currentCues=items.find(i=>i.a<=column&&column<=i.b)?.cues??[];
    const header=node("strong",destination?describe(destination):tr("studio.markers"));
    header.append(node("small",(tr("frame_settings.source_frame")+" ")+frameAddress(column-1).label));
    const parts=[header],reason=editBlock();
    function chooseCue(run){
      closeMenus();closeTip();
      if(source!==view||!current())throw Error(tr("markers.markers_changed_reopen_the_menu"));
      el("markerTab").click();
      run();
    }
    if(reason){
      parts.push(node("small",reason));
      if(session().edit)parts.push(action(tr("markers.return_to_edit"),()=>chooseCue(()=>{
        listBlock().open=true;$("Editor").scrollIntoView({block:"start"});
      })));
    }else{
      if(currentCues.length){
        const group=node("div","","marker-menu-list");
        for(const cue of currentCues){
          const button=action("",()=>chooseCue(()=>openEditor(cue)));
          button.dataset.kind=cue.color;
          button.dataset.id=cue.id;
          button.append(studioIcon(markerIcons[cue.icon]),node("span",markerTitle(cue)),node("small",address(cue)));
          setTip(button,()=>eventInfo([cue]));
          group.append(button);
        }
        parts.push(node("small",tr("inspector.edit")),group);
      }
      if(frames.length){
        const frame=document.createElement("select");
        for(const n of frames)frame.add(new Option((tr("studio.frame")+" ")+n,String(n)));
        if(frames.length>1){
          const label=node("label",tr("markers.occurrence"));
          if(frames.includes(selectedLocal(destination.clip)))frame.value=selectedLocal(destination.clip);
          label.append(frame);parts.push(label);
        }
        const group=node("div","","marker-menu-add");
        for(const kind of view.schema.kinds){
          const button=action("",()=>chooseCue(()=>{
            openEditor(null,+frame.value,kind,destination.clip);
          }));
          button.dataset.kind=interval(kind)?"mint":"gold";
          button.append(studioIcon(markerIcons[interval(kind)?"flag":"pin"]),node("span",kinds[kind]));
          button.dataset.tip=interval(kind)?tr("markers.start_a_range_here_drag_either_edge"):
            tr("markers.add_a_marker_to_this_frame");
          group.append(button);
        }
        parts.push(node("small",tr("markers.add")),group);
      }else parts.push(node("small",tr("markers.choose_a_visible_output_frame")));
    }
    openMenu("markerMenu",x,y,parts);
  }
  function editorValues(cue,clip,first=null,kind=null){
    const target=take(clip)??view.clips.find(c=>selectedLocal(c.clip))??view.clips.find(c=>c.frames);
    const start=first??cue?.first??(selectedLocal(target?.clip)||1);
    return {id:cue?.id,rev:view.revision,dirty:false,signature:signature(cue?.id),
      Kind:kind??cue?.kind??"point",Target:target?.clip??"",First:start,Last:cue?.last??start,
      Icon:cue?.icon??(kind==="range"?"flag":"pin"),Color:cue?.color??(kind==="range"?"mint":"gold"),
      Label:cue?.label??"",Value:cue?.value??"",Metadata:cue?.metadata?JSON.stringify(cue.metadata):""};
  }
  function openEditor(cue=null,first=null,kind=null,clip=null){
    if(!current()||writing)return;
    const mem=session();
    if(mem.edit?.dirty){report(Error(tr("markers.save_or_close_the_marker_form_first")));return;}
    const edit=mem.edit=editorValues(cue,clip??cue?.clip,first,kind);
    if(cue&&!cue.error)jumpOutput(cue.startPosition-1);
    if(first!=null&&take(edit.Target))jumpOutput(take(edit.Target).positions[first-1]-1);
    listBlock().open=true;
    renderEditor();renderList();
    $("Editor").scrollIntoView({block:"nearest"});
  }
  function updateLimits(edit){
    const max=take(edit.Target)?.frames??0,range=interval(edit.Kind);
    for(const key of ["First","Last"])$(key).max=max;
    $("Editor").dataset.kind=edit.Color;
    $("Last").min=+edit.First||1;
    $("EndRow").hidden=$("Last").disabled=!range;
    $("FirstLabel").textContent=range?tr("markers.first_frame"):tr("studio.frame");
  }
  function renderEditor(){
    const edit=session().edit;
    $("Track").querySelectorAll("[data-events]").forEach(button=>{
      button.classList.toggle("marker-selected",!!edit?.id&&button.getAttribute("data-events").split(" ").includes(edit.id));
    });
    controls();
    $("Editor").hidden=!edit;
    if(!edit)return;
    $("Title").textContent=edit.id?tr("markers.edit_marker"):tr("markers.new_marker");
    $("Delete").hidden=!edit.id;
    $("Target").replaceChildren(...view.clips.map(c=>new Option(describe(c),c.clip)));
    $("Color").replaceChildren(...view.schema.colors.map(c=>new Option(colors[c],c)));
    $("Icon").replaceChildren(...view.schema.icons.map(c=>new Option(icons[c],c)));
    for(const key of fields)$(key).value=edit[key];
    updateLimits(edit);
    $("FormError").textContent=edit.stale?tr("markers.this_marker_changed_copy_your_draft_and"):view.events.find(c=>c.id===edit.id)?.error??"";
    position();
  }
  async function save(change,keepEditor=false){
    if(!current()||!available()||writing)throw Error(tr("markers.wait_for_the_timeline_to_update"));
    const project=scene,mem=session();
    writing=true;controls();
    try{
      await mutate("markers",{project,...change});
      if(!keepEditor)mem.edit=null;
      if(scene===project)await sync(true);
    }finally{
      writing=false;
      if(scene===project)controls();
    }
  }
  function readForm(){
    const edit=session().edit;
    if(!edit)return;
    for(const key of fields)edit[key]=$(key).value;
    edit.dirty=true;
    if(+edit.First>+edit.Last)edit.Last=$("Last").value=edit.First;
    updateLimits(edit);position();
  }
  function saveEntry(){
    const edit=session().edit;
    if(!edit||edit.stale||edit.rev!==state.revision)throw Error(tr("markers.review_the_current_timeline"));
    let metadata;
    try{metadata=JSON.parse(edit.Metadata.trim()||"{}");}
    catch{throw Error(tr("markers.enter_a_json_object_in_metadata"));}
    return save({upsert:[markerPayload({id:edit.id,clip:edit.Target,kind:edit.Kind,label:edit.Label,
      value:edit.Value,first:+edit.First,last:+edit.Last,color:edit.Color,icon:edit.Icon,metadata})]});
  }
  function bind(){
    $("New").onclick=()=>openEditor();
    $("Cancel").onclick=()=>{session().edit=null;renderEditor();renderList();};
    $("Editor").oninput=readForm;
    $("Editor").onsubmit=e=>{e.preventDefault();Promise.resolve().then(saveEntry).catch(report);};
    $("Delete").onclick=()=>save({remove:[session().edit.id]}).catch(report);
    $("Export").onclick=()=>exportMarkers().catch(report);
    for(const key of ["First","Last"])$("Set"+key).onclick=()=>{
      const n=selectedLocal(session().edit.Target);
      if(n){$(key).value=n;readForm();}
    };
  }
  async function exportMarkers(){
    if(!current())return;
    const result=await requestStudio("marker-export",{revision:view.revision});
    if(result.path)feedback(result.path);
  }
  return {bind,sync,position,renderLane,pending:()=>[...sessions.values()].some(s=>s.edit?.dirty)};
})();
