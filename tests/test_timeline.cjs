"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const path=require("node:path");
const sourceRoot=path.resolve(__dirname,"..");
const studioConfig={language:"en"};
const words=new Map();
const csv=fs.readFileSync(path.join(sourceRoot,"locales","strings.csv"),"utf8");
for(const row of csv.matchAll(/^([\w.-]+),"((?:[^"]|"")*)",/gm))words.set(row[1],row[2].replaceAll('""','"'));
function tr(key){if(!words.has(key))throw Error(key);return words.get(key);}
const ui=vm.createContext({tr,studioConfig,visualRow:i=>i,AbortController,structuredClone});
for(const name of ["timeline","preview-transport","timing","timing-dialog","frame-settings","drafts","crop-handles","contours","keyframes","key-graphs","inspection","effect-stack","effect-brackets","workflow","marker-timeline"]){
  const file=path.join(sourceRoot,"web",name+".js");
  vm.runInContext(fs.readFileSync(file,"utf8"),ui,{filename:file});
}
test("overlapping markers keep their identity on repeated drawings",()=>{
  const clip={clip:"c",drawings:[11,12,12,13,14,15,16]};
  const a={kind:"range",id:"a",clip:"c",first:1,last:4};
  const b={kind:"point",id:"b",clip:"c",first:3,last:3};
  const view={clips:[clip],events:[a,b],schema:{intervals:["range"]}};
  const row=ui.markerBands(view)[0];
  assert.deepEqual(Array.from(row.items,x=>[x.a,x.b,x.cues.length]),[[11,11,1],[12,12,2],[13,13,1]]);
  assert.deepEqual([...ui.markerTarget(view,12).frames],[2,3]);
  assert.equal(ui.markerTarget(view,17),null);
  assert.equal(ui.markerEdge(view,row.items[2],"last"),true);
  assert.equal(ui.markerEdge(view,row.items[1],"last"),false);
  assert.deepEqual({...ui.markerSpanAt(clip,a,"last",13,16)},{first:1,last:7});
  assert.deepEqual({...ui.markerSpanAt(clip,a,"move",11,12)},{first:2,last:5});
  assert.equal(ui.markerBands({...view,events:[]}).length,1);
});
test("moving a marker keeps its metadata and skips gaps",()=>{
  const clip={drawings:[20,22,22,23,26]};
  const cue={id:"tag",first:3,last:3,kind:"point",label:"Note",value:"key",icon:"star",
    color:"gold",metadata:{text:"test"},clip:"c"};
  assert.deepEqual({...ui.markerPayload(cue)},cue);
  assert.deepEqual({...ui.markerSpanAt(clip,cue,"move",22,22)},{first:3,last:3});
  assert.equal(ui.markerSpanAt(clip,cue,"move",22,24),null);
});
test("every coincident marker has its own tooltip block",()=>{
  const markers=[1,2,3,4].map(n=>({clip:"c",color:"mint",icon:"pin",kind:"point",
    id:n,label:"Marker "+n,first:3,last:3,timelineStartUs:83000}));
  const tip=ui.markerTip(markers,{clips:[{clip:"c",ordinal:1,name:"Clip"}]},3);
  assert.equal(tip.items.length,4);
  assert.equal(tip.items[2].active,true);
  assert.equal(tip.items[1].title,"Marker 2");
});
test("the ruler, graph and timeline map the same pointer to the same visible column",()=>{
  const bounds={left:-75,width:450};
  assert.deepEqual([-90,-75,-26,-25,200,375,500].map(x=>ui.railFrameAt(x,bounds,9)),[0,0,0,1,5,8,8]);
});
test("curves respect frame centres, step edges, easing and split ranges",()=>{
  const keys=[{at:0,values:[0],ease:"hold"},{at:4,values:[100],ease:"linear"}];
  assert.equal(ui.curvePath(keys,0,6,v=>v),"M0.5,0 L4.5,0 L4.5,100 L6.5,100");
  keys[0].ease="in";
  const path=ui.curvePath(keys,2,4,v=>v);
  assert.ok(path.startsWith("M0.5,25 ")&&path.includes("L1.5,56.25 ")&&path.endsWith("L2.5,100"));
  assert.deepEqual([...ui.curveRange({min:0,max:100,lane:keys})],[0,100]);
  assert.ok(ui.changingCurve({lane:keys}));
  assert.ok(!ui.changingCurve({lane:[keys[0],keys[0]]}));
});
test("old preview completion cannot publish success, failure or loading state",async()=>{
  const requests=ui.requestOwner(),log=[];
  let finish;
  async function preview(result){
    const job=requests.start();
    try{const img=await result;if(job.active())log.push(img);}
    catch{if(job.active())log.push("error");}
    finally{if(job.active())log.push("done");}
  }
  const earlier=preview(new Promise((_,reject)=>{finish=reject;}));
  await preview("new");
  finish();await earlier;
  assert.deepEqual(log,["new","done"]);
});
const mask={points:[[0,0],[.5,0],[0,.5]]};
test("local history coalesces a drag, excludes inspection and branches after undo",()=>{
  let state={v:1},view=0;
  const h=ui.draftHistory(()=>state,value=>state=value),gesture={};
  for(let n=2;n<10;n++){state.v=n;h.record("drag",gesture);}
  view=65;h.step(false);assert.equal(state.v,1);assert.equal(view,65);
  assert.equal(h.label(false),undefined);
  h.step(true);assert.equal(state.v,9);
  h.step(false);state.v=2;h.record("click");assert.equal(h.label(true),undefined);
});
test("a temporary mask key leaves the original automatic tangents intact",()=>{
  const options={mask:{smooth:true,points:[[.1,.2],[.49,.12],[.8,.7],[.25,.84]]}};
  const original=structuredClone(options.mask);
  ui.writeShape(options,13,5,ui.maskAt(options,5));
  assert.equal(options.shape_keys.length,2);
  assert.deepEqual(options.mask,original);
});
test("insertion preserves every cubic including the closing edge at every pose",()=>{
  const o={mask:{smooth:true,points:[[.1,.2],[.49,.12],[.8,.7],[.25,.84]]}};
  const end=structuredClone(o.mask);end.points[2][1]=.4;
  ui.writeShape(o,12,8,end);
  const poses=[0,4,8].map(i=>ui.maskAt(o,i));
  const op={kind:"insert",i:3,t:.28},mid=structuredClone(poses[1]);
  ui.applyTopology(mid,op);ui.writeShape(o,12,4,mid,op);
  for(const [i,old] of poses.entries()){
    const now=ui.maskAt(o,i*4);
    assert.equal(now.points.length,5);
    for(let n=0;n<100;n++){
      const t=n/100,first=t<op.t;
      const a=ui.subdivide(ui.segment(old,3),t)[2];
      const b=ui.subdivide(ui.segment(now,first?3:4),first?t/op.t:(t-op.t)/(1-op.t))[2];
      assert.ok(Math.hypot(a[0]-b[0],a[1]-b[1])<1e-10);
    }
  }
  const deletion={kind:"delete",i:4};
  ui.applyTopology(mid,deletion);ui.writeShape(o,12,4,mid,deletion);
  assert.equal(ui.maskAt(o,8).points.length,4);
});
test("automatic keys affect only touched channels and hold indefinitely",()=>{
  const keys=[{at:0,values:[0,0],ease:"linear"}];
  ui.writeNumbers(keys,8,[0,80],[1]);ui.writeNumbers(keys,4,[8,40],[0]);
  ui.writeNumbers(keys,8,[8,100],[1]);
  assert.deepEqual(Array.from(ui.sampleNumbers(keys,4)),[8,50]);
  assert.deepEqual(Array.from(ui.sampleNumbers(keys,10)),[8,100]);
});
test("copy to shorter clip merges simultaneous keys for separate parameters",()=>{
  const keys=[{at:0,values:[0,0],ease:"linear"},
    {at:3,values:[8,2],fields:[0],ease:"smooth"},
    {at:4,values:[9,7],fields:[1],ease:"hold"}];
  const copy=ui.retimeCopy({g:{kind:"color",keys,chunks:[["slot",0,8]]},at:0},3);
  assert.deepEqual(Array.from(ui.sampleNumbers(copy.keys,1)),[8,7]);
  assert.equal(ui.numericLane(copy.keys,1)[1].ease,"hold");
  assert.equal(ui.numericLane(copy.keys,0)[1].ease,"smooth");
});
test("filmstrip dragging pans only its viewport and suppresses only the drag click",()=>{
  const context=vm.createContext({tr,studioConfig,closeTip(){}});
  vm.runInContext(fs.readFileSync(path.join(sourceRoot,"web","timeline.js"),"utf8"),context);
  const events={},rail={addEventListener:(key,handler)=>events[key]=handler,
    classList:{add(){},remove(){}},setPointerCapture(){}};
  const view={scrollWidth:920,clientWidth:320,clientTop:0,clientHeight:80,scrollLeft:150,
    getBoundingClientRect:()=>({top:0})};
  context.bindFilmstripPan(rail,view);
  function drag(dx){
    const event={pointerId:1,isPrimary:true,button:0,clientX:120,clientY:10,target:{closest:()=>rail}};
    events.pointerdown(event);
    events.pointermove({...event,clientX:event.clientX+dx});
    events.pointerup(event);
    let suppressed=false;
    events.click({detail:1,preventDefault(){},stopPropagation(){suppressed=true;}});
    return suppressed;
  }
  assert.equal(drag(-50),true);
  assert.equal(view.scrollLeft,200);
  assert.equal(drag(2),false);
  assert.equal(view.scrollLeft,200);
  assert.equal(drag(38),true);
  assert.equal(view.scrollLeft,162);
  assert.equal(events.wheel,undefined);
});
test("noise validates the thresholds used by the selected method",()=>{
  const context=vm.createContext({tr,studioConfig,});
  vm.runInContext(fs.readFileSync(path.join(sourceRoot,"web","project-noise.js"),"utf8"),context);
  for(const [method,active] of [["anchor",[0,1,2]],["previous",[0,2]],["ffmpeg",[2]]]){
    assert.deepEqual([0,1,2].filter(i=>context.noiseInputActive(i,method)),active);
  }
});
test("timing editor maps actual output positions through compensation",()=>{
  const d={first:15,last:44,pin:51,drawings:ui.chooseDrawings(15,44,24)};
  const m=ui.timingWindowModel(d,112);
  assert.deepEqual([m.end,m.pin,m.shift,m.tail],[136,149,6,12]);
  const positions=ui.timingDistribution(d,0);
  assert.equal(positions.size,24);
  assert.deepEqual([...positions.get(44)],[23]);
  assert.equal(positions.has(45),false);
  assert.equal(m.frames[23],44);
  assert.equal(m.frames.at(-1),50);
  assert.equal(m.frames.length,36);
  assert.deepEqual([...ui.timingSequence({first:1,last:4,pin:7,drawings:[1,4]})],[1,4,5,5,6,6]);
  ui.resizeTiming(d,1);
  assert.deepEqual([...d.drawings],[44]);
  ui.resizeTiming(d,30);
  assert.equal(d.drawings[0],15);
  assert.ok(ui.adjustDrawing(d,15,-1));
  assert.ok(!ui.adjustDrawing(d,44,-1));
  assert.ok(ui.adjustDrawing(d,15,1));
  ui.resizeTiming(d,100);
  assert.equal(d.drawings.length,35);
  assert.equal(ui.timingWindowModel(d,112).shift,-5);
  const expanded=ui.timingDistribution(d,112);
  assert.equal(expanded.size,30);
  assert.equal([...expanded.values()].flat().length,35);
  assert.equal(expanded.get(44).at(-1),146);
});
test("resize events coalesce and closed editors cancel their pending layout",()=>{
  let notify,draws=0,stopped=false;
  const jobs=new Map(),targets=[];
  const scope=vm.createContext({tr,studioConfig,
    ResizeObserver:class{
      constructor(fn){notify=fn;}
      observe(target){targets.push(target);}
      disconnect(){stopped=true;}
    },
    requestAnimationFrame:fn=>{const id=jobs.size;jobs.set(id,fn);return id;},
    cancelAnimationFrame:id=>jobs.delete(id)
  });
  vm.runInContext(fs.readFileSync(path.join(sourceRoot,"web","timeline.js"),"utf8"),scope);
  const close=scope.observeLayout(()=>draws++,"a","b");
  assert.deepEqual(targets,["a","b"]);
  notify();notify();
  assert.equal(jobs.size,1);
  jobs.get(0)();jobs.clear();
  assert.equal(draws,1);
  notify();
  assert.equal(jobs.size,1);
  close();
  assert.ok(stopped);
  assert.equal(jobs.size,0);
});
test("modifier refresh covers old and new ranges, dependent brackets and undo",()=>{
  const existing={a:{chunks:[1,2]},b:{chunks:[2,3]},c:{chunks:[9,10]}};
  const moved={...existing,a:{chunks:[4,5]}};
  const delta=(a,b)=>ui.effectDelta({effects:a},{effects:b},x=>x);
  assert.deepEqual([...delta(existing,moved).ids],["a","b"]);
  assert.deepEqual([...delta(moved,existing).columns].sort(),[1,2,4,5]);
  assert.deepEqual([...delta(existing,{b:existing.b,c:existing.c}).columns],[1,2]);
  assert.equal(delta(existing,existing),null);
  assert.equal(ui.effectDelta({lanes:[1]},{lanes:[2]}),null);
});
test("plan lookup keeps first repeat and discards stale positions on a new plan",()=>{
  const plan={positions:[1,1,3]};
  assert.equal(ui.planIndex(plan,1),0);
  assert.equal(ui.planIndex(plan,2),-1);
  plan.positions=[2,1];
  assert.equal(ui.planIndex(plan,1),1);
});
test("a bracket follows each channel through turns, including return motion and clipped sparse keys",()=>{
  const previous=ui.state;
  ui.state={effect_schema:{types:{crop:{fields:[
    ["X",0,100,50,"%"],["Y",0,100,50,"%"],["Width",10,500,100,"%"],["Height",10,500,100,"%"],
    ["Rotation",-180,180,0,"°"]
  ]}}}};
  try{
    const g={kind:"crop",keys:[
      {at:0,values:[50,50,100,100,0]},
      {at:2,fields:[0,2],values:[49.967,17,101.63635,33,1]},
      {at:4,fields:[1,3],values:[13,49.982,77,100.09108,2]},
      {at:6,values:[50,50,100,100,0]}
    ]};
    assert.equal(ui.effectRangeDescription(g,0,6),[
      "X 50% → 49.967% → 50%","Y 50% → 49.982% → 50%",
      "Width 100% → 101.63635% → 100%","Height 100% → 100.09108% → 100%"
    ].join("\n"));
    assert.match(ui.effectRangeDescription(g,3,5),/^X 49\.97525% → 49\.99175%/);
    assert.equal(ui.effectRangeDescription(g,0,0),"Original values");
    const keys=[50,50,45,40,40,48,55,51,49,49].map((x,at)=>({at,values:[x,52]}));
    assert.equal(ui.effectRangeDescription({kind:"crop",keys},0,9),"X 50% → 40% → 55% → 49%\nY 52%");
  }finally{ui.state=previous;}
});
test("constant brackets compare all numeric channels, contours and lane targets",()=>{
  const keys=[{at:0,values:[0]},{at:12,values:[0]}];
  const options={mask:{points:[[0,0],[1,1],[0,1]]},lane:1};
  assert.ok(ui.isConstantEffect({keys,options}));
  assert.equal(keys.length,2);
  assert.ok(!ui.isConstantEffect({keys:[keys[0],{at:6,values:[1]},keys[1]],options}));
  assert.ok(ui.isConstantEffect({keys:[{at:0,values:[1,2]},{at:3,values:[1,8],fields:[0]}]}));
  for(const field of ["feather_keys","shape_keys"]){
    assert.ok(ui.isConstantEffect({keys,options:{...options,[field]:keys}}));
    assert.ok(!ui.isConstantEffect({keys,options:{...options,[field]:[keys[0],{at:2,values:[1]}]}}));
  }
  assert.ok(!ui.isConstantEffect({keys,options:{...options,lane_track:[1,2,1]}}));
  assert.ok(!ui.isConstantEffect({keys,options:{...options,track:{0:[[0,0]]}}}));
});
test("local noise requires two playable frames, never expands one frame to a clip",()=>{
  const cells=[0,1,2,3].map(position=>({dataset:{slot:"primary",position}}));
  const clip={plan:{positions:[0,2,3],indices:[0,2,3],times:[0,1,2],duration:3},meta:{lane_off:[2]}};
  const scope=vm.createContext({tr,studioConfig,timingPlaybackColumns:new Map(),track:{children:cells},state:{slots:{primary:clip}},sourceLabel:String});
  vm.runInContext(fs.readFileSync(path.join(sourceRoot,"web","timeline.js"),"utf8"),scope);
  vm.runInContext(fs.readFileSync(path.join(sourceRoot,"web","keyframes.js"),"utf8"),scope);
  assert.equal(scope.canAddNoise([0]),false);
  assert.equal(scope.canAddNoise([0,1,2]),false);
  assert.equal(scope.canAddNoise([0,1,2,3]),true);
});
test("modifier scope uses exact output addresses, respects skips, repeats and the compensation tail",()=>{
  const cells=Array.from({length:6},(_,position)=>({dataset:{slot:"a",position,ref:"a/src/"+position}}));
  const scope=vm.createContext({tr,studioConfig,track:{children:cells,childElementCount:6},tempBrace:null,sourceLabel:(s,i)=>"A"+(i+1),
    state:{slots:{a:{plan:{positions:[0,1,2,3,4,5],indices:[0,2,3,3,4,5],times:[0,1,2,3,4,5],duration:6},meta:{}}}},
    timingColumns:new Map([[1,{outputs:[]}],[2,{outputs:[1]}],[3,{outputs:[2,3]}]]),
    exposureAtCell:i=>i,timingPlaybackColumns:new Map([[1,{index:2}],[2,{index:3}]])});
  for(const name of ["timeline","keyframes"])vm.runInContext(fs.readFileSync(path.join(sourceRoot,"web",name+".js"),"utf8"),scope);
  assert.equal(scope.effectScope(1).length,0);
  assert.equal(scope.outputFrame(scope.effectPositions(scope.effectScope(2))[0]).label,"A3");
  assert.deepEqual([...scope.effectPositions(scope.effectScope(3))],[2,3]);
  scope.tempBrace=[2,4];
  assert.deepEqual([...scope.effectPositions(scope.effectScope(2))],[1,2,3]);
  cells.reverse();
  scope.resetFrameIndices();
  assert.equal(scope.frameIndex("a/src/1"),4);
  assert.equal(scope.frameIndex("a/missing/0"),-1);
});
test("history, effect, comparison and prediction use the selected repeat after retiming",()=>{
  const children=Array.from({length:152},(_,i)=>({dataset:{slot:"a",position:i,ref:"a/src/"+i}}));
  const scope=vm.createContext({tr,studioConfig,mode:"after",track:{children,childElementCount:children.length},tempBrace:null,
    scene:"sequence",selected:128,sourceLabel:(s,i)=>"A"+(i-96),exposureAtCell:i=>i,
    timingColumns:new Map([[128,{outputs:[124]}],[142,{outputs:[136,137]}],[143,{outputs:[138,139]}]]),
    timingPlaybackColumns:new Map([[124,{index:128}],[136,{index:142}],[137,{index:142}],[138,{index:143}],[139,{index:143}]]),
    state:{slots:{a:{plan:{positions:[],times:[]},meta:{times:[]}}}}});
  for(const name of ["timeline","workflow","keyframes","inspection"])
    vm.runInContext(fs.readFileSync(path.join(sourceRoot,"web",name+".js"),"utf8"),scope);
  const a32={project:"sequence",spans:[["a/src",124,124]]};
  assert.deepEqual([...scope.historyRange().positions],[125]);
  assert.ok(scope.historyHits(a32,scope.historyRange()));
  assert.equal(scope.outputColumn(scope.decisionPosition(a32)),128);
  scope.selected=142;
  vm.runInContext("selectedOutput=137",scope);
  assert.deepEqual([...scope.historyRange().positions],[138]);
  assert.equal(scope.historyHits({...a32,spans:[["a/src",136,136]]},scope.historyRange()),false);
  assert.deepEqual([...scope.effectScope()[0]],["a/src",137,137]);
  assert.equal(scope.pairPoint(142).pos,137);
  assert.equal(scope.pairPoint(142,true).pos,142);
  assert.equal(scope.samePairFrame([142,142],["result","result"],[136,137]),false);
  assert.equal(scope.samePairFrame([142,142],["raw","raw"],[136,137]),true);
  const pair=scope.pairSequence([142,142],["result","result"],[],[136,137]);
  assert.deepEqual(Array.from(pair,p=>p.pos),[133,134,135,136,137]);
  assert.equal(scope.predictionHint([142,142],["result","result"],pair,[136,137]),"");
  scope.tempBrace=[143,144];
  assert.deepEqual([...scope.historyRange().positions],[137,138,139,140]);
});
test("RGB threshold uses the applied temporal pass, including rounding at interpolated keys",()=>{
  const row={id:"@project",kind:"denoise",options:{method:"anchor"},values:[4.5,9,100]};
  const context=vm.createContext({tr,studioConfig,state:{slots:{a:{meta:{effects:{1:{_stack:[row]}}}}}}});
  vm.runInContext(fs.readFileSync(path.join(sourceRoot,"web","inspection.js"),"utf8"),context);
  const point={key:"a",pos:1};
  assert.deepEqual({...context.noiseReference(point)},{value:4,scope:"Project"});
  for(const flags of [{raw:1},{pos:2},{layer:"base"},{asset:"image"},{preview:{draft_effect:"denoise"}}])
    assert.equal(context.noiseReference({...point,...flags}),null);
  row.id="local";row.values[0]=5.5;
  assert.deepEqual({...context.noiseReference(point)},{value:6,scope:"Scope"});
  row.values[2]=0;
  assert.equal(context.noiseReference(point),null);
  row.values[2]=100;row.options.method="ffmpeg";
  assert.equal(context.noiseReference(point),null);
});
test("mask handles follow the visible sides of a comparison without changing the drawing",()=>{
  const canvas={
    getBoundingClientRect:()=>({left:10,top:10,width:200,height:200}),
    parentElement:{divider:{hidden:false,value:50},dataset:{}}
  };
  const editor=ui.bindContour(canvas,{enabled:()=>true,read:()=>({points:[[.25,.25],[.75,.25],[.5,.75]]})});
  const hits=()=>[60,160].map(clientX=>editor.hit({clientX,clientY:60}));
  for(const [mode,expected] of Object.entries({both:[true,true],before:[true,false],after:[false,true],none:[false,false]})){
    canvas.parentElement.dataset.guides=mode;
    assert.deepEqual(hits(),expected);
  }
  canvas.parentElement.divider.hidden=true;
  assert.deepEqual(hits(),[true,true]);
});
test("mask handles follow the source rectangle for padded and cropped canvases",()=>{
  const canvas={
    getBoundingClientRect:()=>({left:10,top:10,width:200,height:200}),
    parentElement:{viewport:[0,.25,1,.5]}
  };
  const editor=ui.bindContour(canvas,{enabled:()=>true,read:()=>({points:[[.25,.25],[.75,.25],[.5,.75]]})});
  const hit=(clientX,clientY)=>editor.hit({clientX,clientY});
  assert.equal(hit(60,85),true);
  assert.equal(hit(60,35),false);
  canvas.parentElement.viewport=[-.5,0,2,1];
  assert.equal(hit(10,60),true);
  assert.equal(hit(60,60),false);
});
test("same-frame notice requires the same position and the same source",()=>{
  assert.equal(ui.samePairFrame([19,19],["result","result"]),true);
  assert.equal(ui.samePairFrame([19,19],["lane:2","lane:2"]),true);
  assert.equal(ui.samePairFrame([19,19],["lane:2","lane:3"]),false);
  assert.equal(ui.samePairFrame([19,19],["raw","result"]),false);
  assert.equal(ui.samePairFrame([19,19],["draftOn","draftOff"]),false);
  assert.equal(ui.samePairFrame([19,20],["result","result"]),false);
});
test("difference ignores small deviations by default and allows exact inspection",()=>{
  const before={naturalWidth:3,naturalHeight:1},after={...before};
  let current;
  const ctx={drawImage(img){current=img;},getImageData(){return {data:new Uint8ClampedArray(
    current===before?Array(12).fill(0):[0,0,0,255,0,8,0,255,0,0,9,255])};},putImageData(){}};
  const canvas={getContext:()=>ctx};
  const stats=ui.paintDelta(canvas,before,after);
  assert.equal(stats.percent,100/3);
  assert.equal(stats.max,9);
  assert.equal(stats.mean,17/3);
  assert.equal(ui.paintDelta(canvas,before,after,0).percent,200/3);
  assert.equal(ui.paintDelta(canvas,before,after,9).percent,0);
  assert.deepEqual(ui.paintDelta(canvas,before,after,8,false),stats);
});
test("analysis uses the selected unsaved effect previews on the same frame",()=>{
  const variants=["draftOff","draftOn"].map((value,i)=>({index:2,value,point:{preview:{draft_effect:"color",values:String(i)}}}));
  const pair=ui.pairSequence([2,2],variants.map(v=>v.value),variants);
  assert.deepEqual(Array.from(pair,p=>p.preview.values),["0","1"]);
});
test("transformation outline preserves aspect, legacy rotation and independent corners",()=>{
  const project=(v)=>Array.from(ui.transformQuad(v,.5),p=>Array.from(p,Math.round));
  assert.deepEqual(project([100,50,50]),[[0,0],[100,0],[100,100],[0,100]]);
  assert.deepEqual(project([100,50,50,90]),[[150,25],[150,75],[-50,75],[-50,25]]);
  assert.deepEqual(project([100,50,50,0,100,100,50,50,0,0,0,0,0,0,10,5]),
    [[10,5],[100,0],[100,100],[0,100]]);
});
test("frame comparison follows output slots, preserving original and omitted drawings",()=>{
  const sandbox=vm.createContext({tr,studioConfig,
    mode:"after",timelineExposure:i=>[2,-1,2][i],
    track:{children:[0,1,2].map(position=>({dataset:{position,picture:position+4,slot:"secondary"}}))}
  });
  vm.runInContext(fs.readFileSync(path.join(sourceRoot,"web","inspection.js"),"utf8"),sandbox);
  assert.deepEqual({...sandbox.pairPoint(0)},{key:"secondary",pos:2,i:6,raw:0});
  assert.deepEqual({...sandbox.pairPoint(0,true)},{key:"secondary",pos:0,i:0,raw:1});
  assert.deepEqual({...sandbox.pairPoint(1)},{key:"secondary",pos:1,i:1,raw:1});
});
test("comparison preserves click order and layer identity, even with one frame number",()=>{
  const base={dataset:{position:19,slot:"a",row:2,ref:"clip/19",number:"1"}};
  const patch={dataset:{row:1,ref:"edit4:clip/19",index:"0"}};
  const sandbox=vm.createContext({tr,studioConfig,
    mode:"after",track:{children:[base]},allCells:()=>[base,patch],picked:new Set([patch.dataset.ref,base.dataset.ref]),
    laneLayout:{lanes:[5,"edit4",1]},laneTitle:String,overlayAt:id=>id==="edit4"?patch:null,
    timelineExposure:()=>0,state:{slots:{a:{visibility:{19:{edit4:{},1:{}}}}}}
  });
  vm.runInContext(fs.readFileSync(path.join(sourceRoot,"web","inspection.js"),"utf8"),sandbox);
  const pair=sandbox.pickedPair();
  assert.deepEqual(Array.from(pair,p=>p.value),["lane:edit4","lane:1"]);
  const points=sandbox.pairSequence([0,0],pair.map(p=>p.value));
  assert.deepEqual(Array.from(points,p=>p.preview.lane),["edit4","1"]);
  assert.ok(points.every(p=>p.preview.view==="layer"&&p.pos===19));
  sandbox.picked.clear();
  assert.deepEqual(Array.from(sandbox.settingsPair(0,"base"),p=>p.value),["lane:edit4","lane:1"]);
});
test("A58 through empty A59 keeps an unavailable lane or omitted patch distinct from montage",()=>{
  const sandbox=vm.createContext({tr,studioConfig,
    mode:"after",timelineExposure:i=>i,track:{children:[0,1].map(position=>({dataset:{row:1,slot:"a",position,ref:"v/"+position}}))},
    laneLayout:{lanes:[2,1]},laneTitle:String,overlayAt:(lane,i)=>i===0?{dataset:{ref:"patch"}}:null,
    inspectionPoint:cell=>cell.dataset.ref,state:{slots:{a:{visibility:{0:{2:{}}},meta:{patch_lanes:{0:[2]}}}}}
  });
  vm.runInContext(fs.readFileSync(path.join(sourceRoot,"web","inspection.js"),"utf8"),sandbox);
  for(const key of ["lane:2","omit:2"]){
    assert.ok(sandbox.pairSource(0,key));
    assert.equal(sandbox.pairSource(1,key),null);
    assert.equal(sandbox.nearestAvailable(1,2,i=>sandbox.pairSource(i,key)),0);
  }
  assert.equal(sandbox.pairSource(1,"draftOn"),null);
  assert.equal(sandbox.pairSource(1,"result").raw,0);
});
test("shared timeline step keeps exact movement separate from playback",()=>{
  assert.equal(ui.railStep("ArrowRight",4,10),5);
  assert.equal(ui.railStep("ArrowRight",4,10,delta=>4+delta*3),7);
  assert.equal(ui.railStep("Home",4,10),0);
  assert.equal(ui.railStep("End",4,10),9);
  assert.equal(ui.railStep("Tab",4,10),null);
});
test("prediction follows visible cuts only in the forward direction",()=>{
  const sandbox=vm.createContext({tr,studioConfig,
    mode:"after",timelineExposure:i=>i,adjacentOutput:(i,d)=>i+d*2,outputColumn:i=>i,
    track:{children:Array.from({length:7},(_,position)=>({dataset:{position,slot:"a"}}))},
    state:{slots:{a:{plan:{positions:[0,2,4,6],times:[0,.1,.2,.3],duration:.4}}}}
  });
  sandbox.planIndex=ui.planIndex;
  vm.runInContext(fs.readFileSync(path.join(sourceRoot,"web","inspection.js"),"utf8"),sandbox);
  const seq=(a,b)=>Array.from(sandbox.pairSequence([a,b],["result","result"]),p=>p.i);
  assert.deepEqual(seq(4,6),[0,2,4,6]);
  assert.deepEqual(seq(6,4),[6,4]);
  assert.deepEqual(seq(2,6),[2,6]);
  const reason=(a,b,left="result",right="result")=>{
    const positions=[a,b],sources=[left,right];
    return sandbox.predictionHint(positions,sources,sandbox.pairSequence(positions,sources));
  };
  assert.equal(reason(4,6),"");
  assert.match(reason(6,4),/before A/);
  assert.match(reason(2,6),/position 5/);
  assert.match(reason(2,4,"raw"),/source/);
  assert.equal(reason(2,4),"");
  assert.match(sandbox.predictionHint([2,4],["result","result"],[{preview:{}},{}]),/sequence of frames/);
  assert.match(reason(0,2),/before A/);
  assert.match(reason(4,4),/different frames/);
  assert.match(reason(2,6),/next frame/);
});
test("clipboard retimes keyframes and tracked masks",()=>{
  const g={kind:"color",enabled:false,keys:[0,3,6].map(at=>({at,values:[at]})),options:{track:{0:"start",6:"end"}}};
  const expanded=ui.retimeCopy({g},11);
  assert.deepEqual(Array.from(expanded.keys,k=>k.at),[0,5,10]);
  assert.equal(expanded.options.track[10],"end");
  assert.equal(expanded.enabled,false);
  const one=ui.retimeCopy({g},1);
  assert.equal(one.keys.length,1);
  assert.equal(one.keys[0].values[0],0);
  assert.equal(one.options.track[0],"start");
  assert.equal(g.options.track[6],"end");
});
test("lane pixels then alpha before the composite",()=>{
  ui.laneLayout={lanes:[5,1]};
  const row=(kind,order,lane)=>({patchTarget:lane===5,g:{kind,order,options:{lane}}});
  const rows=[row("crop",0),row("opacity",1,5),row("color",3,5),row("color",2,5)];
  assert.deepEqual(ui.stackOrder(rows).map(r=>r.g.order),[2,3,1,0]);
});
const overlay={kind:"opacity",options:{target:"overlay",mask,lane:5}};
const frame=(row,lane)=>({row,lane,title:"D"+(row+1),drawing:true});
test("a hole reveals the original across an empty lane",()=>{
  const layers=[frame(0,5),frame(2,1)];
  ui.applyVisibility(layers,{5:{share:.95,below:1,mix:"mask"},1:{share:.05,above:5}});
  assert.equal(layers[0].below,"D3");
  assert.equal(layers[1].above,"D1");
  assert.equal(ui.layerRelation(layers[0]),"Frame partly covers «D3».");
  assert.equal(ui.layerRelation(layers[1]),"Frame partly covered by layer «D1».");
  assert.ok(layers.every(l=>l.contributes&&!l.visibility));
  assert.deepEqual([...ui.effectRows(overlay,layers)],[0]);
});
test("mask relationships name both neighboring tracks without treating drawings as masks",()=>{
  assert.equal(ui.layerRelation({mix:"mask",below:"Track 3",through:"mask",above:"Track 1"}),
    "Frame partly covers track 3.\nFrame partly covered by track 1.");
  assert.equal(ui.layerRelation({mix:"mask"}),"No visible frame under the mask.");
});
test("the second overlay fills the mask and fully covers the original",()=>{
  const layers=[frame(0,5),frame(1,"edit4"),frame(2,1)];
  ui.applyVisibility(layers,{5:{share:.95,below:"edit4",mix:"mask"},edit4:{share:.05,above:5},1:{share:0,coveredBy:"edit4"}});
  assert.equal(layers[0].below,"D2");
  assert.ok(layers[1].contributes);
  assert.ok(layers[2].visibility&&!layers[2].contributes);
  assert.deepEqual([...ui.effectRows(overlay,layers)],[0]);
  assert.deepEqual([...ui.effectRows({kind:"color"},layers)],[0,1]);
});
test("changing the source behind a mask leaves one continuous outline",()=>{
  const columns=new Map();
  for(let i=83;i<=95;i++){
    const layers=i<87?[frame(0,5),frame(2,1)]:[frame(0,5),frame(1,"edit4"),frame(2,1)];
    columns.set(i,ui.effectRows(overlay,layers));
  }
  const spans=ui.effectOutline(columns);
  assert.equal(spans.length,1);
  assert.deepEqual({...spans[0]},{x:83,end:96,y:0,left:true,right:true,top:false,bottom:true});
});
test("a muted lane retains its scope, a missing lane never retargets",()=>{
  const layers=[{...frame(0,5),visibility:"mute"},frame(1,8),frame(2,1)];
  ui.applyVisibility(layers,{8:{share:1},1:{share:0,coveredBy:8}});
  assert.deepEqual([...ui.effectRows(overlay,layers)],[0]);
  assert.deepEqual([...ui.effectRows(overlay,layers.slice(1))],[]);
  const group={kind:"color",options:{lane_track:[8,null]}};
  assert.deepEqual([...ui.effectRows(group,layers,0)],[1]);
  assert.deepEqual([...ui.effectRows(group,layers,1)],[]);
});
test("mixed bracket types share non-overlapping rows and collapse after removal",()=>{
  const timing={left:0,right:200,height:26},mask={left:100,right:280,height:52},range={left:240,right:310,height:25};
  assert.equal(ui.packBrackets([mask,range,timing]),82);
  assert.equal(timing.row,range.row);
  assert.equal(mask.row.top,28);
  assert.equal(ui.packBrackets([mask]),54);
  assert.equal(mask.row.top,0);
  assert.equal(ui.packBrackets([]),0);
});
test("a nested mask highlights only the overlapping transform",()=>{
  const primary={left:75,right:82,height:30},transform={left:127,right:218,height:30};
  const noise={left:209,right:218,height:30},other={left:239,right:269,height:30};
  assert.equal(ui.packBrackets([noise,primary,transform,other],true),64);
  assert.deepEqual([primary.offset,transform.offset,noise.offset,other.offset],[32,64,32,32]);
  noise.height=96;
  assert.equal(ui.packBrackets([transform,primary,noise],true),130);
  assert.equal(primary.offset,32);
  assert.equal(ui.packBrackets([transform,primary],true),32);
  assert.equal(transform.offset,32);
});
test("lane labels and frames share both gap edges even after a bracket is removed",()=>{
  const css=new Map();
  const matrix={style:{setProperty:(name,value)=>css.set(name,value)}};
  const track={style:{},closest:()=>matrix},laneCells={style:{}};
  const scope=vm.createContext({tr,studioConfig,track,laneCells});
  vm.runInContext(fs.readFileSync(path.join(sourceRoot,"web","lanes.js"),"utf8"),scope);
  const rules=()=>css.get("--lane-lines").match(/var\(--lane-rule\)/g).length;
  scope.applyLaneGaps([0,32,0]);
  assert.equal(css.get("--lane-rows"),track.style.gridTemplateRows);
  assert.equal(css.get("--lane-rows"),laneCells.style.gridTemplateRows);
  assert.equal(rules(),4);
  assert.equal(css.get("--lane-offset-2"),"32px");
  scope.applyLaneGaps([0,0,0]);
  assert.equal(rules(),3);
  assert.equal(css.get("--lane-offset-2"),"0px");
});
test("effect preview respects gaps, holds the last visible frame and repeats only on request",()=>{
  const frames=[{at:0,start:0},{at:2,start:40},{at:4,start:100}];
  const sample=(elapsed,repeat=false)=>ui.playbackPosition(frames,140,elapsed,repeat);
  assert.equal(sample(39).item.at,0);
  assert.equal(sample(40).item.at,2);
  assert.equal(sample(139).done,false);
  assert.equal(sample(140).done,true);
  assert.equal(sample(800).item.at,4);
  assert.equal(sample(140,true).item.at,0);
  assert.equal(sample(320,true).item.at,2);
  assert.equal(sample(320,true).done,false);
});
test("the frame count defines badge scope, independent of the number of keys",()=>{
  assert.ok(ui.isFrameEffect({chunks:[["secondary",79,79]]}));
  assert.ok(!ui.isFrameEffect({chunks:[["secondary",6,96]],keys:[{at:0}]}));
  assert.ok(!ui.isFrameEffect({chunks:[["secondary",96,96],["primary",0,0]]}));
});
test("the header closes a two-lane timing outline below the first lane",()=>{
  const columns=new Map([[113,new Set([1,2])],[114,new Set([1,2])]]);
  const spans=ui.effectOutline(columns,1);
  assert.equal(spans.length,2);
  assert.ok(spans.every(s=>!s.top&&s.left&&s.right));
  assert.ok(!spans[0].bottom&&spans[1].bottom);
  const step=ui.effectOutline(new Map([[0,new Set([1])],[1,new Set([2])]]),1);
  assert.ok(!step[0].top&&step[1].top);
});
test("whole-frame effects preserve stepped edges without drawing internal seams",()=>{
  const spans=ui.effectOutline(new Map([[0,new Set([0])],[1,new Set([0,1])]]));
  assert.equal(spans.length,3);
  assert.ok(spans[0].bottom&&!spans[0].right);
  assert.ok(!spans[1].left&&!spans[1].bottom);
  assert.ok(spans[2].left&&!spans[2].top&&spans[2].bottom);
  assert.ok(spans[0].turnRight&&spans[2].joinLeft);
});
test("the composite outline turns back under a nested group on the upper lane",()=>{
  const spans=ui.effectOutline(new Map([[0,new Set([1,0])],[1,new Set([0])]]));
  assert.ok(spans.find(s=>s.y===1).joinRight);
  assert.ok(spans.find(s=>s.x===1).turnLeft);
  const separate=ui.effectOutline(new Map([[0,new Set([1])],[1,new Set([0])]]));
  assert.ok(separate.every(s=>!s.joinRight&&!s.turnLeft));
});

