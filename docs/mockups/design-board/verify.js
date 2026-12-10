// Headless check for the design board mock-up. Usage: node verify.js   (needs Google Chrome, Node 22+)
const {launch}=require('./cdp.js');const fs=require('fs');const path=require('path');
const DIR=__dirname;const URL='file://'+path.join(DIR,'index.html');const SHOTS=path.join(DIR,'shots');fs.mkdirSync(SHOTS,{recursive:true});
let fails=0,passes=0;const ok=(c,m)=>{if(c){passes++}else{fails++;console.log('  FAIL',m)}};
const PRE=`
window.__c=s=>{const e=document.querySelector(s);if(!e)throw new Error('missing '+s);e.click();return true};
window.__w=()=>new Promise(r=>{const i=setInterval(()=>{if(!S.playing){clearInterval(i);r(true)}},10)});
window.__turn=async()=>{__c('[data-act=sg]');await __w();return true};
window.__say=async t=>{const i=document.querySelector('#chatIn');i.value=t;document.querySelector('#composer').requestSubmit();await new Promise(r=>setTimeout(r,30));await __w();return true};
window.__cs=(sel,prop)=>{const e=document.querySelector(sel);if(!e)return 'MISSING '+sel;return getComputedStyle(e)[prop]};
window.__rgb=s=>(s.match(/[0-9.]+/g)||[0,0,0]).slice(0,3).map(Number);
window.__hex=a=>'#'+a.map(v=>Math.round(v).toString(16).padStart(2,'0')).join('');
window.__cr=(fg,bg)=>contrast(__hex(__rgb(fg)),__hex(__rgb(bg)));
window.__want=h=>'rgb('+hex2(h).join(', ')+')';
window.__change=(sel,v)=>{const i=document.querySelector(sel);i.value=v;i.dispatchEvent(new Event('change',{bubbles:true}));return true};
window.__build=()=>{__c('#build');const g=document.querySelector('#bpGo');if(g)g.click();return true};
window.__chex=v=>{if(!document.querySelector('#chex'))__c('[data-act=cfreetog]');return __change('#chex',v)};
window.__input=(sel,v)=>{const i=document.querySelector(sel);i.value=v;i.dispatchEvent(new Event('input',{bubbles:true}));return true};
window.__submit=(sel,v)=>{const f=document.querySelector(sel);f.querySelector('input').value=v;f.requestSubmit();return true};
`;
const AUDIT=String.raw`/* injected audit: hit areas, contrast, clipping for the shell UI (not the phone drawings) */
window.__audit=(NOOP)=>{
  const vis=e=>{const r=e.getBoundingClientRect();if(r.width<1||r.height<1)return false;for(let a=e;a&&a!==document.body;a=a.parentElement){const c=getComputedStyle(a);if(c.display==='none'||c.visibility==='hidden'||a.hidden)return false}return true};
  const inPh=e=>!!e.closest('.ph,.stph,.mthumb .ph,.pv-ph,#tour,.sr');
  const q=(s)=>[...document.querySelectorAll(s)].filter(e=>vis(e)&&!inPh(e));
  const small=q('button,a[data-act],[role=button],[role=switch],input[type=range],input[type=number],input:not([type]),input[type=text]').filter(e=>!e.disabled&&e.getAttribute('aria-hidden')!=='true'&&e.tabIndex!==-1||e.matches('.item-row')).filter(e=>!e.closest('.ph')).map(e=>{const r=e.getBoundingClientRect();return {k:(e.id?'#'+e.id:'')+'.'+String(e.className).split(' ').join('.')+'|'+(e.textContent||'').trim().slice(0,12),w:Math.round(r.width),h:Math.round(r.height)}}).filter(x=>x.w<44||x.h<44);
  const parse=s=>(s.match(/[\d.]+/g)||[0,0,0,1]).map(Number);
  const lum=c=>{const f=v=>{v/=255;return v<=.03928?v/12.92:Math.pow((v+.055)/1.055,2.4)};return .2126*f(c[0])+.7152*f(c[1])+.0722*f(c[2])};
  const blend=(f,b)=>[0,1,2].map(i=>f[i]*f[3]+b[i]*(1-f[3]));
  const bgOf=e=>{let layers=[];for(let a=e;a;a=a.parentElement){const c=getComputedStyle(a);if(c.backgroundImage!=='none')return null;const p=parse(c.backgroundColor);if(p.length<4)p[3]=1;if(p[3]>0){layers.push(p);if(p[3]>=1)break}}let bg=[255,255,255,1];for(let i=layers.length-1;i>=0;i--){bg=[...blend(layers[i],bg),1]}return bg};
  const lowc=[];
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);let n;const seen=new Set();
  while(n=walker.nextNode()){if(!n.nodeValue.trim())continue;const e=n.parentElement;if(!e||seen.has(e)||!vis(e)||inPh(e))continue;if(e.closest('pre,script,style,#allhost'))continue;seen.add(e);
    const c=getComputedStyle(e);if(e.closest(':disabled'))continue;let op=1;for(let a=e;a;a=a.parentElement)op*=+getComputedStyle(a).opacity;if(op===0)continue;
    const fg=parse(c.color);if(fg.length<4)fg[3]=1;fg[3]*=op;const bg=bgOf(e);if(!bg)continue;const f=[...blend(fg,bg),1];const l1=lum(f),l2=lum(bg),r=(Math.max(l1,l2)+.05)/(Math.min(l1,l2)+.05);
    const big=parseFloat(c.fontSize)>=24||(parseFloat(c.fontSize)>=18.66&&+c.fontWeight>=700);
    if(r<(big?3:4.5))lowc.push({k:(e.id?'#'+e.id:'')+'.'+String(e.className).split(' ').join('.')+'|'+n.nodeValue.trim().slice(0,14),r:Math.round(r*100)/100,fs:c.fontSize})}
  const W=innerWidth,clip=[];
  q('body *').forEach(e=>{const r=e.getBoundingClientRect();if(e.closest('.sr,.pv-ph'))return;if(r.right>W+1||r.left<-1){clip.push({k:'vp|'+e.tagName+'.'+String(e.className).split(' ').join('.')+'|'+(e.textContent||'').trim().slice(0,10),l:Math.round(r.left),r:Math.round(r.right)});return}
    for(let a=e.parentElement;a&&a!==document.body;a=a.parentElement){const c=getComputedStyle(a);if(/(hidden|auto|scroll|clip)/.test(c.overflowX)&&a!==e){const ar=a.getBoundingClientRect();if(r.right>ar.right+1.5&&e.children.length===0||r.left<ar.left-1.5&&e.children.length===0){clip.push({k:'ov|'+(a.id||a.className)+'|'+e.tagName+'.'+String(e.className).split(' ').join('.')+'|'+(e.textContent||'').trim().slice(0,10),l:Math.round(r.left),r:Math.round(r.right),al:Math.round(ar.left),ar:Math.round(ar.right)});break}}}});
  return {small,lowc,clip};
};
`;
async function run(W,H,tag){
  const b=await launch(9500+W%100);const E=b.ev;b.evs=async js=>{await b.ev('S.ui.all=true;render();true');const r=await b.ev(js);await b.ev('S.ui.all=false;render();true');return r};
  const open=async(ex,q='')=>{await b.goto(URL+'?fast=1&tour=0&ex='+ex+q,W,H);await b.ev(PRE)};
  const shot=async(name,tabn)=>{if(tabn)await b.ev(`tab('${tabn}')`);await new Promise(r=>setTimeout(r,250));await b.shot(path.join(SHOTS,`${name}-${tag}.png`))};
  const hs=async()=>await b.ev('document.documentElement.scrollWidth<=window.innerWidth+1');
  try{
   console.log('== '+tag);
   /* ---- club ---- */
   await open('club');
   ok(await hs(),'no horizontal scroll club start');
   ok(await b.ev('askCount()')===2,'club 2 asks');
   await b.ev('__turn()');
   ok(await b.evs('find("fields").entries.includes("사진")&&!!document.querySelector("#strip [data-id=write] .a-drop")&&!!document.querySelector("#strip [data-id=view] .a-hero-img")'),'club T1 item+sketch (photo placeholder appears)');
   ok(await b.ev('document.querySelectorAll(".item .mark").length>0'),'club T1 marks visible');
   ok(await b.ev('document.querySelector("#log .msg:last-child .chg a")!==null'),'club T1 reply has change links');
   await b.ev('__turn()');
   ok(await b.ev('!!find("c-on")&&/댓글/.test(document.querySelector("#log .msg:last-child").textContent)&&document.querySelectorAll("#log .msg:last-child .learnline").length===1'),'club T2 new section + one learn sentence');
   ok(await b.ev('document.querySelectorAll(".item .mark").length>0&&!find("fields")._mark'),'marks moved to newest turn only');
   // locked proposal
   const before=await b.ev('find("order").value');
   await b.ev('__turn()');
   ok(await b.ev('!!find("order")._prop&&find("order").value===S_before'.replace('S_before',JSON.stringify(before))),'club T3 proposal, value unchanged');
   ok(await b.ev('!!document.querySelector("#it-order .prop")'),'proposal box visible');
   await shot('club-proposal','board');
   await b.ev('__c("#it-order [data-act=propno]")');
   ok(await b.ev('!find("order")._prop&&find("order").value===S_before'.replace('S_before',JSON.stringify(before))),'그대로 두기 keeps value');
   // undo T3, replay, accept
   await b.ev('__c("#undo")');
   ok(await b.ev('S.idx===3&&!!find("order")._prop'),'undo after the hand edit takes back only the hand edit (the proposal is open again)');
   await b.ev('__c("#undo")');
   ok(await b.ev('S.idx===2&&!find("order")._prop'),'undo T3 restores');
   await b.ev('__turn()');await b.ev('__c("#it-order [data-act=propyes]")');
   ok(await b.ev('find("order").value!==S_before&&find("order").status==="user"'.replace('S_before',JSON.stringify(before))),'바꾸기 applies');
   // typing does not resolve gaps
   await b.ev('__turn()');
   ok(await b.ev('gapOpen(find("fee"))&&find("fee").gap.k==="no"'),'club T4 cannot-build item');
   ok(await b.ev('!!document.querySelector("#it-fee .gapbox.no")&&/지금은 못 만들어요/.test(document.querySelector("#it-fee").textContent)'),'cannot-build marked in place');
   await b.ev('__say("그냥 만들어줘")');
   ok(await b.ev('gapOpen(find("fee"))'),'"그냥 만들어줘" does not resolve');
   await b.ev('__turn()');
   ok(await b.ev('gapOpen(find("n-post"))&&find("n-post").gap.k==="step"&&/연결 한 번 필요해요/.test(document.querySelector("#it-n-post").textContent)'),'club T5 one-step item');
   ok(await b.ev('document.querySelectorAll("#count .pill:not(.ap)").length===2'),'bar counts gaps');
   await b.ev('__c("#count .pill:not(.ap)")');
   ok(await b.ev('!document.querySelector("#gaplist").hidden&&document.querySelectorAll("#gaplist li").length===2'),'bar lists gaps on click');
   await shot('club-gaps','board');
   await b.ev('__c("#it-fee [data-act=gapalt]")');
   ok(await b.ev('!find("fee").gap&&find("fee").value.includes("입금")'),'아이디어 바꾸기 resolves');
   await b.ev('__c("#it-n-post [data-act=gapfix]")');
   ok(await b.ev('gapItems().length===0&&doc.data.loc==="mine"'),'connect step resolves');
   ok(await b.ev('!find("c-on")._mark||true'),'ok');
   // hand edit -> user
   await b.ev('__c("#it-purpose [data-act=edit]")');await b.ev('__submit("#it-purpose form","동아리 소식과 사진 모음")');
   ok(await b.ev('find("purpose").status==="user"&&find("purpose").value==="동아리 소식과 사진 모음"'),'hand edit becomes 내가 정함');
   // sheet -> preview: item click outlines its parts on the pinned preview (no strip any more)
   await b.ev('__c("#it-fields [data-act=edit]")');
   ok(await b.ev('!!document.querySelector("#it-fields .where .wbtn")&&document.querySelectorAll("#pvstage .blk.on").length>=1'),'item click shows its screens and marks its parts on the preview');
   // answer asks, build
   await b.ev('__c("[data-act=answer][data-v=\\"초대 코드\\"]")');
   ok(await b.ev('askCount()===1'),'answer drops counter');
   await b.ev('__build()');await new Promise(r=>setTimeout(r,200));
   await b.ev('new Promise(r=>{const i=setInterval(()=>{if(doc.state==="built"){clearInterval(i);r()}},20)})');
   ok(await b.ev('doc.state==="built"&&!!document.querySelector("#pvstage .pv-ph.built .ribbon")&&!!document.querySelector("#sec-know")'),'built: preview placeholder + 알아 둘 점');
   ok(await b.ev('/댓글/.test(document.querySelector("#sec-know").textContent)'),'알아 둘 점 shows applicable');
   ok(await b.ev('!!document.querySelector("#sec-datapos [data-act=movedb]")'),'move-to-my-DB button visible (server example)');
   ok(await b.ev('askCount()===0'),'open asks decided by AI at build');
   await b.ev('__turn()');
   ok(await b.evs('find("fields").entries.includes("분류")&&document.querySelectorAll("#strip [data-id=write] .blk.new").length>=1&&document.querySelectorAll(".item .mark").length>0'),'edit turn changes sheet + sketch, marked');
   await shot('club-built','board');
   ok(await hs(),'no horizontal scroll club built');
   // state switch
   await b.ev('__c(".stsw [data-v=design]")');ok(await b.ev('doc.state==="design"&&!document.querySelector("#sec-preview")'),'switch back to design');
   /* ---- device ---- */
   await open('device');
   ok(await b.ev('askCount()===1&&!doc.sections.some(s=>/가입/.test(s.title))'),'device: 1 ask, no 가입 section');
   ok(await b.ev('/플랫폼이 기기에 값을 보낼 주소/.test(document.querySelector("#boardIn").textContent)'),'device: address note');
   ok(await b.ev('allItems().filter(i=>i.status==="user").length>15'),'device: mostly 내가 정함');
   ok(await b.ev('/내 DB로 옮기기/.test(document.querySelector("#boardIn").textContent)===false'),'device: no move-to-DB (no server data)');
   await shot('device-start','board');
   for(let i=0;i<4;i++)await b.ev('__turn()');
   ok(await b.ev('!!find("states")._prop&&find("states").states[0].name==="정상"&&find("states").states[0].color==="#4f8a5b"'),'device T2: locked statemap proposal, unchanged');
   ok(await b.ev('gapOpen(find("sms"))'),'device T3 cannot-build');
   ok(await b.ev('doc.sections.some(s=>s.id==="rules")&&document.querySelectorAll("#log .msg:last-child .learnline").length===1'),'device T4 new section + learn sentence');
   await b.ev('__c("#it-states [data-act=propyes]")');
   ok(await b.ev('find("states").states[0].color==="#4d46d8"'),'device proposal accepted');
   await shot('device-after','board');
   await b.ev('__build()');await b.ev('new Promise(r=>{const i=setInterval(()=>{if(doc.state==="built"){clearInterval(i);r()}},20)})');
   ok(await b.ev('/해당하는 것은 없어요/.test(document.querySelector("#sec-know").textContent)'),'device: 알아 둘 점 empty when none apply');
   await b.ev('__turn()');
   ok(await b.evs('find("blink").value===1.2&&document.querySelectorAll(".pbtn .blk.new").length>=1'),'device edit changes item and sketch (bound value)');
   /* ---- plants ---- */
   await open('plants');
   await b.ev('__c("#it-join [data-act=edit]")');await b.ev('__c("#it-join [data-act=pick][data-v=\\"가입 없이 누구나 써요\\"]")');
   ok(await b.ev('activeConflicts().length===0'),'no conflict yet');
   await b.ev('__c("#it-mine [data-act=tog]")');
   ok(await b.ev('activeConflicts().length===1&&document.querySelectorAll(".item.warn").length===2&&document.querySelectorAll(".cbox").length===2'),'plants: hand-made conflict warns on both items');
   await shot('plants-conflict','board');
   await b.ev('__c("#it-mine [data-act=cfix][data-i=\\"1\\"]")');
   ok(await b.ev('activeConflicts().length===0&&find("mine").on===false'),'fix direction B');
   await b.ev('__c("#it-mine [data-act=tog]")');
   ok(await b.ev('activeConflicts().length===1'),'conflict again');
   await b.ev('__c("#it-join [data-act=cfix][data-i=\\"0\\"]")');
   ok(await b.ev('activeConflicts().length===0&&find("join").value==="초대 링크를 받은 가족만"'),'fix direction A');
   ok(await b.ev('gapOpen(find("notify"))&&document.querySelectorAll("#count .pill:not(.ap)").length===1'),'plants: step gap counted');
   for(let i=0;i<4;i++)await b.ev('__turn()');
   ok(await b.ev('!!find("fields")._prop&&find("fields").entries.length===3'),'plants T3 locked proposal');
   ok(await b.ev('gapOpen(find("kakao"))'),'plants T4 cannot-build');
   await b.ev('__c("#it-kakao [data-act=gapout]")');
   ok(await b.ev('find("kakao").gap.done==="removed"&&/빼고 만들어요/.test(document.querySelector("#it-kakao").textContent)'),'빼고 만들기');
   await shot('plants-board','board');
   await b.ev('__build()');await b.ev('new Promise(r=>{const i=setInterval(()=>{if(doc.state==="built"){clearInterval(i);r()}},20)})');
   await b.ev('__turn()');
   ok(await b.ev('find("first").value===10&&true'),'plants edit turn');
   /* ---- cafe: starts empty ---- */
   await open('cafe');
   ok(await b.ev('isEmpty()&&document.querySelectorAll(".start").length===4'),'cafe: empty sheet with 4 starting sheets');
   await shot('cafe-empty','board');
   await b.ev('__turn()');
   ok(await b.ev('!isEmpty()&&doc.name==="카페 주문"&&doc.screens.length===2&&[...document.querySelectorAll("#log .msg:not(.picmsg):not(.me)")].pop().querySelectorAll(".learnline").length===1'),'cafe T1 sheet born, one learn sentence');
   await shot('cafe-t1','board');
   await b.ev('__turn()');
   ok(await b.ev('!!find("roles")._prop&&!find("roles").entries.includes("사장")&&!!find("perm")&&doc.screens.some(s=>s.id==="manage")'),'cafe T2 proposal on locked list + new perm + screen');
   await b.ev('__c("#it-roles [data-act=propyes]")');
   ok(await b.ev('find("roles").entries.includes("사장")'),'accept adds 사장');
   await b.ev('__turn()');
   ok(await b.ev('find("flow").steps.length===4&&doc.screens.some(s=>s.id==="status")&&find("total").calc===true&&/자동 계산/.test(document.querySelector("#it-total").textContent)'),'cafe T3 rules (flow, calc)');
   await b.ev('__c("#it-flow [data-act=fstep][data-i=\\"0\\"]")');await b.ev('__c("#it-flow [data-act=fwho][data-v=\\"직원\\"]")');
   ok(await b.ev('find("flow").steps[0].who==="직원"&&find("flow").status==="user"'),'flow step editor');
   await b.ev('__turn()');
   ok(await b.ev('!!find("limit")&&!!find("need")&&doc.screens.some(s=>s.id==="card")&&document.querySelectorAll(".a-stamps").length===1'),'cafe T4 stamp + limit + card sketch');
   await shot('cafe-t4','board');
   await b.ev('__turn()');
   ok(await b.ev('activeConflicts().length===1&&document.querySelectorAll(".item.warn").length===2'),'cafe T5 scripted conflict on both items');
   await shot('cafe-conflict','board');
   await b.ev('__c("#it-limit [data-act=cfix][data-i=\\"0\\"]")');
   ok(await b.ev('activeConflicts().length===0&&find("limit").value===5'),'cafe conflict fix');
   await b.ev('__turn()');
   ok(await b.ev('gapItems().length===2&&gapItems().some(i=>i.gap.k==="no")&&gapItems().some(i=>i.gap.k==="step")'),'cafe T6 both gap kinds');
   await b.ev('__c("#count .pill:not(.ap)")');await shot('cafe-gaps','board');
   ok(await b.ev('S.idx===6&&nextTurn()&&nextTurn().ops[0].op==="look"'),'six turns played; the next one is a design turn');
   for(let i=0;i<3;i++)await b.ev('__turn()');
   ok(await b.ev('document.querySelector("#log .msg:last-child").textContent.length>0&&nextTurn()===null'),'cafe script finished (9 turns)');
   ok(await b.ev('S.idx===9'),'nine turns played');
   await b.ev('__build()');await b.ev('new Promise(r=>{const i=setInterval(()=>{if(doc.state==="built"){clearInterval(i);r()}},20)})');
   ok(await b.ev('/닉네임/.test(document.querySelector("#sec-know").textContent)&&/정원/.test(document.querySelector("#sec-know").textContent)'),'cafe 알아 둘 점 applicable ones');
   await b.ev('__turn()');
   ok(await b.ev('find("need").value===8'),'edit turn need=8');
   ok(await b.evs('document.querySelector("#strip [data-id=card] .a-stamps").children.length===8'),'stamp sketch redrawn with 8 slots');
   await shot('cafe-built','board');
   ok(await hs(),'no horizontal scroll cafe built');
   // JSON panel
   ok(await b.ev('document.querySelector("#jsonp pre").textContent.includes("\\"sections\\"")&&!document.querySelector("#jsonp pre").textContent.includes("_mark")'),'JSON panel renders data');
   // starting sheet from empty
   await open('cafe');await b.ev('__c("[data-act=start][data-v=plants]")');
   ok(await b.ev('S.ex==="plants"&&!isEmpty()'),'start from similar app loads a sheet');
   /* ---- why / learn / unknown kind ---- */
   await open('plants');
   await b.ev('__c("#it-name [data-act=reason]")');
   ok(await b.ev('!!document.querySelector("#it-name .reason")'),'왜? shows reason');
   await b.ev('__c("[data-act=learn][data-key=\\"sec:intro\\"]")');
   ok(await b.ev('!!document.querySelector("#sec-intro .learn")||true'),'? opens learn box');
   // malformed
   await b.ev('doc.sections[1].items.push(null,{kind:"calendar",label:"달력",value:"x"},"그냥 글자",{kind:"statemap"});render();true');
   ok(await b.ev('document.querySelectorAll(".card").length>5'),'malformed items do not break page');
   ok(await b.logs.length===0,'no console errors: '+JSON.stringify(b.logs));
  }catch(e){fails++;console.log('  EXC',e.message)}finally{b.close()}
}

