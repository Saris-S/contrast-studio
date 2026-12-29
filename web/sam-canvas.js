"use strict";

// The bitmap and pointer space share a rectangle, even for portrait footage in a wide window.
function samCanvas(stage,canvas,selection,change,signal){
  let image=null,drag=null;
  const context=canvas.getContext("2d");
  const point=e=>{
    const rect=canvas.getBoundingClientRect();
    const clamp=n=>Math.min(1,Math.max(0,n));
    return [clamp((e.clientX-rect.left)/rect.width),clamp((e.clientY-rect.top)/rect.height)];
  };
  function box(a,b){
    return [Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[0],b[0]),Math.max(a[1],b[1])];
  }
  function paint(){
    if(!image||signal.aborted)return;
    const c=context,w=canvas.clientWidth,h=canvas.clientHeight;
    if(!w||!h)return;
    c.setTransform(canvas.width/w,0,0,canvas.height/h,0,0);
    c.drawImage(image,0,0,w,h);
    const {hint,points,showHints,showShape,locked}=selection();
    canvas.setAttribute("aria-disabled",String(locked));
    if(points&&showShape){
      c.beginPath();
      points.forEach(([x,y],i)=>i?c.lineTo(x*w,y*h):c.moveTo(x*w,y*h));
      c.closePath();
      c.fillStyle="rgba(57,232,189,.28)";c.fill("evenodd");
      c.strokeStyle="#091a1f";c.lineWidth=3;c.stroke();
      c.strokeStyle="#8affdb";c.lineWidth=1.5;c.stroke();
    }
    const bounds=drag?.mode==="box"?box(drag.from,drag.to):showHints&&hint.box;
    if(bounds){
      const [x,y,x2,y2]=bounds;
      c.beginPath();c.rect(x*w,y*h,(x2-x)*w,(y2-y)*h);
      c.strokeStyle="#221804";c.lineWidth=3;c.stroke();
      c.strokeStyle="#ffda8b";c.lineWidth=1.5;c.setLineDash([6,3]);c.stroke();c.setLineDash([]);
    }
    if(!showHints)return;
    for(const mode of ["positive","negative"]){
      const positive=mode==="positive";
      for(const [x,y] of hint[mode]){
        const u=x*w,v=y*h;
        c.fillStyle=positive?"#84f6d2":"#ff9895";c.strokeStyle="#0a131a";
        c.lineWidth=1.7;c.beginPath();c.arc(u,v,6.5,0,2*Math.PI);c.fill();c.stroke();
        c.beginPath();c.moveTo(u-3.5,v);c.lineTo(u+3.5,v);
        if(positive){c.moveTo(u,v-3.5);c.lineTo(u,v+3.5);}
        c.stroke();
      }
    }
  }
  function resize(){
    if(!image||signal.aborted)return;
    const scale=Math.min(stage.clientWidth/image.naturalWidth,stage.clientHeight/image.naturalHeight);
    const w=Math.round(scale*image.naturalWidth),h=Math.round(scale*image.naturalHeight);
    canvas.style.width=w+"px";canvas.style.height=h+"px";
    canvas.width=Math.round(w*devicePixelRatio);canvas.height=Math.round(h*devicePixelRatio);
    paint();
  }
  const disconnect=observeLayout(resize,stage);
  signal.addEventListener("abort",disconnect,{once:true});
  canvas.addEventListener("contextmenu",e=>e.preventDefault(),{signal});
  canvas.addEventListener("pointerdown",e=>{
    const {tool,locked}=selection();
    if(locked||!image||!e.isPrimary||drag||![0,2].includes(e.button))return;
    e.preventDefault();canvas.focus({preventScroll:true});
    const from=point(e),mode=e.button===2?"negative":tool;
    canvas.setPointerCapture(e.pointerId);
    drag={from,to:from,mode,id:e.pointerId};
  },{signal});
  canvas.addEventListener("pointermove",e=>{
    if(drag?.id!==e.pointerId||drag.mode!=="box")return;
    drag.to=point(e);paint();
  },{signal});
  canvas.addEventListener("pointerup",e=>{
    if(drag?.id!==e.pointerId)return;
    const {from,mode}=drag;
    drag=null;
    if(selection().locked)return;
    if(mode==="box"){
      const bounds=box(from,point(e));
      if((bounds[2]-bounds[0])*canvas.clientWidth>3&&(bounds[3]-bounds[1])*canvas.clientHeight>3)
        change(mode,bounds);
    }else change(mode,from);
    paint();
  },{signal});
  canvas.addEventListener("lostpointercapture",e=>{
    if(drag?.id===e.pointerId){drag=null;paint();}
  },{signal});
  return {paint,setImage(value){
    drag=null;image=value;canvas.hidden=!image;resize();
  }};
}
