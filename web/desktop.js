"use strict";

const studioConfig=JSON.parse(document.getElementById("startupData").textContent);

// WebView origins are ephemeral. User settings follow the library, including the last open project.
const editorPrefs=(()=>{
  let saved=Object.assign(Object.create(null),studioConfig.preferences);
  let changes=Object.create(null),timer,sequence=Promise.resolve();
  function flush(){
    clearTimeout(timer);
    const ui=changes;
    if(!Object.keys(ui).length)return sequence;
    changes=Object.create(null);
    sequence=sequence.catch(()=>{}).then(()=>sendJSON("/api/settings",{ui},true));
    return sequence;
  }
  function setItem(key,value){
    if((saved[key]??null)===value)return;
    changes[key]=value;
    if(value===null)delete saved[key];
    else saved[key]=String(value);
    clearTimeout(timer);
    timer=setTimeout(()=>flush().catch(error),125);
  }
  window.addEventListener("pagehide",()=>flush());
  return {getItem:key=>saved[key]??null,setItem,removeItem:key=>setItem(key,null),flush};
})();

function tr(key,values={}){
  const text=studioConfig.words[key]??key;
  return text.replace(/\{([a-zA-Z0-9_]+)\}/g,(token,name)=>values[name]??token);
}

async function sendJSON(url,body,keepalive=false){
  const response=await fetch(url,{method:"POST",headers:{"X-Contrast-Studio":"1","Content-Type":"application/json"},
    keepalive,body:JSON.stringify(body)});
  const data=await response.json();
  if(!response.ok)throw Error(data.error);
  return data;
}

function requestStudio(action,request={},project=scene||null,options={}){
  return sendJSON("/api/v1",{action,project,request,...options});
}

function showDesktopControls(){
  const empty=!Object.keys(state.slots).length&&!Object.keys(state.assemblies).length;
  el("welcome").hidden=!empty;
  el("workspace").classList.toggle("library-empty",empty);
  el("archiveProject").disabled=!scene||!projectParts(scene).length;
  el("archiveStatus").textContent="";
}