test("denoising follows the output and retimes its reference when copied",()=>{
  const g={kind:"denoise",options:{anchor:4},keys:[{at:0},{at:8}],enabled:true};
  const copy=ui.retimeCopy({g,at:1},5);
  assert.equal(copy.options.anchor,2);
  assert.equal(g.options.anchor,4);
  const rows=ui.stackOrder([{g},{g:{kind:"color",order:100}}]);
  assert.equal(rows.at(-1).g,g);
  assert.equal(ui.stackScope({g}),"output");
});

test("trace edges distinguish a clip join, hidden columns and missing measurements",()=>{
  const scope=vm.createContext({tr,studioConfig,});
  vm.runInContext(fs.readFileSync(path.join(sourceRoot,"web","diagnostics.js"),"utf8"),scope);
  const rows=[[0,null],[1,0],[2,1],[3,2],[4,2],[5,4],[8,1],[9,null],[10,1]];
  const {ends,paths,points}=scope.traceSegments(rows,1,i=>i<3?"primary":"secondary");
  assert.deepEqual([...ends],[1,2,3,5,8,10]);
  assert.deepEqual(Array.from(paths.solid,r=>[...r]),[[1,2],[3,4,5]]);
  assert.deepEqual(Array.from(paths.joins,r=>[...r]),[[2,3],[5,8]]);
  assert.equal(points.get(1),0);
  assert.equal(scope.traceSegments([[0,null]],1,()=>1).ends.size,0);
});

