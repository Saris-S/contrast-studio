"use strict";

// Each lane is processed first, then its opacity, then the composite.
function stackScope(entry){
  if(entry.g.kind==="denoise")return "output";
  const scope=state.move_scopes?.[scene]?.[entry.id];
  return scope?JSON.stringify(scope):entry.id;
}
function stackOrder(entries){
  const legacy=["opacity","crop","color","lightmap"];
  const order=g=>g.order??legacy.indexOf(g.kind);
  const rank=e=>{
    if(e.g.kind==="denoise")return Infinity;
    const lane=effectLane(e.g,e.at);
    if(lane===undefined)return 2;
    return -2*laneLayout.lanes.indexOf(lane)+(e.patchTarget&&e.g.kind==="opacity"?1:0);
  };
  return entries.sort((a,b)=>rank(a)-rank(b)||order(a.g)-order(b.g));
}

let copiedEffects=null;

function retimeCopy({g,at},length){
  const {kind,keys,options={}}=structuredClone(g);
  const end=g.chunks?g.chunks.reduce((n,[,a,b])=>n+b-a+1,0)-1:keys.at(-1).at;
  const index=i=>end?Math.round(i*(length-1)/end):0;
  const byTime=new Map();
  if(kind==="denoise")options.anchor=index(options.anchor??0);
  for(const key of keys){
    const at=index(key.at),prior=byTime.get(at);
    if(!prior||!at||!key.fields){byTime.set(at,{...key,at});continue;}
    // A shorter target can place keys from two different channels at one time.
    for(const i of key.fields){
      prior.values[i]=key.values[i];
      if(prior.fields&&!prior.fields.includes(i))prior.fields.push(i);
      (prior.eases??={})[i]=key.eases?.[i]??key.ease;
    }
  }
  byTime.set(0,keys[0]);
  for(const contour of [options,...(options.extra_masks??[])]){
    for(const field of ["shape_keys","feather_keys"]){
      if(!contour[field])continue;
      const lane=new Map(contour[field].map(k=>[index(k.at),{...k,at:index(k.at)}]));
      lane.set(0,contour[field][0]);contour[field]=[...lane.values()];
    }
    if(contour.track){
      const track=Object.entries(contour.track);
      contour.track=Object.fromEntries(track.map(([i,v])=>[index(+i),v]));
      if(track.length)contour.track[index(+track[0][0])]=track[0][1];
    }
  }
  if(options.lane_track){
    options.lane=options.lane_track[at];
    delete options.lane_track;
    if(options.lane==null)throw Error(tr("effect_stack.the_source_frame_is_not_linked_to"));
  }
  return {kind,keys:[...byTime.values()],options,enabled:g.enabled};
}
function rememberEffects(rows){
  copiedEffects={project:scene,rows:rows.map(({g,at})=>({g:structuredClone(g),at}))};
  el("stackPaste").hidden=false;
  el("stackPaste").textContent=tr("effect_stack.paste")+rows.length+")";
  el("stackStatus").textContent=tr("effect_stack.copied_open_a_frame_or_select_a");
}
async function editStack(dialog,op,body){
  const run=dialog.changeStack;
  try{await run(op,body);}
  catch(err){if(dialog.open&&dialog.changeStack===run)el("stackStatus").textContent=err.message;}
}
function stackButtons(row,rows,dialog,readOnly){
  const group=rows.filter(r=>r.g&&stackScope(r)===stackScope(row));
  const i=group.indexOf(row),bar=node("div","","stack-buttons");
  for(const [text,tip,other] of [["↑",tr("effect_stack.apply_earlier"),group[i-1]],["↓",tr("effect_stack.apply_later"),group[i+1]]]){
    const button=action(text,()=>editStack(dialog,"move_effect",{id:row.id,other:other.id}));
    button.disabled=readOnly||!other;
    button.dataset.tip=readOnly?tr("effect_stack.reordering_is_unavailable_in_preview_mode"):!other?
      tr("effect_stack.no_other_effect_for_the_same_target"):tip+(" "+tr("effect_stack.on_this_track_and_processing_stage"));
    button.setAttribute("aria-label",tip+" / "+row.title);
    bar.append(button);
  }
  const copy=action("⧉",()=>rememberEffects([row]));
  copy.dataset.tip=tr("effect_stack.copy_the_effect_contour_and_all_keys");
  copy.setAttribute("aria-label",(tr("effect_stack.copy")+" ")+row.title);
  bar.append(copy);
  return bar;
}
function setupClipboard(rows,chunks,dialog,readOnly){
  const effects=rows.filter(r=>r.g),bar=el("stackClipboard");
  const length=chunks.reduce((n,[,a,b])=>n+b-a+1,0);
  const copy=action(tr("effect_stack.copy_stack"),()=>rememberEffects(effects));
  copy.dataset.tip=tr("effect_stack.copy_modifiers_with_their_keys_and_masks");
  copy.hidden=!effects.length;
  const paste=action("",()=>{
    try{
      const items=copiedEffects.rows.map(r=>retimeCopy(r,length));
      return editStack(dialog,"paste_effects",{chunks,rows:items});
    }catch(err){status.textContent=err.message;}
  });
  paste.id="stackPaste";
  paste.disabled=readOnly;
  paste.hidden=copiedEffects?.project!==scene;
  paste.textContent=tr("effect_stack.paste")+(copiedEffects?.rows.length??0)+")";
  paste.dataset.tip=tr("effect_stack.add_copies_to_the_selection_keys_adjust");
  const status=node("small",effects.length?tr("effect_stack.from_top_to_bottom_tracks_and_their"):"");
  status.id="stackStatus";status.setAttribute("role","status");
  bar.replaceChildren(copy,paste,status);
}