const desktopControls=(()=>{
  let busy=false,config=null;
  function showSettings(data){
    config=data;
    el("agentAccess").value=data.access;
    el("agentDirectoryList").replaceChildren(...data.directories.map(folder=>{
      const row=node("div","","access-row");
      const name=node("span",folder);
      const remove=action("×",async()=>showSettings(await sendJSON("/api/settings",{remove:folder})));
      remove.dataset.tip=tr("desktop.revoke_agent_access_to_this_folder");
      remove.setAttribute("aria-label",remove.dataset.tip);
      row.append(name,remove);
      return row;
    }));
    el("agentInbox").textContent=data.inbox;
    el("agentExports").textContent=data.exports;
    el("agentConfig").value=JSON.stringify(data.agent,null,2);
  }
  async function connect(){
    try{showSettings(await get("/api/settings"));}
    catch(err){error(err);}
  }
  function protectDrafts(){
    const hasText=draft=>["title","note","alternatives","verification","revisit"].some(key=>draft[key]?.trim());
    return busy||busyEdit||timingDraft?.dirty||trial||disabledGroups.size||
      markerPanel.pending()||canvasDrafts.size||passportDrafts.size||qcDrafts.size||
      document.querySelector("dialog[open]:not(#studioPreferences)")||
      (!el("projectNoise").hidden&&!el("pnReset").disabled)||
      hasText(Object.fromEntries(new FormData(el("decisionForm"))))||[...decisionDrafts.values()].some(hasText)||
      ["projectName","variantFilters","variantObservation"].some(id=>el(id).value.trim());
  }
  async function language(){
    const language=el("languagePicker").value;
    await editorPrefs.flush();
    await sendJSON("/api/settings",{language});
    if(protectDrafts()){
      el("languageStatus").textContent=tr("desktop.language_saved_reopen_the_editor_after_finishing");
      return;
    }
    sessionStorage.setItem("resume-language",JSON.stringify({scene,selected,mode,cursor,scroll:strip.scrollLeft}));
    location.reload();
  }
  async function resumeLanguage(){
    const data=sessionStorage.getItem("resume-language");
    if(!data)return;
    sessionStorage.removeItem("resume-language");
    const previous=JSON.parse(data);
    if(scene===previous.scene&&track.childElementCount){
      if(mode!==previous.mode){mode=previous.mode;configure(previous.cursor);}
      if(previous.selected>=0)choose(previous.selected,{follow:false});
      strip.scrollLeft=previous.scroll;
    }
    showPreferences("studioPreferences","languageOptions");
  }
  async function fileAction(action,files=null){
    if(busy||busyEdit||!state)return;
    busy=true;
    const buttons=["welcomeImport","importProject","archiveProject","restoreProject","welcomeRestore"];
    for(const id of buttons)el(id).disabled=true;
    const status=el(el("welcome").hidden?"archiveStatus":"welcomeStatus");
    status.textContent=action==="archive"?tr("desktop.packing_project"):tr("desktop.opening_files");
    try{
      const data={revision:state.revision};
      if(action==="prepare"){
        data.folder=el("projectFolder").value;
        const name=el("projectName").value.trim();
        if(name)data.name=name;
        if(files?.length){
          data.clips=[];
          for(const file of files){
            status.textContent=file.name;
            const update=await importResource(file,"video");
            await refresh(update);
            data.revision=update.revision;
            data.clips.push({asset:update.imported_asset});
          }
          data.name=name||files[0].name.replace(/\.[^.]*$/,"").slice(0,80);
        }
      }
      const result=await requestStudio(action,data,action==="archive"?scene:null);
      if(result.cancelled){status.textContent="";return;}
      if(action==="archive"){status.textContent=result.path;return;}
      status.textContent="";
      await refresh();
      el("projectName").value="";
      openLibraryProject(result.project);
    }catch(err){
      status.textContent=err.message;
      if(status.closest("[hidden]"))error(err);
    }finally{
      busy=false;
      for(const id of buttons)el(id).disabled=false;
      el("archiveProject").disabled=!scene||!projectParts(scene).length;
    }
  }
  function bind(){
    const picker=el("languagePicker");
    for(const [code,info] of Object.entries(studioConfig.languages)){
      picker.add(new Option([info.flag,info.name].filter(Boolean).join(" "),code));
    }
    picker.value=studioConfig.language;
    picker.onchange=()=>language().catch(err=>{picker.value=studioConfig.language;error(err);});
    el("languageStatus").textContent=studioConfig.diagnostics.join(" ");
    el("studioSettings").addEventListener("click",connect);
    el("agentAccess").onchange=async e=>{
      try{showSettings(await sendJSON("/api/settings",{access:e.target.value}));}
      catch(err){error(err);connect();}
    };
    el("shareDirectory").onclick=()=>sendJSON("/api/authorize",{}).then(showSettings).catch(error);
    el("copyConnection").onclick=async()=>{
      try{
        await navigator.clipboard.writeText(el("agentConfig").value);
        el("agentStatus").textContent=tr("desktop.copied");
      }catch{
        const field=el("agentConfig");
        field.closest("details").open=true;
        field.focus();field.select();
        el("agentStatus").textContent=tr("desktop.press_ctrl_c_to_copy");
      }
    };
    for(const id of ["welcomeImport","importProject"])el(id).onclick=()=>fileAction("prepare");
    for(const id of ["restoreProject","welcomeRestore"])el(id).onclick=()=>fileAction("restore");
    el("archiveProject").onclick=()=>fileAction("archive");
    el("welcomeAgent").onclick=()=>{connect();showPreferences("studioPreferences","agentOptions");};
    const panel=el("welcome");
    panel.ondragover=e=>{e.preventDefault();panel.classList.add("drop-active");};
    panel.ondragleave=()=>panel.classList.remove("drop-active");
    panel.ondrop=e=>{
      e.preventDefault();panel.classList.remove("drop-active");
      const files=Array.from(e.dataTransfer.files);
      if(files.length)fileAction("prepare",files);
    };
    el("stopJob").onclick=async()=>{
      const stop=el("stopJob");
      stop.disabled=true;
      try{await requestStudio("cancel",{id:stop.dataset.job});}
      catch(err){error(err);}
    };
  }
  return {bind,resumeLanguage};
})();