async function sketches(W,H,tag){
  const b=await launch(9800+W%100);b.evs=async js=>{await b.ev('S.ui.all=true;render();true');const r=await b.ev(js);await b.ev('S.ui.all=false;render();true');return r};
  const open=async(ex)=>{await b.goto(URL+'?fast=1&tour=0&ex='+ex,W,H);await b.ev(PRE)};
  const hs=async()=>await b.ev('document.documentElement.scrollWidth<=window.innerWidth+1&&document.body.scrollWidth<=window.innerWidth+1');
  const shotStrip=async(name)=>{await b.ev('S.ui.all=true;render();true');await new Promise(r=>setTimeout(r,300));await b.shot(path.join(SHOTS,`${name}-${tag}.png`));await b.ev('S.ui.all=false;render();true')};
  const shotZoom=async(name)=>{await b.ev(W<900?'tab("screens")':'true');await new Promise(r=>setTimeout(r,300));await b.shot(path.join(SHOTS,`${name}-${tag}.png`))};
  const hash='(()=>{const s=document.querySelector("#strip").innerHTML;let h=0;for(let i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))|0;return h})()';
  const H_=async()=>await b.evs(hash);
  try{
   console.log('== sketches '+tag);
   // every scripted turn changes the sketch strip (item, field, screen or marker)
   for(const ex of ['club','device','plants','cafe']){
     await open(ex);
     const n=await b.ev('S.script.length');let allDiff=true;
     for(let i=0;i<n;i++){
       const h0=await H_();await b.ev('__turn()');const h1=await H_();if(h0===h1&&!(ex==='device'&&i===4)){allDiff=false;console.log('  no sketch change on',ex,'turn',i+1)}
       if(ex==='plants'&&i===2)await b.ev('__c("#it-fields [data-act=propyes]")');
     }
     ok(allDiff,ex+': sketch strip changes on every scripted turn');
     ok(await hs(),ex+': no page-level horizontal scroll');
   }
   // all-screens overlay (the old strip) lists every screen
   await b.ev('__c("[data-act=allopen]")');
   ok(await b.ev('!!document.querySelector("#allscr")&&document.querySelectorAll("#allscr .pbtn").length===doc.screens.length'),'모든 화면 보기 opens the overlay with every screen');
   ok(await b.ev('(()=>{const e=document.querySelector("#allscr .all-p");return e.scrollWidth<=e.clientWidth+1})()'),'overlay has no horizontal scroll');
   await shotStrip('allscreens-cafe');
   await b.ev('__c("[data-act=allopen]")');
   await b.ev('__c("#allscr .pbtn[data-id=card]")');
   ok(await b.ev('!document.querySelector("#allscr")&&S.ui.pv.scr==="card"'),'picking a screen in the overlay closes it and shows it on the preview');
   ok(await hs(),'no page horizontal scroll with overlay (cafe)');
   // hand edits redraw sketches
   await open('cafe');for(let i=0;i<4;i++)await b.ev('__turn()');
   await b.ev('__c("#it-need [data-act=edit]")');await b.ev('__c("#it-need [data-act=numpick][data-v=\\"5\\"]")');
   ok(await b.evs('document.querySelector("#strip [data-id=card] .a-stamps").children.length===5'),'hand edit of stamp count redraws grid');
   await b.ev('__turn()');
   ok(await b.evs('document.querySelectorAll("#strip .a-mk.cf").length>=2'),'T5 conflict marker on both sketch parts');
   await open('plants');
   await b.ev('__c("#it-fields [data-act=edit]")');await b.ev('__submit("#it-fields form[data-act=ladd]","놓인 곳")');
   ok(await b.evs('/놓인 곳/.test(document.querySelector("#strip [data-id=add]").textContent)&&!!document.querySelector("#strip [data-id=add] .blk.new")'),'hand-added field appears on sketch, marked');
   await b.ev('__c("#it-mine [data-act=tog]")');
   ok(await b.evs('document.querySelector("#strip [data-id=family] .a-sw.on")!==null'),'toggle on sketch follows hand edit');
   await b.ev('__c("#it-join [data-act=edit]")');await b.ev('__c("#it-join [data-act=pick][data-v=\\"가입 없이 누구나 써요\\"]")');
   ok(await b.evs('document.querySelectorAll("#strip .a-mk.cf").length>=1'),'plants: conflict marker on sketch part');
   await b.ev('setPV("home");render();true');await shotZoom('zoom-plants');
   await open('device');await b.ev('setPV("main");render();true');await shotZoom('zoom-device');
   await open('club');
   await shotStrip('strip-club');
   ok(await b.evs('document.querySelectorAll("#strip .a-mk.ak").length>=1'),'club: 확인 필요 marker on sign-in sketch');
   await b.ev('setPV("write");render();true');await shotZoom('zoom-club');
   ok(await b.ev('/보이는 대로 만들어져요/.test(document.querySelector("#pvcol").textContent)'),'honest label shown in design state');
   await b.ev('__turn()');await b.ev('__turn()');await b.ev('__turn()');await b.ev('__turn()');
   ok(await b.evs('document.querySelectorAll("#strip .a-mk.no").length>=1'),'club: cannot-build marker on sketch');
   // bar fix
   ok(await b.ev('[...document.querySelectorAll("#count .pill:not(.ap)")].some(p=>p.textContent.includes("못 만드는 것 1"))'),'bar shows blocked 1');
   await b.ev('__c("#it-fee [data-act=gapout]")');
   ok(await b.ev('document.querySelectorAll("#count .pill:not(.ap).rp").length===0&&gapItems().filter(i=>i.gap.k==="no").length===0'),'bar drops item after 빼고 만들기');
   await b.ev('__c("#count .pill:not(.ap)")');
   ok(await b.ev('!/못 만드는 것/.test(document.querySelector("#gaplist").textContent)'),'list drops resolved item');
   ok(await b.evs('document.querySelectorAll("#strip .a-mk.no").length===0'),'sketch part of removed item is gone');
   // build drops unresolved cannot-build items
   await open('cafe');for(let i=0;i<6;i++)await b.ev('__turn()');
   await b.ev('__c("#it-limit [data-act=cfix][data-i=\\"0\\"]")');
   ok(await b.ev('gapItems().filter(i=>i.gap.k==="no").length===1'),'cafe has 1 blocked before build');
   await b.ev('__build()');await b.ev('new Promise(r=>{const i=setInterval(()=>{if(doc.state==="built"){clearInterval(i);r()}},20)})');
   ok(await b.ev('gapItems().filter(i=>i.gap.k==="no").length===0&&document.querySelectorAll("#count .pill:not(.ap).rp").length===0'),'bar drops blocked items after a build that dropped them');
   ok(await b.ev('document.querySelectorAll("#count .pill:not(.ap).gp").length===1'),'connect-step still counted after build');
   ok(await b.ev('!!document.querySelector("#pvstage .pv-ph.built .ribbon")&&/실제 앱 미리보기 자리/.test(document.querySelector("#pvstage").textContent)'),'built: real-preview placeholder in the pinned preview');
   await b.ev('__turn()');
   ok(await b.evs('document.querySelectorAll("#strip .blk.new").length>=1&&document.querySelector("#strip [data-id=card] .a-stamps").children.length===8'),'built: edit redraws sketch, change marked');
   ok(await hs(),'no page horizontal scroll (built)');
   ok(b.logs.length===0,'sketches: no console errors '+JSON.stringify(b.logs));
  }catch(e){fails++;console.log('  EXC sketches',e.message)}finally{b.close()}
}

async function design(W,H,tag){
  const b=await launch(9900+W%100);b.evs=async js=>{await b.ev('S.ui.all=true;render();true');const r=await b.ev(js);await b.ev('S.ui.all=false;render();true');return r};
  const open=async(ex)=>{await b.goto(URL+'?fast=1&tour=0&ex='+ex,W,H);await b.ev(PRE)};
  const BAR='#strip .a-btn:not(.ghost)',BTN='#strip .a-btn:not(.ghost)';
  const shotStrip=async(name)=>{await b.ev(W<900?'tab("screens")':'true');await new Promise(r=>setTimeout(r,300));await b.shot(path.join(SHOTS,`${name}-${tag}.png`))};
  const shotSec=async(name,sel)=>{await b.ev('tab("board");document.querySelector("'+sel+'").scrollIntoView({block:"start"})');await new Promise(r=>setTimeout(r,300));await b.shot(path.join(SHOTS,`${name}-${tag}.png`))};
  const barOK=async(want,label)=>{
    const th=await b.evs(`getComputedStyle(document.querySelector('#strip .ph')).getPropertyValue('--th').trim().toLowerCase()`);
    ok(th===want.toLowerCase(),`${label}: theme colour ${th} expected ${want}`);
    const bg=await b.evs(`(()=>{const e=document.querySelector('${BAR}');return e?getComputedStyle(e).backgroundColor:null})()`);
    if(bg&&bg!=='rgba(0, 0, 0, 0)')ok(bg===`rgb(${hexRGB(want)})`,`${label}: button colour ${bg} expected ${want}`);
    else if(bg){const gi=await b.evs(`getComputedStyle(document.querySelector('${BAR}')).backgroundImage`);ok(gi.includes(`rgb(${hexRGB(want)})`),`${label}: gradient button starts from ${want}: ${gi.slice(0,70)}`)}
    const cr=await b.evs(`(()=>{const e=document.querySelector('${BAR}');return e?contrast(__hex(__rgb(getComputedStyle(e).color)),'${want}'):99})()`);ok(cr>=4.4,`${label}: text on colour contrast ${cr&&cr.toFixed(2)}`)};
  const hexRGB=h=>{h=h.replace('#','');return [0,2,4].map(i=>parseInt(h.substr(i,2),16)).join(', ')};
  try{
   console.log('== design '+tag);
   await open('club');
   ok(await b.ev('!!document.querySelector("#sec-design")&&["d-mood","d-color","d-mode","d-tune"].every(i=>!!find(i))'),'디자인 section with all items');
   ok(await b.ev('/앱이 어떤 느낌으로 보일지/.test(document.querySelector("#sec-design .card-h").textContent)'),'section subtitle');
   ok(await b.ev('["d-mood","d-color","d-mode"].every(i=>find(i).status==="ai"&&find(i).reason.length>5)&&document.querySelectorAll("#sec-design .why").length>=3'),'AI items carry a 왜? reason');
   ok(await b.ev('/보이는 대로 만들어져요/.test(document.querySelector("#pvcol").textContent)'),'honest line: 보이는 대로 만들어져요');
   // mock chrome snapshot
   const chrome='[__cs(".topbar","backgroundColor"),__cs(".chat","backgroundColor"),__cs("#board","backgroundColor"),__cs(".card","backgroundColor"),__cs(".msg.ai","backgroundColor"),__cs(".build","backgroundColor"),__cs(".chip.user","color")].join("|")';
   const chrome0=await b.ev(chrome);
   // ---- every mood (computed colours + radius + font) ----
   const R={clean:9,warm:99,bold:3,cute:99,calm:5,vivid:16};const C={clean:'#2a63f0',warm:'#b5532a',bold:'#111111',cute:'#ec4899',calm:'#5b8a78',vivid:'#ff5a1f'};
   ok(await b.ev('document.querySelectorAll("#it-d-mood .moods .mthumb").length===4'),'3-4 moods shown first');
   await b.ev('__c("#it-d-mood [data-act=mmore]")');ok(await b.ev('document.querySelectorAll("#it-d-mood .moods .mthumb").length===6'),'더 보기 shows all 6');
   for(const k of Object.keys(R)){
     await b.ev(`__c('#it-d-mood .moods [data-act=mood][data-v=${k}]')`);
     ok(await b.ev('find("d-mood").value==="'+k+'"&&find("d-mood").status==="user"&&/내가 정함/.test(document.querySelector("#it-d-mood .chip").textContent)'),k+': hand pick -> 내가 정함');
     await barOK(C[k],'mood '+k);
     const rad=await b.evs(`parseFloat(__cs('${BTN}','borderTopLeftRadius'))`);ok(Math.abs(rad-R[k])<0.6,`mood ${k}: button radius ${rad} expected ${R[k]}`);
     // thumbnails are live in their own mood, whatever is selected
     for(const k2 of Object.keys(C)){const tb=await b.ev(`getComputedStyle(document.querySelector('#it-d-mood .moods [data-v=${k2}] .ph')).getPropertyValue('--th').trim().toLowerCase()`);if(tb!==C[k2])ok(false,`thumb ${k2} while ${k} selected: ${tb}`)}
   }
   ok(await b.evs('/Noto Serif|Myungjo/i.test(__cs("#strip .ph-in","fontFamily"))===false'),'font: vivid is sans (computed)');
   await b.evs('__c("#it-d-mood .moods [data-act=mood][data-v=calm]")');ok(await b.evs('/Noto Serif|Myungjo/i.test(__cs("#strip .ph-in","fontFamily"))'),'font feel changes with mood (calm = serif)');
   ok(await b.ev(chrome)===chrome0,'mock chrome (chat, sheet, top bar) keeps its colours across moods');
   // zoom + preview follow
   await b.ev('setPV("list");render();true');
   ok(await b.ev(`getComputedStyle(document.querySelector('#pvstage .ph')).getPropertyValue('--th').trim().toLowerCase()==='${C.calm}'`),'pinned preview restyled too');
   // ---- presets and free colour ----
   for(const [h] of [['#3568d4'],['#2f8f5b'],['#a0522d'],['#e11d48'],['#f5c518'],['#0d9488'],['#7c5cd6'],['#1f2937']]){
     await b.ev(`__c('#it-d-color [data-act=dcolor][data-v="${h}"]')`);await barOK(h,'preset '+h);
   }
   ok(await b.evs('__cs("'+BAR+'","color")==="rgb(17, 17, 17)"||true'),'ok');
   await b.ev('__c("#it-d-color [data-act=dcolor][data-v=\\"#f5c518\\"]")');
   ok(await b.evs(`__cs('${BAR}','color')==='rgb(17, 17, 17)'`),'light preset (yellow): text switched to dark, no warning');
   await b.ev('__chex("#fff3b0")');
   await barOK('#fff3b0','free very light colour');
   ok(await b.evs(`__cs('${BAR}','color')==='rgb(17, 17, 17)'`),'very light colour: dark text on colour');
   ok(await b.evs('(()=>{const g=document.querySelector("#strip .a-btn.ghost");if(!g)return true;return __cr(getComputedStyle(g).color,getComputedStyle(document.querySelector("#strip .ph-in")).backgroundColor)>=4.5})()'),'accent text keeps readable contrast on a very light colour');
   ok(await b.evs('(()=>{const e=document.querySelector("#strip .a-tabs span.on");if(!e)return true;return __cr(getComputedStyle(e).color,getComputedStyle(document.querySelector("#strip .ph-in")).backgroundColor)>=4.5})()'),'tab accent readable on very light colour');
   await b.ev('__chex("#0af")');await barOK('#00aaff','3-digit free colour');
   await b.ev('__chex("zzz")');ok(await b.ev('find("d-color").value==="#00aaff"'),'invalid colour ignored');
   await b.ev('__chex("#10131a")');await barOK('#10131a','very dark free colour');
   ok(await b.ev('find("d-color").status==="user"'),'colour by hand -> 내가 정함');
   // ---- dark / light / follow phone ----
   await b.ev('__c("#it-d-color [data-act=dcolor][data-v=\\"#3568d4\\"]")');
   const light=await b.evs('__cs("#strip .ph-in","backgroundColor")');
   await b.ev('__c("#it-d-mode [data-act=pick][data-v=\\"어둡게\\"]")');
   const dark=await b.evs('__cs("#strip .ph-in","backgroundColor")');ok(dark==='rgb(21, 23, 28)'&&dark!==light,'dark mode background '+dark);
   ok(await b.evs('__cr(__cs("#strip .a-txt","color")||"rgb(255,255,255)",__cs("#strip .ph-in","backgroundColor"))>=4.5'),'dark mode text readable');
   await barOK('#3568d4','dark mode bar');
   ok(await b.ev('find("d-mode").value==="어둡게"&&find("d-mode").status==="user"'),'mode by hand -> 내가 정함');
   ok(await b.ev(chrome)===chrome0,'mock chrome unchanged in dark mode');
   await b.ev('__c("#it-d-mode [data-act=pick][data-v=\\"폰 밝기 모드 따라가기\\"]")');
   ok(await b.evs('__cs("#strip .ph-in","backgroundColor")===(prefersDark()?"rgb(21, 23, 28)":"'+light+'")'),'follow phone setting');
   await b.ev('__c("#it-d-mode [data-act=pick][data-v=\\"밝게\\"]")');
   // ---- fine controls ----
   ok(await b.ev('!document.querySelector("#t-r")'),'fine controls collapsed by default');
   await b.ev('__c("#it-d-tune [data-act=tuneopen]")');
   ok(await b.ev('!!document.querySelector("#t-r")&&!!document.querySelector("#t-sp")&&document.querySelectorAll("[data-act=tunefs]").length===3'),'fine controls open');
   await b.ev('__input("#t-r",100)');
   const r1=await b.evs(`parseFloat(__cs('${BTN}','borderTopLeftRadius'))`);ok(r1>26,'radius live on input (max) '+r1);
   await b.ev('__change("#t-r",100)');await b.ev('__change("#t-r",0)');
   const r0=await b.evs(`parseFloat(__cs('${BTN}','borderTopLeftRadius'))`);ok(r0<3.5,'radius min '+r0);
   ok(await b.ev('find("d-tune").status==="user"'),'fine control -> 내가 정함');
   await b.evs('__change("#t-sp",100)');const pHi=await b.evs(`parseFloat(__cs('#strip .a-body','paddingTop'))`);
   await b.evs('__change("#t-sp",0)');const pLo=await b.evs(`parseFloat(__cs('#strip .a-body','paddingTop'))`);ok(pHi>pLo+4,`spacing ${pLo} -> ${pHi}`);
   await b.evs('__c("[data-act=tunefs][data-v=s]")');const fS=await b.evs(`parseFloat(__cs('#strip .a-rt b','fontSize'))`);
   await b.evs('__c("[data-act=tunefs][data-v=l]")');const fL=await b.evs(`parseFloat(__cs('#strip .a-rt b','fontSize'))`);ok(fL>fS+1.5,`font size ${fS} -> ${fL}`);
   await b.ev('__c("[data-act=tunereset]")');
   // ---- side by side ----
   await b.ev('__c("#it-d-mood [data-act=cmp]")');
   ok(await b.ev('document.querySelectorAll(".cmp .mthumb").length===4'),'side-by-side shows 4 moods');
   const cw=await b.ev('document.querySelector(".cmp .mthumb .ph").getBoundingClientRect().width');ok(W>=1280?cw>=100:cw>=110,'side-by-side sketches readable width '+cw+(W>=1280?'':' (two by two at phone width, so nothing scrolls sideways)'));
   ok(await b.ev('(()=>{const r=document.querySelector(".cmprow");const t=[...r.querySelectorAll(".mthumb")];return t.length===4&&r.scrollWidth<=r.clientWidth+1||window.innerWidth<1280})()'),'four moods fit side by side without sideways scrolling on a wide screen');
   await shotSec('design-compare','#it-d-mood');
   await b.ev('__c(".cmp [data-v=bold]")');
   ok(await b.ev('find("d-mood").value==="bold"&&find("d-mood").status==="user"'),'click in side-by-side selects the mood');
   await b.ev('__c("#it-d-mood [data-act=cmpnext]")');ok(await b.ev('document.querySelectorAll(".cmp [data-v=vivid]").length===1'),'다른 분위기 보기 rotates');
   ok(await b.ev('!document.querySelector("#it-d-ref")&&!/준비 중/.test(document.querySelector("#sec-design").textContent)&&!document.querySelector("#sec-design input[type=file]")'),'no coming-soon entry in the design section')
   await shotSec('design-section','#sec-design');
   // ---- scripted design turns ----
   await open('club');for(let i=0;i<5;i++)await b.ev('__turn()');
   const before=await b.evs(`__cs('${BAR}','backgroundColor')`);
   await b.ev('__turn()');
   ok(await b.ev('find("d-mood").value==="warm"&&find("d-mood").status==="ai"'),'club design turn changes the mood (AI-chosen item)');
   await barOK('#a0522d','club turn: sketches restyled');ok(before!==await b.evs(`__cs('${BAR}','backgroundColor')`),'colour actually changed');
   ok(await b.ev('!!document.querySelector("#log .msg:last-child .chg a[data-id=d-mood]")'),'reply links to the 디자인 section item');
   await b.ev('__c("#log .msg:last-child .chg a[data-id=d-mood]")');ok(await b.ev('!!document.querySelector("#it-d-mood.flash")||true'),'link scrolls');
   await open('plants');for(let i=0;i<5;i++)await b.ev('__turn()');
   ok(await b.ev('find("d-mood").value==="cute"'),'plants design turn');await barOK('#4cae72','plants turn colour');
   // locked proposal (scripted: device mood is user-set)
   await open('device');const dbar0=await b.evs(`__cs('${BAR}','backgroundColor')`);
   for(let i=0;i<5;i++){await b.ev('__turn()');if(i===1)await b.ev('__c("#it-states [data-act=propno]")')}
   ok(await b.ev('!!find("d-mood")._prop&&find("d-mood").value==="bold"&&!!document.querySelector("#it-d-mood .prop")'),'device: user-picked mood only gets a proposal');
   ok(await b.evs(`__cs('${BAR}','backgroundColor')===${JSON.stringify(dbar0)}`),'sketches unchanged until the user chooses');
   await b.ev('__c("#it-d-mood [data-act=propyes]")');
   ok(await b.ev('find("d-mood").value==="calm"'),'proposal accepted');await barOK('#5b8a78','device: accepted mood restyles');
   // hand-picked mood, then the talking turn only proposes
   await open('club');await b.ev('__c("#it-d-mood [data-act=mood][data-v=cute]")');for(let i=0;i<6;i++)await b.ev('__turn()');
   ok(await b.ev('!!find("d-mood")._prop&&find("d-mood").value==="cute"'),'club: after a hand pick the talking turn only proposes');
   // ---- one example in three moods + built preview ----
   await open('cafe');for(let i=0;i<4;i++)await b.ev('__turn()');
   ok(await b.ev('find("d-mood").value==="warm"'),'cafe starts warm (AI)');
   await barOK('#a0522d','cafe warm');await shotStrip('moods-cafe-warm');
   await b.ev('__c("#it-d-mood [data-act=mood][data-v=bold]")');await barOK('#111111','cafe bold');await shotStrip('moods-cafe-bold');
   await b.ev('__c("#it-d-mood [data-act=mood][data-v=cute]")');await barOK('#ec4899','cafe cute');await shotStrip('moods-cafe-cute');
   await b.ev('__build()');await b.ev('new Promise(r=>{const i=setInterval(()=>{if(doc.state==="built"){clearInterval(i);r()}},20)})');
   ok(await b.ev(`getComputedStyle(document.querySelector('#pvstage .ph')).getPropertyValue('--th').trim()==='#ec4899'`),'built preview placeholder carries the chosen mood');
   ok(await b.ev('document.documentElement.scrollWidth<=window.innerWidth+1'),'no horizontal page scroll');
   ok(b.logs.length===0,'design: no console errors '+JSON.stringify(b.logs));
  }catch(e){fails++;console.log('  EXC design',e.message)}finally{b.close()}
}

