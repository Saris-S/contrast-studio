"use strict";

function sourceRect(surface,rect){
  const [x,y,w,h]=surface.viewport??[0,0,1,1];
  return {left:rect.left+x*rect.width,top:rect.top+y*rect.height,width:w*rect.width,height:h*rect.height};
}
function placeCropBox(box,values){
  const surface=box.parentElement;
  const [x,y,w,h]=surface.viewport??[0,0,1,1];
  const ratio=surface.clientWidth*w/((surface.clientHeight||1)*h)||1;
  const points=transformQuad(values,ratio).map(([a,b])=>[100*x+a*w,100*y+b*h]);
  const svg=box.querySelector("svg");
  if(!svg)return;
  const pairs=points.map(p=>p.join(","));
  svg.firstChild.setAttribute("d","M-2000,-2000H2100V2100H-2000Z M"+pairs.join("L")+"Z");
  svg.lastChild.setAttribute("points",pairs.join(" "));
  for(const [i,grip] of box.querySelectorAll(".crop-grip").entries()){
    const a=points[Math.floor(i/2)],b=points[Math.ceil(i/2)%4];
    grip.style.left=(a[0]+b[0])/2+"%";grip.style.top=(a[1]+b[1])/2+"%";
  }
  const rotate=box.querySelector(".crop-rotate");
  rotate.style.left=(points[0][0]+points[1][0])/2+"%";
  rotate.style.top="calc("+(points[0][1]+points[1][1])/2+"% - 22px)";
}
function sizeCropSurface(surface,stage,ratio,crop){
  if(surface.hasAttribute("data-dragging"))return;
  let w=Math.min(stage.clientWidth-4,(stage.clientHeight-4)*ratio);
  if(crop){
    const points=transformQuad(crop,ratio);
    const width=Math.max(...points.map(p=>Math.abs(p[0]-50)/50));
    const height=Math.max(...points.map(p=>Math.abs(p[1]-50)/50));
    // Leave room for the rotation handle on all sides at any angle.
    w=Math.min((stage.clientWidth-74)/Math.max(1,width),(stage.clientHeight-74)*ratio/Math.max(1,height));
  }
  surface.style.width=Math.max(1,w)+"px";surface.style.height=Math.max(1,w/ratio)+"px";
}
function bindCropBox(box,surface,read,preview,finish,blocked){
  let drag=null;
  box.replaceChildren();
  box.innerHTML='<svg viewBox="0 0 100 100" preserveAspectRatio="none"><path fill="#020708a6" fill-rule="evenodd"/><polygon fill="transparent" stroke="#8be5cd" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>';
  for(const [x,y,dir] of [[-1,-1,"nw"],[0,-1,"n"],[1,-1,"ne"],[1,0,"e"],[1,1,"se"],[0,1,"s"],[-1,1,"sw"],[-1,0,"w"]]){
    const handle=node("i","","crop-grip");
    handle.dataset.x=x;handle.dataset.y=y;
    Object.assign(handle.style,{left:(x+1)*50+"%",top:(y+1)*50+"%",cursor:dir+"-resize"});
    box.append(handle);
  }
  const rotate=node("i","↻","crop-rotate");
  rotate.dataset.tipTitle=tr("crop_handles.rotation");
  rotate.dataset.tip=tr("crop_handles.hold_shift_to_rotate_in_15_steps");
  rotate.tabIndex=0;
  box.append(rotate);
  box.onpointerdown=e=>{
    if(e.button||!e.isPrimary||blocked()||!read())return;
    e.preventDefault();box.setPointerCapture(e.pointerId);
    const rect=sourceRect(surface,surface.getBoundingClientRect()),[zoom,x,y,angle=0]=read();
    const cx=rect.left+rect.width*x/100,cy=rect.top+rect.height*y/100;
    const corner=[...box.querySelectorAll(".crop-grip")].indexOf(e.target);
    drag={rect,x:e.clientX,y:e.clientY,zoom,cx,cy,angle,rotate:e.target===rotate,initial:[...read()],
      corner:e.ctrlKey&&corner>=0&&corner%2===0?corner:-1,
      sx:+e.target.dataset.x||0,sy:+e.target.dataset.y||0};
    surface.dataset.dragging="1";
  };
  const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));
  box.onpointermove=e=>{
    if(!drag||!box.hasPointerCapture(e.pointerId))return;
    const {rect,x,y,sx,sy,rotate}=drag;
    const dx=e.clientX-x,dy=e.clientY-y;
    if(!drag.values&&Math.hypot(dx,dy)<2)return;
    let {zoom,cx,cy,angle}=drag;
    if(drag.corner>=0){
      const values=[...drag.initial,...Array(22-drag.initial.length).fill(0)];
      if(drag.initial.length<=4)values.splice(4,4,100,100,50,50);
      const j=14+drag.corner;
      values[j]=clamp(values[j]+dx*100/rect.width,-100,100);
      values[j+1]=clamp(values[j+1]+dy*100/rect.height,-100,100);
      drag.values=values.map(fxNum);preview(drag.values);return;
    }
    if(rotate){
      angle+=(Math.atan2(e.clientY-cy,e.clientX-cx)-Math.atan2(y-cy,x-cx))*180/Math.PI;
      if(e.shiftKey)angle=Math.round(angle/15)*15;
      angle=((angle+540)%360+360)%360-180;
    }else if(sx||sy){
      // Project the drag onto the rotated handle axis. The opposite grip stays fixed.
      const a=angle*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
      const vx=(rect.width*sx*c-rect.height*sy*s)*100/zoom;
      const vy=(rect.width*sx*s+rect.height*sy*c)*100/zoom;
      const factor=clamp(1+(e.altKey?2:1)*(dx*vx+dy*vy)/(vx*vx+vy*vy),zoom/800,zoom/25);
      zoom=clamp(zoom/factor,25,800);
      if(!e.altKey){cx+=vx*(factor-1)/2;cy+=vy*(factor-1)/2;}
    }else{cx+=dx;cy+=dy;}
    drag.values=[zoom,clamp((cx-rect.left)*100/rect.width,-100,200),clamp((cy-rect.top)*100/rect.height,-100,200),angle,...drag.initial.slice(4)].map(fxNum);
    preview(drag.values);
  };
  box.onpointercancel=()=>{if(drag)drag.values=null;};
  box.onlostpointercapture=()=>{
    if(!drag)return;
    const values=drag.values;
    drag=null;delete surface.dataset.dragging;
    finish(values);
  };
}
function bindCropSurface(){
  const surface=el("fxSurface");
  bindCropBox(el("fxBox"),surface,fxValues,setValues,()=>layoutModifier(),()=>!fx||fx.playing||fx.view!=="framing");
  surface.addEventListener("wheel",e=>{
    if(!fx||fx.view!=="framing"||!fxValues())return;
    e.preventDefault();
    const [z,x,y,angle]=fxValues(),step=e.shiftKey ? .1 : 2;
    setValues([Math.max(25,Math.min(800,z-Math.sign(e.deltaY)*step)),x,y,angle,...fxValues().slice(4)]);
  },{passive:false});
}
