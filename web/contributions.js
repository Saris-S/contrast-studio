"use strict";

const coverage={request:0,linked:[]};
function clearCoverage(){
  ++coverage.request;
  for(const cell of coverage.linked)cell.classList.remove("linked-layer");
  coverage.linked=[];
  el("coveragePreview").hidden=true;
}
function showMaskCoverage(index,lane,label){
  const ref=track.children[index]?.dataset;
  if(!ref?.slot||running||mode!=="after"||trial||disabledGroups.size)return;
  const token=++coverage.request,img=new Image();
  const box=el("coveragePreview");
  img.alt=label;
  img.onload=()=>{
    if(token!==coverage.request||running)return;
    box.replaceChildren(img,node("output",sourceLabel(ref.slot,+ref.position)+" / "+label));
    box.hidden=false;
  };
  img.onerror=()=>{
    if(token!==coverage.request)return;
    box.hidden=true;
  };
  img.src="/api/contribution?"+new URLSearchParams({slot:ref.slot,pos:ref.position,lane,
    media_rev:state.media_revision,mode:"mask"});
}
function bindCoverage(){
  const box=node("div");box.id="coveragePreview";box.hidden=true;
  el("screen").append(box);
  const marks=el("editMarks");
  function inspectMix(event){
    const mark=event.target.closest(".mix-mark");
    if(!mark||running||trial||disabledGroups.size)return;
    const {index,row}=mark.parentElement.dataset;
    const layers=timelineLayers.get(+index);
    const layer=layers?.find(l=>l.row===+row&&l.contributes);
    if(!layer)return;
    const top=layer.below?layer:layers.find(l=>l.title===layer.above);
    const bottom=layers.find(l=>l.title===top?.below);
    if(!bottom)return;
    clearCoverage();
    for(const l of [top,bottom]){
      const cell=l.id==="base"?track.children[+index]:overlayAt(l.lane,+index);
      if(cell){cell.classList.add("linked-layer");coverage.linked.push(cell);}
    }
    const {slot,position}=track.children[+index].dataset;
    const opts=state.slots[slot].meta.effects?.[position]?._options?.opacity;
    const focus=opts?.mask&&opts.lane===top.lane&&!opts.invert?bottom:top;
    showMaskCoverage(+index,focus.lane,(top.mix==="mask"?tr("modifier.mask"):tr("contributions.blending"))+" / "+top.title+(" "+tr("comparison_view.and")+" ")+bottom.title);
  }
  function leave(event){
    if(event.target.closest(".mix-mark")&&coverage.linked.length)clearCoverage();
  }
  marks.addEventListener("pointerover",inspectMix);
  marks.addEventListener("pointerout",leave);
  marks.addEventListener("focusin",inspectMix);
  marks.addEventListener("focusout",leave);
}