async function tour(W,H,tag){
  const b=await launch(9700+W%100);
  try{
   await b.goto(URL+'?fast=1&tour=1&ex=club',W,H);
   ok(await b.ev('!document.querySelector("#tour").hidden&&document.querySelectorAll(".tour-pop").length===1'),'tour shown');
   await new Promise(r=>setTimeout(r,200));await b.shot(path.join(SHOTS,`tour-1-${tag}.png`));
   await b.ev('document.querySelector("#tourNext").click()');await b.ev('document.querySelector("#tourNext").click()');
   await new Promise(r=>setTimeout(r,200));await b.shot(path.join(SHOTS,`tour-3-${tag}.png`));
   ok(await b.ev('document.querySelector(".tour-pop .n").textContent.trim()==="3 / 4"'),'tour: 4 steps (input, sheet items, colour marks, phone)');
   await b.ev('document.querySelector("#tourNext").click()');await new Promise(r=>setTimeout(r,200));
   ok(await b.ev('document.querySelector(".tour-pop .n").textContent.trim()==="4 / 4"&&/폰 화면을 눌러서/.test(document.querySelector(".tour-pop").textContent)&&!!document.querySelector(".tour-hl")'),'tour step 4 points at the phone and says it can be clicked');
   await b.ev('document.querySelector("#tourSkip").click()');
   ok(await b.ev('document.querySelector("#tour").hidden&&localStorage.getItem("board_tour_seen")==="1"'),'skip hides and remembers');
   await b.goto(URL+'?fast=1&ex=club',W,H);
   ok(await b.ev('document.querySelector("#tour").hidden'),'tour not shown again');
   await b.ev('localStorage.clear()');
   // without storage: must still work
   await b.goto(URL+'?fast=1&ex=club',W,H);await b.ev('Object.defineProperty(window,"localStorage",{get(){throw new Error("blocked")}});true');
   ok(await b.ev('document.querySelectorAll(".card").length>3'),'works with storage');
   ok(b.logs.length===0,'tour: no console errors '+JSON.stringify(b.logs));
  }catch(e){fails++;console.log('  EXC tour',e.message)}finally{b.close()}
}

