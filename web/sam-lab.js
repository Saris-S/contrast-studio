"use strict";

const maskLab=(()=>{
  const t=(key,values)=>tr("sam."+key,values);
  const preference="labs.sam";
  const request=(context,body)=>modifierRequest("sam-mask",body,context);
  const dialog=()=>el("samLab");
  const ownerButton=()=>el("samEnabled");
  function visibility(){
    for(const entry of document.querySelectorAll(".sam-launch"))entry.hidden=!ownerButton().checked;
  }
  async function installation(){
    const output=el("samInstallation");
    output.textContent=t("checking");
    try{
      const data=await request({},{mode:"status"});
      output.textContent=t(data.available?"ready":"unavailable");
    }catch{output.textContent=t("unavailable");}
  }
  function bind(){
    el("samPlay").append(el("fxPlay").firstElementChild.cloneNode(true));
    el("samLoop").append(el("fxLoop").firstElementChild.cloneNode(true));
    const option=ownerButton();
    option.checked=editorPrefs.getItem(preference)!=="off";
    option.onchange=()=>{
      editorPrefs.setItem(preference,option.checked?"on":"off");
      visibility();
    };
    visibility();
    const settings=el("studioPreferences");
    new MutationObserver(()=>{if(settings.open)installation();}).observe(settings,{attributes:true,attributeFilter:["open"]});
    bindFilmstripPan(el("samRail"),el("samRail"),event=>event.shiftKey);
    el("fxSam").onclick=effect;
  }
  function effect(){
    if(!fx||fx.tracking||fx.onPair)return;
    const draft=fx,owner=activeMask(draft),index=draft.maskIndex;
    if(!owner.mask)return;
    stopEffect();
    open({
      host:el("fxDialog"),project:draft.project,media:draft.media,positions:draft.positions,at:draft.at,
      fixed:!!draft.config.projectPreset,replace:!!owner.mask.points.length,
      valid:()=>draft===fx&&activeMask(fx)===owner&&fx.maskIndex===index,
      use(options){
        const feather=owner.mask.points.length||owner.feather_keys?owner.mask.feather??0:0;
        owner.mask={...options.mask,feather};
        delete owner.shape_keys;
        if(options.track)owner.track=options.track;
        else delete owner.track;
        selectContour(index,t("change"));
      }
    });
  }
  function source(frame,media,width=0){
    return "/api/frame?"+new URLSearchParams({slot:frame.slot,pos:frame.pos,i:frame.i,w:width,media_rev:media});
  }
  function open(config){
    const modal=dialog();
    if(modal.open)return;
    closeTip();closeMenus();
    const controller=new AbortController(),signal=controller.signal;
    const listen=(target,type,fn)=>target.addEventListener(type,fn,{signal});
    const frames=config.positions.map(i=>outputFrame(i));
    const rail=el("samRail"),scope=el("samScope"),run=el("samRun"),use=el("samUse");
    const guides=el("samGuides"),visible=el("samVisible"),progress=el("samProgress");
    const simple=el("samSimple"),play=el("samPlay"),loop=el("samLoop");
    let variants=null,playing=null,repeat=true;
    const canTrack=!config.fixed&&frames.filter(f=>!f.hidden).length>1;
    const defaultAt=frames[config.at]?.hidden?frames.findIndex(f=>!f.hidden):config.at;
    let at=Math.max(0,defaultAt),tool="positive",sequence=0,loaded=false;
    let prompts={},preview=null,job=null,capabilities=null,strip=null,history=null;
    const frame=()=>frames[at];
    const hint=()=>prompts[at]??{positive:[],negative:[]};
    const safe=()=>!signal.aborted&&modal.open;
    const current=()=>config.host.open&&config.valid()&&scene===config.project&&state.media_revision===config.media;
    const labels=positions=>positions.map(pos=>frames.find(f=>f.index+1===pos)?.label??String(pos)).join(", ");
    const activeHints=()=>scope.value==="track"?Object.entries(prompts):prompts[at]?[[String(at),prompts[at]]]:[];
    const ready=()=>activeHints().length&&activeHints().every(([,p])=>p.positive.length||p.box);
    const selection=()=>({
      tool,hint:hint(),showHints:guides.checked,showShape:visible.checked,locked:!!job||!!playing||!loaded,
      points:preview?.track?preview.track[at]:preview?.mask.points
    });
    const surface=samCanvas(el("samStage"),el("samCanvas"),selection,edit,signal);
    function status(message,problem=false){
      progress.textContent=message;
      progress.classList.toggle("problem",problem);
    }
    function sync(){
      const busy=!!job||!!playing,p=hint(),points=p.positive.length+p.negative.length;
      play.disabled=!!job||!current()||!frames.some(f=>!f.hidden&&f.duration>0);
      syncPreviewButtons(play,loop,!!playing,repeat,job?t("preparing"):"");
      el("samPoints").textContent=t("info",{frames:Object.keys(prompts).length,points});
      el("samClear").disabled=busy||!prompts[at];
      el("samHint").textContent=t(tool==="box"?"draw":"hint");
      for(const button of el("samTools").children){
        button.setAttribute("aria-pressed",String(button.dataset.tool===tool));
        button.disabled=busy;
      }
      scope.disabled=busy||!canTrack||frames.length>(capabilities?.maxFrames??0);
      visible.disabled=!preview;
      simple.disabled=!variants?.simple||busy;
      run.textContent=t(job?"stop":"run");
      run.classList.toggle("stopping",!!job);
      run.disabled=job?job.stopping:busy||!capabilities?.available||!ready()||!loaded||!current();
      run.dataset.tip=t(job?"stop_tip":!capabilities?.available?"unavailable":ready()?"run_tip":"need");
      use.disabled=busy||!preview||!loaded||!current();
      use.dataset.tip=t(!preview?"review_first":config.replace?"replace_tip":"use_tip");
      for(const cell of rail.children)cell.toggleAttribute("data-marked",!!prompts[cell.dataset.index]);
      history?.sync();
      surface.paint();
    }
    function invalidate(){
      preview=null;variants=null;visible.checked=true;
      el("samDescription").textContent=t("one");
      el("samWarnings").hidden=true;
      for(const cell of rail.querySelectorAll("[data-issue]"))cell.removeAttribute("data-issue");
      if(capabilities?.available)status(activeHints().length&&!ready()?t("need"):"");
    }
    function record(){
      invalidate();history.record(t("change"));sync();
    }
    function edit(mode,value){
      const p=hint();
      if(mode==="box")p.box=value;
      else{
        const canvas=el("samCanvas");
        const near=p[mode].findIndex(([x,y])=>Math.hypot((x-value[0])*canvas.clientWidth,(y-value[1])*canvas.clientHeight)<7);
        if(near>=0&&guides.checked)p[mode].splice(near,1);
        else if(p.positive.length+p.negative.length>=(capabilities?.maxPoints??64)){
          status(t("maximum",{n:capabilities?.maxPoints??64}),true);return;
        }else p[mode].push(value);
      }
      guides.checked=true;
      if(p.box||p.positive.length||p.negative.length)prompts[at]=p;
      else delete prompts[at];
      record();
    }
    function pause(){
      if(!playing)return;
      cancelAnimationFrame(playing.animation);
      playing=null;
      el("samFrameStatus").textContent="";
    }
    function showIndex(index){
      at=index;
      strip?.select(at);
      el("samCurrent").textContent=t("picture")+" / "+frame().label;
    }
    async function playback(){
      if(playing){seek(at);return;}
      const reel=[];
      let length=0;
      frames.forEach((f,i)=>{
        if(f.hidden||!f.duration)return;
        reel.push({at:i,start:length,urls:[source(f,config.media)]});
        length+=f.duration*1000;
      });
      if(!length)return;
      const player=playing={at,animation:0},active=()=>playing===player&&safe();
      ++sequence;sync();
      const message=el("samFrameStatus");
      try{
        await preparePreview(reel,active,text=>{message.textContent=text;});
        if(!active())return;
        message.textContent="";
        playPreview(player,reel,length,active,()=>repeat,images=>{
          showIndex(player.at);
          surface.setImage(images[0]);
          el("samPoints").textContent=t("info",{frames:Object.keys(prompts).length,
            points:hint().positive.length+hint().negative.length});
        },seek);
      }catch{if(active()){seek(at);status(t("image_error"),true);}}
    }
    async function seek(index){
      if(!safe()||index<0||index>=frames.length)return;
      pause();showIndex(index);loaded=false;
      const ticket=++sequence,f=frame(),message=el("samFrameStatus");
      surface.setImage(null);
      el("samCurrent").dataset.tip=t("picture_tip");
      message.textContent=f.hidden?t("hidden"):"";
      sync();
      if(f.hidden)return;
      const image=new Image();
      image.src=source(f,config.media);
      try{
        await image.decode();
        if(ticket!==sequence||!safe())return;
        loaded=true;surface.setImage(image);sync();
      }catch{if(ticket===sequence&&safe())message.textContent=t("image_error");}
    }
    function issues(positions,message,reports=[]){
      const warnings=el("samWarnings");
      warnings.replaceChildren(node("span",message));warnings.hidden=false;
      for(const pos of positions){
        const i=frames.findIndex(f=>f.index+1===pos);
        if(i<0)continue;
        rail.children[i]?.setAttribute("data-issue","");
        const button=action(frames[i].label,()=>seek(i));
        const reasons=reports.find(f=>f.position===pos)?.issues??[];
        button.dataset.tip=reasons.length?reasons.map(code=>t("issue_"+code)).join(" "):
          t("issue",{frame:frames[i].label});
        warnings.append(button);
      }
    }
    function chooseVariant(){
      if(!variants)return;
      const result=simple.checked&&variants.simple?variants.simple:variants;
      preview=result.options;
      el("samWarnings").hidden=true;
      for(const cell of rail.querySelectorAll("[data-issue]"))cell.removeAttribute("data-issue");
      const problem=result.frames.filter(f=>f.issues.length);
      if(problem.length)issues(problem.map(f=>f.position),t("loss"),problem);
      el("samDescription").textContent=t("check");
      status(t("summary",{count:result.frames.length,vertices:preview.mask.points.length}));
      sync();
    }
    function stopJob(){
      if(!job||job.stopping)return;
      job.stopping=true;
      request(config,{mode:"cancel",job:job.id}).catch(()=>{});
      sync();
    }
    async function poll(ticket){
      if(job!==ticket||!safe())return;
      try{
        const data=await request(config,{mode:ticket.stopping?"cancel":"progress",job:ticket.id});
        if(job!==ticket||!safe())return;
        if(data.running&&["preparing","loading","segmenting","tracking","converting","finished"].includes(data.stage)){
          const amount=data.total&&data.completed?"  "+data.completed+" / "+data.total:"";
          status(t(data.stage)+amount);
        }
      }catch{ /* The preview request reports transport errors. */ }
      if(job===ticket)ticket.timer=setTimeout(()=>poll(ticket),600);
    }
    async function calculate(){
      if(job){stopJob();return;}
      if(run.disabled)return;
      const hints=activeHints().map(([i,p])=>({position:frames[i].index+1,...p}));
      const anchor=hints.find(p=>p.position===frame().index+1)?.position??hints[0].position;
      const positions=scope.value==="track"?frames.map(f=>f.index+1):[anchor];
      const id=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,"0")).join("");
      const ticket=job={id,stopping:false,timer:null};
      invalidate();status(t("preparing"));sync();
      ticket.timer=setTimeout(()=>poll(ticket),450);
      try{
        const result=await request(config,{job:id,positions,anchor,prompts:hints,detail:"both"});
        if(!safe()||job!==ticket)return;
        if(ticket.stopping){status(t("cancelled"));return;}
        if(!current()){status(t("stale"),true);return;}
        if(!result.ok){
          if(result.missing?.length)issues(result.missing,t("need"));
          status(t(result.error||"failed",{frames:labels(result.missing??[])}),true);
          return;
        }
        variants=result;
        if(!result.simple)simple.checked=false;
        chooseVariant();
      }catch(error){if(safe())status(error.message||t("failed"),true);}
      finally{
        clearTimeout(ticket.timer);
        if(job===ticket){job=null;if(safe())sync();}
      }
    }
    function dispose(){
      if(signal.aborted)return;
      pause();
      if(job){clearTimeout(job.timer);stopJob();}
      controller.abort();strip?.dispose();history?.dispose();
      surface.setImage(null);
    }
    function exit(){
      dispose();modal.close();
    }
    listen(config.host,"close",()=>{if(!config.host.open)exit();});
    listen(modal,"close",()=>{if(!modal.open)dispose();});
    listen(modal,"cancel",event=>{event.preventDefault();exit();});
    listen(el("samClose"),"click",exit);
    listen(el("samTools"),"click",e=>{
      const button=e.target.closest("[data-tool]");
      if(button){tool=button.dataset.tool;sync();}
    });
    listen(guides,"change",surface.paint);
    listen(visible,"change",surface.paint);
    listen(simple,"change",chooseVariant);
    listen(play,"click",playback);
    listen(loop,"click",()=>{repeat=!repeat;sync();});
    listen(el("samClear"),"click",()=>{delete prompts[at];record();});
    listen(scope,"change",()=>{invalidate();sync();});
    listen(run,"click",calculate);
    listen(use,"click",()=>{
      if(!current()){status(t("stale"),true);return;}
      if(!preview||job)return;
      exit();config.use(preview);
    });
    listen(modal,"keydown",event=>{
      if(event.defaultPrevented||event.target.closest("select,input"))return;
      if(event.code==="Space"&&!event.target.closest("button")){event.preventDefault();play.click();return;}
      const next=railStep(event.key,at,frames.length);
      if(next!==null){event.preventDefault();seek(next);}
    });
    let scrub=null;
    function drag(event){
      if(scrub!==event.pointerId)return;
      const item=document.elementFromPoint(event.clientX,event.clientY)?.closest("#samRail [data-index]");
      if(item&&+item.dataset.index!==at)seek(+item.dataset.index);
    }
    listen(rail,"pointerdown",event=>{
      if(event.button||event.shiftKey||!event.isPrimary||!event.target.closest("[data-index]"))return;
      rail.setPointerCapture(event.pointerId);scrub=event.pointerId;drag(event);
    });
    listen(rail,"pointermove",drag);
    listen(rail,"lostpointercapture",()=>{scrub=null;});
    listen(rail,"contextmenu",event=>event.preventDefault());

    scope.value=canTrack?"track":"static";
    scope.hidden=frames.length===1;
    el("samScopeTitle").textContent=t(scope.hidden?"single":"scope");
    el("samLimit").hidden=true;
    guides.checked=simple.checked=true;
    use.textContent=t(config.replace?"replace":"draft");
    el("samTransport").hidden=frames.length===1;
    invalidate();
    modal.showModal();
    history=bindDraftHistory(modal,use,()=>prompts,data=>{prompts=data;invalidate();sync();},()=>!!job||!!playing);
    if(frames.length>1){
      const items=frames.map(f=>({label:f.label,tip:f.label+" / "+(f.index+1),title:f.label}));
      strip=filmstrip(rail,rail,items,seek,i=>({
        url:frames[i].hidden?null:source(frames[i],config.media,96),hidden:frames[i].hidden
      }));
    }
    status(t("checking"));seek(at);
    request(config,{mode:"status"}).then(data=>{
      if(!safe())return;
      capabilities=data;
      const limit=el("samLimit");
      if(config.fixed||frames.length>data.maxFrames){
        scope.value="static";
        limit.textContent=config.fixed?t("preset"):t("limit",{n:data.maxFrames});
        limit.hidden=false;
      }
      status(data.available?"":t("unavailable"),!data.available);
      sync();
    }).catch(()=>{if(safe())status(t("unavailable"),true);});
  }
  return {bind,open};
})();
maskLab.bind();
