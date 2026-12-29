"use strict";

// Each library project has one entry. Timeline instances keep their own order and identity.
function projectSections(){
  const groups=Object.entries(state.folders??{}).map(([id,f])=>({id,name:f.name,items:[]}));
  const root={id:"",name:tr("project_folders.unfiled"),items:[]},owners=new Map();
  for(const group of groups)for(const key of state.folders[group.id].projects)owners.set(key,group);
  const add=(key,name,assembly)=>{
    const section=owners.get(key)??root,title=displayLabel(name);
    const prefix=section.name+" - ";
    const short=section.id&&title.startsWith(prefix)?title.slice(prefix.length):title;
    section.items.push({key,title,caption:short||title,assembly});
  };
  for(const [key,d] of Object.entries(state.slots))if(!d.owner)add(key,names[key]??key,false);
  for(const [key,d] of Object.entries(state.assemblies))add(key,d.name,true);
  for(const group of groups){
    const captions=new Map();
    for(const item of group.items)captions.set(item.caption,(captions.get(item.caption)??0)+1);
    for(const item of group.items)if(captions.get(item.caption)>1)item.caption=item.title;
  }
  return [...groups,root];
}

function fillProjectOptions(select,sections,include){
  const previous=select.value;
  select.replaceChildren();
  for(const section of sections){
    const items=section.items.filter(include);
    if(!items.length)continue;
    const parent=sections.length>1?document.createElement("optgroup"):select;
    if(parent!==select){parent.label=section.name;select.append(parent);}
    for(const item of items)parent.append(new Option(item.title,item.key));
  }
  if([...select.options].some(o=>o.value===previous))select.value=previous;
}

