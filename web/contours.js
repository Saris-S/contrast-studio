"use strict";

function bindMaskControls(prefix,actions){
  const root=el(prefix+"MaskControls");
  if(!root.childElementCount){
    root.append(el("maskControls").content.cloneNode(true));
    for(const input of root.querySelectorAll("[data-field]"))input.id=prefix+input.dataset.field;
  }
  const field=name=>el(prefix+name);
  field("Smooth").onchange=e=>actions.smooth(e.target.checked);
  field("Invert").onchange=e=>actions.invert(e.target.checked);
  field("Feather").oninput=e=>actions.feather(+e.target.value);
  field("DeletePoint").onclick=actions.remove;
  field("ClearMask").onclick=actions.clear;
  return field;
}

const vector=(a,b,s=1)=>a.map((v,i)=>v+b[i]*s);
const blendPoint=(a,b,t)=>vector(a,vector(b,a,-1),t);
function controls(m,i){
  const n=m.points.length,h=m.handles?.[i];
  if(h)return h.length===4?[...h]:[...h,...h];
  const d=vector(m.points[(i+1)%n],m.points[(i+n-1)%n],-1).map(v=>v/6);
  return [...d,...d];
}
function packShape(m){return m.points.flatMap((p,i)=>[...p,...controls(m,i)]);}
function unpackShape(values){
  const points=[],handles=[];
  for(let i=0;i<values.length;i+=6){
    points.push(values.slice(i,i+2));handles.push(values.slice(i+2,i+6));
  }
  return {points,handles};
}
function segment(m,i){
  const j=(i+1)%m.points.length,p=m.points[i],q=m.points[j];
  if(!m.smooth)return [p,blendPoint(p,q,1/3),blendPoint(p,q,2/3),q];
  return [p,vector(p,controls(m,i).slice(0,2)),vector(q,controls(m,j).slice(2),-1),q];
}
function subdivide([p,a,b,q],t){
  const x=blendPoint(p,a,t),y=blendPoint(a,b,t),z=blendPoint(b,q,t);
  const u=blendPoint(x,y,t),v=blendPoint(y,z,t);
  return [x,u,blendPoint(u,v,t),v,z];
}
// The ordered vertex index is shared across poses. Split the same edge at
// the same parameter everywhere, preserving both independent tangents.
function applyTopology(m,{kind,i,t}){
  const n=m.points.length,j=(i+1)%n;
  m.handles=m.points.map((_,k)=>controls(m,k));
  if(kind==="delete"){
    if(n>3&&m.smooth){
      const prev=(i+n-1)%n;
      const [p,a,b,r]=segment(m,prev),[,c,d,q]=segment(m,i);
      // Least squares fit with fixed endpoints for the two adjacent cubics.
      let aa=0,ab=0,bb=0,ax=[0,0],bx=[0,0];
      const len=(v,w)=>Math.hypot(...vector(v,w,-1));
      const cut=Math.min(.95,Math.max(.05,len(r,b)/(len(r,b)+len(r,c))||.5));
      for(let k=1;k<24;k++){
        const s=k/24,u=1-s,f=3*u*u*s,g=3*u*s*s;
        const sample=s<cut?subdivide([p,a,b,r],s/cut)[2]:subdivide([r,c,d,q],(s-cut)/(1-cut))[2];
        const diff=vector(vector(sample,p,-(u**3)),q,-(s**3));
        ax=vector(ax,diff,f);bx=vector(bx,diff,g);aa+=f*f;ab+=f*g;bb+=g*g;
      }
      const fit=(x,y,basis,origin)=>x.map((v,k)=>Math.max(-2,Math.min(2,(v*basis-y[k]*ab)/(aa*bb-ab*ab)-origin[k])));
      m.handles[prev].splice(0,2,...fit(ax,bx,bb,p));
      m.handles[j].splice(2,2,...fit(bx,ax,aa,q).map(v=>-v));
    }
    m.points.splice(i,1);m.handles.splice(i,1);return;
  }
  const [x,u,p,v,z]=subdivide(segment(m,i),t);
  if(p.some(value=>value<0||value>1))throw Error(tr("contours.a_point_falls_outside_the_image_on"));
  m.handles[i].splice(0,2,...vector(x,m.points[i],-1));
  m.handles[j].splice(2,2,...vector(m.points[j],z,-1));
  m.points.splice(i+1,0,p);m.handles.splice(i+1,0,[...vector(v,p,-1),...vector(p,u,-1)]);
}
function traceShape(ctx,m,w,h){
  const xy=([x,y])=>[x*w,y*h],pts=m.points;
  ctx.beginPath();
  if(!pts.length)return;
  ctx.moveTo(...xy(pts[0]));
  if(pts.length>2&&m.smooth){
    pts.forEach((_,i)=>ctx.bezierCurveTo(...segment(m,i).slice(1).flatMap(xy)));
  }else for(const p of pts.slice(1))ctx.lineTo(...xy(p));
  if(pts.length>2)ctx.closePath();
}
function paintShape(ctx,m,selection,size,hover,before=false){
  const [x,y,sx,sy]=ctx.canvas.parentElement?.viewport??[0,0,1,1];
  const w=ctx.canvas.width*sx-1,h=ctx.canvas.height*sy-1;
  ctx.save();
  ctx.translate(x*ctx.canvas.width,y*ctx.canvas.height);
  traceShape(ctx,m,w,h);
  ctx.strokeStyle="#112526";ctx.lineWidth=3*size;ctx.stroke();
  ctx.strokeStyle=before?"#fff":"#7ff5d7";ctx.lineWidth=1.5*size;ctx.stroke();
  const dot=([x,y],r,fill)=>{
    ctx.beginPath();ctx.arc(x*w,y*h,r*size,0,Math.PI*2);ctx.fillStyle=fill;
    ctx.fill();ctx.strokeStyle="#0f2123";ctx.stroke();
  };
  if(m.smooth&&m.points.length>=3&&selection.size===1){
    const i=[...selection][0],p=m.points[i];
    if(p){
      const hds=controls(m,i);
      for(const side of [0,2]){
        const q=vector(p,hds.slice(side,side+2),side?-1:1);
        ctx.beginPath();ctx.moveTo(p[0]*w,p[1]*h);ctx.lineTo(q[0]*w,q[1]*h);
        ctx.strokeStyle="#94dcff";ctx.stroke();dot(q,3,"#94dcff");
      }
    }
  }
  m.points.forEach((p,i)=>dot(p,4,selection.has(i)?"#ffd682":before?"#fff":"#98ffea"));
  if(hover?.kind==="insert")dot(hover.pos,4,"#ffffffaa");
  ctx.restore();
}
function guideVisible(mode,side){
  return mode!=="none"&&mode!==(side===0?"after":"before");
}
function bindContour(canvas,{read,enabled,render,change,message}){
  const selected=new Set();
  let hover=null,drag=null,building=false;
  const clamp=v=>Math.max(0,Math.min(1,v));
  function locate(e,m){
    const full=canvas.getBoundingClientRect(),rect=sourceRect(canvas.parentElement,full),w=rect.width,h=rect.height;
    if(e.clientX<rect.left||e.clientY<rect.top||e.clientX>rect.left+w||e.clientY>rect.top+h)return {kind:"outside"};
    const line=canvas.parentElement.divider;
    if(line&&!line.hidden){
      const side=e.clientX<full.left+full.width*line.value/100?0:1;
      if(!guideVisible(canvas.parentElement.dataset.guides,side))return {kind:"outside"};
    }
    const pos=[clamp((e.clientX-rect.left)/w),clamp((e.clientY-rect.top)/h)];
    const distance=p=>Math.hypot((p[0]-pos[0])*w,(p[1]-pos[1])*h);
    const i=m.points.findIndex(p=>distance(p)<=8);
    if(i>=0)return {kind:e.altKey?"delete":"move",i,pos};
    if(m.smooth&&selected.size===1&&m.points.length>=3){
      const i=[...selected][0],p=m.points[i];
      if(p)for(const side of [0,2]){
        if(distance(vector(p,controls(m,i).slice(side,side+2),side?-1:1))<=7)return {kind:"handle",i,side,pos};
      }
    }
    if(m.points.length<3||building)return {kind:"add",pos};
    let best=7,edge,inside=false;
    for(let i=0;i<m.points.length;i++){
      const seg=segment(m,i),steps=m.smooth?32:1;
      let a=seg[0];
      for(let k=1;k<=steps;k++){
        const b=k===steps?seg[3]:subdivide(seg,k/steps)[2];
        const dx=(b[0]-a[0])*w,dy=(b[1]-a[1])*h;
        const u=clamp(((pos[0]-a[0])*w*dx+(pos[1]-a[1])*h*dy)/(dx*dx+dy*dy||1));
        const dist=distance(blendPoint(a,b,u));
        if(dist<best){
          const t=(k-1+u)/steps;
          best=dist;edge={kind:"insert",i,t,pos:subdivide(seg,t)[2]};
        }
        if((a[1]>pos[1])!==(b[1]>pos[1])&&pos[0]<a[0]+(b[0]-a[0])*(pos[1]-a[1])/(b[1]-a[1]))inside=!inside;
        a=b;
      }
    }
    return edge??{kind:inside?"all":"outside",pos};
  }
  function topology(m,op){
    try{
      applyTopology(m,op);
      change(m,op);return true;
    }catch(error){message(error.message);return false;}
  }
  function remove(i){
    const m=structuredClone(read());
    if(!m.points.length)return;
    if(m.points.length<=3&&!building){message(tr("contours.a_contour_needs_three_points_remove_the"));return;}
    if(topology(m,{kind:"delete",i:i??[...selected].at(-1)??m.points.length-1})){selected.clear();render();}
  }
  canvas.onpointerdown=e=>{
    if(!enabled()||e.button||!e.isPrimary)return;
    const m=structuredClone(read()),hit=locate(e,m);
    if(hit.kind==="outside")return;
    if(hit.kind==="delete"){remove(hit.i);return;}
    if(hit.kind==="move"&&building&&hit.i===0&&m.points.length>=3){building=false;selected.clear();render();return;}
    if(hit.kind==="move"&&(e.ctrlKey||e.metaKey)){
      if(selected.has(hit.i))selected.delete(hit.i);else selected.add(hit.i);
      render();return;
    }
    if(hit.kind==="add"||hit.kind==="insert"){
      if(m.points.length>=256)return;
      if(hit.kind==="add"){
        building=true;hit.i=m.points.length;
        m.points.push(hit.pos);(m.handles??=[]).push(null);change(m);
      }else{
        if(!topology(m,hit))return;
        hit.i++;
      }
      hit.kind="move";
    }
    if(hit.kind==="move"&&!selected.has(hit.i)){selected.clear();selected.add(hit.i);}
    if(hit.kind==="all")selected.clear();
    hover=null;drag={hit,m};canvas.setPointerCapture(e.pointerId);render();
  };
  canvas.onpointermove=e=>{
    if(!enabled()){canvas.style.cursor="";return;}
    if(!drag||!canvas.hasPointerCapture(e.pointerId)){
      const hit=locate(e,read());
      canvas.style.cursor=({move:"grab",delete:"not-allowed",all:"move",handle:"pointer",add:"crosshair",insert:"copy"})[hit.kind]??"default";
      if(hover||hit.kind==="insert"){hover=hit.kind==="insert"?hit:null;render();}
      return;
    }
    const {hit,m}=drag,next=structuredClone(m),r=sourceRect(canvas.parentElement,canvas.getBoundingClientRect());
    const p=[clamp((e.clientX-r.left)/r.width),clamp((e.clientY-r.top)/r.height)];
    canvas.style.cursor="grabbing";
    if(hit.kind==="handle"){
      next.handles??=m.points.map(()=>null);
      const h=controls(m,hit.i);
      h.splice(hit.side,2,...vector(p,m.points[hit.i],-1).map(v=>hit.side?-v:v));
      next.handles[hit.i]=h;
    }else{
      const indexes=hit.kind==="all"?m.points.map((_,i)=>i):[...selected];
      const delta=vector(p,hit.pos,-1).map((v,j)=>Math.max(-Math.min(...indexes.map(i=>m.points[i][j])),Math.min(v,1-Math.max(...indexes.map(i=>m.points[i][j])))));
      for(const i of indexes)next.points[i]=vector(m.points[i],delta);
    }
    change(next);
  };
  canvas.onpointerleave=()=>{if(hover){hover=null;render();}};
  canvas.onlostpointercapture=()=>{drag=null;canvas.style.cursor="";};
  canvas.ondblclick=()=>{building=false;};
  return {remove,reset(){hover=null;drag=null;selected.clear();building=false;canvas.style.cursor="";},
    paint(ctx){
      const shape=read(),size=ctx.canvas.width/Math.max(1,canvas.clientWidth);
      paintShape(ctx,shape,selected,size,hover);
      const copy=ctx.canvas.parentElement.querySelector(".before-guides");
      copy.width=ctx.canvas.width;copy.height=ctx.canvas.height;
      paintShape(copy.getContext("2d"),shape,selected,size,hover,true);
    },
    hit(e){return enabled()&&["move","handle"].includes(locate(e,read()).kind);}};
}