test("trace readings compare adjacent outputs and respect missing samples and the loop",()=>{
  const scope=vm.createContext({tr,studioConfig,});
  vm.runInContext(fs.readFileSync(path.join(sourceRoot,"web","diagnostics.js"),"utf8"),scope);
  const rows=[[11,15,null],[12,15.2,0],[20,11.3,1.005],[21,11.3,1.005]];
  const read=(index,col=1,loop=false)=>[...scope.traceReading(rows,index,col,loop)];
  assert.deepEqual(read(0),["15",""]);
  assert.deepEqual(read(0,1,true),["15","+3.7"]);
  assert.deepEqual(read(1),["15.2","+0.2"]);
  assert.deepEqual(read(2),["11.3","-3.9"]);
  assert.deepEqual(read(0,2),["-",""]);
  assert.deepEqual(read(1,2),["0",""]);
  assert.deepEqual(read(2,2),["1.005","+1.005"]);
  assert.deepEqual(read(3,2),["1.005","0"]);
  assert.ok(scope.tracePositions(500,180,null,80,0)[0]+80<180);
  assert.ok(scope.tracePositions(500,10,null,80,0)[0]>10);
  for(const x of [1,40,120,350,480,499])for(const y of [2,55,121,360,479,497]){
    const [p,h]=scope.tracePositions(500,x,y,100,95);
    assert.ok(p>=0&&p+100<=500&&h>=0&&h+95<=500);
    assert.ok(p+100<=h||h+95<=p);
  }
});