const projectPicker=(()=>{
  const paths={
    folder:"M3 19V5h7l3 3h8v11ZM3 9h18",
    clip:"M4 4h16v16H4Zm6 4 6 4-6 4Z",
    assembly:"M3 5h18v14H3Zm0 4h18M8 9v10m7-10v10",
    edit:"M4 16 16 4l4 4L8 20H4Zm9-9 4 4",
    caret:"m9 6 6 6-6 6",
    check:"M4 12l5 5L20 6"
  };
  function icon(kind){
    const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
    const path=document.createElementNS(svg.namespaceURI,"path");
    svg.setAttribute("viewBox","0 0 24 24");svg.setAttribute("aria-hidden","true");
    path.setAttribute("d",paths[kind]);svg.append(path);return svg;
  }
  const foldKey=id=>"contrast-project-folder-"+id;
  let sections=[],draft=null,saving=false,menu,tree,filter,field,trigger;
  function errorMessage(text=""){
    el("folderError").hidden=!text;el("folderError").textContent=text;
  }
  function updateForm(){
    const removing=!!draft?.removing;
    el("projectMenuTitle").textContent=!draft?tr("studio.projects"):removing?tr("project_folders.delete_folder"):draft.id?tr("project_folders.edit_folder"):tr("studio.new_folder");
    el("newFolder").hidden=!!draft;
    el("folderNameField").hidden=el("folderCount").hidden=!draft||removing;
    el("folderActions").hidden=!draft;
    el("deleteFolder").hidden=!draft?.id||removing;
    filter.hidden=tree.hidden=removing;
    el("folderRemoval").hidden=!removing;
    if(!draft)return;
    el("folderCount").textContent=(tr("project_folders.selected")+" ")+draft.keys.size;
    const save=control("saveFolder",HTMLButtonElement);
    save.textContent=removing?tr("studio.delete_folder"):draft.id?tr("settings.save"):tr("studio.create");
    save.classList.toggle("remove",removing);
    const current=state.folders?.[draft.id];
    const unchanged=current&&field.value.trim()===current.name&&current.projects.length===draft.keys.size&&
      current.projects.every(key=>draft.keys.has(key));
    save.disabled=saving||draft.stale||(!removing&&(!field.value.trim()||unchanged));
    if(removing)el("folderRemoval").firstElementChild.textContent=tr("project_folders.delete_folder_2")+draft.original+"»?";
  }
  function startEdit(id=""){
    const folder=state.folders?.[id];
    draft={id,original:folder?.name??"",keys:new Set(folder?.projects),removing:false,stale:false};
    field.value=draft.original;
    errorMessage();render();tree.scrollTop=0;
    if(folder)tree.querySelector('[data-folder="'+id+'"] .catalog-heading')?.scrollIntoView({block:"start"});
    field.focus();field.select();
  }
  function cancel(){
    if(saving)return;
    if(draft?.removing){draft.removing=false;updateForm();el("deleteFolder").focus();return;}
    draft=null;errorMessage();render();filter.focus();
  }
  function projectRow(item){
    const {key,title,assembly}=item;
    const row=node(draft?"label":"button","","catalog-item");
    row.dataset.project=key;
    row.dataset.tipTitle=title;
    setTip(row,{title,text:assembly?tr("project_folders.sequence"):tr("project_folders.clip_project"),
      footer:!draft&&sections.length>1?tr("project_folders.drag_a_project_into_a_folder_to"):""});
    if(draft){
      const box=document.createElement("input");
      box.type="checkbox";box.checked=draft.keys.has(key);
      box.onchange=()=>{
        if(box.checked)draft.keys.add(key);else draft.keys.delete(key);
        updateForm();
      };
      row.append(box);
    }else{
      row.onclick=()=>{menu.hidePopover();openLibraryProject(key);};
      row.setAttribute("aria-current",String(scene===key));
    }
    row.append(icon(assembly?"assembly":"clip"),node("span",item.caption,"catalog-title"));
    if(!draft&&scene===key)row.append(icon("check"));
    return row;
  }
  function groupBlock(section,items,searching){
    const {id,name}=section,block=node("div","","catalog-folder");
    block.dataset.folder=id;
    const heading=node("div","","catalog-heading"),list=node("div","","catalog-children");
    const fold=node("button","","catalog-fold");
    fold.append(icon("caret"));
    if(id)fold.append(icon("folder"));
    fold.append(node("span",name,"catalog-title"),node("span",String(items.length),"catalog-size"));
    fold.dataset.tipTitle=name;
    fold.dataset.tip=tr("project_folders.expand_or_collapse_the_project_list");
    function expand(open){
      fold.setAttribute("aria-expanded",String(open));list.hidden=!open;
    }
    expand(searching||!!draft||editorPrefs.getItem(foldKey(id))!=="closed");
    fold.onclick=()=>{
      if(!searching&&!draft){
        if(list.hidden)editorPrefs.removeItem(foldKey(id));else editorPrefs.setItem(foldKey(id),"closed");
      }
      expand(list.hidden);
    };
    heading.append(fold);
    if(id&&!draft){
      const edit=node("button","","catalog-edit");
      edit.setAttribute("aria-label",tr("project_folders.edit_folder_2")+name+"»");
      edit.dataset.tip=tr("project_folders.rename_this_folder_choose_projects_or_delete");
      edit.append(icon("edit"));edit.onclick=()=>startEdit(id);heading.append(edit);
    }
    if(sections.length>1)block.append(heading);
    else list.hidden=false;
    for(const item of items)list.append(projectRow(item));
    if(!items.length)list.append(node("div",tr("project_folders.no_projects"),"catalog-empty"));
    block.append(list);return block;
  }
  function render(){
    updateForm();
    const query=filter.value.trim().toLocaleLowerCase();
    const content=document.createDocumentFragment();
    for(const section of sections){
      const match=section.name.toLocaleLowerCase().includes(query);
      const items=match?section.items:section.items.filter(item=>item.title.toLocaleLowerCase().includes(query));
      if(!items.length&&(!match||draft))continue;
      content.append(groupBlock(section,items,!!query));
    }
    if(!content.childElementCount)content.append(node("div",tr("project_folders.no_results"),"catalog-empty"));
    tree.replaceChildren(content);
  }
  function sync(foldersChanged=false){
    const next=projectSections(),path=el("projectPath");
    if(draft&&!saving&&JSON.stringify(sections)!==JSON.stringify(next)){
      draft.stale=true;
      errorMessage(tr("project_folders.the_project_list_changed_discard_the_draft"));
    }
    sections=next;
    const active=sections.find(g=>g.items.some(item=>item.key===scene));
    const current=active?.items.find(item=>item.key===scene);
    const title=current?.caption??cutNames[scene]??names[scene]??tr("project_folders.choose_a_project");
    path.replaceChildren();
    if(active?.id)path.append(icon("folder"),node("span",active.name,"catalog-parent"),node("span","/","catalog-separator"));
    path.append(node("span",title,"catalog-title"));
    trigger.dataset.tipTitle=active?.id?active.name+" / "+title:title;
    trigger.dataset.tip=tr("project_folders.open_another_project_or_manage_library_folders");
    trigger.setAttribute("aria-label",(tr("project_folders.open_project")+" ")+trigger.dataset.tipTitle);
    trigger.disabled=false;
    if(current)editorPrefs.setItem("contrast-open-project",scene);
    fillProjectOptions(el("groupSlot"),sections,p=>!p.assembly);
    if(state.assemblies[scene])fillProjectOptions(el("partProject"),sections,p=>p.key!==scene);
    if(foldersChanged)renderInstanceLinks(true);
    const folder=control("projectFolder",HTMLSelectElement),previous=folder.value;
    folder.replaceChildren(new Option(tr("project_folders.unfiled"),""),...sections.filter(g=>g.id).map(g=>new Option(g.name,g.id)));
    folder.value=state.folders?.[previous]?previous:"";
    el("projectFolderField").hidden=sections.length===1;
    if(menu.matches(":popover-open"))render();
  }
  async function save(request){
    if(saving)return;
    saving=true;menu.inert=true;menu.setAttribute("aria-busy","true");errorMessage();
    try{
      const result=await mutate("folders",request);
      draft=null;filter.value="";
      editorPrefs.removeItem(foldKey(result.folder));sync(true);menu.inert=false;
      if(menu.matches(":popover-open")){
        const group=[...tree.children].find(g=>g.dataset.folder===result.folder);
        group?.querySelector("button")?.focus({preventScroll:true});
        group?.scrollIntoView({block:"nearest"});
      }
    }catch(err){
      errorMessage(err.message);
      if(!menu.matches(":popover-open"))error(err);
    }finally{
      saving=false;menu.inert=false;menu.removeAttribute("aria-busy");updateForm();
    }
  }
  function submit(){
    if(!draft||control("saveFolder",HTMLButtonElement).disabled)return;
    const folder=draft.id;
    if(draft.removing)return save({op:"delete",folder});
    return save({...(folder?{op:"update",folder}:{op:"create"}),name:field.value,projects:[...draft.keys]});
  }
  function bindDrop(){
    let drag=null,skipClick=false,scrollFrame=0;
    function destination(x,y){
      const block=document.elementFromPoint(x,y)?.closest("#projectTree [data-folder]");
      return block===drag.source?null:block;
    }
    function highlight(){
      const {x,y}=drag,rect=tree.getBoundingClientRect(),scroll=tree.scrollTop;
      if(x>=rect.left&&x<=rect.right)tree.scrollTop+=y<rect.top+16?-10:y>rect.bottom-16?10:0;
      const target=destination(x,y);
      if(drag.target!==target){
        drag.target?.classList.remove("drop-folder");
        target?.classList.add("drop-folder");drag.target=target;
      }
      if(tree.scrollTop!==scroll)scrollFrame=requestAnimationFrame(highlight);
    }
    tree.onpointerdown=e=>{
      if(!e.isPrimary||e.button!==0)return;
      skipClick=false;
      const row=e.target.closest("button[data-project]");
      if(!row||sections.length===1||e.pointerType==="touch")return;
      drag={id:e.pointerId,row,source:row.closest("[data-folder]"),x:e.clientX,y:e.clientY};
      row.setPointerCapture(e.pointerId);
    };
    tree.onpointermove=e=>{
      if(drag?.id!==e.pointerId)return;
      if(!skipClick){
        if(Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<5)return;
        skipClick=true;closeTip();drag.row.classList.add("moving-project");
      }
      drag.x=e.clientX;drag.y=e.clientY;
      cancelAnimationFrame(scrollFrame);highlight();
    };
    function finish(e){
      if(drag?.id!==e.pointerId)return;
      const target=skipClick&&e.type==="pointerup"&&destination(e.clientX,e.clientY);
      const key=drag.row.dataset.project;
      cancelAnimationFrame(scrollFrame);drag.row.classList.remove("moving-project");
      drag.target?.classList.remove("drop-folder");drag=null;
      if(target)save({op:"move",folder:target.dataset.folder,projects:[key]});
    }
    for(const name of ["pointerup","pointercancel","lostpointercapture"])tree.addEventListener(name,finish);
    tree.addEventListener("click",e=>{
      if(skipClick&&e.detail){e.preventDefault();e.stopPropagation();skipClick=false;}
    },true);
  }
  function bind(){
    menu=el("projectMenu");tree=el("projectTree");filter=el("projectFilter");
    field=el("folderName");trigger=el("projectSelect");
    function position(){
      const rect=trigger.getBoundingClientRect();
      const above=innerHeight-rect.bottom<320&&rect.top>innerHeight-rect.bottom;
      menu.style.top=above?"auto":rect.bottom+4+"px";
      menu.style.bottom=above?innerHeight-rect.top+4+"px":"auto";
      menu.style.left=rect.left+"px";menu.style.width=rect.width+"px";
      menu.style.maxHeight=(above?rect.top:innerHeight-rect.bottom)-12+"px";
    }
    menu.addEventListener("beforetoggle",e=>{
      if(e.newState!=="open")return;
      if(!draft){filter.value="";errorMessage();}
      position();render();
    });
    menu.addEventListener("toggle",e=>{
      if(e.newState!=="open")return;
      (draft?field:filter).focus({preventScroll:true});
      if(!draft)tree.querySelector('[aria-current="true"]')?.scrollIntoView({block:"nearest"});
    });
    for(const event of ["resize","scroll"])window.addEventListener(event,()=>{if(menu.matches(":popover-open"))position();});
    el("newFolder").onclick=()=>startEdit();
    el("saveFolder").onclick=submit;el("cancelFolder").onclick=cancel;
    el("deleteFolder").onclick=()=>{draft.removing=true;errorMessage();updateForm();el("cancelFolder").focus();};
    field.oninput=()=>{if(!draft.stale)errorMessage();updateForm();};
    filter.oninput=()=>{render();tree.scrollTop=0;};
    menu.onkeydown=e=>{
      e.stopPropagation();
      if(e.key==="Escape"&&draft){e.preventDefault();cancel();}
      if(e.key==="Enter"&&e.target===field){e.preventDefault();submit();}
      if(e.key==="Enter"&&e.target===filter&&!draft){
        const first=[...tree.querySelectorAll("button.catalog-item")].find(row=>row.getClientRects().length);
        first?.click();
      }
      if(!["ArrowUp","ArrowDown"].includes(e.key)||e.target===field)return;
      const rows=[filter,...tree.querySelectorAll("button,input")].filter(row=>row.getClientRects().length);
      const index=rows.indexOf(e.target);
      if(index<0)return;
      e.preventDefault();rows[index+(e.key==="ArrowUp"?-1:1)]?.focus();
    };
    bindDrop();
  }
  return {bind,sync};
})();
