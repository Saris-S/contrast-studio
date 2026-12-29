"use strict";

function syncPreviewButtons(play,loop,playing,repeat,reason=""){
  play.classList.toggle("playing",!!playing);
  play.setAttribute("aria-label",playing?tr("layer.pause"):tr("modifier.play"));
  play.dataset.tip=reason||(playing?tr("layer.pause"):tr("preview_transport.play_the_range_with_the_current_edit"))+(" "+tr("preview_transport.space"));
  loop.setAttribute("aria-pressed",String(repeat));
  loop.dataset.tip=repeat?tr("preview_transport.looping_on_click_to_stop_at_the"):tr("preview_transport.play_once_click_to_repeat_this_range");
}

function playbackPosition(frames,length,elapsed,loop){
  const done=!loop&&elapsed>=length;
  const time=done?length:elapsed%length;
  return {item:frames.findLast(f=>f.start<=time)??frames[0],done,time};
}

async function preparePreview(frames,active,progress){
  const previewWidth=Math.min(460,Math.max(72,Math.floor(Math.sqrt(30000000/frames.length))));
  // Keep the moving comparison lightweight. A paused frame always uses full resolution.
  let next=0,loaded=0;
  async function load(){
    while(active()&&next<frames.length){
      const f=frames[next++];
      f.images=await Promise.all(f.urls.map(async url=>{
        const img=new Image(),src=new URL(url,location.href);
        src.searchParams.set("w",String(previewWidth));img.src=src.href;
        await img.decode();return img;
      }));
      if(active())progress((tr("preview_transport.preparing")+" ")+(++loaded)+" / "+frames.length);
    }
  }
  await Promise.all(Array.from({length:4},load));
}

function playPreview(d,frames,length,active,repeat,show,finish){
  const first=d.at>=frames.at(-1).at?frames[0]:frames.find(f=>f.at>=d.at);
  const now=performance.now();
  let start=now-first.start,shown=null;
  function step(now){
    if(!active())return;
    const elapsed=Math.max(0,now-start);
    const {item,done,time}=playbackPosition(frames,length,elapsed,repeat());
    if(done){finish(item.at);return;}
    if(elapsed>=length)start=now-time;
    if(item!==shown){
      shown=item;d.at=item.at;
      show(item.images);
    }
    d.animation=requestAnimationFrame(step);
  }
  step(now);
}
