"use strict";

function indexAt(times,t) {
  let lo=0,hi=times.length;
  while (lo+1<hi) {const mid=(hi+lo)>>1; if(times[mid]<=t+1e-8) lo=mid;else hi=mid;}
  return lo;
}

// Read size changes together. Layout writes can resize the observed element.
function observeLayout(update,...targets){
  let pending=null;
  const observer=new ResizeObserver(()=>{
    if(pending!==null)return;
    pending=requestAnimationFrame(()=>{
      pending=null;
      update();
    });
  });
  for(const target of targets)observer.observe(target);
  return ()=>{
    observer.disconnect();
    if(pending!==null)cancelAnimationFrame(pending);
    pending=null;
  };
}

function bindFilmstripPan(rail,viewport=rail,accept=()=>true){
  let pan=null,dragged=false;
  rail.addEventListener("pointerdown",event=>{
    if(!event.isPrimary||event.button!==0)return;
    dragged=false;
    if(!accept(event)||viewport.scrollWidth<=viewport.clientWidth)return;
    const bounds=viewport.getBoundingClientRect();
    if(event.clientY>=bounds.top+viewport.clientTop+viewport.clientHeight)return;
    pan={id:event.pointerId,x:event.clientX,left:viewport.scrollLeft};
    (event.target.closest("button")??rail).setPointerCapture(event.pointerId);
  });
  rail.addEventListener("pointermove",event=>{
    if(!pan||event.pointerId!==pan.id)return;
    const dx=event.clientX-pan.x;
    if(!dragged){
      if(Math.abs(dx)<4)return;
      dragged=true;
      rail.classList.add("panning");closeTip();
    }
    viewport.scrollLeft=pan.left-dx;
  });
  function finish(event){
    if(!pan||event.pointerId!==pan.id)return;
    pan=null;rail.classList.remove("panning");
  }
  for(const name of ["pointerup","pointercancel","lostpointercapture"])rail.addEventListener(name,finish);
  rail.addEventListener("click",event=>{
    if(!dragged||event.detail===0)return;
    event.preventDefault();event.stopPropagation();dragged=false;
  },true);
}
// Rebuilt lazily after renderLanes assigns the canonical slot/source/position references.
let frameIndices=null;
function resetFrameIndices(){frameIndices=null;}
function frameIndex(ref){
  if(!frameIndices)frameIndices=new Map(Array.from(track.children,(cell,i)=>[cell.dataset.ref,i]));
  return frameIndices.get(ref)??-1;
}
function frameAddress(index){
  const {slot,position,ref}=track.children[index].dataset,pos=+position;
  return {index,slot,pos,ref,label:sourceLabel(slot,pos)};
}
// Display coordinates belong to drawings. Effect chunks always use output coordinates.
let selectedOutput=-1;
function outputColumn(output){
  return timingPlaybackColumns.get(output)?.index??output;
}
function drawingOutput(index,preferred=selectedOutput){
  const outputs=drawingOutputs(index);
  return outputs.includes(preferred)?preferred:outputs[0];
}
function timelineExposure(index,preferred){
  if(mode==="before")return index;
  if(timingColumns.has(index))return drawingOutput(index,preferred)??-1;
  return exposureAtCell(index)>=0?index:-1;
}
function adjacentOutput(output,delta){
  for(let i=output+delta;i>=0&&i<track.childElementCount;i+=delta){
    if(exposureAtCell(i)>=0)return i;
  }
  return -1;
}
function decisionPosition(row){
  for(const [clip,first] of row.spans??[]){
    const index=frameIndex(clip+"/"+first);
    if(index>=0)return index;
  }
  return -1;
}
function drawingOutputs(index){
  const timed=timingColumns.get(index);
  if(!timed)return [index];
  return timed.outputs.filter(i=>exposureAtCell(i)>=0);
}
function drawingScope(display){
  const n=track.childElementCount;
  const within=tempBrace&&(display+1-tempBrace[0]+n)%n<=(tempBrace[1]-tempBrace[0]+n)%n;
  const [first,last]=within?tempBrace:[display+1,display+1];
  if(first<1||first>n||last<1||last>n)throw Error(tr("timeline.select_a_frame_or_range"));
  if(!within&&drawingOutputs(display).includes(selectedOutput))return [selectedOutput];
  const indices=new Set();
  for(let i=first-1;;i=(i+1)%n){
    for(const output of drawingOutputs(i))indices.add(output);
    if(i===last-1)break;
  }
  return [...indices];
}
function outputFrame(index){
  const address=frameAddress(index),clip=state.slots[address.slot],p=clip.plan;
  const j=planIndex(p,address.pos);
  const column=outputColumn(index);
  const hidden=j<0||!!clip.meta.lane_off?.includes(address.pos);
  return {...address,column,label:frameAddress(column).label,i:p.indices[j]??address.pos,hidden,
    duration:j<0?0:(p.times[j+1]??p.duration)-p.times[j]};
}
// Plans are snapshots. A repeated position resolves to its first exposure, like indexOf.
const exposureIndices=new WeakMap();
function planIndex(plan,pos){
  let map=exposureIndices.get(plan.positions);
  if(!map){
    map=new Map();
    plan.positions.forEach((value,i)=>{if(!map.has(value))map.set(value,i);});
    exposureIndices.set(plan.positions,map);
  }
  return map.get(pos)??-1;
}
function frameThumb(){
  const img=new Image();
  img.alt="";img.draggable=false;img.decoding="async";img.loading="lazy";
  return img;
}
function revealFrame(view,cell){
  if(!cell)return;
  const r=cell.getBoundingClientRect(),box=view.getBoundingClientRect();
  if(r.left<box.left||r.right>box.right)view.scrollLeft+=r.left-box.left+(r.width-box.width)/2;
}
function focusFrame(view,previous,cell,follow=true){
  if(previous===cell&&cell){if(follow)revealFrame(view,cell);return;}
  if(previous){previous.removeAttribute("aria-current");previous.tabIndex=-1;}
  if(!cell)return;
  cell.tabIndex=0;cell.setAttribute("aria-current","true");
  if(previous&&document.activeElement===previous)cell.focus({preventScroll:true});
  if(follow)revealFrame(view,cell);
}
function railFrameAt(x,bounds,count){
  return Math.max(0,Math.min(count-1,Math.floor((x-bounds.left)*count/bounds.width)));
}
function railStep(key,current,count,step){
  if(key==="Home")return 0;
  if(key==="End")return count-1;
  const delta={ArrowLeft:-1,ArrowRight:1}[key];
  if(!delta)return null;
  return step?step(delta):current+delta;
}
function createFrameRail(rail,viewport){
  let current=-1;
  function button(index,title,activate){
    const cell=node("button","");
    cell.type="button";
    cell.tabIndex=-1;
    cell.dataset.number=index+1;
    cell.setAttribute("aria-label",title);
    cell.onclick=event=>activate(index,event,cell);
    return cell;
  }
  function mount(cells,reuse=false){
    const previous=rail.children[current];
    if(previous)focusFrame(viewport,previous,null,false);
    current=-1;
    if(reuse&&rail.childElementCount===cells.length){
      cells.forEach((cell,i)=>{if(rail.children[i]!==cell)rail.children[i].replaceWith(cell);});
    }else rail.replaceChildren(...cells);
  }
  function select(index,follow=true){
    focusFrame(viewport,rail.children[current],rail.children[index],follow);
    current=index;
  }
  function navigate(event,choose,step){
    const index=railStep(event.key,current,rail.childElementCount);
    if(index==null)return false;
    event.preventDefault();
    event.stopPropagation();
    if(step&&event.key.startsWith("Arrow"))step(index-current,event.shiftKey);
    else if(rail.children[index])choose(index);
    return true;
  }
  return {button,mount,select,navigate,reveal:()=>revealFrame(viewport,rail.children[current])};
}
function filmstrip(rail,viewport,items,choose,resolve){
  const controller=createFrameRail(rail,viewport),cells=[],near=new Set();
  let value;
  function refresh(cell){
    const data=resolve(+cell.dataset.index,value),img=cell.firstChild;
    if(!data.url)img.removeAttribute("src");
    else if(img.getAttribute("src")!==data.url)img.src=data.url;
    cell.classList.toggle("fx-skipped",data.hidden);
    cell.classList.toggle("unavailable",!data.url);
    cell.dataset.tip=items[+cell.dataset.index].tip+(!data.url?(" "+tr("timeline.no_image")):"");
  }
  const observer=new IntersectionObserver(entries=>{
    for(const entry of entries){
      if(entry.isIntersecting){near.add(entry.target);refresh(entry.target);}
      else near.delete(entry.target);
    }
  },{root:viewport,rootMargin:"0px 55px"});
  for(const [index,item] of items.entries()){
    const cell=controller.button(index,item.title,i=>choose(i)),img=frameThumb();
    cell.dataset.tip=item.tip;cell.dataset.index=index;
    img.fetchPriority="low";
    cell.append(img,node("span",item.label));
    cells.push(cell);observer.observe(cell);
  }
  controller.mount(cells);
  rail.onkeydown=e=>controller.navigate(e,index=>{
    choose(index);
    cells[index].focus({preventScroll:true});
  });
  return {
    select(index,layer,follow=true){
      controller.select(index,follow);
      if(value!==layer){value=layer;near.forEach(refresh);}
      if(cells[index])refresh(cells[index]);
    },
    reveal:controller.reveal,
    dispose(){observer.disconnect();near.clear();rail.onkeydown=null;controller.mount([]);}
  };
}
