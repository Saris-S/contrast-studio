"use strict";

// Only the current request may publish an image, an error or the end of loading.
function requestOwner(){
  let current;
  function cancel(){current?.abort();current=null;}
  function start(){
    cancel();
    const token=current=new AbortController();
    return {signal:token.signal,active:()=>current===token};
  }
  return {start,cancel};
}
function numericPair(row,title,min,max,step,changed,restore,integer=false){
  const pair=["range","number"].map(type=>{
    const field=node("input");
    Object.assign(field,{type,min,max,step:type==="range"?step:integer?1:"any",required:true});
    field.setAttribute("aria-label",title);
    row.append(field);
    return field;
  });
  for(const [j,field] of pair.entries()){
    field.oninput=()=>{
      if(field.validity.valid)pair[1-j].value=field.value;
      changed(field);
    };
    if(restore)field.onblur=field.onchange=()=>restore(field);
  }
  return pair;
}

function syncApply(button,changed,valid=true,pending=false){
  button.disabled=!changed||!valid||pending;
  button.dataset.tip=pending?tr("drafts.wait_for_the_operation_to_finish"):!valid?tr("drafts.check_settings"):
    !changed?tr("drafts.no_changes_to_save"):tr("drafts.save_the_edit_in_the_project");
}

// Only the persistent part of a draft participates in history. A pointer
// gesture can produce hundreds of previews, but commits a single checkpoint.
function draftHistory(read,restore,notify=()=>{}){
  const past=[],future=[];
  let current=structuredClone(read()),group=null,restoring=false;
  function record(label,gesture=null){
    if(restoring)return;
    const value=read();
    if(JSON.stringify(current)===JSON.stringify(value))return;
    if(!gesture||gesture!==group){
      past.push({value:current,label});
      if(past.length>80)past.shift();
    }
    group=gesture;current=structuredClone(value);future.length=0;
    if(JSON.stringify(past.at(-1)?.value)===JSON.stringify(current)){past.pop();group=null;}
    notify();
  }
  function step(redo){
    const from=redo?future:past,to=redo?past:future;
    if(!from.length)return;
    const {value,label}=from.pop();
    to.push({value:current,label});current=value;group=null;restoring=true;
    try{restore(structuredClone(value));}finally{restoring=false;notify();}
  }
  return {record,step,label:redo=>(redo?future:past).at(-1)?.label};
}
function bindDraftHistory(host,anchor,read,restore,blocked=()=>false){
  host._history?.dispose();
  const controller=new AbortController(),opts={signal:controller.signal,capture:true};
  let gesture=null;
  const bar=node("span","","draft-history");
  const buttons=[false,true].map(redo=>{
    const button=action(redo?"↷":"↶",()=>{if(!blocked())history.step(redo);});
    button.setAttribute("aria-keyshortcuts",redo?"Control+Y Control+Shift+Z":"Control+Z");
    bar.append(button);return button;
  });
  const history=draftHistory(read,restore,sync);
  function sync(){
    buttons.forEach((button,i)=>{
      const label=history.label(i);
      button.disabled=!label||blocked();
      button.dataset.tip=(i?tr("drafts.redo"):tr("studio.undo"))+(label?" / "+label:"")+(i?" (Ctrl+Y)":" (Ctrl+Z)");
      button.setAttribute("aria-label",button.dataset.tip);
    });
  }
  function dispose(){
    controller.abort();bar.remove();
    if(host._history===api)delete host._history;
  }
  const api=host._history={dispose,sync,bar,record:label=>history.record(label,typing??gesture)};
  // Consecutive digits in a focused number field are one edit.
  let typing=null;
  host.addEventListener("input",e=>{
    if(e.target instanceof HTMLInputElement&&e.target.type==="number"&&e.target===document.activeElement)
      typing??={};
  },opts);
  host.addEventListener("focusout",()=>{typing=null;},opts);
  anchor?.before(bar);sync();
  host.addEventListener("pointerdown",()=>{gesture={};},opts);
  for(const name of ["pointerup","pointercancel"])window.addEventListener(name,()=>{gesture=null;},opts);
  document.addEventListener("keydown",event=>{
    if(!(event.ctrlKey||event.metaKey)||event.altKey||!["KeyZ","KeyY"].includes(event.code))return;
    if(host===document.body&&document.querySelector("dialog[open]"))return;
    // Removing a focused key or disabling Undo can return focus to the body.
    if(!host.contains(event.target)&&!(event.target===document.body&&host.matches(":modal")&&
       document.querySelectorAll("dialog:modal").length===1))return;
    event.preventDefault();event.stopImmediatePropagation();
    if(!blocked())history.step(event.code==="KeyY"||event.shiftKey);
  },opts);
  host.addEventListener("close",e=>{if(e.target===host&&!host.open)dispose();},opts);
  return api;
}

