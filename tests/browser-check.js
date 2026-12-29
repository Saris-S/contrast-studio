"use strict";
// This file is only served by browser_check.py with a disposable project.
(async()=>{
  const results={
    ok:false,checks:{},ms:Object.create(null),errors:[],
    frames:0,updatedColumns:null,replacedNodes:null
  };
  const get=id=>control(id,HTMLElement);
  const dialog=id=>control(id,HTMLDialogElement);
  const button=selector=>{
    const item=document.querySelector(selector);
    if(!(item instanceof HTMLButtonElement))throw Error("Missing button "+selector);
    return item;
  };
  const first=selector=>document.querySelector(selector);
  const clock=()=>performance.now();
  const ms=start=>Math.round((clock()-start)*10)/10;
  const wait=async(test,label)=>{
    const start=clock();
    while(!test()){
      if(clock()-start>30000)throw Error(label+" / "+get("error")?.textContent);
      await new Promise(resolve=>setTimeout(resolve,16));
    }
  };
  const key=(element,name)=>element.dispatchEvent(new KeyboardEvent("keydown",{key:name,bubbles:true,cancelable:true}));
  const check=(name,value)=>{results.checks[name]=!!value;};
  window.addEventListener("error",event=>results.errors.push(event.message));
  window.addEventListener("unhandledrejection",event=>results.errors.push(String(event.reason)));
  const mask=()=>first("#fxTrack .fx-opacity");
  const color=()=>first("#fxTrack .fx-color");
  const current=rail=>rail.querySelector('[aria-current="true"]');
  try{
    await wait(()=>mask()&&color()&&current(get("frameTrack")),"Timeline");
    results.ms.ready=ms(0);
    check("projectFirst",get("sections").firstElementChild?.getAttribute("data-pane")==="projectPane"&&!get("projectPane").hidden);
    get("objectTab").click();
    const track=get("frameTrack"),cells=Array.from(track.children).filter(cell=>cell instanceof HTMLButtonElement);
    results.frames=cells.length;
    check("staticMask",mask().querySelector('.fx-owner[data-kind="opacity"] svg')&&
      mask().querySelector('.modifier-mark[data-kind="mask"] svg')&&
      !first("#fxTrack .fx-opacity .fx-marker")&&!mask()?.textContent?.includes("0%"));
    check("animatedColor",color()?.querySelectorAll(".fx-marker").length===2);
    const tipFor=(owner,test)=>{
      scheduleTip(owner,true);
      const popup=get("studioTip");
      try{return popup.matches(":popover-open")&&test(popup);}
      finally{closeTip();}
    };
    check("groupTurns",tipFor(color(),tip=>tip.querySelector("dt")?.textContent==="Brightness"&&
      tip.querySelector("dd")?.textContent==="4% → 0%"&&!tip.textContent.includes("Key "))&&
      color().querySelector(".fx-detail").textContent.includes("Brightness 4% → 0%")&&!color().querySelector(".fx-short"));
    check("simpleTip",tipFor(get("studioSettings"),tip=>tip.querySelector(".tip-head svg")&&
      tip.querySelector(".tip-name")?.textContent==="Editor settings"&&
      tip.querySelector(".tip-copy")?.textContent===get("studioSettings").dataset.tip&&
      !tip.querySelector(".tip-card")&&get("studioSettings").getAttribute("aria-describedby")?.includes(tip.id)));
    check("shortTip",tipFor(get("openHelp"),tip=>tip.querySelector(".tip-name")?.textContent==="Help"&&
      !tip.querySelector(".tip-body")&&!tip.querySelector(".tip-foot")));
    const helpButton=get("openHelp");
    helpButton.setAttribute("aria-describedby","projectActivity");
    scheduleTip(helpButton,true);
    const prefixKept=helpButton.getAttribute("aria-describedby")==="projectActivity studioTip";
    key(helpButton,"Escape");
    check("tipEscape",prefixKept&&!get("studioTip").matches(":popover-open")&&
      helpButton.getAttribute("aria-describedby")==="projectActivity");
    helpButton.removeAttribute("aria-describedby");
    const tasks=[{label:"Verification",name:"Test / 1",status:"running"},{label:"Export",name:"Test / 2",status:"running"}];
    activityStatus(tasks[0],"",tasks);
    check("activityCards",tipFor(get("projectActivity"),tip=>tip.querySelectorAll(".tip-card").length===2&&
      tip.querySelector(".tip-card:last-child .tip-copy")?.textContent==="Test / 2"));
    activityStatus(null);
    check("activityCleared",get("projectActivity").hidden&&!get("projectActivity").hasAttribute("data-tip"));
    get("studioSettings").click();
    const modal=dialog("studioPreferences"),follow=get("followEdits"),followLabel=follow.closest("label");
    const labOption=get("samEnabled");
    if(!labOption.checked)labOption.click();
    labOption.click();
    check("labHidden",get("fxSam").hidden&&get("patchSam").hidden);
    labOption.click();
    check("labVisible",!get("fxSam").hidden&&!get("patchSam").hidden);
    follow.focus();
    scheduleTip(followLabel,true);
    const modalTip=get("studioTip"),box=modalTip.getBoundingClientRect();
    check("tipDialog",modal.contains(modalTip)&&modalTip.matches(":popover-open")&&
      modalTip.contains(document.elementFromPoint(box.left+10,box.top+10))&&
      follow.getAttribute("aria-describedby")==="studioTip");
    button("#studioPreferences [data-close]").click();
    await wait(()=>!modal.open&&!modal.contains(modalTip),"Close settings and tooltip");
    check("tipDialogCleanup",!modalTip.matches(":popover-open")&&!follow.hasAttribute("aria-describedby"));
    const settings=button('#editMarks [data-index="18"] .settings-mark');
    check("singleFrameBadge",settings.dataset.kind==="opacity"&&getComputedStyle(settings).gridColumnStart==="2"&&
      document.querySelectorAll("#fxTrack .fx-opacity").length===1);
    const badges=i=>[...document.querySelectorAll('#editMarks [data-index="'+i+'"] .settings-mark')];
    check("individualBadges",badges(24).length===2&&badges(25).length===3&&
      new Set(badges(25).map(b=>getComputedStyle(b).backgroundColor)).size===3&&
      badges(25).every((b,i)=>b.querySelector("svg")&&getComputedStyle(b).gridRowStart===String(i+1)));
    check("bundleBadge",badges(26).length===1&&badges(26)[0].textContent==="⚙"&&badges(26)[0].querySelector(".mask-badge"));
    check("ownedMask",badges(25).filter(b=>b.querySelector(".mask-badge")).length===1&&
      badges(25).some(b=>b.dataset.kind==="color"&&b.querySelector(".mask-badge"))&&
      !badges(18)[0].querySelector(".mask-badge"));
    const noise=first("#fxTrack .fx-denoise");
    check("groupMask",noise?.querySelector('.fx-edit-button + .fx-owner[data-kind="denoise"] + [data-kind="mask"]')&&
      tipFor(noise,tip=>tip.querySelector('[data-kind="mask"]')?.textContent.includes("Outside mask"))&&
      !badges(74).length&&!color().querySelector('[data-kind="mask"]'));
    check("modifierTipTree",tipFor(badges(26)[0],tip=>tip.querySelector(".tip-preview")&&
      tip.querySelectorAll(".tip-body > .tip-list > .tip-card").length===4&&
      tip.querySelectorAll('.tip-card[data-kind="color"] .tip-card[data-kind="mask"]').length===1&&
      !tip.querySelector('.tip-body > .tip-list > [data-kind="mask"]')));
    check("timingTip",tipFor(first(".timing-summary"),tip=>tip.querySelector("dd")?.textContent==="126%"&&
      tip.querySelector(".tip-fields")?.textContent.includes("30 → 24")));
    const neutral=element=>{
      const style=getComputedStyle(element);
      return [style.color,style.backgroundColor,style.borderTopColor].every(value=>new Set(value.match(/\d+/g)).size===1);
    };
    const controls=document.querySelectorAll("#fxTrack .fx-edit-button,#fxTrack .fx-summary [aria-pressed],#timingHeadings .timing-toggle,#timingHeadings .timing-gear");
    check("neutralGroupControls",controls.length>=8&&[...controls].every(neutral)&&!neutral(noise.querySelector(".fx-owner")));
    const palette=button=>{
      const style=getComputedStyle(button);
      return [style.color,style.backgroundColor,style.borderTopColor].join("/");
    };
    check("matchingGroupControls",new Set([...controls].map(palette)).size===1);
    check("dedicatedBracketGap",laneGaps[+noise.dataset.row]>=noise.offsetHeight&&noise.style.getPropertyValue("--fx-tail")==="2px");
    const tail=getComputedStyle(noise,"::after");
    check("bracketFill",tail.height===noise.style.getPropertyValue("--fx-tail")&&
      tail.backgroundColor===getComputedStyle(noise).backgroundColor&&tail.pointerEvents==="none");
    const tipTone=owner=>{
      scheduleTip(owner,true);
      const tone=getComputedStyle(get("studioTip")).backgroundColor;
      closeTip();return tone;
    };
    const checkGradeTip=(name,owner)=>{
      scheduleTip(owner,true);
      const popup=get("studioTip"),style=getComputedStyle(popup),icon=getComputedStyle(owner);
      const stateLabel=popup.querySelector(".tip-state");
      check(name,popup.matches(":popover-open")&&popup.hasAttribute("data-tinted")&&
        getComputedStyle(popup.firstElementChild).color===icon.color&&
        (!stateLabel||getComputedStyle(stateLabel).color===icon.color)&&
        style.getPropertyValue("--tip-color").trim()===icon.getPropertyValue("--grade").trim());
      closeTip();
    };
    check("badgeTips",tipTone(settings)===tipTone(button("#fxTrack .fx-opacity .fx-owner"))&&
      tipTone(settings)!==tipTone(badges(26)[0]));
    check("groupTips",mask().hasAttribute("data-tip")&&tipTone(mask())===tipTone(settings)&&
      tipTone(color())===tipTone(button('#editMarks [data-index="25"] .settings-mark[data-kind="color"]')));
    const band=control("fxOutlines",HTMLElement).querySelector(".fx-color"),marker=button("#fxTrack .fx-color .fx-marker");
    const contourVisible=()=>band.getClientRects().length>0&&getComputedStyle(band).visibility==="visible";
    const normalFill=getComputedStyle(band).backgroundColor;
    const neighbor=first("#fxOutlines .fx-opacity");
    const neighborStyle=()=>{
      const style=getComputedStyle(neighbor);
      return [style.visibility,style.opacity,style.borderColor,style.backgroundColor].join("/");
    };
    const restingStyle=neighborStyle();
    check("defaultContours",contourVisible()&&!marker.offsetHeight&&
      getComputedStyle(first("#fxOutlines .timing-outline")).visibility==="visible");
    color().dispatchEvent(new PointerEvent("pointerover",{bubbles:true}));
    check("hoverEffect",contourVisible()&&!marker.offsetHeight&&getComputedStyle(band).backgroundColor!==normalFill);
    check("neighborOutlineStable",neighborStyle()===restingStyle);
    get("fxTrack").dispatchEvent(new PointerEvent("pointerleave"));
    check("leaveEffect",contourVisible()&&getComputedStyle(band).backgroundColor===normalFill);
    const overlayLabel=first("#laneCells button[data-source] span");
    const labelBounds=()=>overlayLabel.getBoundingClientRect();
    const initialHeight=labelBounds().height,initialScale=scale;
    scale=1;layoutTrack();
    const small=labelBounds(),cellBox=overlayLabel.parentElement.getBoundingClientRect();
    check("anchoredOverlayLabel",Math.abs(small.bottom-cellBox.bottom)<.5&&
      Math.abs(small.height-initialHeight)<.5&&small.width<=cellBox.width);
    scale=initialScale;layoutTrack();
    get("showContours").click();
    check("compactEffect",!contourVisible()&&!marker.offsetHeight);
    button('#sections [data-pane="projectPane"]').click();
    button("#fxTrack .fx-color .fx-owner").click();
    await wait(()=>color().classList.contains("fx-selected"),"Select effect");
    check("selectedEffect",contourVisible()&&marker.offsetHeight>0&&!get("framePane").hidden);
    button("#fxTrack .fx-color .fx-owner").click();
    await wait(()=>!color().classList.contains("fx-selected"),"Deselect effect");
    check("toggleEffectFocus",!marker.offsetHeight&&inspectorObject().kind!=="effect");
    check("noRepeatedGear",document.querySelectorAll('#editMarks [data-index="18"] button').length===1&&
      !first('#editMarks [data-index="17"] .settings-mark'));
    cells[5].click();
    check("clearEffect",!contourVisible()&&!marker.offsetHeight);
    startTempBrace(3,5);
    const manual=button('#groupTrack [data-kind="manual"] .brace-name');
    check("manualGroupTip",tipFor(manual,tip=>tip.querySelector(".tip-name")?.textContent==="Your group"&&
      tip.querySelector("dd")?.textContent.endsWith(" of 3")&&tip.querySelector(".tip-foot")));
    manual.click();
    await wait(()=>get("braceMenu").matches(":popover-open"),"Open group menu");
    manual.click();
    await wait(()=>!get("braceMenu").matches(":popover-open"),"Close group menu");
    check("toggleRangeFocus",!tempBrace&&!first('#groupTrack [data-kind="manual"]')&&!get("braceMenu").matches(":popover-open"));
    const scroll=get("frames").scrollLeft;
    get("showGrades").click();
    check("hideGrades",!first(".quality-track")&&!!first(".lane-head"));
    get("metricsExpanded").click();
    get("showGrades").click();
    check("restoreGrades",first("#motionTracks")?.firstElementChild?.classList.contains("quality-track"));
    get("metricsExpanded").click();
    const setData=value=>{
      const choice=control("curveVisibility",HTMLSelectElement);
      choice.value=value;choice.dispatchEvent(new Event("change"));
    };
    get("showContours").click();setData("always");get("showDetails").click();
    check("persistentGuides",contourVisible()&&marker.offsetHeight>0&&
      getComputedStyle(first("#fxTrack .fx-color .fx-detail")).display!=="none");
    get("showTiming").click();get("showEffects").click();
    check("hideEffects",!color().offsetHeight&&!contourVisible());
    check("hideTiming",!first(".timing-brace").getBoundingClientRect().width&&!!first(".timing-picture")?.getBoundingClientRect().width);
    get("showEffects").click();get("showTiming").click();
    setData("selected");get("showDetails").click();
    check("restoreGuides",color().offsetHeight>0&&contourVisible()&&!marker.offsetHeight&&
      get("frames").scrollLeft===scroll&&current(track)===cells[5]);
    button('#editMarks [data-index="26"] .settings-mark').click();
    await wait(()=>dialog("frameSettings").open&&first('#modStack [data-kind="opacity"]'),"Frame modifiers");
    check("sharedSettings",get("modStack").querySelectorAll(".mod-current").length===4);
    const activeTab=prefix=>getComputedStyle(get(prefix+"Added")).backgroundColor!==getComputedStyle(get(prefix+"Add")).backgroundColor;
    get("modAdd").click();
    check("frameCatalog",activeTab("mod")&&get("modApplied").hidden&&!get("modCatalog").hidden&&
      ["color","crop","opacity","curves","denoise"].every(kind=>!first('#modCards [data-kind="'+kind+'"]'))&&
      first('#modCards [data-kind="mask"]')&&first('#modCards [data-kind="lightmap"]'));
    get("modAdded").click();
    check("frameRemoveButtons",get("modStack").querySelectorAll(".mod-remove").length===4);
    check("nestedMask",get("modStack").querySelectorAll(".mod-applied").length===4&&
      first('#modStack .mod-applied:has(.mod-current[data-kind="color"]) .mod-mask')?.textContent.includes("4 points"));
    get("closeSettings").click();
    await wait(()=>!dialog("frameSettings").open,"Close frame modifiers");
    settings.click();
    await wait(()=>dialog("fxDialog").open&&!dialog("fxDialog").querySelector("section")?.inert,"Single frame effect");
    check("singleFrameEditor",get("fxTransport").hidden&&get("fxScope").textContent==="Frame 19");
    get("fxCancel").click();
    await wait(()=>!dialog("fxDialog").open,"Close single frame effect");
    const start=clock();
    /** @type {number[]} */
    const times=[];
    for(let i=1;i<=50;i++){
      const before=clock();
      cells[Math.floor((cells.length-1)*i/50)].click();
      track.getBoundingClientRect();
      times.push(ms(before));
    }
    results.ms.seek50=ms(start);
    results.ms.seekP95=times.sort((a,b)=>a-b)[47];
    check("seekLast",current(track)===cells[cells.length-1]);
    cells[88].click();
    get("nextFrame").click();
    check("next",current(track)===cells[89]);
    const status=get("frameVisibility");
    const inspect=(cell)=>cell.dispatchEvent(new MouseEvent("click",{shiftKey:true,bubbles:true}));
    check("maskStatus",status.dataset.state==="partial");
    cells[31].click();
    check("timedPictureVisible",status.dataset.state==="visible"&&get("contextLayer").textContent.includes("Timing"));
    inspect(cells[31]);
    const closed=first('#editMarks [data-index="31"] .covered-mark');
    const fill=element=>getComputedStyle(element).backgroundColor;
    check("eyeState",!!closed&&getComputedStyle(closed).gridColumnStart==="1"&&getComputedStyle(closed).gridRowStart==="1"&&
      fill(closed)===fill(get("inspectedEye"))&&fill(closed)!==fill(settings));
    check("inspectionHidden",cells[31].classList.contains("frame-preview-inspected")&&
      status.dataset.state==="hidden"&&status.dataset.tip.includes("timing"));
    get("frameActions").click();
    check("inspectionMenu",get("frameMenu").textContent.includes("Hidden")&&cells[31].classList.contains("frame-preview-inspected"));
    closeMenus();
    cells[31].click();
    check("inspectionCleared",status.dataset.state==="visible"&&!cells[31].classList.contains("frame-preview-inspected"));
    key(cells[31],"ArrowDown");
    check("inspectionDown",status.dataset.state==="hidden"&&cells[31].classList.contains("frame-preview-inspected"));
    key(cells[31],"ArrowUp");
    check("inspectionUp",status.dataset.state==="visible"&&!cells[31].classList.contains("frame-preview-inspected"));
    const omitted=first(".timing-picture.timing-omitted");
    if(!(omitted instanceof HTMLElement))throw Error("No skipped drawing");
    inspect(omitted);
    check("timingOmitted",status.dataset.state==="hidden"&&omitted.classList.contains("frame-preview-inspected"));
    cells[74].click();
    button('#fxTrack .fx-denoise [data-kind="mask"]').click();
    await wait(()=>dialog("fxDialog").open&&fx?.drawing,"Open group mask");
    check("maskOwnerEditor",fx.kind==="denoise"&&fx.at===4&&fx.options.invert);
    await wait(()=>!fx.pending,"Denoise draft");
    const nestedMask=first('#fxStack .mod-masked:has(.group-owner[data-kind="denoise"]) > .mod-mask');
    check("groupMaskHierarchy",nestedMask&&nestedMask.textContent.includes("Outside contour")&&
      get("fxAdded").lastElementChild.textContent==="1"&&first('#fxCards [data-kind="mask"]')&&
      get("fxParameters").contains(get("fxMaskTools"))&&!get("fxParameters").contains(get("fxAnimation")));
    const firstStrength=control("fxList",HTMLElement).querySelector('[data-at="0"] input');
    const beforeKeys=structuredClone(fx.keys);
    check("keyTable",fx.field===2&&firstStrength?.value==="50"&&
      get("fxRail").dataset.kind==="denoise"&&get("fxMaskTools").dataset.kind==="mask"&&
      !get("fxList").textContent.includes("№")&&!get("fxRail").querySelector('input[type="range"]'));
    button('#fxGraph .key-point[data-at="0"]').click();
    await wait(()=>document.activeElement===firstStrength,"Exact key focus");
    for(const value of ["6","65"]){
      firstStrength.value=value;
      firstStrength.dispatchEvent(new Event("input",{bubbles:true}));
    }
    await wait(()=>!fx.pending,"Exact key edit");
    check("keyPrecision",fx.at===0&&fxValues()[2]===65&&fx.inputs[2][1].value==="65"&&
      fx.keys.length===beforeKeys.length&&get("fxGraph").querySelector("[data-current]").getAttribute("aria-label").includes("65"));
    button("#fxDialog .draft-history button").click();
    await wait(()=>!fx.pending,"Undo typed digits");
    check("keyTypingUndo",JSON.stringify(fx.keys)===JSON.stringify(beforeKeys)&&firstStrength.value==="50");
    get("fxExpanded").click();
    check("shortKeyTable",get("fxGraph").hidden&&get("fxDots").children.length===2&&firstStrength.isConnected);
    get("fxExpanded").click();
    get("fxClearMask").click();
    await wait(()=>!fx.pending&&!fx.options.mask,"Remove child mask");
    check("removeMaskKeepsOwner",get("fxAdded").lastElementChild.textContent==="1"&&first('#fxStack .group-owner[data-kind="denoise"]')&&
      !first("#fxStack .mod-mask")&&first('#fxCards [data-kind="mask"]')&&get("fxMaskTools").hidden);
    button("#fxDialog .draft-history button").click();
    await wait(()=>!fx.pending&&!!fx.options.mask,"Undo mask removal");
    button("#fxStack .mod-mask").click();
    await wait(()=>!fx.pending&&fx.drawing,"Open child mask");
    check("maskRestored",fx.kind==="denoise"&&fx.options.invert&&!get("fxMaskTools").hidden&&get("fxApply").disabled);
    const originalMask=JSON.stringify(fx.options);
    get("fxSam").click();
    const lab=dialog("samLab");
    await wait(()=>!get("samCanvas").hidden&&get("samCanvas").clientWidth>0,"Load mask lab");
    check("labStartsEmpty",get("samRun").disabled&&get("samUse").disabled&&!get("samScope").hidden);
    get("samTools").querySelector('[data-tool="box"]').click();
    check("labPromptTool",first('#samTools [data-tool="box"]').getAttribute("aria-pressed")==="true");
    get("samClose").click();
    check("labDiscard",!lab.open&&get("fxDialog").open&&JSON.stringify(fx.options)===originalMask&&get("fxApply").disabled);
    get("fxMaskAdd").click();
    await wait(()=>!fx.pending,"Append contour");
    check("secondContour",fx.maskIndex===1&&get("fxApply").disabled&&get("fxMaskIndex").options.length===2);
    activeMask(fx).mask={points:[[.1,.1],[.8,.1],[.8,.8]],feather:2};
    get("fxMaskMode").value="subtract";
    get("fxMaskMode").dispatchEvent(new Event("change"));
    await wait(()=>!fx.pending,"Subtract contour");
    check("maskOperationTip",tipFor(button('#fxStack .mod-mask[aria-current="true"]'),tip=>
      tip.querySelector(".tip-name")?.textContent==="Mask 2"&&tip.querySelector(".tip-meta")?.textContent.includes("Noise reduction")&&
      tip.querySelector("dd")?.textContent==="Subtract"&&tip.querySelector(".tip-copy")?.textContent.includes("3 point")));
    check("combinedPreview",fx.stackToken&&!get("fxApply").disabled&&fx.options.extra_masks[0].mode==="subtract"&&
      document.querySelectorAll("#fxStack .mod-mask").length===2&&get("fxAdded").lastElementChild.textContent==="1");
    fxSeek(3);
    get("fxFeather").value="17";get("fxFeather").dispatchEvent(new Event("input"));
    await wait(()=>!fx.pending,"Key second feather");
    check("independentFeather",!fx.options.feather_keys&&fx.options.extra_masks[0].feather_keys[1].values[0]===17&&
      channels().some(row=>row.i==="feather_keys/1"&&row.lane.length===2));
    get("fxMaskIndex").value="0";get("fxMaskIndex").dispatchEvent(new Event("change"));
    check("switchContour",fx.maskIndex===0&&get("fxInvert").checked&&get("fxMaskModeRow").hidden);
    get("fxClearMask").click();
    await wait(()=>!fx.pending,"Promote second mask");
    check("promoteContour",!fx.options.extra_masks&&!fx.options.invert&&fx.options.feather_keys[1].values[0]===17);
    button("#fxDialog .draft-history button").click();
    await wait(()=>!fx.pending,"Restore two contours");
    check("restoreContours",fx.options.invert&&fx.options.extra_masks[0].mode==="subtract");
    button("#fxStack .mod-repeat").click();
    await wait(()=>fx.group.length===2&&!fx.pending,"Second denoise");
    check("repeatNoise",fx.group.length===2&&fx.group.every(r=>r.kind==="denoise")&&!!fx.stackToken);
    check("repeatFits",get("fxGroup").scrollWidth<=get("fxGroup").clientWidth+1&&get("fxParamTitle").textContent.endsWith("2"));
    get("fxAdd").click();
    button('#fxCards [data-kind="mask"]').click();
    await wait(()=>!get("fxMaskTargets").hidden,"Open frame mask targets");
    button('#fxMaskTargets [data-target="frame"]').click();
    await wait(()=>fx.kind==="opacity"&&!fx.pending,"Frame mask");
    check("frameMask",fx.kind==="opacity"&&fx.options.target==="frame"&&fx.drawing&&fxValues()[0]===0&&get("fxApply").disabled);
    get("fxCancel").click();
    await wait(()=>!dialog("fxDialog").open,"Close group mask");
    cells[89].click();
    const editStart=clock();
    button("#fxTrack .fx-opacity .fx-edit-button").click();
    await wait(()=>dialog("fxDialog").open&&!dialog("fxDialog").querySelector("section")?.inert&&current(get("fxFrames")),"Modifier");
    results.ms.openModifier=ms(editStart);
    const mini=get("fxFrames");
    key(current(mini),"End");
    await wait(()=>current(mini)===mini.lastElementChild,"Seek to end of modifier");
    check("modifierEnd",current(mini)===mini.lastElementChild);
    key(current(mini),"ArrowLeft");
    await wait(()=>current(mini)===mini.children[11],"Previous modifier frame");
    check("modifierStep",current(mini)===mini.children[11]);
    get("fxCancel").click();
    await wait(()=>!dialog("fxDialog").open,"Close modifier");
    const view=control("curveView",HTMLSelectElement);
    const changeCurveView=value=>{view.value=value;view.dispatchEvent(new Event("change"));};
    changeCurveView("expanded");
    const plot=()=>color().querySelector(".key-plot");
    check("curveSelectedDefault",!plot()&&color().offsetHeight===30);
    button("#fxTrack .fx-color .fx-owner").click();
    await wait(()=>color().classList.contains("fx-selected"),"Select expanded curve");
    check("curveSelected",plot().offsetHeight>0);
    setData("never");
    check("curveNever",!plot().offsetHeight&&color().offsetHeight===30&&view.value==="expanded");
    button("#fxTrack .fx-color .fx-owner").click();
    await wait(()=>!color().classList.contains("fx-selected"),"Deselect hidden curve");
    setData("always");
    const alignedTicks=area=>{
      const mid=area.querySelector(".key-bound.middle").getBoundingClientRect();
      const guide=area.querySelector(".key-guide");
      const line=guide.getBoundingClientRect();
      const top=area.querySelector(".high").getBoundingClientRect();
      const bottom=area.querySelector(".low").getBoundingClientRect();
      const center=rect=>rect.y+rect.height/2;
      return getComputedStyle(guide).borderTopStyle==="dashed"&&line.left>mid.right&&
        [...area.querySelectorAll(".key-bound")].every(tick=>getComputedStyle(tick).backgroundColor===getComputedStyle(area).backgroundColor)&&
        Math.abs(center(mid)-center(line))<1&&Math.abs(center(mid)-center(area.getBoundingClientRect()))<1&&
        top.bottom+5<mid.top&&mid.bottom+5<bottom.top;
    };
    check("curveScale",plot().querySelectorAll(".key-bound").length===3&&
      plot().querySelector(".middle").textContent==="2%"&&alignedTicks(plot()));
    const sampleBox=plot().getBoundingClientRect();
    plot().dispatchEvent(new PointerEvent("pointermove",{clientX:sampleBox.left+sampleBox.width/2,clientY:sampleBox.top+20}));
    const readingBox=plot().querySelector(".curve-reading");
    check("curveLiveReading",readingBox.matches(":popover-open")&&readingBox.querySelector("b").textContent==="2%"&&
      readingBox.querySelector("small").dataset.sign==="minus");
    const minusColor=getComputedStyle(readingBox.querySelector("small")).color;
    const hoverKey=fraction=>{
      plot().dispatchEvent(new PointerEvent("pointermove",{clientX:sampleBox.left+sampleBox.width*fraction,clientY:sampleBox.top+4}));
      return plot().querySelector(".key-near")?.getAttribute("data-at");
    };
    check("curveMidpoint",hoverKey(.49)==="0"&&hoverKey(.51)==="12"&&hoverKey(.49)==="0");
    plot().dispatchEvent(new PointerEvent("pointerleave"));
    check("curvePointLeave",!plot().querySelector(".key-near"));
    check("curveLeave",!readingBox.matches(":popover-open"));
    check("curveBracket",color().querySelector(".key-line")&&color().querySelectorAll(".key-point").length===2&&
      !color().querySelector(".fx-marker")&&color().offsetHeight>60);
    button("#fxTrack .fx-color .key-point").click();
    await wait(()=>dialog("fxDialog").open&&!fx.pending,"Curve editor");
    const graph=get("fxGraph");
    check("curveEditor",graph.offsetHeight>50&&!get("fxDots").offsetHeight&&graph.querySelectorAll(".key-point").length===2);
    check("editorRailRows",get("fxRuler").getBoundingClientRect().bottom<=graph.getBoundingClientRect().top+1&&
      graph.getBoundingClientRect().bottom<=get("fxFrames").getBoundingClientRect().top+1&&get("fxPlay").offsetHeight>20);
    const middle=graph.getBoundingClientRect();
    const curveArea=graph.querySelector(".key-plot");
    const scrubRail=get("fxRail");
    const scrub=(target,type,index)=>target.dispatchEvent(new PointerEvent(type,{
      isPrimary:true,bubbles:true,pointerId:17,button:0,buttons:type==="pointerup"?0:1,
      clientX:middle.left+middle.width*(index+.5)/fx.positions.length
    }));
    const savedKeys=JSON.stringify(fx.keys);
    for(const surface of [curveArea,scrubRail])surface.setPointerCapture=()=>{};
    try{
      scrub(curveArea,"pointerdown",1);
      scrub(curveArea,"pointermove",8);
      check("scrubGraph",fx.at===8&&scrubRail.classList.contains("scrubbing"));
      scrub(curveArea,"pointerup",8);
      scrub(mini.children[8],"pointerdown",8);
      scrub(scrubRail,"pointermove",2);
      scrub(scrubRail,"pointercancel",2);
      scrub(scrubRail,"pointermove",9);
      check("scrubThumbnails",fx.at===2&&current(mini)===mini.children[2]&&
        !scrubRail.classList.contains("scrubbing")&&JSON.stringify(fx.keys)===savedKeys);
    }finally{
      for(const surface of [curveArea,scrubRail])delete surface.setPointerCapture;
    }
    check("curveEditorScale",alignedTicks(curveArea));
    curveArea.dispatchEvent(new PointerEvent("pointermove",{clientX:middle.x+middle.width/2,clientY:middle.y+20}));
    const editorDelta=curveArea.querySelector(".curve-reading small");
    check("curveDeltaColor",editorDelta.getAttribute("data-sign")==="minus"&&minusColor==="rgb(255, 147, 142)"&&
      getComputedStyle(editorDelta).color===minusColor);
    curveArea.dispatchEvent(new PointerEvent("pointerleave"));
    graph.querySelector(".key-plot").dispatchEvent(new MouseEvent("dblclick",{clientX:middle.x+middle.width/2,bubbles:true}));
    await wait(()=>!fx.pending,"Add curve point");
    check("curveInsert",fx.keys.length===3&&fx.keys[1].at===6&&fx.keys[1].fields.join()==="0");
    control("fxTolerance",HTMLInputElement).value="0.001";
    get("fxPreviewPlan").click();
    await wait(()=>fx.plan||get("fxPlanStatus").textContent.includes("editor"),"Simplification");
    check("curveProposal",!!graph.querySelector(".key-proposal")&&fx.keys.length===3&&fx.plan?.error<=.001&&fx.plan.after===2);
    get("fxUsePlan").click();
    await wait(()=>!fx.pending,"Accept curve");
    check("curveApplied",fx.keys.length===2&&!graph.querySelector(".key-proposal"));
    button("#fxDialog .draft-history button").click();
    await wait(()=>fx.keys.length===3&&!fx.pending,"Undo simplification");
    check("curveUndo",fx.keys.length===3&&graph.querySelectorAll(".key-point").length===3);
    const point=button('#fxGraph .key-point[data-at="6"]');
    const drag=(event,x,y)=>point.dispatchEvent(new PointerEvent(event,{clientX:x,clientY:y,button:0,buttons:event==='pointerup'?0:1,bubbles:true,pointerId:1}));
    point.setPointerCapture=()=>{};
    drag("pointerdown",200,80);drag("pointermove",200+middle.width/13,70);drag("pointerup",200+middle.width/13,70);
    await wait(()=>!fx.pending,"Move point");
    check("curveMove",fx.keys[1].at===7&&fx.keys[1].values[0]>2&&fx.keys[1].fields.join()==="0");
    const curveKeys=JSON.stringify(fx.keys),curveAt=fx.at;
    get("fxAdd").click();
    check("groupCatalog",activeTab("fx")&&get("fxStack").hidden&&!get("fxCatalog").hidden&&
      !first('#fxCards [data-kind="keys"],#fxCards [data-kind="color"]')&&get("fxMaskTools").hidden);
    const addOpacity=button('#fxCards [data-kind="opacity"]');
    addOpacity.click();addOpacity.click();
    await wait(()=>fx.kind==="opacity"&&!fx.pending,"Add opacity");
    check("groupAdded",!get("fxStack").hidden&&get("fxCatalog").hidden&&!first('#fxCards [data-kind="opacity"]')&&fx.group.length===2);
    check("groupIndependent",fx.group.length===2&&!!fx.stackToken&&fx.at===curveAt&&!get("fxAnimation").hidden&&!get("fxApply").disabled);
    get("fxAdd").click();
    button('#fxCards [data-kind="mask"]').click();
    await wait(()=>!get("fxMaskTargets").hidden,"Mask targets");
    check("groupTargetPicker",get("fxCards").hidden&&get("fxMaskTargets").querySelectorAll("button[data-kind]").length===2);
    button('#fxMaskTargets [data-kind="color"]').click();
    await wait(()=>fx.kind==="color"&&!fx.pending,"Mask owner");
    check("groupDraftMask",!get("fxMaskTools").hidden&&fx.drawing&&get("fxApply").disabled&&
      !fx.group.find(row=>row.kind==="opacity").options.mask);
    button("#fxDialog .draft-history button").click();
    await wait(()=>!fx.pending,"Undo mask");
    check("groupUndoMask",!fx.options.mask&&get("fxMaskTools").hidden&&JSON.stringify(fx.keys)===curveKeys);
    button("#fxDialog .draft-history button").click();
    await wait(()=>!fx.pending,"Undo new effect");
    check("groupUndoAdd",fx.group.length===1&&JSON.stringify(fx.keys)===curveKeys);
    get("fxCancel").click();
    await wait(()=>!dialog("fxDialog").open,"Close curve editor");
    changeCurveView("short");
    check("compactAlways",first("#fxTrack .fx-color .fx-marker").offsetHeight>0);
    setData("never");
    check("compactNever",!first("#fxTrack .fx-color .fx-marker").offsetHeight);
    setData("selected");
    check("curveShort",!first("#fxTrack .key-plot")&&color().querySelectorAll(".fx-marker").length===2);
    const compareStart=clock();
    get("compareFrames").click();
    const rail=()=>first("#pairB .pair-rail");
    await wait(()=>dialog("boundaryPair").open&&rail()&&current(rail()),"Comparison");
    results.ms.openComparison=ms(compareStart);
    const old=current(rail());
    key(old,"ArrowRight");
    check("comparisonStep",current(rail())===old.nextElementSibling);
    get("closeBoundary").click();
    await wait(()=>!dialog("boundaryPair").open,"Close comparison");
    const stable=color(),selected=current(track),left=get("frames").scrollLeft;
    const untouched=timelineLayers.get(11);
    const beforeColumns=new Map(timelineLayers);
    /** @type {MutationRecord[]} */
    const mutations=[];
    const observer=new MutationObserver(records=>mutations.push(...records));
    observer.observe(get("frames"),{childList:true,subtree:true});
    const toggle=()=>button("#fxTrack .fx-opacity [aria-pressed]");
    async function change(name,button,enabled){
      const start=clock();
      button.click();
      await wait(()=>toggle()?.getAttribute("aria-pressed")===String(enabled)&&!busyEdit&&!refreshing,name);
      get("frames").getBoundingClientRect();
      results.ms[name]=ms(start);
    }
    await change("disable",toggle(),false);
    check("neutralDisabledEffect",neutral(toggle())&&getComputedStyle(toggle()).borderTopStyle==="dashed");
    results.updatedColumns=[...beforeColumns].filter(([i,rows])=>timelineLayers.get(i)!==rows).length;
    check("onlyMaskColumns",results.updatedColumns===13);
    await change("undo",get("undo"),true);
    await change("redo",get("redo"),false);
    await change("enable",toggle(),true);
    observer.disconnect();
    results.replacedNodes=mutations.reduce((n,r)=>n+r.removedNodes.length,0);
    check("preserveLayers",timelineLayers.get(11)===untouched);
    check("preserveBracket",stable===color());
    check("preserveCells",cells.every((cell,i)=>track.children[i]===cell));
    check("preserveSelection",selected===current(track)&&get("frames").scrollLeft===left);
    get("frameActions").click();
    const comment=[...get("frameMenu").querySelectorAll("button")].find(b=>b.textContent.includes("Comment"));
    if(!comment)throw Error("Missing frame comment action");
    comment.click();
    await wait(()=>dialog("commentDialog").open,"Comment");
    control("commentText",HTMLTextAreaElement).value="Test";
    get("saveComment").click();
    const mark=()=>first('#editMarks [data-index="89"] .comment-mark');
    await wait(()=>!dialog("commentDialog").open&&mark(),"Save comment");
    check("comment",timelineLayers.get(11)===untouched);
    const firstMark=m=>Math.abs(m.getBoundingClientRect().top-m.parentElement.getBoundingClientRect().top)<1;
    check("commentColumn",getComputedStyle(mark()).gridColumnStart==="1"&&firstMark(mark())&&
      fill(mark())===fill(get("inspectedEye")));
    const masked='#editMarks [data-index="7"]',maskMarks=document.querySelectorAll(masked+' .mix-mark[data-mix="mask"]');
    check("maskColumn",maskMarks.length===2&&[...maskMarks].every(m=>
      getComputedStyle(m).gridColumnStart==="1"&&fill(m)!==fill(mark())&&fill(m)!==fill(settings)));
    const blendMarks=document.querySelectorAll('#editMarks [data-index="8"] .mix-mark[data-mix="blend"]');
    check("compactRelationRows",[maskMarks,blendMarks].every(marks=>
      [...marks].some(m=>m.matches(".part-visible")&&firstMark(m))&&
      [...marks].some(m=>m.textContent==="↓"&&(m.parentElement.querySelector(".comment-mark")||firstMark(m)))));
    check("blendSharesMaskColor",blendMarks.length===2&&maskMarks.length===2&&[...blendMarks].every((m,i)=>
      fill(m)===fill(maskMarks[i])&&getComputedStyle(m).color===getComputedStyle(maskMarks[i]).color&&
      getComputedStyle(m).gridColumnStart==="1"&&m.getAttribute("aria-description")!==maskMarks[i].getAttribute("aria-description")));
    const overlayNote=button(masked+" .comment-mark"),overlaySettings=button(masked+" .settings-mark");
    const belowNote=()=>Math.abs(first(masked+" .mix-mark:not(.part-visible)").getBoundingClientRect().top-
      overlayNote.getBoundingClientRect().bottom-1)<.5;
    check("stackedMarks",firstMark(overlayNote)&&belowNote()&&
      overlayNote.getBoundingClientRect().right<=overlaySettings.getBoundingClientRect().left&&overlaySettings.dataset.kind==="layer"&&
      overlaySettings.querySelector(".mask-badge"));
    overlayNote.parentElement.classList.add("inspecting");
    check("previewEyeSlot",!firstMark(overlayNote)&&belowNote());
    overlayNote.parentElement.classList.remove("inspecting");
    check("relationTip",tipTone(maskMarks[0])===tipTone(blendMarks[0])&&tipTone(maskMarks[0])!==tipTone(overlayNote)&&
      tipFor(maskMarks[0],tip=>tip.querySelector(".tip-name")?.textContent==="C1.8"));
    get("undo").click();
    await wait(()=>!mark()&&!busyEdit&&!refreshing,"Undo comment");
    check("undoComment",timelineLayers.get(11)===untouched&&stable===color());
    const timing=dialog("timingDialog"),gear=()=>button("#timingHeadings .timing-gear");
    const count=()=>get("timingCount").textContent;
    async function openTiming(){
      gear().click();
      await wait(()=>timing.open&&get("timingBefore").children.length===36,"Timing editor");
    }
    const beforeRevision=state.revision,brace=gear(),oldTrack=get("timingTrack").firstElementChild;
    await openTiming();
    check("timingDialog",count()==="30 → 24"&&control("timingApply",HTMLButtonElement).disabled&&
      get("timingSpan").textContent==="55 - 66"&&!first("#groupTrack input"));
    const original=get("timingBefore"),timed=get("timingAfter");
    /** @param {HTMLElement} rail */
    const labels=rail=>[...rail.children].map(cell=>cell.textContent);
    const arrow=()=>first("#timingRails .timing-link");
    function arrowHits(index){
      const curve=arrow()?.querySelector(".timing-curve");
      if(!(curve instanceof SVGPathElement))return false;
      const rect=original.children[index].getBoundingClientRect();
      const p=curve.getPointAtLength(curve.getTotalLength()).matrixTransform(curve.getScreenCTM());
      return Math.abs(p.x-rect.left-rect.width/2)<1&&Math.abs(p.y-rect.top-rect.height/2)<1;
    }
    check("timingSources",timed.children.length===30&&new Set(labels(original)).size===36&&
      labels(timed).every((label,i)=>label===labels(original)[i])&&timed.offsetTop<original.offsetTop&&
      timed.querySelectorAll(".fx-skipped").length===6&&!original.querySelector(".fx-skipped"));
    check("timingLink",arrowHits(23)&&
      Math.round(+arrow().dataset.from*36-.5)===29&&Math.round(+arrow().dataset.to*36-.5)===23);
    const skipped=button("#timingAfter .fx-skipped");
    skipped.click();
    check("timingSkippedPreview",get("timingCompare").getAttribute("aria-pressed")==="true"&&
      current(original)===original.children[Number(skipped.dataset.index)]);
    button("#timingAfter > :last-child").click();
    check("timingLastSource",current(original)===original.children[23]);
    button("#timingBefore > :nth-child(24)").click();
    check("timingLinkedSelection",current(timed)===timed.lastElementChild&&current(original)===original.children[23]);
    const figures=Array.from(get("timingStage").querySelectorAll("canvas"));
    await wait(()=>figures.every(canvas=>canvas.width===96),"Two decoded images");
    await wait(()=>figures[0].toDataURL()!==figures[1].toDataURL(),"Different source and result");
    check("timingComparison",figures.every(canvas=>canvas.getBoundingClientRect().width>0));
    const input=control("timingEnd",HTMLInputElement);
    input.value="51";input.dispatchEvent(new Event("change"));
    check("timingEnd",count()==="30 → 21"&&get("timingShift").textContent==="+9 frames");
    button("#timingDialog .draft-history button:first-child").click();
    await wait(()=>count()==="30 → 24","Local undo");
    button("#timingDialog .draft-history button:last-child").click();
    await wait(()=>count()==="30 → 21","Local redo");
    check("localTiming",brace===gear()&&get("timingTrack").firstElementChild===oldTrack&&state.revision===beforeRevision);
    get("timingLoop").click();get("timingPlay").click();
    await wait(()=>current(original)===original.lastElementChild&&
      !get("timingPlay").classList.contains("playing"),"Play both through compensation");
    check("timingPlayback",!current(timed)&&new Set(labels(original)).size===36);
    get("timingClose").click();
    await wait(()=>!timing.open,"Close timing");
    await openTiming();
    check("timingDiscard",count()==="30 → 24"&&state.revision===beforeRevision);
    button("#timingChoices button.timing-keep").click();
    await wait(()=>count()==="30 → 25","Return skipped drawing");
    check("timingReturn",count()==="30 → 25"&&input.value==="55");
    timing.dispatchEvent(new KeyboardEvent("keydown",{code:"KeyZ",ctrlKey:true,bubbles:true,cancelable:true}));
    check("timingKeyboard",count()==="30 → 24"&&control("timingApply",HTMLButtonElement).disabled);
    const speed=control("timingSpeed",HTMLInputElement);
    speed.value="100";speed.dispatchEvent(new Event("change"));
    check("timingNoShift",!arrow()&&!timed.querySelector(".fx-skipped"));
    check("timingSpeed",count()==="30 → 30"&&input.value==="60"&&get("timingSpan").textContent==="No");
    input.value="63";input.dispatchEvent(new Event("change"));
    check("timingSlower",arrowHits(32)&&timed.children.length===30&&new Set(labels(original)).size===36);
    get("timingRails").style.width="2000px";
    await wait(()=>arrowHits(32),"Reflow timing arrow");
    get("timingRails").style.removeProperty("width");
    input.value="51";input.dispatchEvent(new Event("change"));
    check("timingResized",arrowHits(20));
    get("timingApply").click();
    await wait(()=>!timing.open&&!busyEdit,"Save timing");
    await openTiming();
    check("timingSaved",count()==="30 → 21"&&state.revision===beforeRevision+1);
    get("timingClose").click();
    get("undo").click();
    await wait(()=>!busyEdit&&state.revision===beforeRevision+2,"Undo timing");
    await openTiming();
    check("timingReverted",count()==="30 → 24");
    get("timingClose").click();
    const pane=id=>button('#sections [data-pane="'+id+'"]').click();
    const card=get("frameCard"),properties=get("objectProperties");
    const visible=element=>element.getClientRects().length>0;
    clearTimelineSelection();choose(12);pane("framePane");
    check("frameOnly",visible(card)&&!visible(get("singleTools"))&&!visible(get("projectNoise")));
    const measurements=control("frameMeasurements",HTMLDetailsElement);
    const savedRows={...prefs.calc};
    for(const k of Object.keys(prefs.calc))prefs.calc[k]=false;
    motionVerdict();
    check("stackOnly",visible(measurements)&&visible(get("fxReadout")));
    choose(5);
    check("noEmptyMeasurements",!visible(measurements));
    prefs.calc.cv=true;
    motionVerdict();
    check("metricsOnly",visible(measurements)&&visible(get("motionValues"))&&!visible(get("stackTitle")));
    Object.assign(prefs.calc,savedRows);
    choose(12);
    const diagnostics=control("frameDiagnostics",HTMLDetailsElement);
    check("openSections",diagnostics.open&&control("cutSelection",HTMLDetailsElement).open);
    diagnostics.open=false;
    pane("projectPane");
    check("projectTab",visible(get("projectNoise"))&&!visible(card)&&!visible(get("methodSettings")));
    pane("framePane");
    check("preserveFrame",current(track)===cells[12]&&!diagnostics.open&&visible(card));
    setRange(10,15);
    check("rangeProperties",visible(get("singleTools"))&&!visible(card));
    pane("projectPane");pane("framePane");
    check("preserveRange",range[0]===10&&range[1]===15&&visible(get("singleTools")));
    clearTimelineSelection();
    button(".lane-select").click();
    await wait(()=>inspectorObject().kind==="lane","Lane properties");
    check("laneProperties",visible(properties)&&!visible(card));
    button("#fxTrack .fx-color .fx-owner").click();
    await wait(()=>inspectorObject().kind==="effect","Effect properties");
    check("effectProperties",visible(properties)&&properties.textContent.includes("Keys"));
    button(".timing-summary").click();
    await wait(()=>inspectorObject().kind==="timing","Timing properties");
    pane("projectPane");pane("framePane");
    check("preserveTiming",visible(properties)&&properties.textContent.includes("Speed")&&!!timingDraft);
    button(".timing-summary").click();
    await wait(()=>!timingDraft,"Deselect timing");
    check("toggleTimingFocus",!first(".timing-brace.timing-active")&&inspectorObject().kind!=="timing");
    clearTimelineSelection();pane("historyPane");choose(13);
    check("stableHistory",visible(get("historyPane"))&&!visible(card));
    pane("analysisPane");get("openMethods").click();
    check("preferences",dialog("studioPreferences").open&&visible(get("methodSettings")));
    dialog("studioPreferences").close();
    await wait(()=>!!qcData,"Quality overview");
    check("qcSections",get("reviewMethods").querySelectorAll(".qc-group").length===4&&!!first("#qualitySummary progress"));
    check("deliveryOverview",!get("deliveryPanel").hidden&&!!first("#deliverySummary .qc-choice")&&get("verifyExport").hidden);
    const topicsButton=()=>[...get("deliverySummary").querySelectorAll(".qc-choice")].find(b=>b.textContent.includes("Conclusions"));
    topicsButton().click();
    await wait(()=>document.activeElement?.closest('[data-topic="anatomy"]'),"Focus first pending topic");
    const topicInput=key=>first('[data-topic="'+key+'"] textarea');
    const topicDraft=(key,value)=>{
      const input=topicInput(key);
      input.closest("details").open=true;
      input.value=value;input.dispatchEvent(new Event("input"));
    };
    topicDraft("anatomy","First observation");
    topicDraft("drawing","Second draft");
    const topicRevision=state.revision;
    first('[data-topic="anatomy"] .qc-editor button').click();
    await wait(()=>qcData?.revision>topicRevision,"Save first topic");
    check("qcKeepsDraft",topicInput("drawing").value==="Second draft"&&topicInput("drawing").closest("details").open);
    topicDraft("drawing","");
    topicInput("drawing").closest("details").open=false;
    check("qcTools",!!first("#analysisPane #reviewCompare")&&!!first("#viewOptions #traceRun")&&get("traceChoices").children.length===6);
    const savedGrades=qcByOutput,staleCount=qcData.counts.stale;
    try{
      qcByOutput=new Map(savedGrades);qcData.counts.stale=1;
      ["good","uncertain","bad","stale"].forEach((grade,i)=>qcByOutput.set(i+1,
        {assessment:{quality:grade==="stale"?"good":grade,stale:grade==="stale",reason:grade}}));
      renderMotionTracks();
      for(const grade of ["good","uncertain","bad"])checkGradeTip("tip-"+grade,button('.quality-track [data-grade="'+grade+'"]'));
      checkGradeTip("tip-stale",button('.quality-track [data-alert="stale"]'));
    }finally{
      qcByOutput=savedGrades;qcData.counts.stale=staleCount;renderMotionTracks();
    }
    if(results.frames<=150){
      get("reviewRun").click();
      await wait(()=>reviewReport?.pixelAudit?.texture,"Texture report");
      const finding=button('.qc-alerts [data-alert="finding"]');
      checkGradeTip("tip-finding",finding);
      check("qcFindingDetails",tipFor(finding,tip=>
        tip.querySelectorAll(".tip-card").length===qcFindings.get([...finding.parentElement.children].indexOf(finding)+1).issues.length&&
        !!tip.querySelector(".tip-foot")&&!!tip.querySelector(".tip-caption svg")));
      check("deliveryPairs",qcData.readiness.checked===reviewReport.rows.length&&
        qcData.readiness.issues.length===Array.from(qcFindings.values()).reduce((n,f)=>n+f.reasons.length,0));
      button('#reviewMethods [data-method="texture"]').click();
      await wait(()=>get("reviewItems").textContent.includes("Similarity measured"),"Texture filter");
      check("textureFilter",visible(get("reviewOutput")));
      const selectedCheck=button('#reviewMethods [data-method="texture"]');
      check("selectedMethodContrast",getComputedStyle(selectedCheck).color.split(",").every(c=>parseInt(c.replace(/[^0-9]/g,""),10)>150));
      if(!control("traceRun",HTMLInputElement).checked)get("traceRun").click();
      const joinValues=control("traceJoinValues",HTMLInputElement);
      const hasJoins=()=>!!first("#tracePanel .trace-joins");
      const hasValues=()=>!!first("#tracePanel .trace-join-value");
      const originalRows=traceData;
      try{
        // Guarantee a gap even when the timing draft has been removed.
        traceData=originalRows.filter((_,i)=>i<16||i>20);
        paintTraces();
        check("traceJoinsDefault",joinValues.checked&&hasJoins()&&hasValues());
        const badge=first("#tracePanel .trace-join-value");
        if(badge){
          const box=badge.getBoundingClientRect(),panel=get("tracePanel").getBoundingClientRect();
          const center=(Number(badge.getAttribute("data-from"))+Number(badge.getAttribute("data-to"))+1)/2;
          check("traceJoinsCentered",box.width>0&&Math.abs(box.left+box.width/2-panel.left-center*panel.width/track.childElementCount)<1);
        }
        joinValues.click();
        check("traceJoinsHidden",hasJoins()&&!hasValues()&&editorPrefs.getItem(joinValues.id)==="off");
        joinValues.click();
        check("traceJoinsEnabled",hasJoins()&&hasValues()&&editorPrefs.getItem(joinValues.id)==="yes");
      }finally{
        traceData=originalRows;
        paintTraces();
      }
      const graphs=[...get("tracePanel").querySelectorAll(".trace-line")];
      check("qcGraphs",!get("tracePanel").hidden&&graphs.length>=4);
      check("traceEdges",graphs.every((graph,k)=>{
        const measured=traceData.filter(row=>row[Number(graph.getAttribute("data-trace"))+1]!=null);
        const dots=graph.querySelectorAll(".trace-dot");
        return dots.length>0&&+dots[0].getAttribute("data-index")===measured[0][0]&&
          +dots[dots.length-1].getAttribute("data-index")===measured.at(-1)[0]&&
          Math.abs(graph.getBoundingClientRect().top-get("traceLabels").children[k].getBoundingClientRect().top)<1;
      }));
      const stripBox=get("frames").getBoundingClientRect();
      const trace=graphs[0],traceBox=trace.getBoundingClientRect();
      const reading=first("#tracePanel .trace-hover"),pin=first("#tracePanel .trace-pinned");
      const edge=get("metricLabels").getBoundingClientRect();
      const ruler=get("frameRuler").getBoundingClientRect();
      check("traceGutter",edge.top<=ruler.top&&edge.bottom>=ruler.bottom&&Math.abs(edge.right-stripBox.left)<1);
      const moveTrace=x=>trace.dispatchEvent(new PointerEvent("pointermove",{bubbles:true,clientX:x,clientY:traceBox.top+5}));
      const marked=frameAtPointer(stripBox.left+stripBox.width/2);
      traceCursor(marked);
      check("tracePinned",getComputedStyle(pin).visibility==="visible"&&pin.children.length===graphs.length);
      const initial=pin.textContent;
      check("traceReading",reading instanceof HTMLElement&&[stripBox.left+40,stripBox.right-40].every(x=>{
        moveTrace(x);
        const box=reading.getBoundingClientRect();
        return getComputedStyle(reading).visibility==="visible"&&reading.children.length===graphs.length&&box.left>=stripBox.left&&box.right<=stripBox.right&&
          Math.min(Math.abs(box.left-x),Math.abs(box.right-x))<35;
      }));
      traceCursor(marked);
      check("traceBoth",getComputedStyle(pin).visibility==="visible"&&initial===pin.textContent&&getComputedStyle(reading).visibility==="visible"&&
        !reading.textContent.includes("№")&&
        (reading.getBoundingClientRect().right<=pin.getBoundingClientRect().left||pin.getBoundingClientRect().right<=reading.getBoundingClientRect().left));
      traceCursor(frameAtPointer(stripBox.right-40));
      check("traceOne",visible(pin)&&getComputedStyle(reading).visibility==="hidden");
      get("tracePanel").dispatchEvent(new PointerEvent("pointerleave"));
      check("traceLeave",getComputedStyle(reading).visibility==="hidden");
      // Synthetic pointer events have no native pointer to capture.
      const graphPanel=get("tracePanel"),viewport=get("frames"),startLeft=viewport.scrollLeft;
      const traceEvent=(type,dx=0)=>trace.dispatchEvent(new PointerEvent(type,{
        bubbles:true,button:0,pointerId:73,isPrimary:true,clientX:stripBox.left+120+dx,clientY:traceBox.top+5
      }));
      let captured=false;
      const nativeCapture=graphPanel.setPointerCapture;
      graphPanel.setPointerCapture=id=>{captured=id===73;};
      try{
        traceEvent("pointerdown");
        check("traceHideOnPress",captured&&[pin,reading].every(col=>getComputedStyle(col).opacity==="0"));
        const dx=startLeft>50?40:-40;
        traceEvent("pointermove",dx);
        traceEvent("pointerup",dx);
        check("tracePan",Math.abs(viewport.scrollLeft-startLeft+dx)<1&&
          !trace.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true,detail:1})));
        traceEvent("pointerdown");
        traceEvent("pointercancel");
        check("traceRestore",!viewport.classList.contains("trace-held")&&getComputedStyle(pin).opacity==="1");
      }finally{
        graphPanel.setPointerCapture=nativeCapture;
        viewport.scrollLeft=startLeft;
        graphPanel.dispatchEvent(new PointerEvent("pointerleave"));
      }
      traceCursor(selectedOutput);
      get("traceRun").click();
      check("qcGraphsOff",get("tracePanel").hidden&&get("traceLabels").hidden);
      get("show-importance").click();
      check("qcIndependent",prefs.calc.importance&&!prefs.show.importance&&!!get("motionValues").children.length);
      get("show-importance").click();
      button('#reviewMethods [data-method="top"]').click();
      await wait(()=>!!first("#reviewItems .qc-editor"),"Finding status");
      const editor=first("#reviewItems .qc-editor");
      editor.open=true;
      editor.querySelector("select").value="intent";
      const field=editor.querySelector("textarea");
      field.value="Checked in motion";field.dispatchEvent(new Event("input"));
      const previousRevision=state.revision;
      editor.querySelector("button").click();
      await wait(()=>qcData?.revision>previousRevision&&!!reviewReport,"Review saved");
      check("qcSaved",qcData.findings.some(f=>f.status==="intent"&&f.author==="human")&&!!first(".qc-alerts"));
      const findingsTitle=[...get("metricLabels").children].find(label=>label.textContent==="CV findings");
      check("qcTitle",findingsTitle instanceof HTMLElement&&!!findingsTitle.dataset.tip&&findingsTitle.tabIndex===0&&!first('.qc-alerts [data-alert="stale"]'));
      const sample=qcData.findings[0];
      check("qcLinkedDecision",!!first('[data-finding="'+sample.to+'"]'));
      get("showFindings").click();
      check("qcHideFindings",!first('[data-alert="finding"]')&&!!reviewReport);
      get("showFindings").click();
      get("renderProject").click();
      await wait(()=>!renderingProject&&qcData?.readiness?.exportInfo,"Draft MP4");
      get("renderPanel").hidePopover();
      get("verifyExport").click();
      await wait(()=>!get("verifyExport").disabled&&qcData?.readiness?.exportInfo?.verification,"Verify MP4");
      const verified=qcData.readiness.exportInfo.verification;
      check("deliveryVideo",verified.frames===qcData.frames.length&&verified.expectedFrames===verified.frames&&
        get("deliverySummary").textContent.includes("Latest MP4"));
    }
    get("openDrawing").click();
    await wait(()=>get("drawingRail").children.length>0,"Region tracking");
    check("analysisRail",visible(get("regionControls"))&&!visible(get("replacementControls")));
    get("drawingClose").click();
    await new Promise(resolve=>setTimeout(resolve,50));
    pane("framePane");get("compareFrames").click();
    await wait(()=>dialog("boundaryPair").open&&visible(get("pairMotion")),"Frame comparison");
    get("pairMotion").click();
    await wait(()=>dialog("drawingDialog").open&&get("drawingRail").children.length>0,"Replacement");
    check("comparisonRail",visible(get("replacementControls"))&&!visible(get("regionControls")));
    get("drawingReturn").click();
    check("returnToPair",dialog("boundaryPair").open);
    dialog("boundaryPair").close();
    pane("projectPane");
    const quality=control("exportCrf",HTMLSelectElement);
    const pendingCanvas={canvasMode:"custom",canvasWidth:"144",canvasHeight:"216",canvasFit:"cover"};
    for(const [id,value] of Object.entries(pendingCanvas)){
      get(id).value=value;
      get(id).dispatchEvent(new Event("input",{bubbles:true}));
    }
    const intact=()=>Object.entries(pendingCanvas).every(([id,value])=>get(id).value===value)
      &&!get("applyCanvas").disabled&&!get("canvasFields").hidden;
    quality.value="12";quality.dispatchEvent(new Event("change"));
    await wait(()=>!quality.disabled,"Project settings");
    check("projectQuality",state.timelines[scene]?.options?.crf===12);
    check("canvasDraftAfterQuality",intact()&&!state.timelines[scene]?.options?.canvas?.size);
    get("reviewLoop").click();
    await wait(()=>!quality.disabled,"Loop setting");
    check("canvasDraftAfterLoop",intact()&&!state.timelines[scene]?.options?.canvas?.size);
    get("applyCanvas").click();
    await wait(()=>!quality.disabled,"Apply canvas");
    const applied=state.timelines[scene]?.options;
    check("canvasApplied",applied?.canvas?.size?.join("x")==="144x216"&&applied.canvas.fit==="cover"&&
      applied.crf===12&&applied.loop===get("reviewLoop").checked&&get("applyCanvas").disabled);
    if(applied?.canvas?.size)await mutate("undo");
    check("canvasRestored",get("canvasMode").value==="auto"&&get("applyCanvas").disabled);
    await mutate("undo");
    pane("framePane");
    const savedCount=()=>Object.keys(laneLayout.effects).length,initialCount=savedCount();
    button("#fxTrack .fx-color .fx-edit-button").click();
    await wait(()=>dialog("fxDialog").open&&!fx.pending,"Reopen group");
    const savedRange=JSON.stringify(fx.chunks);
    get("fxAdd").click();
    button('#fxCards [data-kind="opacity"]').click();
    await wait(()=>fx.kind==="opacity"&&!fx.pending&&!get("fxApply").disabled,"Prepare group");
    button('#fxStack .group-owner[data-kind="color"]').click();
    await wait(()=>fx.kind==="color"&&!fx.pending,"Switch effect");
    button('#fxStack .group-owner[data-kind="color"] ~ button[aria-label^="Apply later"]').click();
    await wait(()=>fx.group[0].kind==="opacity"&&!fx.pending,"Reorder");
    get("fxApply").click();
    await wait(()=>!dialog("fxDialog").open&&!busyEdit&&savedCount()===initialCount+1,"Save group");
    const onRange=()=>Object.values(laneLayout.effects).filter(g=>JSON.stringify(g.chunks)===savedRange);
    check("groupSave",onRange().length===2&&onRange().sort((a,b)=>a.order-b.order)[0].kind==="opacity");
    const savedBand='#fxTrack .fx-bracket[data-start="10"]';
    check("groupBand",document.querySelectorAll(savedBand).length===1&&first(savedBand).querySelectorAll(".modifier-mark").length===2);
    button(savedBand+' [data-kind="color"]').click();
    await wait(()=>!!first(savedBand+' .fx-owner[data-kind="color"]'),"Select color graph");
    check("groupSelect",first(savedBand).classList.contains("fx-selected"));
    button(savedBand+" .fx-edit-button").click();
    await wait(()=>dialog("fxDialog").open&&!fx.pending,"Reopen stack");
    button('#fxStack .group-owner[data-kind="opacity"]').click();
    await wait(()=>fx.kind==="opacity"&&!fx.pending,"Inspect opacity");
    check("groupClean",get("fxApply").disabled&&fx.group.length===2);
    const stackAction=(kind,selector)=>button('#fxStack .group-owner[data-kind="'+kind+'"] ~ '+selector).click();
    stackAction("color","button[aria-pressed]");
    await wait(()=>!fx.pending&&fx.group.some(row=>!row.enabled),"Disable color");
    check("disabledStillAdded",!first('#fxCards [data-kind="color"]'));
    stackAction("color",".mod-remove");
    await wait(()=>!fx.pending&&fx.group.length===1,"Remove other modifier");
    check("removedReturns",fx.kind==="opacity"&&first('#fxCards [data-kind="color"]')&&!get("fxApply").disabled);
    stackAction("opacity",".mod-remove");
    await wait(()=>!fx.pending&&!fx.group.length,"Remove last modifier");
    check("emptyGroup",!get("fxCatalog").hidden&&get("fxAnimation").hidden&&get("fxParameters").hidden&&
      first('#fxCards [data-kind="opacity"]')&&first('#fxCards [data-kind="mask"]')&&!get("fxApply").disabled);
    for(let i=1;i<=3;i++){
      button("#fxDialog .draft-history button").click();
      await wait(()=>!fx.pending&&fx.group.length===Math.min(i,2)&&(i<3||fx.group.every(row=>row.enabled)),"Restore draft");
    }
    check("undoRemove",get("fxApply").disabled&&!get("fxStack").hidden&&!first('#fxCards [data-kind="color"]'));
    get("fxCancel").click();
    await wait(()=>!dialog("fxDialog").open,"Close group");
    get("undo").click();
    await wait(()=>!busyEdit&&savedCount()===initialCount,"Undo whole group");
    check("groupAtomicUndo",onRange().length===1&&onRange()[0].kind==="color");
    button('#editMarks [data-index="26"] .settings-mark').click();
    await wait(()=>dialog("frameSettings").open&&!!first('#modStack .mod-remove'),"Remove on frame");
    button('#modStack .mod-applied:has([data-kind="crop"]) .mod-remove').click();
    await wait(()=>get("modRemoveMenu").matches(":popover-open"),"Confirm frame remove");
    button("#modRemoveMenu button").click();
    await wait(()=>!busyEdit&&!!first('#modCards [data-kind="crop"]'),"Removed crop available");
    check("frameRemoved",!first('#modStack [data-kind="crop"]')&&savedCount()===initialCount-1);
    get("closeSettings").click();
    await wait(()=>!dialog("frameSettings").open,"Close frame after removal");
    get("undo").click();
    await wait(()=>!busyEdit&&savedCount()===initialCount,"Undo frame removal");
    const noiseBand='#fxTrack .fx-denoise[data-start="70"]';
    button(noiseBand+" .fx-edit-button").click();
    await wait(()=>dialog("fxDialog").open&&!fx.pending,"Open saved denoise");
    get("fxMaskAdd").click();
    activeMask(fx).mask={points:[[.2,.15],[.4,.15],[.4,.75]],feather:5};
    get("fxMaskMode").value="intersect";
    get("fxMaskMode").dispatchEvent(new Event("change"));
    await wait(()=>!fx.pending,"Intersect mask");
    button("#fxStack .mod-repeat").click();
    await wait(()=>fx.group.length===2&&!fx.pending,"Preview two passes");
    get("fxApply").click();
    await wait(()=>!dialog("fxDialog").open&&!busyEdit&&savedCount()===initialCount+1,"Save passes");
    const masks=document.querySelectorAll(noiseBand+' [data-kind="mask"]');
    check("twoMaskIcons",masks.length===2);
    masks[1].click();
    await wait(()=>dialog("fxDialog").open&&!fx.pending,"Reopen second mask");
    check("restoredStack",fx.group.length===2&&fx.maskIndex===1&&activeMask(fx).mode==="intersect"&&
      activeMask(fx).mask.feather===5&&get("fxApply").disabled);
    get("fxCancel").click();
    await wait(()=>!dialog("fxDialog").open,"Close saved passes");
    get("undo").click();
    await wait(()=>!busyEdit&&savedCount()===initialCount,"Undo passes");
    check("undoPasses",document.querySelectorAll(noiseBand+' [data-kind="mask"]').length===1);
    const originalLoad=loadImage;
    try{
      const failed=new Error("Image unavailable");
      loadImage=()=>Promise.reject(failed);
      const stale=show(cursor);
      const latest=show(cursor).catch(err=>err);
      check("supersededImageError",await stale===undefined&&await latest===failed);
      let finishEdit;
      busyEdit=new Promise(resolve=>{finishEdit=resolve;});
      const duringEdit=show(cursor).catch(err=>err);
      await new Promise(resolve=>setTimeout(resolve,0));
      loadImage=originalLoad;
      const replacement=show(cursor);
      busyEdit=false;
      finishEdit();
      check("supersededWhileSaving",await duringEdit===undefined);
      await replacement;
    }finally{loadImage=originalLoad;}
    button('button[data-pane="projectPane"]').click();
    const passportMedia=state.media_revision;
    get("openPassport").click();
    await wait(()=>dialog("passportDialog").open,"Open passport");
    const projectGoal="Keep motion";
    control("brief-goal",HTMLTextAreaElement).value=projectGoal;
    control("brief-size",HTMLInputElement).value="720x1080";
    get("brief-size").dispatchEvent(new Event("input",{bubbles:true}));
    dialog("passportDialog").close();
    get("openPassport").click();
    await wait(()=>dialog("passportDialog").open,"Recover passport");
    check("passportDraft",control("brief-goal",HTMLTextAreaElement).value===projectGoal&&control("brief-size",HTMLInputElement).value==="720x1080");
    check("passportFits",get("passportForm").scrollWidth<=get("passportForm").clientWidth+1);
    get("savePassport").click();
    await wait(()=>!busyEdit&&!dialog("passportDialog").open&&state.passports?.[scene]?.goal,"Saved passport");
    check("passportOwner",state.passports[scene].goal.author==="human"&&state.decisions.at(-1).author==="human");
    check("passportIndependent",state.media_revision===passportMedia&&get("passportGoal").textContent===projectGoal);
    await wait(()=>qcData?.revision===state.revision&&qcData?.readiness?.checks,"Updated readiness");
    check("passportMismatch",qcData.readiness.passport.required.includes("size")&&qcData.readiness.checks.requirements==="mismatch");
    get("undo").click();
    await wait(()=>!busyEdit&&!state.passports[scene],"Undo passport");
    check("passportUndo",get("passportGoal").textContent!==projectGoal&&state.media_revision===passportMedia);
    get("markerTab").click();
    await wait(()=>!get("markerListBlock").hidden&&!get("markerTrack").hidden,"Marker track");
    const markerField=(id,value)=>{
      const input=get("marker"+id);
      input.value=String(value);
      input.dispatchEvent(new Event("input",{bubbles:true}));
    };
    async function addMark(kind,from,to,color){
      get("markerNew").click();
      markerField("Kind",kind);markerField("First",from);markerField("Last",to);
      markerField("Label","Record "+from);markerField("Color",color);markerField("Metadata",'{"test":1}');
      get("markerSave").click();
      await wait(()=>get("markerEditor").hidden&&!busyEdit,"Save marker "+from);
    }
    await addMark("range",2,6,"mint");
    await addMark("point",4,4,"gold");
    const multi="#markerTrack [data-events*=' ']";
    await wait(()=>first(multi),"Overlapping markers");
    check("markerOverlap",first(multi).textContent.includes("2")&&document.querySelectorAll(".marker-row").length===1);
    button(multi).click();
    const activeMark=get("markerLabel").value;
    button(multi).click();
    check("markerSelection",activeMark!==get("markerLabel").value&&get("markerMetadata").value==='{"test":1}');
    get("markerCancel").click();
    get("undo").click();
    await wait(()=>!busyEdit&&!first(multi),"Undo marker");
    get("redo").click();
    await wait(()=>!busyEdit&&first(multi),"Redo marker");
    check("markerUndo",state.media_revision===passportMedia);
    const markerRow=first("#markerTrack .marker-row");
    const cell=track.children[3].getBoundingClientRect();
    markerRow.dispatchEvent(new MouseEvent("contextmenu",{clientX:cell.x+cell.width/2,
      clientY:markerRow.getBoundingClientRect().top+4,bubbles:true,cancelable:true}));
    check("markerContext",get("markerMenu").matches(":popover-open"));
    closeMenus();
    // Organizing the library must not switch projects or rebuild the timeline.
    const catalog=get("projectMenu"),folderName=control("folderName",HTMLInputElement);
    const filterProjects=control("projectFilter",HTMLInputElement),newName=control("projectName",HTMLInputElement);
    const oldProject=scene,oldCell=track.children[selected],oldLeft=strip.scrollLeft;
    const oldHistory=JSON.stringify(state.project_history),oldRevision=state.revision;
    function typeName(input,value){
      input.value=value;input.dispatchEvent(new Event("input",{bubbles:true}));
    }
    newName.value="Project draft";
    get("projectSelect").click();
    await wait(()=>catalog.matches(":popover-open"),"Open projects");
    check("folderAnchor",Math.abs(catalog.getBoundingClientRect().left-get("projectSelect").getBoundingClientRect().left)<1);
    get("newFolder").click();
    typeName(folderName,"Sequence A");
    first("#projectTree .catalog-item input").click();
    get("saveFolder").click();
    await wait(()=>!busyEdit&&first("#projectPath .catalog-parent"),"Create folder");
    const folderId=Object.keys(state.folders)[0];
    check("folderIsLocal",state.revision===oldRevision+1&&state.media_revision===passportMedia&&
      oldHistory===JSON.stringify(state.project_history)&&oldCell===track.children[selected]&&
      strip.scrollLeft===oldLeft&&newName.value==="Project draft"&&
      get("projectPath").textContent.includes("Sequence A")&&first("#groupSlot optgroup")?.label==="Sequence A");
    button("#projectTree .catalog-fold").click();
    check("folderCollapse",first("#projectTree .catalog-children").hidden);
    typeName(filterProjects,"sEQuEnCe A");
    check("folderSearch",!first("#projectTree .catalog-children").hidden);
    typeName(filterProjects,"");
    button("#projectTree .catalog-edit").click();
    typeName(folderName,"Sequence A 2");
    get("saveFolder").click();
    await wait(()=>!busyEdit&&state.folders[folderId].name==="Sequence A 2","Rename folder");
    get("projectSelect").click();
    button('button[data-pane="projectPane"]').click();
    control("projectFolder",HTMLSelectElement).value=folderId;
    get("createProject").click();
    await wait(()=>!busyEdit&&scene!==oldProject&&state.assemblies[scene],"Assembly in folder");
    check("folderNewAssembly",state.folders[folderId].projects.includes(scene)&&
      first("#partProject optgroup")?.label==="Sequence A 2"&&
      ![...control("partProject",HTMLSelectElement).options].some(o=>o.value===scene));
    get("projectSelect").click();
    button('#projectTree [data-project="'+oldProject+'"]').click();
    await wait(()=>scene===oldProject&&track.children.length===results.frames,"Switch project");
    get("projectSelect").click();
    button("#projectTree .catalog-edit").click();
    get("deleteFolder").click();
    get("cancelFolder").click();
    check("keepFolder",!get("folderNameField").hidden&&state.folders[folderId].projects.length===2);
    get("deleteFolder").click();
    get("saveFolder").click();
    await wait(()=>!busyEdit&&!state.folders[folderId],"Delete folder");
    check("folderRelease",get("projectFolderField").hidden&&scene===oldProject&&
      document.querySelectorAll("#projectTree button.catalog-item").length===2);
    catalog.hidePopover();
    check("panelFits",get("dockBody").scrollWidth<=get("dockBody").clientWidth+1);
    check("noError",get("error").hidden);
    results.ok=Object.values(results.checks).every(Boolean)&&!results.errors.length;
  }catch(error){results.errors.push(String(error.stack??error));}
  const out=document.createElement("pre");
  out.id="browser-result";
  out.textContent=JSON.stringify(results,null,2);
  out.style.cssText="position:fixed;inset:10px;overflow:auto;background:#111;color:white;z-index:9999;padding:20px";
  document.body.append(out);
  await fetch("/check-result",{method:"POST",body:JSON.stringify(results)});
})();