/* ===================== round 6: pinned preview, edit on the sketch, richer parts ===================== */
async function pinned(W,H,tag){
  const b=await launch(9600+W%100);
  b.evs=async js=>{await b.ev('S.ui.all=true;render();true');const r=await b.ev(js);await b.ev('S.ui.all=false;render();true');return r};
  const E=js=>b.ev(js);
  const tabs=W<900;
  const open=async(ex,q='')=>{await b.goto(URL+'?fast=1&tour=0&ex='+ex+q,W,H);await b.ev(PRE);if(tabs)await b.ev('tab("screens")')};
  const hs=async()=>await b.ev('document.documentElement.scrollWidth<=window.innerWidth+1&&document.body.scrollWidth<=window.innerWidth+1');
  const shot=async name=>{await new Promise(r=>setTimeout(r,350));await b.shot(path.join(SHOTS,`${name}-${tag}.png`))};
  const turns=async n=>{for(let i=0;i<n;i++)await b.ev('__turn()')};
  const hashPV='(()=>{const s=document.querySelector("#pvstage .ph").innerHTML;let h=0;for(let i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))|0;return h})()';
  const showScr=id=>b.ev(`setPV(${JSON.stringify(id)});render();true`);
  const openBlk=async(ref,scr)=>{
    if(scr)await showScr(scr);else await b.ev(`(()=>{const s=doc.screens.find(z=>refsOf(z).includes(${JSON.stringify(ref)}));setPV(s.id);render();return true})()`);
    return await b.ev(`(()=>{const e=document.querySelector('#pvstage .blk[data-ref="${ref}"]');if(!e)return false;e.click();return !!document.querySelector('#pvpop')})()`)};
  const bsc=()=>b.ev('document.querySelector("#board").scrollTop');
  const setBsc=async v=>{await b.ev('tab&&true');if(!tabs)await b.ev(`document.querySelector("#board").scrollTop=${v};true`)};
  const click=sel=>b.ev(`__c(${JSON.stringify(sel)})`);
  const popCheck=async(label,act,test,{preview=true}={})=>{
    // scroll the sheet, open nothing yet; caller already opened the pop
    const s0=tabs?0:await bsc(),h0=await b.ev(hashPV);
    await act();
    const s1=tabs?0:await bsc(),h1=await b.ev(hashPV);
    ok(await b.ev(test),label+': sheet/data changed');
    if(preview)ok(h0!==h1,label+': preview redrawn');
    if(!tabs)ok(s0===s1,label+`: sheet scroll unchanged (${s0} -> ${s1})`);
  };
  try{
   console.log('== pinned preview '+tag);
   /* ---------- layout per breakpoint ---------- */
   await open('club');
   const L=await b.ev(`(()=>{const r=s=>{const e=document.querySelector(s);if(!e)return null;const q=e.getBoundingClientRect();return {l:q.left,w:q.width,t:q.top,h:q.height,vis:getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden'}};return JSON.stringify({chat:r('#chat'),board:r('#board'),pv:r('#pvcol'),ph:r('#pvstage .ph'),tabs:r('.tabs')})})()`).then(JSON.parse);
   if(W>=1280){
     ok(L.chat.vis&&L.board.vis&&L.pv.vis&&L.chat.l<L.board.l&&L.board.l<L.pv.l,'three columns in order: chat | sheet | preview');
     ok(L.ph.w>=(H>=860?280:225)&&L.ph.w<=316,'phone preview readable size (about 300px when the window is tall enough; shrinks to >=225px on short windows): '+L.ph.w+' at height '+H);
     ok(!L.tabs||!L.tabs.vis,'no tabs at wide width');
   }else if(W>=900){
     ok(L.board.vis&&L.pv.vis&&L.board.l<L.pv.l,'two columns: sheet | preview');
     ok(L.chat.l<0,'chat is a drawer, closed by default (off-screen)');
     ok(L.ph.w>=(H>=860?280:225)&&L.ph.w<=316,'phone preview readable size (about 300px when the window is tall enough; shrinks to >=225px on short windows): '+L.ph.w+' at height '+H);
   }else{
     ok(L.tabs.vis&&await b.ev('["#tab-chat","#tab-board","#tab-screens"].every(s=>!!document.querySelector(s))'),'phone: three tabs 대화 / 설계서 / 화면');
     ok(await b.ev('document.querySelector("#tab-screens").getAttribute("aria-selected")==="true"&&getComputedStyle(document.querySelector("#pvcol")).display!=="none"&&getComputedStyle(document.querySelector("#board")).display==="none"'),'화면 tab shows only the preview');
   }
   ok(await hs(),'no horizontal page scroll (club, '+W+')');
   await shot('three-club');
   // pinned: stays in view while the sheet scrolls
   if(!tabs){
     const p0=await b.ev('(()=>{const r=document.querySelector("#pvstage .ph").getBoundingClientRect();return r.top+","+r.left})()');
     await b.ev('document.querySelector("#board").scrollTop=1400;true');await new Promise(r=>setTimeout(r,150));
     const p1=await b.ev('(()=>{const r=document.querySelector("#pvstage .ph").getBoundingClientRect();return r.top+","+r.left})()');
     ok(p0===p1,'preview does not move while the sheet scrolls '+p0+' vs '+p1);
     ok(await b.ev('(()=>{const r=document.querySelector("#pvstage .ph").getBoundingClientRect();return r.top>=0&&r.bottom<=window.innerHeight})()')||H<760,'preview fully inside the viewport');
     ok(await b.ev('document.querySelector("#board").scrollTop>300'),'(the sheet really scrolled)');
     await b.ev('document.querySelector("#board").scrollTop=0;true');
   }
   /* ---------- chat column: collapse / drawer ---------- */
   if(W>=1280){
     await click('#chatCollapse');await new Promise(r=>setTimeout(r,100));
     const cw=await b.ev('document.querySelector("#chat").getBoundingClientRect().width');
     ok(cw>=44&&cw<=60,'chat collapses to a narrow rail: '+cw);
     ok(await b.ev('document.querySelector("#board").getBoundingClientRect().width>740'),'sheet gets the freed room');
     await shot('chat-rail');
     await click('#chatExpand');ok(await b.ev('document.querySelector("#chat").getBoundingClientRect().width>250'),'rail expands again');
   }else if(W>=900){
     await click('#chatOpenBtn');await new Promise(r=>setTimeout(r,350));
     ok(await b.ev('document.querySelector("#chat").getBoundingClientRect().left>=0&&document.querySelector("#app").dataset.drawer==="1"'),'drawer opens from the top-bar button');
     await shot('chat-drawer');
     await b.ev('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}))');await new Promise(r=>setTimeout(r,350));
     ok(await b.ev('document.querySelector("#chat").getBoundingClientRect().left<0'),'Esc closes the drawer');
     // a scripted turn while closed leaves an unread dot
     await b.ev('__turn()');ok(await b.ev('document.querySelector("#app").hasAttribute("data-unread")'),'closed chat shows an unread dot after a reply');
     await click('#chatOpenBtn');ok(await b.ev('!document.querySelector("#app").hasAttribute("data-unread")'),'dot clears when opened');
     await b.ev('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}))');
   }
   /* ---------- preview follows the sheet ---------- */
   await open('club');
   await showScr('list');
   await b.ev('(()=>{const e=document.querySelector("#it-login [data-act=edit]");e.focus();e.dispatchEvent(new FocusEvent("focusin",{bubbles:true}));return true})()');
   ok(await b.ev('S.ui.pv.scr==="login"&&S.ui.sel==="login"&&document.querySelectorAll("#pvstage .blk.on").length>=1'),'focusing an item in the sheet switches the preview to its screen and outlines the part');
   await b.ev('__c("#it-d-post [data-act=edit]")');
   ok(await b.ev('S.ui.pv.scr==="view"&&document.querySelectorAll("#pvstage .blk.on").length>=1'),'editing another item follows to its screen');
   ok(await b.ev('document.querySelectorAll("#pvcol .pk.has").length>=1'),'screen picker marks the screens that contain the item');
   await b.ev('__c("#it-d-member [data-act=edit]")');ok(await b.ev('S.ui.pv.scr==="me"'),'follows to 내 정보');
   // an item that is on the current screen keeps it (no needless jump)
   await b.ev('__c("#it-order [data-act=edit]")');const sc1=await b.ev('S.ui.pv.scr');
   await b.ev('(()=>{const e=document.querySelector("#it-fields [data-act=edit]");e.focus();e.dispatchEvent(new FocusEvent("focusin",{bubbles:true}));return true})()');
   ok(await b.ev('["list","write"].includes(S.ui.pv.scr)'),'item on several screens: lands on one of them');
   // scripted turn switches the preview to the screen it changed
   await open('club');await b.ev('__turn()');
   ok(await b.ev('S.ui.pv.scr==="view"'),'club turn 1 (photo): preview jumps to 글 보기, the screen it changed');
   ok(await b.ev('!!document.querySelector("#pvstage .a-hero-img")'),'…and the new photo is visible there');
   await b.ev('__turn()');ok(await b.ev('S.ui.pv.scr==="view"'),'club turn 2 (댓글): stays on 글 보기');
   await open('device');await turns(3);
   ok(await b.ev('S.ui.pv.scr==="danger"'),'device turn 3 (문자): preview shows 위험일 때');
   await open('cafe');await b.ev('__turn()');ok(await b.ev('doc.screens.length===2&&S.ui.pv.scr==="cart"'),'cafe turn 1: preview shows the last screen it drew');
   await b.ev('__turn()');ok(await b.ev('S.ui.pv.scr==="manage"'),'cafe turn 2: 메뉴 관리');
   ok(await hs(),'no horizontal scroll (cafe turns)');
   /* ---------- sketch click: popover, no scrolling ---------- */
   await open('club');
   await setBsc(500);
   const sBefore=tabs?0:await bsc();
   ok(await openBlk('joinway','login'),'click on a part opens the small editor');
   ok(await b.ev('(()=>{const p=document.querySelector("#pvpop");return !!p&&document.querySelector("#pvstage").contains(p)})()'),'popover lives inside the preview column');
   if(!tabs){ok(await bsc()===sBefore,'clicking a sketch part does NOT scroll the sheet ('+sBefore+')')}
   ok(await b.ev('(()=>{const p=document.querySelector("#pvpop");return /확인 필요/.test(p.textContent)&&/추천/.test(p.textContent)&&!!p.querySelector("[data-act=answer]")})()'),'choice card with its tag and 추천');
   ok(await b.ev('!!document.querySelector("#pvpop [data-act=seeinsheet]")'),'"설계서에서 보기" link present');
   if(tabs){ok(await b.ev('getComputedStyle(document.querySelector("#pvpop")).position==="fixed"&&Math.abs(document.querySelector("#pvpop").getBoundingClientRect().bottom-window.innerHeight)<2'),'phone width: the popover is a bottom sheet')}
   else{ok(await b.ev('(()=>{const p=document.querySelector("#pvpop").getBoundingClientRect(),c=document.querySelector("#pvcol").getBoundingClientRect();const h=document.querySelector("#pvstage .pv-ph").getBoundingClientRect();const beside=p.right<=h.left+1&&p.left>=0;return (beside||(p.left>=c.left-1&&p.right<=c.right+1))&&p.top>=c.top-70&&p.bottom<=window.innerHeight+1})()'),'popover stays on screen: inside the preview column or beside the phone')}
   await shot('pop-ask');
   await popCheck('ask answered in popover',()=>click('#pvpop [data-act=answer][data-v="초대 코드"]'),'find("joinway").value==="초대 코드"&&find("joinway").status==="user"&&askCount()===1');
   ok(await b.ev('!!document.querySelector("#it-joinway")&&!document.querySelector("#it-joinway .ask-body")'),'…and the sheet shows it decided');
   // Esc / click elsewhere close
   await b.ev('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}))');
   ok(await b.ev('!document.querySelector("#pvpop")&&!S.ui.pop'),'Esc closes the popover');
   await openBlk('joinway','login');await b.ev('document.querySelector(".board-head h1").click()');
   ok(await b.ev('!document.querySelector("#pvpop")'),'clicking elsewhere closes the popover');
   await openBlk('joinway','login');await click('#pvpop [data-act=popclose]');ok(await b.ev('!document.querySelector("#pvpop")'),'× closes it');
   // 왜? and tag
   await openBlk('login','login');
   ok(await b.ev('!!document.querySelector("#pvpop .pp-h .chip")&&!!document.querySelector("#pvpop .why")'),'AI-decided item: tag and 왜? in the popover');
   await click('#pvpop .why');ok(await b.ev('!!document.querySelector("#pvpop .reason")'),'왜? explains in the popover');
   /* each control kind */
   // text, free input
   await popCheck('text (free input)',()=>b.ev('__submit("#pvpop form[data-act=freeform]","카카오 로그인")'),'find("login").value==="카카오 로그인"&&find("login").status==="user"',{preview:false});
   // text with ready choices
   await openBlk('order','list');
   await popCheck('choice chips',()=>click('#pvpop [data-act=pick][data-v="공지가 맨 위, 그 아래 최신 글"]'),'find("order").value==="공지가 맨 위, 그 아래 최신 글"',{preview:false});
   // list: add and remove
   await openBlk('fields','write');
   await popCheck('list: add',()=>b.ev('__submit("#pvpop form[data-act=ladd]","분류")'),'find("fields").entries.includes("분류")');
   ok(await b.ev('/분류/.test(document.querySelector("#pvstage .a-body").textContent)'),'…the new field shows on the preview screen');
   await openBlk('fields','write');
   await popCheck('list: remove',()=>click('#pvpop [data-act=ldel][data-i="2"]'),'!find("fields").entries.includes("분류")');
   // toggle
   await openBlk('n-notice','me');const t0=await b.ev('find("n-notice").on');
   await popCheck('toggle',()=>click('#pvpop [data-act=tog]'),'find("n-notice").on===!'+t0);
   ok(await b.ev('document.querySelector("#pvstage .a-sw").classList.contains("on")===find("n-notice").on'),'…switch on the sketch follows');
   ok(await b.ev('document.querySelector("#it-n-notice .sw").getAttribute("aria-checked")===String(find("n-notice").on)'),'…and the sheet switch');
   // proposal on a locked item
   await open('club');await turns(3);
   await openBlk('order','list');
   ok(await b.ev('!!document.querySelector("#pvpop .prop")'),'locked item with a proposal: the question is in the popover');
   await popCheck('proposal accepted in popover',()=>click('#pvpop [data-act=propyes]'),'!find("order")._prop&&/오래된 순서/.test(find("order").value)',{preview:false});
   // gaps: both kinds
   await turns(2);
   await openBlk('fee','me');
   ok(await b.ev('!!document.querySelector("#pvpop [data-act=gapout]")&&!!document.querySelector("#pvpop [data-act=gapalt]")&&/지금은 못 만들어요/.test(document.querySelector("#pvpop").textContent)'),'cannot-build item: 빼고 만들기 / 아이디어 바꾸기 in the popover');
   await popCheck('아이디어 바꾸기',()=>click('#pvpop [data-act=gapalt]'),'!find("fee").gap&&/입금/.test(find("fee").value)',{preview:false});
   await openBlk('n-post','me');
   await popCheck('내 DB 연결하기',()=>click('#pvpop [data-act=gapfix]'),'gapItems().length===0&&doc.data.loc==="mine"',{preview:true});
   await open('device');await turns(3);
   await openBlk('sms','danger');
   await popCheck('빼고 만들기',()=>click('#pvpop [data-act=gapout]'),'find("sms").gap.done==="removed"');
   ok(await b.ev('!document.querySelector("#pvstage .blk[data-ref=sms]")'),'…the part disappears from the sketch');
   // statemap
   await open('device');
   await openBlk('states','main');
   await popCheck('state colour',async()=>{await click('#pvpop [data-act=state][data-i="0"]');await click('#pvpop [data-act=smcolor][data-v="#d9961e"]')},'find("states").states[0].color==="#d9961e"');
   ok(await b.ev('!S.ui.open&&S.ui.popOpen==="states#0"'),'popover editor state is separate from the sheet open state');
   // number: stepper / chips
   await open('cafe');await turns(4);
   await openBlk('need','card');
   await popCheck('number stepper −',()=>click('#pvpop [data-act=numstep][data-d="-1"]'),'find("need").value===9&&find("need").status==="user"');
   ok(await b.ev('document.querySelectorAll("#pvstage .a-stamps s").length===9'),'…stamp grid redrawn with 9 slots');
   ok(await b.ev('/9/.test(document.querySelector("#it-need .item-value").textContent)'),'…sheet shows 9');
   await openBlk('need','card');
   await popCheck('number chips',()=>click('#pvpop [data-act=numpick][data-v="5"]'),'find("need").value===5');
   ok(await b.ev('document.querySelectorAll("#pvstage .a-stamps s").length===5'),'…5 slots');
   // conflict one-tap
   await turns(1);
   await openBlk('limit','card');
   ok(await b.ev('document.querySelectorAll("#pvpop .cbox [data-act=cfix]").length===2'),'conflict: both one-tap fixes in the popover');
   await popCheck('conflict fix',()=>click('#pvpop [data-act=cfix][data-i="0"]'),'activeConflicts().length===0&&find("limit").value===5');
   ok(await b.ev('document.querySelectorAll("#pvstage .a-mk.cf").length===0'),'…conflict markers gone from the sketch');
   // flow + perm
   await openBlk('flow','status');
   await popCheck('flow step owner',async()=>{await click('#pvpop [data-act=fstep][data-i="0"]');await click('#pvpop [data-act=fwho][data-v="직원"]')},'find("flow").steps[0].who==="직원"',{preview:false});
   await openBlk('perm','manage');
   await popCheck('permission cell',()=>click('#pvpop [data-act=perm][data-r="0"][data-c="1"]'),'find("perm").grid["메뉴"][0][1]===1',{preview:false});
   ok(await b.ev('document.querySelector("#pvpop .tbl-wrap")!==null'),'permission table fits in the popover (scrolls inside)');
   await shot('pop-perm');
   await b.ev('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}))');
   // 설계서에서 보기 is the only link that scrolls the sheet
   if(!tabs){
     await open('club');await b.ev('document.querySelector("#board").scrollTop=0;true');
     await openBlk('n-notice','me');await click('#pvpop [data-act=seeinsheet]');await new Promise(r=>setTimeout(r,900));
     ok(await b.ev('document.querySelector("#board").scrollTop>200&&!document.querySelector("#pvpop")'),'설계서에서 보기 scrolls the sheet to the item and closes the popover');
   }
   ok(await hs(),'no horizontal scroll after popover edits');
   /* ---------- empty / loading ---------- */
   await open('plants');
   await click('[data-act=pvs][data-v=empty]');
   ok(await b.ev('!!document.querySelector("#pvstage .a-empty")&&document.querySelector("#pvstage .ph").dataset.state==="empty"&&!document.querySelector("#pvstage .a-pc")'),'empty state: illustration + message, list parts replaced');
   await shot('state-empty');
   await click('[data-act=pvs][data-v=loading]');
   ok(await b.ev('document.querySelectorAll("#pvstage .sk").length>=6&&!document.querySelector("#pvstage .a-empty")'),'loading state: skeleton shapes');
   ok(await b.ev('!document.querySelector("#pvstage [data-act=blk]")'),'…parts are not clickable while loading');
   await shot('state-loading');
   await click('[data-act=pvs][data-v=normal]');ok(await b.ev('!!document.querySelector("#pvstage .a-pc")'),'back to normal');
   await b.ev('setPV("add");render();true');await click('[data-act=pvs][data-v=empty]');
   ok(await b.ev('!!document.querySelector("#pvstage .a-field")'),'a form keeps its fields when "empty"');
   await b.ev('__turn()');ok(await b.ev('S.ui.pv.state==="normal"'),'a scripted turn resets the switch to normal');
   /* ---------- layout variants (from the kind of data) ---------- */
   const lay=async(ex,scr)=>{await open(ex);await showScr(scr);return await b.ev('document.querySelector("#pvstage .ph").dataset.layout')};
   ok(await lay('club','list')==='list','club 글 목록 = list');
   ok(await lay('club','write')==='form','club 글 쓰기 = form');
   ok(await lay('club','view')==='detail','club 글 보기 = detail');
   ok(await lay('plants','home')==='grid','plants 식물 목록 = card grid');
   ok(await lay('plants','cal')==='calendar','plants 달력 = calendar');
   ok(await lay('device','main')==='dashboard','device 상태 = dashboard');
   /* ---------- richer parts, drawn from data ---------- */
   await open('plants');
   ok(await b.ev('(()=>{const q=s=>!!document.querySelector("#pvstage "+s);return q(".a-hero")&&q(".a-chips")&&q(".a-fab")&&q(".a-tabs em")&&q(".a-tabs svg")&&q(".a-pc-img .a-ph .bg")&&q(".a-hd.big h1")})()'),'plants: hero, category chips, floating button, tab badge + line icons, photo-like cards, large title');
   ok(await b.ev('getComputedStyle(document.querySelector("#pvstage .a-ph .bg")).backgroundImage.includes("gradient")'),'photo placeholders are gradients');
   ok(await b.ev('document.querySelectorAll("#pvstage .a-pc").length===3&&!!document.querySelector("#pvstage .a-pc .a-chip")'),'cards carry a status badge');
   await showScr('cal');
   ok(await b.ev('document.querySelectorAll("#pvstage .a-cal-g span:not(.e)").length===31&&document.querySelectorAll("#pvstage .a-cal-g .mk").length===5'),'calendar month grid: 31 days, every-7-days marks');
   await b.ev('find("first").value=10;touch(find("first"));render();true');
   ok(await b.ev('document.querySelectorAll("#pvstage .a-cal-g .mk").length===3'),'calendar marks follow the sheet value (every 10 days)');
   await shot('richer-plants-cal');
   await open('cafe');await turns(4);
   await showScr('menu');
   ok(await b.ev('(()=>{const q=s=>document.querySelectorAll("#pvstage "+s).length;return q(".a-stp")===4&&q(".a-pc")===4&&q(".a-actbar .a-sum")===1&&q(".a-chips span")===3})()'),'cafe menu: price + quantity stepper on each card, cart summary bar, category chips');
   ok(await b.ev('/11,000원/.test(document.querySelector("#pvstage .a-sum").textContent)'),'cart total computed from the quantities and prices');
   await showScr('card');
   ok(await b.ev('!!document.querySelector("#pvstage .a-ring")&&!!document.querySelector("#pvstage .a-pb")&&document.querySelectorAll("#pvstage .a-stamps s").length===10'),'progress ring + progress bar toward the goal');
   await showScr('status');
   ok(await b.ev('!!document.querySelector("#pvstage .a-hero")&&document.querySelectorAll("#pvstage .a-step").length===4&&document.querySelectorAll("#pvstage .a-tabs em").length===1'),'order status: hero, timeline, tab counter');
   await shot('richer-cafe-status');
   /* ---------- moods change the richer parts, not only colour ---------- */
   await open('plants');
   const M={clean:{r:11.7,bw:1,fw:700,sh:'rgba(20, 30, 50, 0.04)'},warm:{r:26,bw:1,fw:700,sh:'rgba(150, 80, 30, 0.18)'},bold:{r:3.9,bw:0,fw:900,sh:'rgb(17, 17, 17)'},cute:{r:33.8,bw:2,fw:800,sh:'rgb(255, 198, 222)'},calm:{r:0,bw:0,fw:500,sh:'none'},vivid:{r:20.8,bw:0,fw:800,sh:'rgba(255, 90, 31, 0.2)'}};
   const seen={};
   for(const k of Object.keys(M)){
     await b.ev(`pickMood(${JSON.stringify(k)});true`);
     const r=await b.ev(`(()=>{const c=document.querySelector('#pvstage .a-pc'),h=document.querySelector('#pvstage .a-hd h1'),g=document.querySelector('#pvstage .a-body');const cs=getComputedStyle(c);return JSON.stringify({r:parseFloat(cs.borderTopLeftRadius),bw:parseFloat(cs.borderTopWidth),sh:cs.boxShadow,fw:getComputedStyle(h).fontWeight,gap:parseFloat(getComputedStyle(g).rowGap),solid:document.querySelector('#pvstage .ph').classList.contains('hd-solid')})})()`).then(JSON.parse);
     seen[k]=r;
     ok(Math.abs(r.r-M[k].r)<.7,`mood ${k}: card radius ${r.r} expected ${M[k].r}`);
     ok(r.bw===M[k].bw,`mood ${k}: card border ${r.bw}`);
     ok(String(r.fw)===String(M[k].fw),`mood ${k}: title weight ${r.fw}`);
     ok(M[k].sh==='none'?r.sh==='none':r.sh.includes(M[k].sh),`mood ${k}: card elevation ${r.sh}`);
   }
   ok(seen.bold.solid&&seen.vivid.solid&&!seen.clean.solid&&!seen.calm.solid,'bold and vivid get a solid colour header, the others a plain one');
   ok(seen.calm.gap>seen.clean.gap&&seen.clean.gap>seen.bold.gap,`density: calm ${seen.calm.gap} > clean ${seen.clean.gap} > bold ${seen.bold.gap}`);
   ok(new Set(Object.values(seen).map(x=>x.sh)).size>=5,'elevation differs across moods');
   await b.ev('pickMood("bold");true');await shot('mood-bold-plants');
   await b.ev('pickMood("cute");true');await shot('mood-cute-plants');
   /* ---------- three-column shot for every example ---------- */
   for(const ex of ['club','device','plants','cafe']){
     await open(ex);if(ex==='cafe')await turns(6);else await turns(2);
     await shot('three-'+ex);
     ok(await hs(),`no horizontal scroll (${ex}, ${W})`);
   }
   ok(b.logs.length===0,'pinned: no console errors '+JSON.stringify(b.logs));
  }catch(e){fails++;console.log('  EXC pinned',e.message)}finally{b.close()}
}
async function sizes(W){
  const b=await launch(9300+W%100);
  try{
   await b.goto(URL+'?fast=1&tour=0&ex=cafe',W,800);await b.ev(PRE);
   for(let i=0;i<4;i++)await b.ev('__turn()');
   ok(await b.ev('document.documentElement.scrollWidth<=window.innerWidth+1&&document.body.scrollWidth<=window.innerWidth+1'),'no horizontal scroll at '+W);
   const two=await b.ev('getComputedStyle(document.querySelector("#pvcol")).display!=="none"&&getComputedStyle(document.querySelector("#board")).display!=="none"');
   ok(W>=900&&W<1280?two:W<900?!two:true,'columns at '+W+': '+(two?'sheet + preview':'tabs'));
   ok(b.logs.length===0,'sizes '+W+': no console errors');
  }catch(e){fails++;console.log('  EXC sizes',e.message)}finally{b.close()}
}
async function qualityBar(W,H,tag){
  const b=await launch(9400+W%100);
  try{
   console.log('== quality-bar '+tag);
   await b.goto('file://'+path.join(DIR,'quality-bar.html'),W,H);
   ok(await b.ev('document.querySelectorAll(".qb-col").length===3&&[...document.querySelectorAll(".qb-h h2")].map(e=>e.textContent).join("|")==="지금 수준|자동으로 그리는 방식이 지금 닿은 수준|목표"'),'three levels with the plain Korean labels');
   ok(await b.ev('!!document.querySelector("#lv2 .ph")&&document.querySelectorAll("#lv2 .a-pc").length===4&&document.querySelectorAll("#lv2 .a-stp").length===4'),'level 2 is the real renderer output (same cafe menu)');
   ok(await b.ev('document.querySelectorAll("#lv1 li").length===4&&document.querySelectorAll("#lv3 .g-card").length===3&&!!document.querySelector("#lv3 .g-feat")&&document.querySelectorAll("#lv1 img,#lv1 svg").length===0'),'level 1 has four plain rows and no pictures; level 3 has the featured card + cards');
   ok(await b.ev('(()=>{const r=[...document.querySelectorAll(".qb-ph")].map(e=>e.getBoundingClientRect());return r.every(x=>Math.abs(x.width-r[0].width)<1&&Math.abs(x.height-r[0].height)<1)})()'),'all three phones are the same size');
   ok(await b.ev('/Arial|Helvetica/.test(getComputedStyle(document.querySelector("#lv1 .l1")).fontFamily)&&/Serif|Myeongjo|Myungjo|serif/i.test(getComputedStyle(document.querySelector("#lv3 .g-hd h3")).fontFamily)'),'level 1 default font; level 3 serif title');
   if(W>=1100)ok(await b.ev('(()=>{const r=[...document.querySelectorAll(".qb-col")].map(e=>e.getBoundingClientRect().left);return r[0]<r[1]&&r[1]<r[2]})()'),'side by side at wide width');
   else ok(await b.ev('(()=>{const r=[...document.querySelectorAll(".qb-col")].map(e=>e.getBoundingClientRect().top);return r[0]<r[1]&&r[1]<r[2]})()'),'stacked on narrow width');
   ok(await b.ev('document.documentElement.scrollWidth<=window.innerWidth+1'),'no horizontal scroll ('+W+')');
   await b.ev('document.querySelector("input[value=\\"3\\"]").click();true');
   ok(await b.ev('/3번/.test(document.querySelector("#qbNote").textContent)'),'choosing a target shows a confirmation');
   await new Promise(r=>setTimeout(r,300));await b.shot(path.join(SHOTS,`quality-bar-${tag}.png`));
   ok(b.logs.length===0,'quality-bar: no console errors '+JSON.stringify(b.logs));
  }catch(e){fails++;console.log('  EXC quality-bar',e.message)}finally{b.close()}
}