test("trace badges use signed differences for levels and actual readings for pairs",()=>{
  const scope=vm.createContext({tr,studioConfig,});
  vm.runInContext(fs.readFileSync(path.join(sourceRoot,"web","diagnostics.js"),"utf8"),scope);
  assert.equal(scope.traceJoinText(4.44,4.42,false),"Δ -0.02");
  assert.equal(scope.traceJoinText(4,4.01,false),"Δ +0.01");
  assert.equal(scope.traceJoinText(0,0,false),"Δ 0");
  assert.equal(scope.traceJoinText(2.4,1.228,true),"1.228");
  assert.equal(scope.traceJoinLeft(10,110,40,0,180),40);
  assert.equal(scope.traceJoinLeft(10,20,40,0,100),null);
  assert.equal(scope.traceJoinLeft(80,90,40,0,100),null);
  for(const step of [9,18,24,28,30,40,64,100]){
    const left=scope.traceJoinLeft(5*step,7*step,40,0,12*step);
    assert.equal(left+20,6*step);
  }
  assert.equal(scope.traceJoinLeft(10,20,40,0,40),null);
});

test("pixel review only reuses matching project, revision, loop and threshold",()=>{
  const scope=vm.createContext({tr,studioConfig,});
  vm.runInContext(fs.readFileSync(path.join(sourceRoot,"web","diagnostics.js"),"utf8"),scope);
  vm.runInContext('reviewReport={context:{project:"sequence",revision:304,loop:false},pixelAudit:{threshold:5},rows:[{pixel:{from:155,to:156}}]}',scope);
  const matching=scope.reviewedPixels("sequence",304,false,5);
  assert.equal(matching.pairs[0].to,156);
  for(const args of [["primary",304,false,5],["sequence",305,false,5],["sequence",304,true,5],["sequence",304,false,6]])
    assert.equal(scope.reviewedPixels(...args),null);
});

test("editor labels use ASCII hyphens",()=>{
  const web=path.join(sourceRoot,"web");
  for(const name of fs.readdirSync(web).filter(name=>/\.(js|html|css)$/.test(name))){
    const source=fs.readFileSync(path.join(web,name),"utf8");
    assert.doesNotMatch(source,/[\u2010-\u2015]|&(?:m|n)dash;|&#(?:821[0-3]|x201[2-5]);/i,name);
  }
});