function tween(mode,t){
  switch(mode){
    case "smooth":return t*t*(3-2*t);
    case "in":return t*t;
    case "out":return t*(2-t);
    case "expo":return (2**(8*t)-1)/255;
    case "decay":return 1-(2**(8*(1-t))-1)/255;
    case "hold":return 0;
    default:return t;
  }
}
function sampleChannel(keys,at){
  const i=Math.max(0,keys.findLastIndex(k=>k.at<=at)),a=keys[i],b=keys[i+1];
  if(!b||a.at>=at)return a.values;
  const t=tween(a.ease,(at-a.at)/(b.at-a.at));
  return a.values.map((v,j)=>v+(b.values[j]-v)*t);
}
function channelKey(keys,at,values){
  const existing=keys.find(k=>k.at===at);
  if(existing){existing.values=values;return existing;}
  const key={at,values,ease:keys.findLast(k=>k.at<=at)?.ease??"linear"};
  keys.push(key);keys.sort((a,b)=>a.at-b.at);return key;
}
function numericFields(k){return k.fields??k.values.map((_,i)=>i);}
function numericLane(keys,i){
  return keys.filter(k=>!k.fields||k.fields.includes(i)).map(k=>({at:k.at,values:[k.values[i]],ease:k.eases?.[i]??k.ease}));
}
function sampleNumbers(keys,at){
  return keys[0].values.map((_,i)=>sampleChannel(numericLane(keys,i),at)[0]);
}
function writeNumbers(keys,at,values,fields){
  if(!fields.length)return;
  let key=keys.find(k=>k.at===at);
  if(!key){
    key={at,values:[...values],fields:[],ease:"linear"};
    keys.push(key);keys.sort((a,b)=>a.at-b.at);
  }
  for(const i of fields){
    if(key.fields&&!key.fields.includes(i)){
      const mode=numericLane(keys,i).findLast(k=>k.at<at)?.ease??"linear";
      if(mode!==key.ease)(key.eases??={})[i]=mode;
      key.fields.push(i);
    }
    key.values[i]=values[i];
  }
}
// Existing projects store the first contour on the owner. Further contours
// have their own channels and combine with the preceding result in list order.
const maskOperations={add:tr("drafts.union"),subtract:tr("drafts.subtract"),intersect:tr("drafts.intersect")};
function maskLayers(options){
  return options?.mask?[options,...(options.extra_masks??[])]:[];
}
function activeMask(d){
  return d.options?.extra_masks?.[d.maskIndex-1]??d.options;
}
function maskIncomplete(options){
  return maskLayers(options).some(o=>o.mask.points.length<3);
}
function appendContour(options){
  const mask={points:[],smooth:true,feather:8};
  if(!options.mask){options.mask=mask;return 0;}
  return (options.extra_masks??=[]).push({mode:"add",mask});
}
function removeContour(options,index){
  const rest=options.extra_masks??[];
  if(index)rest.splice(index-1,1);
  else{
    for(const key of ["mask","shape_keys","feather_keys","track","invert"])delete options[key];
    if(rest.length){
      const {mode,...next}=rest.shift();
      Object.assign(options,next);
    }
  }
  if(!rest.length)delete options.extra_masks;
}
function previewContours(options){
  if(!maskIncomplete(options))return options;
  const result={...options,extra_masks:[...(options.extra_masks??[])]};
  const layers=maskLayers(options);
  for(let i=layers.length-1;i>=0;i--)if(layers[i].mask.points.length<3)removeContour(result,i);
  return result;
}
function maskAt(o,at){
  if(!o.mask)return null;
  const m={...o.mask};
  if(o.shape_keys)Object.assign(m,unpackShape(sampleChannel(o.shape_keys,at)));
  else if(o.track){
    const nearest=Object.keys(o.track).map(Number).sort((a,b)=>Math.abs(a-at)-Math.abs(b-at)||a-b)[0];
    m.points=o.track[nearest];
  }
  if(o.feather_keys)m.feather=sampleChannel(o.feather_keys,at)[0];
  return m;
}
function shapeLane(o,count){
  if(!o.shape_keys){
    const keys=[];
    let previous;
    for(let i=0;i<(o.track?count:1);i++){
      const mask=maskAt(o,i);
      if(previous===mask.points)continue;
      keys.push({at:i,values:packShape(mask),ease:o.track?"hold":"linear"});
      previous=mask.points;
    }
    delete o.track;o.shape_keys=keys;
  }
  return o.shape_keys;
}
function writeShape(o,count,at,mask,operation){
  if(operation&&count>1&&(o.shape_keys||o.track||at)){
    const lane=shapeLane(o,count);
    const changed=lane.map(key=>{
      const shape={...o.mask,...unpackShape(key.values)};
      applyTopology(shape,operation);
      return {...key,values:packShape(shape)};
    });
    o.shape_keys=changed;
  }
  if(mask.points.length<3||o.mask.points.length!==mask.points.length&&!operation||count===1||!o.shape_keys&&!o.track&&!at){
    Object.assign(o.mask,{points:mask.points,handles:mask.handles});
    delete o.track;delete o.shape_keys;return;
  }
  // A later pose does not change the base contour or its implicit tangents.
  const updateBase=!at||operation||o.track;
  const keys=shapeLane(o,count);
  channelKey(keys,at,packShape(mask));
  if(updateBase)Object.assign(o.mask,unpackShape(keys[0].values));
}
function changeFeather(o,at,value){
  if(!at&&!o.feather_keys){o.mask.feather=value;return;}
  const keys=o.feather_keys??=[{at:0,values:[o.mask.feather??0],ease:"linear"}];
  channelKey(keys,at,[value]);o.mask.feather=keys[0].values[0];
}