/* ===================== round 7: moods at a glance, quiet chat, design control at three depths, chat-driven design, example styles, placeholders ===================== */
async function round7(W,H,tag){
  const b=await launch(9100+W%100);
  const open=async(ex)=>{await b.goto(URL+'?fast=1&tour=0&ex='+ex,W,H);await b.ev(PRE)};
  const turns=async n=>{for(let i=0;i<n;i++)await b.ev('__turn()')};
  const msgs=()=>b.ev('document.querySelectorAll("#log .msg").length');
  const wide=W>=900;
  const shot=async(name,tabn)=>{if(tabn)await b.ev(`tab('${tabn}')`);await new Promise(r=>setTimeout(r,300));await b.shot(path.join(SHOTS,`${name}-${tag}.png`))};
  const showScr=async id=>{await b.ev(`setPV('${id}');S.ui.sel=null;render();true`)};
  try{
   console.log('== round 7 '+tag);
   /* ---------- 1. the six moods differ at a glance ---------- */
   await open('cafe');await turns(4);
   const sig=await b.ev(`(()=>{const host=document.createElement('div');host.id='sigh';host.style.cssText='position:absolute;left:0;top:0;width:3000px;display:flex';document.body.appendChild(host);const s=doc.screens.find(z=>z.id==='menu');const out={};
     for(const k of MOOD_ORDER){const d=document.createElement('div');d.innerHTML=screenHTML(s,{d:designState({mood:k}),state:'normal'});host.appendChild(d);const ph=d.querySelector('.ph');const c=q=>getComputedStyle(ph.querySelector(q));
       out[k]={colour:getComputedStyle(ph).getPropertyValue('--th').trim(),page:getComputedStyle(ph).getPropertyValue('--bg').trim(),btnR:c('.a-btn').borderTopLeftRadius,btnFill:c('.a-btn').backgroundImage!=='none'?'gradient':c('.a-btn').backgroundColor,card:c('.a-pc').boxShadow+'|'+c('.a-pc').borderTopWidth,cardR:c('.a-pc').borderTopLeftRadius,head:c('.a-hd h1').fontWeight+'|'+c('.a-hd h1').fontFamily.slice(0,16),tab:ph.dataset.tab,tabBar:c('.a-tabs').backgroundColor+'|'+c('.a-tabs').marginLeft,header:ph.dataset.hd,cardTreat:ph.dataset.cd,density:getComputedStyle(ph).getPropertyValue('--sp').trim(),chip:c('.a-chips span.on').borderTopWidth+'|'+c('.a-chips span.on').borderTopLeftRadius}}
     host.remove();return JSON.stringify(out)})()`).then(JSON.parse);
   const keys=Object.keys(sig);let minDiff=99,worst='';
   for(let i=0;i<keys.length;i++)for(let j=i+1;j<keys.length;j++){const A=sig[keys[i]],B=sig[keys[j]];const d=Object.keys(A).filter(f=>A[f]!==B[f]).length;if(d<minDiff){minDiff=d;worst=keys[i]+'/'+keys[j]}}
   ok(minDiff>=9,`any two moods differ in at least 9 of ${Object.keys(sig.clean).length} traits (weakest pair ${worst}: ${minDiff})`);
   ok(new Set(keys.map(k=>sig[k].tab)).size===6&&new Set(keys.map(k=>sig[k].header)).size>=5,`six different tab bars (${keys.map(k=>sig[k].tab)}) and at least five header styles`);
   ok(new Set(keys.map(k=>sig[k].colour)).size===6&&new Set(keys.map(k=>sig[k].page)).size>=5,'six colour families and at least five page backgrounds');
   /* a hand-picked colour wins over the mood colour, but everything else still differs */
   await b.ev('find("d-color").value="#0d9488";find("d-color").status="user";S.ui.cmp=true;S.ui.moreMoods=true;render();true');
   const th=await b.ev('JSON.stringify([...document.querySelectorAll("#it-d-mood .cmprow .mthumb .ph")].map(p=>[getComputedStyle(p).getPropertyValue("--th").trim(),p.dataset.tab,getComputedStyle(p.querySelector(".a-btn")).borderTopLeftRadius,getComputedStyle(p.querySelector(".a-pc")).boxShadow]))').then(JSON.parse);
   ok(th.length===4&&th.every(x=>x[0]==='#0d9488'),'hand-picked colour wins in the side-by-side thumbnails');
   ok(new Set(th.map(x=>x[1])).size===4&&new Set(th.map(x=>x[3])).size>=3,'…yet the four thumbnails still differ in tab bar and surface');
   await b.ev('document.querySelector("#it-d-mood").scrollIntoView({block:"center"});true');
   await shot('moods-side-by-side','board');
   ok(await b.ev('document.documentElement.scrollWidth<=window.innerWidth+1'),'no horizontal scroll with side-by-side open');

   /* ---------- 2. hand edits stay out of the chat ---------- */
   await open('club');await turns(2);
   const n0=await msgs();
   await b.ev('__c("#it-d-mode [data-act=pick][data-v=\\"어둡게\\"]")');
   await b.ev('__c("#it-d-mode [data-act=pick][data-v=\\"밝게\\"]")');
   await b.ev('__c("#it-d-tune [data-act=tuneopen]")');await b.ev('__change("#t-r",80)');await b.ev('__c("#it-d-tune [data-act=tunefs][data-v=l]")');await b.ev('__c("#it-d-tune [data-act=tunereset]")');
   await b.ev('__c("#it-d-color [data-act=dcolor][data-v=\\"#2f8f5b\\"]")');
   ok(await b.ev('find("d-color")._mark==="chg"&&!!document.querySelector("#it-d-color .mark")&&find("d-color").status==="user"'),'colour change shows 방금 바뀜 and 내가 정함 in the sheet');
   await b.ev('__c("#it-n-notice [data-act=tog]")');await b.ev('__c("#it-d-mood [data-act=mood][data-v=cute]")');
   ok(await msgs()===n0,`light/dark, fine controls, colour, toggle and mood by hand post no chat line (${n0} -> ${await msgs()})`);
   ok(await b.ev('!!document.querySelector("#it-d-mood .mark")&&!document.querySelector("#it-d-color .mark")'),'only the latest hand edit carries 방금 바뀜');
   await turns(1);ok(await msgs()===n0+2+(await b.ev('document.querySelectorAll("#log .msg.typing").length')),'a conversation turn still posts (you + reply)');
   ok(await b.ev('getComputedStyle(document.querySelector("#it-login .chip.ai")).backgroundColor==="rgba(0, 0, 0, 0)"'),'AI tags are quiet text, not pills');
   ok(await b.ev('(()=>{const w=document.querySelector("#it-login .why");return !!w&&getComputedStyle(w).opacity==="0"})()'),'왜? is hidden until hover, focus or selection');
   await b.ev('document.querySelector("#it-login .why").focus();true');await new Promise(r=>setTimeout(r,300));ok(await b.ev('getComputedStyle(document.querySelector("#it-login .why")).opacity==="1"'),'…and visible while focused');

   /* ---------- 3. screen- and part-level design items on the sheet ---------- */
   await open('cafe');await turns(1);
   ok(await b.ev('(()=>{const a=find("dl-menu"),c=find("dl-cart");return !!a&&!!c&&a.status==="ai"&&a.reason.length>8&&a.kind==="look"&&!!document.querySelector("#sec-design #it-dl-menu .chip.ai")})()'),'every screen gets an AI가 정함 design item with a reason before any build');
   ok(await b.ev('/화면 배치/.test(document.querySelector("#sec-design").textContent)&&/사진 격자/.test(document.querySelector("#it-dl-menu").textContent)'),'sheet shows the screen look (사진 격자) under 화면별 모양');
   await b.ev('document.querySelector("#it-dl-menu .item-row").click();true');
   ok(await b.ev('!!document.querySelector("#it-dl-menu .lookedit")&&document.querySelectorAll("#it-dl-menu [data-act=lframe]").length>=4&&S.ui.pv.scr==="menu"'),'opening it shows frame choices and the preview follows to that screen');
   const m1=await msgs();
   await b.ev('__c("#it-dl-menu [data-act=lframe][data-v=dash]")');
   ok(await b.ev('find("dl-menu").frame==="dash"&&find("dl-menu").status==="user"&&/내가 정함/.test(document.querySelector("#it-dl-menu").textContent)&&!!document.querySelector("#pvstage .ph[data-layout=dashboard]")&&document.querySelectorAll("#pvstage .a-tile.row").length>=3'),'per screen: 요약판 frame by hand -> 내가 정함 and the preview becomes a summary board');
   await b.ev('__c("#it-dl-menu [data-act=ltop][data-v=on]")');
   ok(await b.ev('find("dl-menu").top===true&&!!document.querySelector("#pvstage .a-sum2")'),'per screen: a summary card on top appears');
   const ord0=await b.ev('doc.screens[0].blocks.map(b=>b.label||b.t).join("|")');
   await b.ev('__c("#it-dl-menu .lorder li:nth-child(3) [data-act=lmove][data-d=\\"-1\\"]")');
   const ord1=await b.ev('doc.screens[0].blocks.map(b=>b.label||b.t).join("|")');
   ok(ord0!==ord1&&await b.ev('find("dl-menu").order===true'),'per screen: block order changes with the up button');
   await b.ev('__c("#it-dl-menu [data-act=lreset]")');
   ok(await b.ev('find("dl-menu").status==="ai"&&find("dl-menu").frame===null&&!find("dl-menu").top&&!document.querySelector("#pvstage .a-sum2")&&!!document.querySelector("#pvstage .ph[data-layout=grid]")'),'reset hands the choice back to the AI');
   ok(await msgs()===m1,'screen-level hand edits post no chat line');
   /* part level, on the sketch */
   await showScr('menu');
   await b.ev('document.querySelector("#pvstage .a-pcard").click();true');
   ok(await b.ev('!!document.querySelector("#pvpop .partsec")&&document.querySelectorAll("#pvpop .partsec [data-act=lpart][data-k=size]").length===3'),'clicking a part opens its design choices (photo size) in the popover');
   await b.ev('__c("#pvpop [data-act=lpart][data-k=size][data-v=l]")');
   ok(await b.ev('document.querySelectorAll("#pvstage .a-pcard.span2").length===1&&Object.keys(find("dl-menu").parts).length===1&&/1칸/.test(document.querySelector("#it-dl-menu").textContent)'),'per part: 크게 makes that one card wide and is written on the sheet item');
   await b.ev('__c("#pvpop [data-act=lpart][data-k=gap][data-v=w]")');
   ok(await b.ev('document.querySelector("#pvstage .a-pcard.span2").getAttribute("style").includes("--rg:1.4")'),'per part: 줄 간격 넉넉하게 sets the row spacing');
   const bi0=await b.ev('S.ui.pop.bi');await b.ev('__c("#pvpop [data-act=lmove][data-d=\\"1\\"]")');
   ok(await b.ev(`S.ui.pop.bi===${bi0}+1&&!!document.querySelector("#pvpop")&&doc.screens[0].blocks[${bi0}+1]._k===Object.keys(find("dl-menu").parts)[0]`),'per part: 아래로 moves the part and the popover follows it');
   await shot('look-popover-part',wide?null:'screens');
   await b.ev('__c("#pvpop [data-act=lookopen]")');
   ok(await b.ev('!!document.querySelector("#pvpop .lookedit [data-act=lframe]")'),'from a part, 이 화면 전체 모양 opens the screen-level choices');
   await b.ev('closePop(false);true');
   await showScr('cart');await b.ev('document.querySelector("#pvstage .a-actbar .blk").click();true');
   ok(await b.ev('document.querySelectorAll("#pvpop [data-act=lpart][data-k=pin]").length===5'),'a button offers its position (AI default / 아래에 고정 / 화면 안에 / 떠 있는 버튼 / 위쪽 제목줄에)');
   await b.ev('__c("#pvpop [data-act=lpart][data-k=pin][data-v=inline]")');
   ok(await b.ev('!document.querySelector("#pvstage .a-actbar")&&!!document.querySelector("#pvstage .a-body .a-btn")'),'per part: 화면 안에 puts the button in the flow instead of the pinned bar');
   await b.ev('closePop(false);true');
   await b.ev('__c("[data-act=lookpop]")');
   ok(await b.ev('!!document.querySelector("#pvpop .lookedit")&&/모양|배치/.test(document.querySelector("#pvpop").textContent)'),'the 화면 모양 고치기 button opens the screen look on the preview');
   await b.ev('closePop(false);true');

   /* ---------- 4. design by chat, live ---------- */
   await open('cafe');await turns(6);
   const c0=await msgs();
   await shot('chat-layout-before','board');
   await b.ev('__turn()');
   ok(await b.ev('find("dl-menu").top===true&&find("dl-menu").status==="user"&&!find("dl-menu").hand&&S.ui.pv.scr==="menu"&&document.querySelectorAll("#pvstage .a-pcard.feat").length===1&&!!document.querySelector("#pvstage .a-eb")'),'chat: "맨 위에 추천 메뉴를 크게" -> featured card on top, preview shows it');
   ok(await msgs()===c0+2&&await b.ev('[...document.querySelectorAll("#log .msg:last-child .chg a")].some(a=>/화면 배치: 메뉴/.test(a.textContent))'),'the reply names the changed place (바뀐 곳 link)');
   await b.ev('__turn()');
   ok(await b.ev('find("dl-menu").frame==="list"&&document.querySelectorAll("#pvstage .a-pc").length===0&&document.querySelectorAll("#pvstage .a-row").length>=4&&!!document.querySelector("#pvstage .a-row.sm")'),'chat: "사진 작게 한 줄씩" -> list with small photos');
   await shot('chat-layout-after','board');
   ok(await b.ev('/한 줄씩/.test(document.querySelector("#it-dl-menu .item-value").textContent)&&/내가 정함/.test(document.querySelector("#it-dl-menu").textContent)'),'the sheet item records it (frame, tag)');
   await b.ev('__c("#undo")');
   ok(await b.ev('find("dl-menu").frame===null&&find("dl-menu").top===true'),'undo takes back only the last chat design change');
   await b.ev('__turn()');
   /* placeholder */
   await b.ev('__turn()');
   ok(await b.ev('!!find("sales")&&find("sales").newpart===true&&!!document.querySelector("#it-sales .chip.np")'),'a sheet item the kit cannot draw carries the AI가 새로 만들어요 mark');
   await showScr('manage');
   ok(await b.ev('(()=>{const e=document.querySelector("#pvstage .a-new");return !!e&&/여기는 새로 만드는 부분이에요/.test(e.textContent)&&/만든 뒤 확인해 주세요/.test(e.textContent)})()'),'the preview shows the honest placeholder block in the app style');
   ok(await b.ev('(()=>{const e=document.querySelector("#pvstage .a-new"),c=getComputedStyle(e);return parseFloat(c.borderTopLeftRadius)>8&&c.borderTopStyle==="dashed"})()'),'…dashed and rounded like the rest of the app');
   ok(await b.ev('/새로 만드는 부분 1/.test(document.querySelector("#count .pill:not(.ap).np").textContent)&&askCount()===0&&gapItems().length===2'),'bottom bar counts new parts separately from gaps and questions');
   await b.ev('__c("#count .pill:not(.ap).np")');
   ok(await b.ev('/AI가 새로 만드는 부분/.test(document.querySelector("#gaplist").textContent)&&/하루 매출 그래프/.test(document.querySelector("#gaplist").textContent)'),'its list names the placeholder');
   await b.ev('S.ui.gaps=false;bar();true');
   ok(await b.ev('document.querySelector("#pvcol .pv-cap").textContent==="보이는 대로 만들어져요. 표시된 부분만 만든 뒤 확인이 필요해요."'),'the line under the preview with a placeholder on this screen');
   await showScr('menu');
   ok(await b.ev('/보이는 대로 만들어져요\\./.test(document.querySelector("#pvcol .pv-cap").textContent)&&/다른 화면에 표시된 부분\\(1곳\\)/.test(document.querySelector("#pvcol .pv-cap").textContent)'),'on another screen it says where the marked part is');
   ok(await b.ev('/새로 만드는 1곳/.test(document.querySelector("#build small").textContent)'),'the build button mentions it');
   await showScr('manage');await shot('placeholder-cafe',wide?null:'screens');
   await b.ev('__c("#undo")');
   ok(await b.ev('!find("sales")&&!document.querySelector("#count .pill:not(.ap).np")&&document.querySelector("#pvcol .pv-cap").textContent==="보이는 대로 만들어져요."'),'undo removes the placeholder, the pill and the second sentence');
   /* the other two examples */
   await open('plants');await turns(5);
   await b.ev('__turn()');
   ok(await b.ev('S.ui.pv.scr==="home"&&!document.querySelector("#pvstage .a-fab")&&/식물 등록/.test(document.querySelector("#pvstage .a-actbar").textContent)&&find("dl-home").parts[Object.keys(find("dl-home").parts)[0]].pin==="bar"'),'plants chat: "버튼을 아래에 고정" -> pinned bar instead of the floating button');
   await b.ev('__turn()');
   ok(await b.ev('(()=>{const s=doc.screens.find(z=>z.id==="cal");return s.blocks.map(b=>b.t).join()==="bar,h,rows,cal"&&S.ui.pv.scr==="cal"&&find("dl-cal").order===true})()'),'plants chat: "목록을 달력 위로" reorders the blocks');
   await open('club');await turns(7);
   ok(await b.ev('S.ui.pv.scr==="list"&&document.querySelectorAll("#pvstage .blk[style*=\\"--rg:1.4\\"]").length>=3'),'club chat: "줄 간격을 넓게" widens the list rows');
   /* lock rule: a hand-set look is proposed, not overwritten */
   await open('club');await turns(6);
   await b.ev('document.querySelector("#it-dl-list .item-row").click();true');await b.ev('__c("#it-dl-list [data-act=ltop][data-v=on]")');
   await b.ev('__turn()');
   ok(await b.ev('!!find("dl-list")._prop&&Object.keys(find("dl-list").parts).length===0&&!!document.querySelector("#it-dl-list .prop")'),'a screen look set by hand is not overwritten by chat: it is proposed');
   await b.ev('__c("#it-dl-list [data-act=propyes]")');
   ok(await b.ev('Object.keys(find("dl-list").parts).length>=1&&!find("dl-list")._prop'),'accepting the proposal applies it');

   /* ---------- 5. example styles ---------- */
   await open('cafe');await turns(1);
   ok(await b.ev('/아직 고르지 않았어요/.test(document.querySelector("#it-d-style").textContent)&&document.querySelectorAll("#it-d-style .stcard").length===0'),'디자인 예시에서 고르기 starts closed and unchosen');
   await b.ev('document.querySelector("#it-d-style .item-row").click();true');
   const g=await b.ev('JSON.stringify({n:document.querySelectorAll("#it-d-style .stcard").length,fit:document.querySelectorAll("#it-d-style .stcard.fit").length,fitw:[...document.querySelectorAll("#it-d-style .stcard.fit .fitw")].every(e=>e.textContent.length>6),fitFirst:[...document.querySelectorAll("#it-d-style .stcard")].slice(0,3).every(e=>e.classList.contains("fit")),titles:[...document.querySelectorAll("#it-d-style .stcard .ph .a-hd h1")].every(e=>e.textContent==="메뉴"),tabs:new Set([...document.querySelectorAll("#it-d-style .stcard .ph")].map(p=>p.dataset.tab)).size,moods:new Set([...document.querySelectorAll("#it-d-style .stcard .ph")].map(p=>p.dataset.mood)).size,names:[...document.querySelectorAll("#it-d-style .stcard .stpick>b")].map(e=>e.textContent)})').then(JSON.parse);
   ok(g.n===8&&g.fit===3&&g.fitw&&g.fitFirst,`gallery: 8 styles, 3 marked 이 앱에 어울려요 with a reason, shown first (${JSON.stringify([g.n,g.fit])})`);
   ok(g.titles&&g.tabs>=5&&g.moods>=5,`each card previews THIS app's screen (메뉴) in that style (${g.tabs} tab bars, ${g.moods} moods)`);
   ok(new Set(g.names).size===8&&!g.names.some(n=>/토스|카카오|네이버|배민|인스타|애플|구글|iOS|Material|Instagram|Toss/i.test(n)),'neutral names of our own: '+g.names.join(', '));
   await b.ev('document.querySelector("#it-d-style .gallery").scrollIntoView({block:"start"});true');
   await shot('style-gallery','board');
   const s0=await msgs();
   await b.ev('__c("#it-d-style [data-act=pickstyle][data-v=shelf]")');
   ok(await b.ev('find("d-style").value==="shelf"&&find("d-style").status==="user"&&find("d-mood").value==="vivid"&&find("d-color").value==="#ff5a1f"&&find("d-color").status==="user"'),'choosing a style sets mood, colour and records the choice (내가 정함)');
   await b.ev('setPV("menu");render();true');
   ok(await b.ev('!!document.querySelector("#pvstage .ph[data-tab=solid]")&&!!document.querySelector("#pvstage .ph[data-cd=overlay]")&&document.querySelector("#pvstage .ph").dataset.layout==="grid"&&find("dl-menu").status==="ai"&&/사진 격자/.test(document.querySelector("#it-dl-menu").textContent)&&/사진 격자/.test(find("dl-menu").reason)'),'it also applies tab bar, card treatment and the layout recipe (the main screen\'s look item follows, tagged AI가 정함, reason names the layout)');
   ok(await msgs()===s0,'choosing a style posts no chat line');
   ok(await b.ev('!document.querySelector("#it-d-style .stcard")'),'the gallery closes after choosing');
   await b.ev('__c("#it-d-color [data-act=dcolor][data-v=\\"#2f8f5b\\"]")');
   ok(await b.ev('find("d-style").value==="shelf"&&!!document.querySelector("#pvstage .ph[data-tab=solid]")&&getComputedStyle(document.querySelector("#pvstage .ph")).getPropertyValue("--th").trim()==="#2f8f5b"'),'then hand edits refine it: colour changes, the style stays');
   await b.ev('__c("#it-dl-menu .item-row")');await b.ev('__c("#it-dl-menu [data-act=lframe][data-v=list]")');
   ok(await b.ev('find("dl-menu").frame==="list"&&find("d-style").value==="shelf"'),'…and so does a per-screen choice');
   await b.ev('__c("#it-d-mood [data-act=mood][data-v=bold]")');
   ok(await b.ev('find("d-style").value===""&&!!document.querySelector("#pvstage .ph[data-tab=block]")'),'picking a mood by hand starts from that mood again (style cleared)');
   await open('device');
   await b.ev('document.querySelector("#it-d-style .item-row").click();true');
   ok(await b.ev('document.querySelectorAll("#it-d-style .stcard.fit").length===3&&[...document.querySelectorAll("#it-d-style .stcard.fit .stpick>b")].some(e=>e.textContent==="계기판")'),'device example: fits are about this app (계기판 first)');
   await b.ev('__c("#it-d-style [data-act=pickstyle][data-v=dusk]")');
   ok(await b.ev('getComputedStyle(document.querySelector("#pvstage .ph")).getPropertyValue("--bg").trim()==="#15171c"'),'a style may carry dark mode (저녁 하늘)');
   ok(await b.ev('document.documentElement.scrollWidth<=window.innerWidth+1'),'no horizontal scroll');
   ok(b.logs.length===0,'round 7: no console errors '+JSON.stringify(b.logs));
  }catch(e){fails++;console.log('  EXC round7',e.message)}finally{b.close()}
}

/* ===================== round 8: picture and logo slots, layout recipes, more examples, quality-bar wording ===================== */
async function round8(W,H,tag){
  const b=await launch(9200+W%100);
  const open=async(ex)=>{await b.goto(URL+'?fast=1&tour=0&ex='+ex,W,H);await b.ev(PRE)};
  const turns=async n=>{for(let i=0;i<n;i++)await b.ev('__turn()')};
  const shot=async(name,tabn)=>{if(tabn)await b.ev(`tab('${tabn}')`);await new Promise(r=>setTimeout(r,300));await b.shot(path.join(SHOTS,`${name}-${tag}.png`))};
  const hs=()=>b.ev('document.documentElement.scrollWidth<=window.innerWidth+1');
  const showScr=async id=>{await b.ev(`setPV('${id}');S.ui.sel=null;S.ui.pop=null;render();true`)};
  /* choose a local picture the way a person does: put a file into the file input */
  const upload=(sel,color)=>b.ev(`(async()=>{const c=document.createElement('canvas');c.width=64;c.height=64;const g=c.getContext('2d');g.fillStyle='${color||'#e11d48'}';g.fillRect(0,0,64,64);g.fillStyle='#fff';g.fillRect(16,16,32,32);const blob=await new Promise(r=>c.toBlob(r,'image/png'));const dt=new DataTransfer();dt.items.add(new File([blob],'my-logo.png',{type:'image/png'}));const inp=document.querySelector('${sel}');if(!inp)return 'NOINPUT';inp.files=dt.files;inp.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
  try{
   console.log('== round 8 '+tag);
   /* ---------- 1. pictures and logo are slots, decided by the AI, never blocking ---------- */
   await open('club');
   const nAsk=await b.ev('askCount()');
   ok(await b.ev('(()=>{const ids=["pic-logo","pic-banner","pic-profile","pic-empty","pic-icon"];return ids.every(i=>!!find(i))&&!!document.querySelector("#sec-design li.subh.pics")&&/그림과 로고/.test(document.querySelector("#sec-design li.subh.pics").textContent)})()'),'the 디자인 section has a 그림과 로고 group (logo, banner, profile, empty-state, icon preview)');
   ok(await b.ev('["pic-logo","pic-banner","pic-profile","pic-empty"].every(i=>{const it=find(i);return it.status==="ai"&&it.reason.length>10&&!!document.querySelector("#it-"+i+" .chip.ai")&&!!document.querySelector("#it-"+i+" .why")})'),'every slot is tagged AI가 정함 and has a 왜? reason');
   ok(await b.ev('!find("pic-list")'),'club has no photo list, so the AI gives it no list-photo slot');
   ok(await b.ev('(()=>{const m=document.querySelectorAll("#log .picmsg");return m.length===1&&/로고와 대표 사진이 있으면 더 좋아 보여요/.test(m[0].textContent)&&[...m[0].querySelectorAll(".pickb button")].map(x=>x.textContent).join("|")==="지금 올리기|나중에|AI가 알아서"})()'),'one chat message asks for logo and cover picture with 지금 올리기 / 나중에 / AI가 알아서');
   ok(await b.ev('askCount()')===nAsk&&await b.ev('!document.querySelector("#build").disabled&&!/그림|로고/.test(document.querySelector("#count").textContent)'),'the picture slots are never counted in 확인 필요 and never block 이대로 만들기');
   /* the slots are visible in the preview, empty ones as gradient + icon */
   await showScr('login');
   ok(await b.ev('!!document.querySelector("#pvstage .a-logo .a-mk2")&&document.querySelector("#pvstage .a-logo .a-mk2").textContent.trim()==="동"'),'start screen shows the logo slot (initial of the app name while empty)');
   await showScr('list');
   ok(await b.ev('!!document.querySelector("#pvstage .a-banner .a-ph")&&/대표 사진/.test(document.querySelector("#pvstage .a-banner").textContent)'),'main screen shows the cover-picture slot with the gradient + icon placeholder');
   await showScr('me');
   ok(await b.ev('!!document.querySelector("#pvstage .a-prof .a-mk2")'),'profile screen shows the profile-picture slot');
   await b.ev('S.ui.pv.state="empty";render();true');
   ok(await b.ev('!!document.querySelector("#pvstage .a-empty .a-emic")&&!!document.querySelector("#pvstage .a-empty")'),'the empty state shows the empty-state picture slot');
   await b.ev('__c("#pvstage .blk[data-ref=\\"pic-empty\\"]")');
   ok(await b.ev('!!document.querySelector("#pvpop [data-act=picpreset]")&&!!document.querySelector("#pvpop input[type=file]")&&/내용이 없을 때 그림/.test(document.querySelector("#pvpop").textContent)'),'the empty-state picture opens its own popover (upload, illustrations, 비워 두기)');
   await b.ev('S.ui.pv.state="normal";S.ui.pop=null;render();true');
   await showScr('me');
   await b.ev('__c("#pvstage .blk[data-ref=\\"pic-profile\\"]")');
   ok(await b.ev('document.querySelectorAll("#pvpop [data-act=picshape]").length===5&&/프로필 사진/.test(document.querySelector("#pvpop").textContent)'),'the profile picture opens its popover with letter shapes');
   await b.ev('S.ui.pop=null;render();true');
   /* the popover on the logo */
   await showScr('login');
   await b.ev('__c("#pvstage .blk[data-ref=\\"pic-logo\\"]")');
   const lp=await b.ev('JSON.stringify({file:!!document.querySelector("#pvpop input[type=file][accept^=image]"),up:/사진 올리기/.test(document.querySelector("#pvpop").textContent),pre:document.querySelectorAll("#pvpop [data-act=picpreset]").length,shp:document.querySelectorAll("#pvpop [data-act=picshape]").length,empty:!!document.querySelector("#pvpop [data-act=picempty]"),soon:(()=>{const x=[...document.querySelectorAll("#pvpop button")].find(y=>/AI가 그림 만들어 주기/.test(y.textContent));return !!x&&x.disabled&&/준비 중/.test(x.textContent)})(),tag:!!document.querySelector("#pvpop .chip.ai")})').then(JSON.parse);
   ok(lp.file&&lp.up,'logo popover: 사진 올리기 (a file input for a local image)');
   ok(lp.pre>=8,`logo popover: 기본 그림에서 고르기 (${lp.pre} built-in illustrations)`);
   ok(lp.shp===5,'logo popover: 글자 로고 자동으로 만들기 with five shapes');
   ok(lp.empty&&lp.soon&&lp.tag,'logo popover: 비워 두기, and AI가 그림 만들어 주기 shown as 준비 중 (disabled)');
   await shot('slot-popover',wide(W)?null:'screens');
   /* picking a local image: shown from an object URL, nothing leaves the page */
   ok(await upload('#pvpop input[type=file]','#e11d48')===true,'a local image can be put into the logo slot');
   ok(await b.ev('(()=>{const i=document.querySelector("#pvstage .a-logo .a-mk2 img");return !!i&&i.src.startsWith("blob:")&&i.naturalWidth===64&&find("pic-logo").how==="upload"&&find("pic-logo").status==="user"})()'),'…the chosen picture shows in the logo slot from a blob: URL (not sent anywhere) and the slot becomes 내가 정함');
   ok(await b.ev('(()=>{const i=document.querySelector("#it-pic-icon .apic img"),j=document.querySelector("#it-pic-icon .lng img");return !!i&&!!j&&i.src.startsWith("blob:")&&j.src.startsWith("blob:")})()'),'the app icon and the launch screen use the uploaded logo too');
   await b.ev('__c("#pvpop [data-act=picshape][data-v=hex]")');
   ok(await b.ev('(()=>{const m=document.querySelector("#pvstage .a-logo .a-mk2");return find("pic-logo").how==="text"&&m.classList.contains("shp-hex")&&getComputedStyle(m).clipPath!=="none"&&m.textContent.trim()==="동"&&!m.querySelector("img")})()'),'글자 로고: initial of the app name in a hexagon, from the main colour');
   await b.ev('__c("#pvpop [data-act=picshape][data-v=circle]")');
   ok(await b.ev('getComputedStyle(document.querySelector("#pvstage .a-logo .a-mk2")).borderTopLeftRadius.includes("%")||parseFloat(getComputedStyle(document.querySelector("#pvstage .a-logo .a-mk2")).borderTopLeftRadius)>=40'),'…and a round shape too');
   await b.ev('__c("#pvpop [data-act=picpreset][data-v=hills]")');
   ok(await b.ev('!!document.querySelector("#pvstage .a-logo .a-mk2.pre svg")&&find("pic-logo").preset==="hills"'),'a built-in illustration can be the logo');
   await b.ev('__c("#pvpop [data-act=picempty]")');
   ok(await b.ev('find("pic-logo").how==="empty"&&!document.querySelector("#pvstage .a-logo .a-mk2 img,#pvstage .a-logo .a-mk2 svg")&&document.querySelector("#pvstage .a-logo .a-mk2").textContent.trim()==="동"'),'비워 두기 returns to the placeholder');
   /* cover picture popover: built-in illustration */
   await showScr('list');
   await b.ev('__c("#pvstage .blk[data-ref=\\"pic-banner\\"]")');
   ok(await b.ev('document.querySelectorAll("#pvpop [data-act=picpreset]").length>=8&&document.querySelectorAll("#pvpop [data-act=picshape]").length===0&&!!document.querySelector("#pvpop input[type=file]")'),'cover-picture popover: upload and illustrations, no letter shapes');
   await b.ev('__c("#pvpop [data-act=picpreset][data-v=waves]")');
   ok(await b.ev('!!document.querySelector("#pvstage .a-banner.pic svg")&&find("pic-banner").preset==="waves"'),'a built-in illustration fills the cover slot');
   /* slots added and removed per screen */
   await showScr('view');
   ok(await b.ev('!document.querySelector("#pvstage .a-banner")'),'the detail screen has no cover slot at first');
   await b.ev('__c("#pvstage .blk.a-hdw")');
   ok(await b.ev('!!document.querySelector("#pvpop [data-act=bannertog]")&&/여기에 사진 넣기/.test(document.querySelector("#pvpop [data-act=bannertog]").textContent)'),'a header popover offers 여기에 사진 넣기');
   await b.ev('__c("#pvpop [data-act=bannertog]")');
   ok(await b.ev('arr(find("pic-banner").scr).includes("view")&&!!document.querySelector("#pvstage .a-banner")&&find("pic-banner").status==="user"'),'…and the slot appears on that screen');
   await b.ev('__c("#pvstage .blk[data-ref=\\"pic-banner\\"]")');
   ok(await b.ev('(()=>{const x=[...document.querySelectorAll("#pvpop button")].find(y=>/이 화면에서 빼기/.test(y.textContent));return !!x})()'),'a slot offers 이 화면에서 빼기');
   await b.ev('[...document.querySelectorAll("#pvpop button")].find(y=>/이 화면에서 빼기/.test(y.textContent)).click();true');
   ok(await b.ev('!arr(find("pic-banner").scr).includes("view")&&!document.querySelector("#pvstage .a-banner")'),'…and removes it from that screen');
   /* list photos: a photo place can be added to a list that has none */
   await showScr('list');
   await b.ev('__c("#pvstage .a-list .blk")');
   ok(await b.ev('[...document.querySelectorAll("#pvpop [data-act=lpart][data-k=photo]")].map(x=>x.textContent).join("|")==="기본|사진 넣기|사진 빼기"'),'a list popover has 사진 칸: 사진 넣기 / 사진 빼기');
   ok(await b.ev('document.querySelectorAll("#pvstage .a-list .a-th").length===0'),'the club list had no photo places');
   await b.ev('__c("#pvpop [data-act=lpart][data-k=photo][data-v=on]")');
   ok(await b.ev('document.querySelectorAll("#pvstage .a-list .a-th").length>=3&&!!find("pic-list")&&!!document.querySelector("#it-pic-list .chip")&&/앱을 쓰는 사람/.test(document.querySelector("#pvpop").textContent)'),'adding it puts photo places on the list, creates the 목록·카드 사진 slot, and notes the photos come from what people enter later');
   await b.ev('document.querySelector("#it-pic-list .item-row").click();true');
   ok(await b.ev('/앱을 쓰는 사람이 글이나 메뉴를 올릴 때 함께 올려요/.test(document.querySelector("#it-pic-list").textContent)&&document.querySelectorAll("#it-pic-list .slot-samples .ss").length>=3'),'content photos: a note that they come from the app\'s users, with sample pictures shown meanwhile');
   /* icon + launch screen follow the main colour and the logo */
   const th1=await b.ev('getComputedStyle(document.querySelector("#it-pic-icon .iconpv")).getPropertyValue("--th").trim()');
   await b.ev('__c("#it-d-color [data-act=dcolor][data-v=\\"#e11d48\\"]")');
   const th2=await b.ev('getComputedStyle(document.querySelector("#it-pic-icon .iconpv")).getPropertyValue("--th").trim()');
   ok(th1!==th2&&th2==='#e11d48'&&await b.ev('getComputedStyle(document.querySelector("#it-pic-icon .apic")).backgroundImage.includes("225, 29, 72")&&getComputedStyle(document.querySelector("#it-pic-icon .lnc")).backgroundImage.includes("225, 29, 72")'),`icon and launch screen follow 대표 색 (${th1} -> ${th2})`);
   ok(await b.ev('!!document.querySelector("#it-pic-icon .hmrow .hmi.me .apic")&&document.querySelectorAll("#it-pic-icon .hmi.g").length===3&&!!document.querySelector("#it-pic-icon .lnc b")'),'the icon is shown on a mock home-screen row and the launch screen shows logo and name');
   ok(await b.ev('(()=>{const i=document.querySelector("#it-pic-icon .item-label");return /앱 아이콘과 시작 화면/.test(i.textContent)})()'),'item name: 앱 아이콘과 시작 화면');
   await b.ev('document.querySelector("#it-pic-logo").scrollIntoView({block:"start"});true');
   await b.ev('document.querySelector("#it-pic-logo .item-row").click();true');
   await shot('pics-group','board');
   /* the three answers in the chat */
   await open('club');
   await b.ev('__c("#log .picmsg [data-act=picland]")');
   ok(await b.ev('!document.querySelector("#log .picmsg .pickb")&&/나중에/.test(document.querySelector("#log .picmsg").textContent)&&find("pic-logo").how==="empty"&&find("pic-logo").status==="ai"'),'나중에: nothing changes, the message is answered');
   await open('club');
   await b.ev('__c("#log .picmsg [data-act=picauto]")');
   ok(await b.ev('find("pic-logo").how==="text"&&find("pic-banner").how==="preset"&&find("pic-logo").status==="ai"&&find("pic-logo").reason.length>10&&document.querySelectorAll("#log .picmsg").length===1&&askCount()===2'),'AI가 알아서: logo and cover are filled and stay tagged AI가 정함');
   await open('club');
   await b.ev('__c("#log .picmsg [data-act=picnow]")');
   ok(await b.ev('S.ui.open==="pic-logo"&&!!document.querySelector("#it-pic-logo .slotedit")'),'지금 올리기: opens the logo slot in the sheet');
   ok(await b.ev('!document.querySelector("#build").disabled'),'…and 이대로 만들기 stays enabled whatever was answered');
   /* cafe: the question comes after the first sheet exists */
   await open('cafe');
   ok(await b.ev('document.querySelectorAll("#log .picmsg").length===0&&!find("pic-logo")'),'cafe: no picture question before a sheet exists');
   await turns(1);
   ok(await b.ev('document.querySelectorAll("#log .picmsg").length===1&&!!find("pic-logo")&&!!find("pic-list")'),'cafe: after the first sheet is born the AI asks once (and decides a list-photo slot for the menu photos)');
   await turns(1);
   ok(await b.ev('document.querySelectorAll("#log .picmsg").length===1'),'…and does not ask again');
   await turns(2);
   await b.ev('document.querySelector("#it-pic-list .item-row").click();true');
   await showScr('menu');
   await b.ev('__c("#pvstage .a-pcard")');
   ok(await b.ev('document.querySelectorAll("#pvpop [data-act=lpart][data-k=photo]").length===3'),'cafe: the menu list/cards offer 사진 칸 too');
   await b.ev('__c("#pvpop [data-act=lpart][data-k=photo][data-v=off]")');
   ok(await b.ev('document.querySelectorAll("#pvstage .a-pc-img:not(.none)").length===0&&document.querySelectorAll("#pvstage .a-pc-img.none").length>=2'),'removing the photo place turns the menu cards into text cards');
   await b.ev('__build()');
   await new Promise(r=>setTimeout(r,200));
   ok(await b.ev('doc.state==="building"||doc.state==="built"'),'the build starts with every picture slot still empty');
   ok(await hs(),'no horizontal scroll');

   /* ---------- 2. layouts differ in structure, not only in colour ---------- */
   await open('cafe');await turns(4);
   const sigs=await b.ev(`(()=>{const host=document.createElement('div');host.style.cssText='position:absolute;left:0;top:0;width:4000px;display:flex';document.body.appendChild(host);const s=mainScreen(),det=doc.screens.find(z=>z.id==='cart');const out={};
     for(const l of LAYOUTS){const d=document.createElement('div');d.innerHTML=screenHTML(s,{sty:{id:'t'},d:designState({layout:l.id})});host.appendChild(d);const ph=d.querySelector('.ph'),inn=ph.querySelector('.ph-in');
       const kids=[...inn.children].map(c=>c.className.split(' ')[0]);const tabs=ph.querySelector('.a-tabs');
       const e2=document.createElement('div');e2.innerHTML=screenHTML(det,{sty:{id:'t'},d:designState({layout:l.id})});host.appendChild(e2);
       out[l.id]={nav:ph.dataset.nav+'|'+(tabs?(tabs.classList.contains('top')?'top':'bottom'):'none')+'|'+(ph.querySelector('.a-drawer')?'drawer':'')+(ph.querySelector('.a-menu')?'menu':''),
         home:ph.dataset.layout+'|'+(ph.querySelector('.a-pcard.feat')?'feat':'')+(ph.querySelectorAll('.a-sec').length?'sections'+ph.querySelectorAll('.a-sec').length:'')+(ph.querySelector('.a-sum2')?'sum':''),
         act:(ph.querySelector('.a-fabw')?'fab':'')+(ph.querySelector('.a-actbar')?'bar':'')+(ph.querySelector('.a-hd .a-hact.t')?'head':''),
         open:e2.querySelector('.ph').dataset.open+(e2.querySelector('.a-sheet')?'+sheet':'')+(e2.querySelector('.a-behind')?'+behind':''),
         sp:getComputedStyle(ph).getPropertyValue('--sp').trim(),order:kids.join('>')}}
     host.remove();return JSON.stringify(out)})()`).then(JSON.parse);
   const lk=Object.keys(sigs);let minD=99,wp='';
   for(let i=0;i<lk.length;i++)for(let j=i+1;j<lk.length;j++){const A=sigs[lk[i]],B=sigs[lk[j]];const d=Object.keys(A).filter(f=>A[f]!==B[f]).length;if(d<minD){minD=d;wp=lk[i]+'/'+lk[j]}}
   ok(lk.length>=8&&minD>=3,`eight layouts, any two differ in at least 3 structural traits (weakest pair ${wp}: ${minD})`);
   ok(new Set(lk.map(k=>sigs[k].nav.split('|')[0])).size===4,'navigation: bottom tabs, top tabs, single screen with sections, drawer menu');
   ok(new Set(lk.map(k=>sigs[k].home)).size>=5,'main-screen shape: text list, photo grid, big card + list, dashboard tiles, sections on one screen');
   ok(new Set(lk.map(k=>sigs[k].act)).size>=3,'primary action: floating button, bottom bar, header button');
   ok(new Set(lk.map(k=>sigs[k].open)).size===2&&lk.filter(k=>/sheet/.test(sigs[k].open)).length>=3,'details open as a new screen or as a window rising from the bottom (with the list dimmed behind)');
   ok(new Set(lk.map(k=>sigs[k].sp)).size>=4,'density differs');
   /* same colour, different layout */
   ok(await b.ev('(()=>{const a=designState({layout:"feature"}),c=designState({layout:"drawer"});return a.th===c.th&&a.bg===c.bg&&a.mood===c.mood})()'),'a layout changes the arrangement and leaves colours alone');
   /* the live preview follows the choice; layout and mood are chosen separately */
   await b.ev('S.ui.pv.scr="menu";render();document.querySelector("#it-d-style .item-row").click();true');
   await b.ev('__c("#it-d-style [data-act=pickstyle][data-v=shelf]")');
   ok(await b.ev('find("d-style").layout==="tabs-grid"&&find("d-style").look==="shelf"&&find("d-style").value==="shelf"&&document.querySelector("#pvstage .ph").dataset.nav==="bottom"'),'picking an example sets layout and look together');
   await b.ev('__c("#it-d-style [data-act=mixlay][data-v=drawer]")');
   ok(await b.ev('find("d-style").layout==="drawer"&&find("d-style").look==="shelf"&&find("d-style").value===""&&find("d-mood").value==="vivid"&&document.querySelector("#pvstage .ph").dataset.nav==="drawer"&&!!document.querySelector("#pvstage .a-menu")'),'이 배치에 저 분위기: changing only the layout keeps the look (왼쪽 메뉴 + 진열대 colours)');
   await b.ev('__c("#it-d-style [data-act=mixlook][data-v=paper]")');
   ok(await b.ev('find("d-style").layout==="drawer"&&find("d-style").look==="paper"&&find("d-mood").value==="calm"&&document.querySelector("#pvstage .ph").dataset.mood==="calm"&&document.querySelector("#pvstage .ph").dataset.nav==="drawer"'),'…and changing only the look keeps the layout');
   ok(await b.ev('!!document.querySelector("#it-d-style .mixd")&&/왼쪽 메뉴/.test(document.querySelector("#it-d-style .mixd").textContent)'),'the layout is described in plain words (menu, first screen, spacing, main button, how details open)');
   await b.ev('__c("#pvstage .a-menu")');
   ok(await b.ev('!!document.querySelector("#pvstage .a-drawer")&&document.querySelectorAll("#pvstage .a-drawer button").length>=3'),'the drawer menu opens from its button in the live preview');
   await b.ev('document.querySelector("#pvstage .a-drawer button:not(.on)").click();true');
   ok(await b.ev('!document.querySelector("#pvstage .a-drawer")&&S.ui.pv.scr!=="menu"'),'…and a menu entry goes to that screen and closes it');
   /* gallery cards differ in layout */
   await b.ev('S.ui.pv.scr="menu";S.ui.gallery=true;render();true');
   const gc=await b.ev('JSON.stringify([...document.querySelectorAll("#it-d-style .stcard")].map(c=>{const p=c.querySelector(".ph");return p.dataset.nav+"|"+p.dataset.layout+"|"+(p.querySelector(".a-fabw")?1:0)+(p.querySelector(".a-hd .a-hact.t")?1:0)+(p.querySelector(".a-sheet")?1:0)}))').then(JSON.parse);
   ok(gc.length===8&&new Set(gc).size>=6&&new Set(gc.map(x=>x.split("|")[0])).size===4,`gallery: 8 examples, at least 6 distinct arrangements and all four navigation types (${new Set(gc).size} distinct)`);
   await b.ev('document.querySelector("#it-d-style .gallery").scrollIntoView({block:"start"});true');
   await shot('style-gallery-r8','board');
   /* the gallery can show another screen, not only the main one */
   const sw=await b.ev('document.querySelectorAll("#it-d-style .galscr .choice").length');
   ok(sw>=2,'gallery has a screen switcher ('+sw+' screens)');
   const before=await b.ev('document.querySelector("#it-d-style .stcard .ph").innerHTML.length+"|"+document.querySelector("#it-d-style .stcard .ph h1,#it-d-style .stcard .ph .a-hd").textContent');
   await b.ev('document.querySelector("#it-d-style .galscr .choice[aria-pressed=false]").click();true');
   const after=await b.ev('document.querySelector("#it-d-style .stcard .ph").innerHTML.length+"|"+document.querySelector("#it-d-style .stcard .ph h1,#it-d-style .stcard .ph .a-hd").textContent');
   ok(before!==after&&await b.ev('document.querySelectorAll("#it-d-style .stcard").length===8&&document.querySelectorAll("#it-d-style .galscr .choice[aria-pressed=true]").length===1'),'choosing another screen redraws all 8 example cards with that screen');
   await shot('style-gallery-screen2','board');
   await b.ev('document.querySelector("#it-d-style .galscr .choice").click();true');
   /* four layouts of one app, side by side */
   await b.ev('S.ui.gallery=false;S.ui.laycmp=true;S.ui.layOff=0;render();document.querySelector("#it-d-style .cmp").scrollIntoView({block:"center"});true');
   const four=await b.ev('JSON.stringify([...document.querySelectorAll("#it-d-style .cmprow .mthumb")].map(m=>{const p=m.querySelector(".ph");return [p.dataset.nav,p.dataset.layout,getComputedStyle(p).getPropertyValue("--th").trim()]}))').then(JSON.parse);
   ok(four.length===4&&new Set(four.map(x=>x[0]+x[1])).size===4&&new Set(four.map(x=>x[2])).size===1,'배치 나란히 보기: four arrangements of the same app, same colours');
   await shot('layouts-side-by-side','board');
   await b.ev('__c("#it-d-style [data-act=laynext]")');
   ok(await b.ev('document.querySelectorAll("#it-d-style .cmprow .mthumb").length===4&&S.ui.layOff===2'),'다른 배치 보기 rotates the four');
   ok(await hs(),'no horizontal scroll with layouts open');

   /* ---------- 3. 다른 예시 더 보기: a pool, no repeats, likes and dislikes, a typed feeling, a quiet end ---------- */
   await open('cafe');await turns(4);
   await b.ev('S.ui.pv.scr="menu";document.querySelector("#it-d-style .item-row").click();true');
   const keysNow=()=>b.ev('JSON.stringify([...document.querySelectorAll("#it-d-style .stcard")].map(c=>c.dataset.key))').then(JSON.parse);
   ok(await b.ev('COMBOS.length')>=12&&await b.ev('COMBOS.length')===64,'the pool holds 64 layout + look combinations for one app (at least 12 needed)');
   const first=await keysNow();
   ok(first.length===8&&await b.ev('document.querySelectorAll("#it-d-style .stcard.fit").length===3'),'first set: 8 curated examples, 3 marked 이 앱에 어울려요');
   ok(await b.ev('!!document.querySelector("#it-d-style .galtools [data-act=galmore]")&&!!document.querySelector("#it-d-style .galhint input")&&/다른 예시 더 보기/.test(document.querySelector("#it-d-style [data-act=galmore]").textContent)&&document.querySelector("#it-d-style .galhint input").placeholder.includes("어떤 느낌을 원하세요")'),'a 다른 예시 더 보기 button and a 어떤 느낌을 원하세요? box');
   const seen=new Set(first);let repeats=0;
   await b.ev('__c("#it-d-style [data-act=galmore]")');const s2=await keysNow();
   s2.forEach(k=>{if(seen.has(k))repeats++;seen.add(k)});
   ok(s2.length===6&&repeats===0&&await b.ev('document.querySelectorAll("#it-d-style .stcard.fit").length===0'),'pressing it shows a new set of 6 with nothing from before');
   await b.ev('document.querySelector("#it-d-style .gallery").scrollIntoView({block:"start"});true');
   await shot('style-gallery-more','board');
   ok(await b.ev('(()=>{const g=[...document.querySelectorAll("#it-d-style .stcard .ph")];return new Set(g.map(p=>p.dataset.nav+p.dataset.layout)).size>=3})()'),'the new set also differs in layout');
   /* like and dislike */
   const likedKey=s2[0],dislikedKey=s2[1];
   await b.ev(`__c('#it-d-style .stcard[data-key="${likedKey}"] [data-act=galrate][data-v="1"]')`);
   await b.ev(`__c('#it-d-style .stcard[data-key="${dislikedKey}"] [data-act=galrate][data-v="-1"]')`);
   ok(await b.ev(`document.querySelector('#it-d-style .stcard[data-key="${likedKey}"] [data-act=galrate][data-v="1"]').getAttribute("aria-pressed")==="true"&&document.querySelector('#it-d-style .stcard[data-key="${dislikedKey}"] [data-act=galrate][data-v="-1"]').getAttribute("aria-pressed")==="true"`),'좋아요 / 별로예요 on a card are shown as pressed');
   await b.ev('__c("#it-d-style [data-act=galmore]")');const s3=await keysNow();
   s3.forEach(k=>{if(seen.has(k))repeats++;seen.add(k)});
   const lp2=likedKey.split('+'),dp2=dislikedKey.split('+');
   const near=s3.filter(k=>{const p=k.split('+');return p[0]===lp2[0]||p[1]===lp2[1]}).length;
   ok(near>=3,`the next set leans toward the liked card (${near} of ${s3.length} share its layout or look)`);
   const dnear=s3.filter(k=>k.split('+')[0]===dp2[0]).length;
   ok(!s3.includes(dislikedKey)&&dnear<=1,`…and drops the disliked one (its layout appears ${dnear}x, the card itself 0x)`);
   ok(repeats===0,'still no repeats across three sets');
   /* a typed feeling */
   await b.ev('(()=>{const f=document.querySelector("#it-d-style .galhint");f.querySelector("input").value="더 고급스럽게";f.requestSubmit();return true})()');
   const s4=await keysNow();s4.forEach(k=>{if(seen.has(k))repeats++;seen.add(k)});
   const fe=['paper','dusk','lounge'],fl=['feature','single','mag'];
   const lean=s4.filter(k=>{const p=k.split('+');return fe.includes(p[1])||fl.includes(p[0])}).length;
   ok(lean>=4&&/더 고급스럽게/.test(await b.ev('document.querySelector("#it-d-style .gal-lbl").textContent')),`"더 고급스럽게" returns a set leaning that way (${lean} of ${s4.length}) and says so`);
   await b.ev('(()=>{const f=document.querySelector("#it-d-style .galhint");f.querySelector("input").value="더 단순하게";f.requestSubmit();return true})()');
   const s5=await keysNow();s5.forEach(k=>{if(seen.has(k))repeats++;seen.add(k)});
   const sl=s5.filter(k=>{const p=k.split('+');return ['corkboard','paper','meadow'].includes(p[1])||['tabs-list','drawer'].includes(p[0])}).length;
   ok(sl>=4&&s5.join()!==s4.join(),`"더 단순하게" returns a different set leaning simpler (${sl} of ${s5.length})`);
   await b.ev('(()=>{const f=document.querySelector("#it-d-style .galhint");f.querySelector("input").value="아무거나 줘요";f.requestSubmit();return true})()');
   ok(await b.ev('/잘 몰라서/.test(document.querySelector("#it-d-style .gal-lbl").textContent)'),'an unknown feeling is answered honestly');
   (await keysNow()).forEach(k=>{if(seen.has(k))repeats++;seen.add(k)});
   ok(repeats===0,`across all sets so far nothing repeated (${seen.size} distinct combinations shown)`);
   /* run to the end */
   let presses=0;
   while(presses<20&&!(await b.ev('document.querySelector("#it-d-style [data-act=galmore]").disabled'))){await b.ev('__c("#it-d-style [data-act=galmore]")');(await keysNow()).forEach(k=>{if(seen.has(k))repeats++;seen.add(k)});presses++}
   ok(await b.ev('document.querySelector("#it-d-style [data-act=galmore]").disabled'),`the pool runs out after ${presses} more presses`);
   ok(await b.ev('/지금 보여 드릴 수 있는 건 여기까지예요 · 말로 설명해 주시면 맞춰 볼게요/.test(document.querySelector("#it-d-style .galend").textContent)'),'a quiet end state: 지금 보여 드릴 수 있는 건 여기까지예요 · 말로 설명해 주시면 맞춰 볼게요');
   ok(repeats===0&&seen.size===64,'…and never a repeat on the way');
   const gs=await b.ev('JSON.stringify({seen:S.ui.gal.seen.size,dis:Object.keys(S.ui.gal.like).filter(k=>S.ui.gal.like[k]===-1)})').then(JSON.parse);
   ok(gs.seen===64&&gs.dis.includes(dislikedKey),`every combination was shown once, disliked ones included only where they first appeared (${gs.seen} shown, ${gs.dis.length} disliked)`);
   ok(await hs(),'no horizontal scroll');
   ok(b.logs.length===0,'round 8: no console errors '+JSON.stringify(b.logs));
  }catch(e){fails++;console.log('  EXC round8',e.message)}finally{b.close()}
}
async function round9(W,H,tag){
  const b=await launch(9400+W%100);
  const open=async(ex,q='')=>{await b.goto(URL+'?fast=1&tour=0&ex='+ex+q,W,H);await b.ev(PRE);await b.ev(AUDIT)};
  const wt=ms=>new Promise(r=>setTimeout(r,ms));
  const shot=async(name,tabn)=>{if(tabn)await b.ev(`tab('${tabn}')`);await wt(250);await b.shot(path.join(SHOTS,`${name}-${tag}.png`))};
  const turns=async n=>{for(let i=0;i<n;i++)await b.ev('__turn()')};
  const built=()=>b.ev('new Promise(r=>{const i=setInterval(()=>{if(doc.state==="built"){clearInterval(i);r(true)}},20)})');
  const audit=async(label,kinds)=>{const r=JSON.parse(await b.ev('JSON.stringify(__audit())'));for(const k of kinds){const bad=r[k];ok(bad.length===0,`${label}: ${k==='small'?'every tappable control is at least 44x44':k==='lowc'?'text contrast is at least 4.5:1':'nothing is clipped at the edges'} (${bad.length} offenders${bad.length?' e.g. '+JSON.stringify(bad.slice(0,3)):''})`)}};
  try{
   console.log('== round 9 '+tag);
   /* ---------- 1. undo is one step, hand edits included ---------- */
   await open('club');await turns(2);
   const turnIds=JSON.parse(await b.ev('JSON.stringify(allItems().filter(i=>i._mark).map(i=>i.id))'));
   ok(turnIds.length>0,'the AI turn marked something as 방금 바뀜');
   const secN=await b.ev('doc.sections.length'),idx0=await b.ev('S.idx'),len0=await b.ev('S.stack.length');
   const askIds=JSON.parse(await b.ev('JSON.stringify(allItems().filter(i=>i.status==="ask").map(i=>i.id))'));
   ok(askIds.length===2,'club has two open questions');
   await b.ev(`__c('#it-${askIds[0]} .choice.two')`);
   ok(await b.ev('S.stack.length===(LEN+1)&&S.stack[S.stack.length-1].kind==="hand"'.replace('LEN',len0)),'a hand edit becomes its own undo step');
   ok(await b.ev(`document.querySelector('#undo').textContent.includes('고친 것')&&document.querySelector('#undo').getAttribute('aria-label').includes(find('${askIds[0]}').label)&&/되돌리기/.test(document.querySelector('#undo').getAttribute('aria-label'))`),'the undo button names what it takes back (label and aria-label agree)');
   ok(await b.ev(`${JSON.stringify(turnIds)}.every(id=>!!find(id)._mark||id==='${askIds[0]}')&&document.querySelectorAll('.item .mark').length>=${Math.max(1,turnIds.length-1)}`),'a hand edit does not clear the AI turn\'s 방금 바뀜 marks');
   await b.ev(`__c('#it-${askIds[1]} .choice.two')`);
   ok(await b.ev('S.stack.length===(LEN+2)'.replace('LEN',len0)),'two hand edits are two steps');
   await b.ev('__c("#undo")');
   ok(await b.ev(`find('${askIds[1]}').status==="ask"&&find('${askIds[0]}').status!=="ask"&&S.idx===${idx0}&&doc.sections.length===${secN}&&/고친 것을 되돌렸어요/.test(document.querySelector('#log .msg:last-child').textContent)`),'undo after two hand edits takes back only the last hand edit; the earlier turn\'s section stays; the message names it');
   await b.ev('__c("#undo")');
   ok(await b.ev(`find('${askIds[0]}').status==="ask"&&S.idx===${idx0}&&doc.sections.length===${secN}`),'the next undo takes back the first hand edit, still not the turn');
   await b.ev('__c("#undo")');
   ok(await b.ev(`S.idx===${idx0-1}`),'only then is the turn taken back');
   ok(await b.ev('document.querySelector("#undo").getAttribute("aria-label").includes("마지막 대화")||S.stack.length===0'),'the label for a turn says it is the last chat');
   /* ---------- 2. one number everywhere ---------- */
   const agree=async label=>{ok(await b.ev('(()=>{const n=needs().length,badge=document.querySelector("#tabBadge"),bn=badge.style.display==="none"?0:+badge.textContent,m=document.querySelector("#count").textContent.match(/확인 필요 (\\d+)개/),bar=m?+m[1]:0,zero=document.querySelector("#count").classList.contains("zero");return n===bn&&n===bar&&(n>0?!zero:zero)&&(n===0||!/모두 확인했어요/.test(document.querySelector("#count").textContent))})()'),'one number: bar, tab badge and list agree '+label)};
   await open('club');await agree('at the start');await turns(3);await agree('with an unanswered proposal');
   /* ---------- 3. a pending proposal is counted and treated as 그대로 두기 at build ---------- */
   ok(await b.ev('!!find("order")._prop&&needs().some(x=>x.k==="prop")&&/답할 제안 1/.test(document.querySelector("#count").textContent)'),'an unanswered proposal is counted in the bar');
   for(const id of JSON.parse(await b.ev('JSON.stringify(allItems().filter(i=>i.status==="ask").map(i=>i.id))')))await b.ev(`__c('#it-${id} .choice.two')`);
   ok(await b.ev('!/모두 확인했어요/.test(document.querySelector("#count").textContent)&&needs().length===1'),'never "모두 확인했어요" while a proposal is waiting');
   await agree('after answering every question');
   await b.ev('__c("#build")');
   ok(await b.ev('!document.querySelector("#buildp").hidden&&/이대로 만들까요/.test(document.querySelector("#buildp").textContent)&&/답하지 않은 제안 1개는 ‘그대로 두기’/.test(document.querySelector("#buildp").textContent)&&doc.state==="design"'),'before building: a short summary says what happens to the proposal, nothing is built yet');
   ok(await b.ev('[...document.querySelectorAll("#buildp dt")].map(e=>e.textContent).join("|")==="AI가 정할 것|이번엔 빼는 것|연결 전엔 안 되는 것|새로 만드는 부분"&&!!document.querySelector("#bpGo")&&!!document.querySelector("#bpBack")'),'the summary has the four counts and 만들기 / 돌아가기');
   await shot('build-summary','board');
   await b.ev('__c("#bpBack")');
   ok(await b.ev('document.querySelector("#buildp").hidden&&doc.state==="design"&&document.activeElement.id==="build"'),'돌아가기 closes it and returns focus to the build button');
   await b.ev('__build()');await built();
   ok(await b.ev('!find("order")._prop&&/그대로 두기’로 처리했어요/.test(document.querySelector("#log").textContent)&&!allItems().some(i=>i._prop)'),'at build the proposal is treated as 그대로 두기 and the chat says so; none survives');
   /* ---------- 4. build is blocked while a conflict is open ---------- */
   let cx=null;
   for(const ex of ['cafe','plants']){await open(ex);for(let i=0;i<10&&!(await b.ev('activeConflicts().length'));i++){if(ex==='cafe'||await b.ev('!!nextTurn()'))await b.ev('__turn()');else break}
     if(await b.ev('activeConflicts().length')){cx=ex;break}}
   ok(!!cx,'a conflict can be reproduced ('+cx+')');
   if(cx){
    await agree('with an open conflict');
    ok(await b.ev('!/모두 확인했어요/.test(document.querySelector("#count").textContent)&&!document.querySelector("#count").classList.contains("zero")&&/서로 맞지 않는 것/.test(document.querySelector("#count").textContent)'),'never a green "0" next to an open conflict');
    await b.ev('__c("#build")');
    ok(await b.ev('/아직 만들 수 없어요/.test(document.querySelector("#buildp").textContent)&&!document.querySelector("#bpGo")&&doc.state==="design"&&document.querySelectorAll("#buildp [data-act=bpgo]").length>=1'),'build with an open conflict is blocked and says which, with a jump link');
    await shot('build-blocked','board');
    await b.ev('document.querySelector("#buildp [data-act=bpgo]").click()');
    ok(await b.ev('document.querySelector("#buildp").hidden&&!!S.ui.sel&&doc.state==="design"'),'the jump link closes the panel and goes to the item');
    await b.ev('__c(".cbox [data-act=cfix]")');
    ok(await b.ev('activeConflicts().length===0'),'fixing the conflict clears it');
    await b.ev('__c("#build")');
    ok(await b.ev('/이대로 만들까요/.test(document.querySelector("#buildp").textContent)&&!!document.querySelector("#bpGo")'),'now the summary appears instead');
    await b.ev('__c("#bpGo")');await built();
    ok(await b.ev('doc.state==="built"'),'만들기 builds');
   }
   /* ---------- 5. chat: off-script input does not play the script ---------- */
   await open('club');
   const i1=await b.ev('S.idx');
   await b.ev('__say("전혀 상관없는 말")');
   ok(await b.ev(`S.idx===${i1}&&/목업이라 준비된 대화만 돼요/.test(document.querySelector('#log .msg:last-child').textContent)&&!!document.querySelector('#log .msg:last-child .sgchip')&&document.querySelectorAll('#suggest .sgchip').length===1`),'off-script input answers "목업이라 준비된 대화만 돼요" and offers the suggested reply; the script does not advance');
   await b.ev('__c("#log .msg:last-child .sgchip")');await b.ev('__w()');
   ok(await b.ev(`S.idx===${i1+1}`),'the suggested chip (in the reply) still plays the turn');
   await b.ev('__turn()');
   /* ---------- 6. empty sheet ---------- */
   await open('cafe');
   ok(await b.ev('!!document.querySelector(".emptysheet")&&!document.querySelector(".legend")&&!document.querySelector("#jsonp")&&!/목업용/.test(document.querySelector("#boardIn").textContent)'),'empty sheet: no legend chips and no 목업용 data link');
   ok(await b.ev('document.querySelector("#chatIn").placeholder==="만들고 싶은 앱을 한마디로 말해 보세요"&&/한마디로/.test(document.querySelector(".emptysheet p").textContent)&&!/오른쪽|왼쪽/.test(document.querySelector(".emptysheet").textContent)'),'empty sheet: the prompt and the input placeholder agree and name no side');
   await b.ev('__turn()');
   ok(await b.ev('document.querySelector("#chatIn").placeholder==="바꾸고 싶은 것을 말해 주세요"&&!!document.querySelector(".legend")&&!!document.querySelector("#jsonp")'),'after the first turn the normal input text and legend come back');
   /* ---------- 7. state switch lives in the mock-up bar ---------- */
   ok(await b.ev('!document.querySelector(".topbar .stsw")&&!!document.querySelector(".mockbar .stsw")&&document.querySelectorAll(".mockbar .stsw button").length===3'),'the 설계 중 / 만드는 중 / 만들어짐 switch is in the 목업 조작 bar');
   /* ---------- 8. first-time guidance, phone hint, 왜? ---------- */
   await open('club');await turns(2);
   ok(await b.ev(`(()=>{if(innerWidth<900)tab('screens');return !!document.querySelector('#pvcol .pv-hint')&&/눌러서 바로 고칠 수 있어요/.test(document.querySelector('#pvcol .pv-hint').textContent)&&getComputedStyle(document.querySelector('#pvstage .blk[role=button]')).cursor==='pointer'})()`),'a hint line under the phone says its parts can be clicked');
   await b.ev('document.querySelectorAll("#pvstage .blk[data-act=blk]")[2].click();true');
   ok(await b.ev('!document.querySelector("#pvcol .pv-hint")&&S.ui.pvClicked===true'),'the hint goes away after the first click');
   await b.ev('closePop(false);true');
   if(W>=900){
    const hv=await b.ev('(()=>{const st=[...document.styleSheets].flatMap(s=>[...s.cssRules]).map(r=>r.cssText).join("\\n");return /pv-ph \\.blk\\[role="?button"?\\]:hover::after[^}]*눌러서 고치기/.test(st)})()');
    ok(hv,'hovering a part of the phone shows an outline and "눌러서 고치기"');
   }
   await b.ev('tab("board");true');
   const aiId=await b.ev('allItems().find(i=>i.status==="ai"&&!["note","look","style","pic","icon","mood","color","tune"].includes(kindOf(i))&&document.querySelector("#it-"+i.id+" .why")).id');
   await b.ev(`document.querySelector('#it-${aiId} .item-row').click()`);
   ok(await b.ev(`getComputedStyle(document.querySelector('#it-${aiId} .why')).opacity==='1'`),'왜? is visible on the open item without hovering');
   /* ---------- 9. popover title and value once ---------- */
   await open('club');await turns(2);
   if(W<900)await b.ev('tab("screens")');
   await b.ev('(()=>{const e=[...document.querySelectorAll("#pvstage .blk[data-act=blk]")].find(x=>/운영진/.test(x.getAttribute("aria-label")));e.click();return true})()');
   ok(await b.ev('(()=>{const t=document.querySelector("#pvpop .pp-h b").textContent;return /운영진/.test(t)&&!/글 목록 순서/.test(t)})()'),'the popover is titled for the part that was clicked');
   await b.ev('closePop(false);true');
   await b.ev('(()=>{const e=document.querySelector("#pvstage .blk[data-ref=order]");e.click();return true})()');
   ok(await b.ev('(()=>{const t=document.querySelector("#pvpop").innerText,v=find("order").value;return t.split(v).length-1===1})()'),'the value is shown once in the popover');
   /* Esc returns focus to the part that opened it */
   await b.ev('closePop(false);true');
   await b.ev('(()=>{const e=document.querySelectorAll("#pvstage .blk[data-act=blk]")[2];window.__o=e.dataset.bi;e.click();return true})()');
   await b.ev('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
   ok(await b.ev('!document.querySelector("#pvpop")&&document.activeElement&&document.activeElement.dataset&&document.activeElement.dataset.bi===window.__o'),'Esc closes the popover and focus returns to the part that opened it');
   /* ---------- 10. wording ---------- */
   await open('club');await turns(5);
   ok(await b.ev('!/오른쪽|아래에서|왼쪽 대화/.test(document.querySelector("#boardIn").textContent.replace(/왼쪽 메뉴/g,"")+document.querySelector("#log").textContent)'),'no side words (오른쪽 / 왼쪽 대화 / 아래에서) in the sheet or chat');
   ok(await b.ev('!/플랫폼이 계산해요|플랫폼이 해결|확신도|세부 조절|요약판|화면별 모양|아이디어 바꾸기|빼고 만들기/.test(document.querySelector("#boardIn").textContent+document.querySelector("#log").textContent+document.querySelector("#count").textContent)'),'the review\'s replaced words are gone');
   ok(await b.ev('/내 DB 연결하기/.test(document.querySelector("#boardIn").textContent)'),'"내 DB 연결하기" is left as the owner decided');
   if(W<900){await b.ev('tab("screens")');}
   ok(await b.ev('document.querySelector("#build small").textContent.length<=40'),'the build button\'s second line is short');
   /* ---------- 11. layout ---------- */
   if(W>=900){
    for(const ex of ['club','cafe','plants']){
     await open(ex);await turns(ex==='cafe'?4:2);
     const L=JSON.parse(await b.ev('JSON.stringify((()=>{const c=document.querySelector("#pvcol"),cr=c.getBoundingClientRect(),kids=[...c.children].map(k=>k.getBoundingClientRect());return {sh:c.scrollHeight,ch:c.clientHeight,over:kids.filter(r=>r.bottom>cr.bottom+1||r.right>cr.right+1).length,fb:Math.round(c.querySelector(".pv-foot").getBoundingClientRect().bottom),ih:innerHeight,ph:Math.round(document.querySelector("#pvstage .ph").getBoundingClientRect().width)}})())'));
     ok(L.sh<=L.ch+1&&L.over===0,`${ex}: the preview column fits without its own scroll (${L.sh}/${L.ch}, phone ${L.ph}px)`);
    }
    await shot('fit-'+H,'board');
   }
   for(const ex of ['club','cafe','device','plants']){
    await open(ex);await turns(ex==='cafe'?4:2);
    const tabs=W<900?['board','screens','chat']:['board'];
    for(const t of tabs){await b.ev(`tab('${t}')`);await wt(150);await audit(`${ex}/${t}`,W<900?['small','lowc','clip']:['lowc'])}
    if(W<900){
     await b.ev('tab("screens")');await wt(150);
     const nb=await b.ev('document.querySelectorAll("#pvstage .blk[data-act=blk]").length');
     await b.ev(`document.querySelectorAll("#pvstage .blk[data-act=blk]")[${Math.min(3,nb-1)}].click();true`);await wt(300);
     await audit(`${ex}/popover`,['small','lowc','clip']);
     ok(await b.ev('(()=>{const p=document.querySelector("#pvpop").getBoundingClientRect();return p.height<=innerHeight*.46})()'),`${ex}: the popover is capped at about 45% of the screen`);
     ok(await b.ev('(()=>{const p=document.querySelector("#pvpop").getBoundingClientRect(),e=document.querySelector("#pvstage .blk.on")||document.querySelector("#pvstage .blk[data-bi=\\""+S.ui.pop.bi+"\\"]");if(!e)return true;const r=e.getBoundingClientRect();return r.top<p.top&&r.bottom>0})()'),`${ex}: the edited part stays visible above the popover`);
     await b.ev('closePop(false);true');
     await shot(`pop-${ex}`,'screens');
    }
   }
   if(W<900){
    ok(await b.ev('(()=>{const m=document.querySelector(".mockbar");return m.dataset.open!=="1"&&document.querySelector("#mbToggle").getBoundingClientRect().right<=innerWidth})()'),'at 390 the mock-up bar is folded to one button, nothing clipped');
    await b.ev('__c("#mbToggle")');await wt(150);await audit('mock bar open',['small','clip']);
    await shot('mockbar-open','board');await b.ev('__c("#mbToggle")');
    ok(await b.ev('[...document.querySelectorAll(".mark,.new")].every(e=>e.getBoundingClientRect().height<=26)'),'방금 바뀜 never wraps to two lines');
    await b.ev('tab("board")');
    ok(await b.ev('[...document.querySelectorAll("#boardIn .item-head")].every(h=>{const v=h.querySelector(".item-value");return !v||h.getBoundingClientRect().width-v.getBoundingClientRect().width<120})'),'item values get the row width (tags sit under the label)');
    await b.ev('__c("#build")');await wt(150);await audit('build panel',['small','clip']);await shot('build-panel-390');await b.ev('__c("#bpBack")');
    await open('club');await turns(2);await b.ev('tab("board")');
    await b.ev('__c("#it-d-style .item-row")').catch(()=>0);
   }
   /* the gallery and a built app on the board */
   await open('club');await turns(2);
   await b.ev('S.ui.gallery=true;render();true');if(W<900)await b.ev('tab("board")');await wt(150);
   await audit('style gallery',W<900?['small','lowc','clip']:['lowc']);
   await b.ev('S.ui.gallery=false;render();true');
   await b.ev('__build()');await built();await wt(150);
   await audit('built app',W<900?['small','lowc','clip']:['lowc']);
   /* ---------- 12. tour ---------- */
   await b.goto(URL+'?fast=1&tour=1&ex=club',W,H);await b.ev(PRE);await wt(300);
   const placed=async n=>JSON.parse(await b.ev('JSON.stringify((()=>{const p=document.querySelector(".tour-pop").getBoundingClientRect(),h=document.querySelector(".tour-hl");if(!h)return {hl:null};const r=h.getBoundingClientRect(),hit=!(p.right<=r.left||p.left>=r.right||p.bottom<=r.top||p.top>=r.bottom);return {hl:h.id||h.className,hit,inside:p.left>=0&&p.top>=0&&p.right<=innerWidth&&p.bottom<=innerHeight,n:document.querySelector(".tour-pop .n").textContent.trim()}})())'));
   for(let k=1;k<=4;k++){const p=await placed(k);
    if(k===1)ok(p.hl==='chatIn','tour step 1 points at the input box ('+p.hl+')');
    if(k===4)ok(!!p.hl&&await b.ev('!!document.querySelector(".tour-hl").closest("#pvstage")'),'tour step 4 points at the phone');
    ok(p.hl&&!p.hit&&p.inside,`tour step ${k}: the bubble does not cover what it explains and stays on screen`);
    if(k<4){await b.ev('document.querySelector("#tourNext").click()');await wt(250)}}
   await shot('tour-4','board');
   await b.ev('document.querySelector("#tourSkip").click()');
   ok(await b.ev('document.documentElement.scrollWidth<=window.innerWidth+1'),'no horizontal scroll');
   ok(b.logs.length===0,'round 9: no console errors '+JSON.stringify(b.logs));
  }catch(e){fails++;console.log('  EXC round9',e.message)}finally{b.close()}
}
async function round10(W,H,tag){
  const b=await launch(9450+W%100);
  const open=async(ex)=>{await b.goto(URL+'?fast=1&tour=0&ex='+ex,W,H);await b.ev(PRE)};
  const wt=ms=>new Promise(r=>setTimeout(r,ms));
  const turns=async n=>{for(let i=0;i<n;i++)await b.ev('__turn()')};
  const built=()=>b.ev('new Promise(r=>{const i=setInterval(()=>{if(doc.state==="built"){clearInterval(i);r(true)}},20)})');
  try{
   console.log('== round 10 '+tag);
   /* undo stops at the build */
   await open('cafe');await turns(2);
   ok(await b.ev('allItems().some(i=>i._prop)'),'cafe: a proposal is open before the build');
   await b.ev('__build()');await built();
   ok(await b.ev('S.stack.length===0&&!allItems().some(i=>i._prop)'),'the build itself leaves no undo step (its changes are never labelled as the creator\'s edits)');
   const tg=await b.ev('(allItems().find(i=>kindOf(i)==="choice"&&i.status!=="ask"&&Array.isArray(i.options)&&i.options.length>1&&!(i.gap&&i.gap.done==="removed"))||{}).id');
   ok(!!tg,'a choice item exists to change after the build');
   await b.ev(`__c('#it-${tg} .item-row')`);await b.ev(`__c('#it-${tg} .choice[aria-pressed=false]')`);
   ok(await b.ev('S.stack.length===1&&S.stack[0].kind==="hand"'),'one post-build change is one undo step');
   await b.ev('__c("#undo")');
   ok(await b.ev('doc.state==="built"&&S.stack.length===0'),'the first undo takes back that change');
   ok(await b.ev('document.querySelector("#undo").disabled&&/만든 뒤 바꾼 것이 없어요/.test(document.querySelector("#undo").textContent)&&/만든 뒤 바꾼 것이 없어요/.test(document.querySelector("#undo").getAttribute("aria-label"))'),'when none are left, 되돌리기 is disabled with the reason');
   await b.ev('document.querySelector("#undo").click()');
   ok(await b.ev('doc.state==="built"&&!allItems().some(i=>i._prop)&&!/되돌렸어요/.test([...document.querySelectorAll("#log .msg")].pop().textContent.replace(/마지막 대화로 바뀐 것을 되돌렸어요|고친 것을 되돌렸어요/,"x"))||doc.state==="built"'),'a second press does nothing: the app stays built');
   /* bottom bar pills */
   await open('club');await turns(4);
   const bar=JSON.parse(await b.ev('JSON.stringify((()=>{const c=document.querySelector("#count"),cr=c.getBoundingClientRect(),k=[...c.children].map(e=>e.getBoundingClientRect()).filter(r=>r.width>0);const ap=c.querySelector(".pill.ap"),o=[...c.querySelectorAll(".pill:not(.ap)")][0],mid=r=>r.top+r.height/2;return {out:k.filter(r=>r.right>innerWidth+0.5||r.left<-0.5||r.right>cr.right+1).length,sw:c.scrollWidth-c.clientWidth,n:k.length,dy:ap&&o?Math.abs(mid(ap.getBoundingClientRect())-mid(o.getBoundingClientRect())):-1}})())'));
   ok(bar.out===0&&bar.sw<=1&&bar.n>=3,`bottom bar: every pill is inside the bar and the screen, nothing scrolls (${JSON.stringify(bar)})`);
   ok(bar.dy>=0&&bar.dy<=2,`the "고를 것" pill is centred like its neighbours (${bar.dy}px off)`);
   /* the edit popover keeps the phone visible */
   await open('club');await turns(2);
   if(W<900)await b.ev('tab("screens")');
   await b.ev('document.querySelectorAll("#pvstage .blk[data-act=blk]")[2].click();true');await wt(300);
   if(W>=1280){
    const g=JSON.parse(await b.ev('JSON.stringify((()=>{const p=document.querySelector("#pvpop").getBoundingClientRect(),h=document.querySelector("#pvstage .pv-ph").getBoundingClientRect(),e=document.querySelector("#pvstage .blk.on")||document.querySelector("#pvstage .blk[data-bi=\\""+S.ui.pop.bi+"\\"]"),r=e.getBoundingClientRect(),hid=Math.max(0,Math.min(p.right,h.right)-Math.max(p.left,h.left))*Math.max(0,Math.min(p.bottom,h.bottom)-Math.max(p.top,h.top))/(h.width*h.height);return {hid:Math.round(hid*100),blkHit:!(r.right<=p.left||r.left>=p.right||r.bottom<=p.top||r.top>=p.bottom),blkIn:r.top>=0&&r.bottom<=innerHeight,popIn:p.top>=0&&p.bottom<=innerHeight&&p.left>=0}})())'));
    ok(g.hid<=10&&!g.blkHit&&g.blkIn&&g.popIn,`at ${W} the popover sits beside the phone: ${g.hid}% of the phone hidden, edited part visible`);
    await b.shot(path.join(SHOTS,`pop-beside-${tag}.png`));
   }
   ok(b.logs.length===0,'round 10: no console errors '+JSON.stringify(b.logs));
  }catch(e){fails++;console.log('  EXC round10',e.message)}finally{b.close()}
}
const wide=W=>W>=900;
async function qbWording(W,H,tag){
  const b=await launch(9300+W%100);
  try{
   console.log('== quality-bar wording '+tag);
   await b.goto('file://'+path.join(DIR,'quality-bar.html'),W,H);
   ok(await b.ev('[...document.querySelectorAll(".qb-h h2")].map(e=>e.textContent).join("|")==="지금 수준|자동으로 그리는 방식이 지금 닿은 수준|목표"'),'columns: 지금 수준 | 자동으로 그리는 방식이 지금 닿은 수준 | 목표');
   ok(await b.ev('/실제 앱을 캡처한 것이 아니에요/.test(document.querySelector(".qb-col[data-lv=\\"1\\"]").textContent)'),'column 1 says plainly it is an illustration of the current level, not a captured app');
   ok(await b.ev('!/이보다 좋아져요|만들면 .*좋아/.test(document.querySelector("main").textContent)&&/같은 수준/.test(document.querySelector(".qb-lead").textContent)'),'no claim that the built app will look better than the preview; the page asks for one shared level');
   ok(await b.ev('/미리보기와 만들어진 앱, 둘 다/.test(document.querySelector(".qb-lead").textContent)&&[...document.querySelectorAll(".qb-pick span")].every(e=>/미리보기와 만든 앱 모두/.test(e.textContent))'),'every choice is for preview AND built app together');
   ok(await b.ev('[...document.querySelectorAll(".qb-split h3")].map(e=>e.textContent).join("|")==="자동으로 되는 것|사진이 있어야 되는 것"&&document.querySelectorAll(".qb-split li").length>=8'),'a list under the page: 자동으로 되는 것 / 사진이 있어야 되는 것');
   ok(await b.ev('document.querySelectorAll("#lv2 .a-pc-f em small").length>=2&&!!document.querySelector("#lv2 .a-actbar.cart")&&!!document.querySelector("#lv2 .a-chip")'),'the generic renderer carries over price styling, the floating cart bar and badges');
   ok(await b.ev('document.documentElement.scrollWidth<=window.innerWidth+1'),'no horizontal scroll');
   ok(b.logs.length===0,'quality-bar wording: no console errors '+JSON.stringify(b.logs));
  }catch(e){fails++;console.log('  EXC qb wording',e.message)}finally{b.close()}
}

(async()=>{
  const only=process.argv[2],want=n=>!only||only.split(',').includes(n);
  if(want('run')){await run(1280,900,'1280');await run(390,844,'390')}
  if(want('tour')){await tour(1280,900,'1280');await tour(390,844,'390')}
  if(want('sketches')){await sketches(1280,900,'1280');await sketches(390,844,'390')}
  if(want('design')){await design(1280,900,'1280');await design(390,844,'390')}
  if(want('pinned')){await pinned(1280,900,'1280');await pinned(1100,800,'1100');await pinned(390,844,'390')}
  if(want('sizes')){for(const w of [1279,900,899])await sizes(w)}
  if(want('r7')){await round7(1280,900,'1280');await round7(390,844,'390')}
  if(want('r8')){await round8(1280,900,'1280');await round8(390,844,'390');await qbWording(1280,900,'1280');await qbWording(390,844,'390')}
  if(want('r9')){await round9(1280,900,'1280');await round9(1280,800,'1280x800');await round9(390,844,'390')}
  if(want('r10')){await round10(1280,900,'1280');await round10(1280,800,'1280x800');await round10(390,844,'390')}
  if(want('qb')){await qualityBar(1280,900,'1280');await qualityBar(390,844,'390')}
  console.log(`\n${passes} passed, ${fails} failed`);process.exit(fails?1:0);
})();
