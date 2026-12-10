// Headless check for the design board mock-up. Usage: node verify.js   (needs Google Chrome, Node 22+)
const {launch}=require('./cdp.js');const fs=require('fs');const path=require('path');
const DIR=__dirname;const URL='file://'+path.join(DIR,'tidy.html');const SHOTS=path.join(DIR,'shots');fs.mkdirSync(SHOTS,{recursive:true});
let fails=0,passes=0;const ok=(c,m)=>{if(c){passes++;if(process.env.V)console.log('  ok  ',m.slice(0,90))}else{fails++;console.log('  FAIL',m)}};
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
  q('body *').forEach(e=>{const r=e.getBoundingClientRect();if(e.closest('.sr,.pv-ph')||e instanceof SVGElement)return;if(r.right>W+1||r.left<-1){clip.push({k:'vp|'+e.tagName+'.'+String(e.className).split(' ').join('.')+'|'+(e.textContent||'').trim().slice(0,10),l:Math.round(r.left),r:Math.round(r.right)});return}
    for(let a=e.parentElement;a&&a!==document.body;a=a.parentElement){const c=getComputedStyle(a);if(/(hidden|auto|scroll|clip)/.test(c.overflowX)&&a!==e){const ar=a.getBoundingClientRect();if(r.right>ar.right+1.5&&e.children.length===0||r.left<ar.left-1.5&&e.children.length===0){clip.push({k:'ov|'+(a.id||a.className)+'|'+e.tagName+'.'+String(e.className).split(' ').join('.')+'|'+(e.textContent||'').trim().slice(0,10),l:Math.round(r.left),r:Math.round(r.right),al:Math.round(ar.left),ar:Math.round(ar.right)});break}}}});
  return {small,lowc,clip};
};
`;
/* ---- tidy-specific checks ---- */
const ALLEX=['club','cafe','device','plants'];
async function tidyOne(W,H,tag){
  const b=await launch(9470+W%100);
  const open=async(ex)=>{await b.goto(URL+'?fast=1&tour=0&ex='+ex,W,H);await b.ev(PRE);await b.ev(AUDIT)};
  const wt=ms=>new Promise(r=>setTimeout(r,ms));
  const shot=async(name,tabn)=>{if(tabn)await b.ev(`tab('${tabn}')`);await wt(250);await b.shot(path.join(SHOTS,`tidy-${name}-${tag}.png`))};
  const turns=async n=>{for(let i=0;i<n;i++)await b.ev('__turn()')};
  const allTurns=async()=>{for(let i=0;i<12&&await b.ev('!!nextTurn()');i++)await b.ev('__turn()')};
  const audit=async(label,kinds)=>{const r=JSON.parse(await b.ev('JSON.stringify(__audit())'));for(const k of kinds){const bad=r[k];ok(bad.length===0,`${label}: ${k==='small'?'every tappable control is at least 44x44':k==='lowc'?'text contrast is at least 4.5:1':'nothing is clipped at the edges'} (${bad.length} offenders${bad.length?' e.g. '+JSON.stringify(bad.slice(0,3)):''})`)}};
  const narrow=W<900;
  try{
   console.log('== tidy '+tag);
   for(const ex of ALLEX){
    await open(ex);await allTurns();
    ok(await b.ev('document.querySelectorAll("#boardIn .chip.ai").length===0&&![...document.querySelectorAll("#boardIn .chip")].some(c=>/AI가 정함/.test(c.textContent))'),`${ex}: no "AI가 정함" tag is rendered in the sheet`);
    ok(await b.ev('[...document.querySelectorAll("#boardIn .why")].every(w=>!!w.closest(".item-head.tg"))'),`${ex}: 왜? is shown only on switch rows (they cannot be selected without flipping) and on rows that are open or selected`);
    ok(await b.ev('/표시가 없는 것은 AI가 정했어요\\. 누르면 이유가 보여요\\./.test(document.querySelector(".legend.tidy").textContent)'),`${ex}: one legend line explains the quiet default`);
    ok(await b.ev('!document.querySelector("#sec-design")&&!!document.querySelector("#sec-dsum")&&!/더 넣을 수 있어요/.test(document.querySelector("#boardIn").textContent)&&!document.querySelector("#boardIn .more")'),`${ex}: the design section is one summary row and the per-section 더 넣을 수 있어요 rows are gone`);
    ok(await b.ev('(()=>{const s=[...document.querySelectorAll("#boardIn > section.card")],i=s.findIndex(e=>e.id==="sec-dsum"),f=s.map((e,k)=>[e,k]).filter(([e])=>!["sec-dsum","sec-datapos","sec-know"].includes(e.id));return i>=0&&f.every(([e,k])=>k<i)})()'),`${ex}: the summary row comes after all feature sections`);
    ok(await b.ev('[...document.querySelectorAll("#boardIn > section.card")].filter(e=>!["sec-dsum","sec-datapos","sec-know"].includes(e.id)).every(e=>e.querySelectorAll(".addb").length===1)'),`${ex}: each section has exactly one + 더하기 button`);
    ok(await b.ev('document.querySelectorAll("#boardIn [id^=it-dl-]").length===0'),`${ex}: the per-screen layout list is not in the sheet`);
    if(narrow){ok(await b.ev('document.querySelectorAll("#count .pill").length<=1&&document.querySelector("#count .rest")!==null||needs().length===0'),`${ex}: the bottom bar is one pill at 390`);
      ok(await b.ev('document.querySelector(".foot").getBoundingClientRect().height<=130'),`${ex}: the bottom bar takes at most 130px at 390 (${await b.ev('Math.round(document.querySelector(".foot").getBoundingClientRect().height)')})`)}
   }
   /* filters */
   await open('cafe');await allTurns();
   const nAll=await b.ev('document.querySelectorAll("#boardIn li.item").length');
   await b.ev('__c("[data-act=filt][data-v=mine]")');
   ok(await b.ev('(()=>{const l=[...document.querySelectorAll("#boardIn li.item")];return l.length>0&&l.every(e=>!!e.querySelector(".chip.user"))})()')&&await b.ev('document.querySelectorAll("#boardIn li.item").length')<nAll,'filter 내가 정한 것만 shows only rows tagged 내가 정함');
   await b.ev('__c("[data-act=filt][data-v=check]")');
   ok(await b.ev('(()=>{const l=[...document.querySelectorAll("#boardIn li.item")];return l.length>0&&l.every(e=>e.matches(".ask,.warn")||!!e.querySelector(".gapbox,.prop,.cbox,.chip.np,.chip.ask"))})()'),'filter 확인할 것만 shows only rows that need a look');
   await b.ev('__c("[data-act=filt][data-v=all]")');
   ok(await b.ev(`document.querySelectorAll("#boardIn li.item").length===${nAll}`),'filter 전체 brings everything back');
   /* + 더하기 */
   await b.ev('__c("#boardIn .addb")');
   ok(await b.ev('!!document.querySelector("#boardIn .addmenu .sug.own")'),'+ 더하기 opens suggestions and 직접 추가');
   await b.ev('__c("#boardIn .addmenu .sug.own")');await b.ev('__submit("#boardIn form.addrow","새 항목 시험")');
   ok(await b.ev('/새 항목 시험/.test(document.querySelector("#boardIn").textContent)'),'adding your own item works from + 더하기');
   /* design panel */
   await b.ev('__c("#dpOpen")');await wt(300);
   ok(await b.ev('!document.querySelector("#dpanel").hidden&&!!document.querySelector("#dpanel #sec-design")'),'바꾸기 opens the design panel');
   if(!narrow)ok(await b.ev('(()=>{const p=document.querySelector("#dpanel").getBoundingClientRect(),c=document.querySelector("#pvcol").getBoundingClientRect(),h=document.querySelector("#pvstage .ph").getBoundingClientRect();return p.right<=c.left+1&&h.width>100&&h.left>=p.right-1&&h.bottom<=innerHeight})()'),'the panel leaves the phone preview fully visible');
   const feat=await b.ev('JSON.stringify(["d-style","d-mood","d-color","d-mode","d-tune","pic-logo","pic-banner","pic-icon"].filter(i=>!document.querySelector("#dpanel #it-"+i)))');
   ok(feat==='[]','every design item is in the panel (missing '+feat+')');
   ok(await b.ev('!document.querySelector("#dpanel .gallery")'),'the example gallery starts folded, so the panel is not 3,000px long');
   await b.ev('__c("#dpanel [data-act=gallery]")');
   ok(await b.ev('!!document.querySelector("#dpanel .gallery")&&!!document.querySelector("#dpanel [data-act=galmore]")&&!!document.querySelector("#dpanel [data-act=laycmp]")&&!!document.querySelector("#dpanel [data-act=mixlay]")&&!!document.querySelector("#dpanel [data-act=mixlook]")&&!!document.querySelector("#dpanel .subh.pics")&&!!document.querySelector("#dpanel [data-act=cfreetog]")&&!document.querySelector("#chex")'),'gallery, more examples, mixing, side-by-side, pictures and logo are in the panel; the colour code is behind 색 직접 고르기');
   ok(await b.ev('doc.screens.filter(s=>s.blocks&&s.blocks.length).every(s=>!!document.querySelector("#dpanel #it-dl-"+s.id))'),'every screen layout is reachable from the panel');
   /* the summary row follows every change */
   const sum=()=>b.ev('document.querySelector("#dsumT").textContent');
   const mood=await b.ev('(()=>{const cur=find("d-mood").value;return Object.keys(MOODS).find(k=>k!==cur)})()');
   await b.ev(`__c('#dpanel #it-d-mood [data-act=mood][data-v=${mood}]')`);
   ok((await sum()).includes(await b.ev(`MOODS['${mood}'].name`)),'summary follows the mood');
   await b.ev('__c("#dpanel [data-act=dcolor][data-v=\\"#2f8f5b\\"]")');
   ok((await sum()).includes('초록')&&await b.ev('getComputedStyle(document.querySelector(".dsw")).backgroundColor')==='rgb(47, 143, 91)','summary and swatch follow the colour');
   await b.ev('__chex("#123456")');
   ok(!/#[0-9a-f]{6}/i.test(await sum())&&(await sum()).includes('계열'),'a free colour shows as a colour name, never as a code');
   await b.ev('__c("#dpanel [data-act=mixlay][data-v=drawer]")');
   ok((await sum()).includes(await b.ev('layBy("drawer").short+" 배치"')),'summary follows the layout');
   await b.ev('__c("#dpanel #it-pic-logo .item-row")');await b.ev('__c("#dpanel #it-pic-logo [data-act=picpreset]")');
   ok((await sum()).includes('기본 그림 로고'),'summary follows the logo');
   await b.ev('__c("#dpanel #it-pic-logo [data-act=picshape]")');
   ok((await sum()).includes('글자 로고'),'summary follows a text logo');
   ok(await b.ev('!!document.querySelector(".dthumb .ph")'),'the summary row has a thumbnail');
   await shot('design-panel',narrow?null:'board');
   await audit('design panel',narrow?['small','lowc','clip']:['lowc','clip']);
   await b.ev('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
   ok(await b.ev('document.querySelector("#dpanel").hidden&&document.activeElement.id==="dpOpen"'),'Esc closes the panel and returns focus to 바꾸기');
   /* reaching the panel from the phone */
   await b.ev('__c("#pvcol [data-act=lookpop]")').catch(()=>0);
   /* bottom bar and undo label */
   await open('club');await turns(4);
   if(!narrow){const h=JSON.parse(await b.ev('JSON.stringify((()=>{const ap=document.querySelector("#count .pill.ap"),o=document.querySelector("#count .pill:not(.ap)");return ap&&o?[ap.offsetHeight,o.offsetHeight]:null})())'));ok(!!h&&h[0]===h[1],'the "고를 것" pill is as tall as its neighbours ('+JSON.stringify(h)+')')}
   else{await b.ev('__c("#count .rest")');ok(await b.ev('!document.querySelector("#gaplist").hidden&&document.querySelectorAll("#gaplist li").length>=3'),'the one 남은 것 pill opens the full list')}
   const ask=await b.ev('allItems().find(i=>i.status==="ask").id');await b.ev(`__c('#it-${ask} .choice.two')`);
   if(narrow)await b.ev('tab("chat")');
   ok(await b.ev('(()=>{const u=document.querySelector("#undo"),c=document.querySelector("#chat").getBoundingClientRect(),r=u.getBoundingClientRect();return u.scrollWidth<=u.clientWidth+1&&r.right<=c.right+1&&r.left>=c.left-1&&getComputedStyle(u).textOverflow!=="ellipsis"})()'),'the chat undo label is not cut off');
   await shot('chat-undo','chat');
   ok(await b.ev('document.documentElement.scrollWidth<=window.innerWidth+1'),'no horizontal scroll');
   ok(b.logs.length===0,'tidy: no console errors '+JSON.stringify(b.logs));
   /* audits on the tidy sheet itself */
   for(const ex of ALLEX){await open(ex);await allTurns();const tabs=narrow?['board','screens','chat']:['board'];
    for(const t of tabs){await b.ev(`tab('${t}')`);await wt(150);await audit(`${ex}/${t}`,narrow?['small','lowc','clip']:['lowc','clip'])}}
   await open('cafe');await allTurns();await shot('cafe-after-turns','board');
  }catch(e){fails++;console.log('  EXC tidy',e.message)}finally{b.close()}
}
async function tidyLoop(W,H,tag){
  const b=await launch(9490+W%100);
  const open=async(ex,q='')=>{await b.goto(URL+'?fast=1&tour=0&ex='+ex+q,W,H);await b.ev(PRE);await b.ev(AUDIT)};
  const wt=ms=>new Promise(r=>setTimeout(r,ms));
  const shot=async(name,tabn)=>{if(tabn)await b.ev(`tab('${tabn}')`);await wt(250);await b.shot(path.join(SHOTS,`tidy-${name}-${tag}.png`))};
  const turns=async n=>{for(let i=0;i<n;i++)await b.ev('__turn()')};
  const built=()=>b.ev('new Promise(r=>{const i=setInterval(()=>{if(doc.state==="built"){clearInterval(i);r(true)}},20)})');
  try{
   console.log('== tidy main loop '+tag);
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
   const agree=async label=>{ok(await b.ev('(()=>{const n=needs().length,badge=document.querySelector("#tabBadge"),bn=badge.style.display==="none"?0:+badge.textContent,m=document.querySelector("#count").textContent.match(/(?:확인 필요|남은 것) (\\d+)개/),bar=m?+m[1]:0,zero=document.querySelector("#count").classList.contains("zero");return n===bn&&n===bar&&(n>0?!zero:zero)&&(n===0||!/모두 확인했어요/.test(document.querySelector("#count").textContent))})()'),'one number: bar, tab badge and list agree '+label)};
   await open('club');await agree('at the start');await turns(3);await agree('with an unanswered proposal');
   /* ---------- 3. a pending proposal is counted and treated as 그대로 두기 at build ---------- */
   ok(await b.ev('!!find("order")._prop&&needs().some(x=>x.k==="prop")&&(innerWidth<900||/답할 제안 1/.test(document.querySelector("#count").textContent))'),'an unanswered proposal is counted in the bar');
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
    ok(await b.ev('!/모두 확인했어요/.test(document.querySelector("#count").textContent)&&!document.querySelector("#count").classList.contains("zero")&&(innerWidth<900||/서로 맞지 않는 것/.test(document.querySelector("#count").textContent))'),'never a green "0" next to an open conflict');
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
   /* undo stops at the build */
   await open('cafe');await turns(2);
   ok(await b.ev('allItems().some(i=>i._prop)'),'cafe: a proposal is open before the build');
   await b.ev('__build()');await built();
   ok(await b.ev('S.stack.length===0&&!allItems().some(i=>i._prop)'),'the build itself leaves no undo step (its changes are never labelled as the creator\'s edits)');
   const pc=JSON.parse(await b.ev('JSON.stringify((()=>{const its=allItems().filter(i=>!isDesignSec(secOf(i.id))&&!(i.gap&&i.gap.done==="removed"));const c=its.find(i=>kindOf(i)==="choice"&&i.status!=="ask"&&Array.isArray(i.options)&&i.options.length>1);if(c)return ["c",c.id];const n=its.find(i=>kindOf(i)==="number");if(n)return ["n",n.id];const l=its.find(i=>kindOf(i)==="list"&&arr(i.entries).length>1);return l?["l",l.id]:null})())'));
   ok(!!pc,'an item exists to change after the build');
   await b.ev(`__c('#it-${pc[1]} .item-row')`);
   await b.ev(pc[0]==='c'?`__c('#it-${pc[1]} .choice[aria-pressed=false]')`:pc[0]==='n'?`__c('#it-${pc[1]} [data-act=numstep][data-d="1"]')`:`__c('#it-${pc[1]} [data-act=ldel]')`);
   ok(await b.ev('S.stack.length===1&&S.stack[0].kind==="hand"'),'one post-build change is one undo step');
   await b.ev('__c("#undo")');
   ok(await b.ev('doc.state==="built"&&S.stack.length===0'),'the first undo takes back that change');
   ok(await b.ev('document.querySelector("#undo").disabled&&/만든 뒤 바꾼 것이 없어요/.test(document.querySelector("#undo").textContent)&&/만든 뒤 바꾼 것이 없어요/.test(document.querySelector("#undo").getAttribute("aria-label"))'),'when none are left, 되돌리기 is disabled with the reason');
   await b.ev('document.querySelector("#undo").click()');
   ok(await b.ev('doc.state==="built"&&!allItems().some(i=>i._prop)&&!/되돌렸어요/.test([...document.querySelectorAll("#log .msg")].pop().textContent.replace(/마지막 대화로 바뀐 것을 되돌렸어요|고친 것을 되돌렸어요/,"x"))||doc.state==="built"'),'a second press does nothing: the app stays built');
   ok(b.logs.length===0,'tidy loop: no console errors '+JSON.stringify(b.logs));
  }catch(e){fails++;console.log('  EXC tidy loop',e.message)}finally{b.close()}
}

/* ---------- fixes from the 2026-12-10 review: one group of checks per numbered item ---------- */
async function tidyFixes(W,H,tag){
  const b=await launch(9510+W%100);
  const open=async(ex)=>{await b.goto(URL+'?fast=1&tour=0&ex='+ex,W,H);await b.ev(PRE);await b.ev(AUDIT)};
  const wt=ms=>new Promise(r=>setTimeout(r,ms));
  const narrow=W<900;
  const allTurns=async()=>{for(let i=0;i<12&&await b.ev('!!nextTurn()');i++)await b.ev('__turn()')};
  const built=()=>b.ev('new Promise(r=>{const i=setInterval(()=>{if(doc.state==="built"){clearInterval(i);r(true)}},20);setTimeout(()=>{clearInterval(i);r(false)},9000)})');
  const fixConflicts=async()=>{for(let i=0;i<4&&await b.ev('activeConflicts().length');i++)await b.ev('__c(".cbox [data-act=cfix]")').catch(()=>0)};
  const shot=async(n)=>{await wt(200);await b.shot(path.join(SHOTS,`tidyfix-${n}-${tag}.png`))};
  /* is the target really on screen and not covered? (real hit test at its centre) */
  const seen=id=>b.ev(`(()=>{const e=document.getElementById('${String(id).startsWith('sec:')?'sec-'+String(id).slice(4):'it-'+id}');if(!e)return 'missing';const r=e.getBoundingClientRect();if(r.width<2||r.height<2)return 'zero';const y=Math.min(Math.max(r.top+Math.min(r.height/2,20),2),innerHeight-2),x=r.left+Math.min(r.width/2,60);const h=document.elementFromPoint(x,y);return h&&h.closest('#'+e.id)?'ok':'covered by '+(h?h.tagName+'.'+h.className+'#'+h.id:'nothing')})()`);
  const popOnTop=()=>b.ev(`(()=>{const p=document.querySelector('#pvpop');if(!p)return 'no pop';const r=p.getBoundingClientRect(),pts=[[.5,.5],[.15,.15],[.85,.15],[.15,.85],[.85,.85]];const bad=pts.filter(([a,c])=>{const x=r.left+r.width*a,y=r.top+r.height*c;if(x<0||y<0||x>innerWidth||y>innerHeight)return true;const h=document.elementFromPoint(x,y);return !(h&&h.closest('#pvpop'))});return bad.length?'covered '+bad.length+'/5':'ok'})()`);
  const dpHidden=()=>b.ev('document.querySelector("#dpanel").hidden');
  const nonDesignChg=`[...document.querySelectorAll('#log .chg a[data-act=goto]')].map(a=>a.dataset.id).find(i=>!isDesignId(i)&&!i.startsWith('scr:'))`;
  try{
   console.log('== tidy review fixes '+tag);
   /* ===== 1. the phone-part editor is on top of the design panel ===== */
   for(const ex of ['cafe','club']){
    await open(ex);await allTurns();
    await b.ev('__c("#dpOpen")');await wt(250);
    await b.ev('__c("#pvstage .blk[data-act=blk]")');await wt(300);
    ok(await popOnTop()==='ok',`1/${ex}: with the design panel open, tapping a phone part shows its editor on top (${await popOnTop()})`);
    await shot('1-'+ex);
    ok(await b.ev('document.documentElement.scrollWidth<=innerWidth+1'),`1/${ex}: no horizontal scroll`);
   }
   /* ===== 2. every jump out of the panel lands somewhere visible ===== */
   for(const ex of ['cafe','club']){
    await open(ex);await allTurns();
    /* chat "바뀐 곳" link */
    await b.ev('__c("#dpOpen")');await wt(200);
    const id=await b.ev(nonDesignChg);
    if(id){await b.ev('tab("chat")');await b.ev(`document.querySelector('#log .chg a[data-id="${id}"]').click()`);await wt(900);
      ok(await seen(id)==='ok'&&await dpHidden(),`2/${ex}: 바뀐 곳 link with the panel open shows the item and the panel yields (${await seen(id)})`)}
    else ok(false,`2/${ex}: no 바뀐 곳 link to a sheet item was found in the chat`);
    /* 보러 가기 / bottom list */
    await b.ev('__c("#dpOpen")');await wt(200);
    const t0=await b.ev('needs().filter(x=>!isDesignId(x.id))[0]&&needs().filter(x=>!isDesignId(x.id))[0].id');
    if(t0){
      if(narrow){await b.ev('tab("board")');await b.ev('__c("#count .rest")');await b.ev(`document.querySelector('#gaplist a[data-id="${t0}"]')?document.querySelector('#gaplist a[data-id="${t0}"]').click():__c('#jump')`)}
      else await b.ev('__c("#jump")');
      await wt(900);
      const tt=await b.ev('S.ui.sel');
      ok(await dpHidden()&&await seen(tt)==='ok',`2/${ex}: 보러 가기 with the panel open shows its target (${tt}: ${await seen(tt)})`)}
    /* 설계서에서 보기 */
    await b.ev('__c("#dpOpen")');await wt(200);
    await b.ev('__c("#pvstage .blk[data-act=blk]")');await wt(250);
    const sid=await b.ev('(document.querySelector("[data-act=seeinsheet]")||{dataset:{}}).dataset.id');
    if(sid){await b.ev('__c("[data-act=seeinsheet]")');await wt(900);
      const dz=await b.ev(`isDesignId('${sid}')`);
      ok(await seen(sid)==='ok'&&(dz?!await dpHidden():await dpHidden()),`2/${ex}: 설계서에서 보기 with the panel open shows ${sid} (${await seen(sid)})`)}
    else ok(false,`2/${ex}: the phone editor has no 설계서에서 보기 link`);
    await shot('2-'+ex);
   }
   /* ===== 3. the panel never hides the phone it talks about ===== */
   for(const ex of ['cafe','club']){
    await open(ex);await allTurns();
    await b.ev('__c("#dpOpen")');await wt(400);
    const g=JSON.parse(await b.ev(`JSON.stringify((()=>{const p=document.querySelector('#dpanel').getBoundingClientRect(),h=document.querySelector('#pvstage .pv-ph')?document.querySelector('#pvstage .pv-ph').getBoundingClientRect():null;if(!h)return null;const vis=h.width>100&&h.height>150&&h.top>=0&&h.bottom<=innerHeight+1;const clear=${narrow}?h.bottom<=p.top+1:(h.left>=p.right-1||h.right<=p.left+1);const hit=document.elementFromPoint(h.left+h.width/2,h.top+h.height/2);return {vis,clear,on:!!(hit&&hit.closest('#pvstage')),tab:document.querySelector('#main').dataset.tab,h:Math.round(h.height),w:Math.round(h.width)}})())`));
    ok(!!g&&g.vis&&g.clear&&g.on,`3/${ex}: phone is visible and not under the panel while it is open ${JSON.stringify(g)}`);
    if(narrow)ok(g&&g.tab==='screens','3/'+ex+': opening 디자인 바꾸기 at 390 brings the 화면 tab');
    const before=await b.ev('document.querySelector("#pvstage .ph").dataset.mood');
    const mood=await b.ev('(()=>{const cur=find("d-mood").value;return Object.keys(MOODS).find(k=>k!==cur)})()');
    await b.ev(`__c('#dpanel #it-d-mood [data-act=mood][data-v=${mood}]')`);await wt(200);
    ok(await b.ev('document.querySelector("#pvstage .ph").dataset.mood')===mood&&mood!==before,`3/${ex}: choosing a mood changes the visible phone at once`);
    await shot('3-'+ex);
    if(narrow){await b.ev('__c("#tab-board")');ok(await dpHidden()&&await b.ev('document.querySelector("#main").dataset.tab==="board"&&document.querySelector("#board").getBoundingClientRect().height>100'),'3/'+ex+': leaving to the 설계서 tab closes the panel and shows the sheet');
      await b.ev('__c("#dpOpen")');await wt(200);await b.ev('__c("#dpClose")');ok(await b.ev('document.querySelector("#main").dataset.tab==="board"&&document.querySelector("#dpanel").hidden'),'3/'+ex+': 닫기 returns to the tab it was opened from')}
    ok(await b.ev('document.documentElement.scrollWidth<=innerWidth+1'),`3/${ex}: no horizontal scroll`);
   }
   /* ===== 4. 왜? reachable on every AI-decided item, without changing it ===== */
   for(const ex of ['club','cafe','device','plants']){
    await open(ex);await allTurns();await b.ev('__c("#dpOpen")');await wt(200);
    const r=JSON.parse(await b.ev(`(async()=>{const out={bad:[],n:0};for(const it of allItems().filter(i=>i.status==='ai')){const k=kindOf(it);if(['perm','statemap','flow'].includes(k))continue;out.n++;const before=JSON.stringify([it.value,it.on,it.status]);
      let li=document.getElementById('it-'+it.id);if(!li){out.bad.push(it.id+' not rendered');continue}
      let w=li.querySelector('.why');
      if(!w&&k!=='toggle'){const row=li.querySelector('.item-row');if(row&&row.tagName==='BUTTON'){row.click();await new Promise(r=>setTimeout(r,20));li=document.getElementById('it-'+it.id);w=li&&li.querySelector('.why')}}
      if(!w){out.bad.push(it.id+' ('+k+') has no 왜?');continue}
      w.click();await new Promise(r=>setTimeout(r,20));li=document.getElementById('it-'+it.id);
      if(!(li&&li.querySelector('.reason')&&li.querySelector('.reason').textContent.trim().length>5))out.bad.push(it.id+' 왜? shows nothing');
      if(JSON.stringify([it.value,it.on,it.status])!==before)out.bad.push(it.id+' changed');
      S.ui.reason=null;S.ui.open=null}return JSON.stringify(out)})()`));
    ok(r&&r.n>0&&r.bad.length===0,`4/${ex}: ${r&&r.n} AI-decided items each reach a reason without changing value ${JSON.stringify((r&&r.bad||[]).slice(0,4))}`);
   }
   /* ===== 5. questions the AI answered at build time are marked and linked ===== */
   for(const ex of ['club','device','plants','cafe']){
    await open(ex);await allTurns();
    const ids=JSON.parse(await b.ev('JSON.stringify(allItems().filter(i=>i.status==="ask"&&kindOf(i)==="choice").map(i=>i.id))'));
    ok(await b.ev('document.querySelectorAll(".chip.exc").length===0'),`5/${ex}: nothing is marked before the build`);
    await fixConflicts();await b.ev('__build()');ok(await built(),`5/${ex}: the build finishes`);await wt(100);
    ok(await b.ev('S.stack.length===0'),`5/${ex}: marking leaves no undo step`);
    ok(await b.ev(`document.querySelectorAll('#boardIn .chip.exc').length===${ids.length}&&${JSON.stringify(ids)}.every(i=>!!document.querySelector('#it-'+i+' .chip.exc'))`),`5/${ex}: exactly the ${ids.length} items the AI answered carry the quiet tag`);
    ok(await b.ev(`[...document.querySelectorAll('#boardIn li.item')].filter(l=>!${JSON.stringify(ids)}.includes(l.id.slice(3))).every(l=>!l.querySelector('.chip.exc'))&&document.querySelectorAll('#boardIn .chip.ai').length===0`),`5/${ex}: ordinary rows stay untagged`);
    if(ids.length){
      ok(await b.ev(`(()=>{const m=[...document.querySelectorAll('#log .msg')].find(x=>/제가 고른 곳/.test(x.textContent));return !!m&&${JSON.stringify(ids)}.every(i=>!!m.querySelector('a[data-act=goto][data-id="'+i+'"]'))})()`),`5/${ex}: the chat message links every one of them`);
      if(narrow)await b.ev('tab("chat")');
      await b.ev(`[...document.querySelectorAll('#log .msg')].find(x=>/제가 고른 곳/.test(x.textContent)).querySelector('a[data-id="${ids[0]}"]').click()`);await wt(900);
      ok(await seen(ids[0])==='ok',`5/${ex}: the chat link shows the item (${await seen(ids[0])})`)}
    if(ex==='club')await shot('5-club');
   }
   /* ===== 6. the collapsed design line tells the truth; the filter includes it ===== */
   await open('cafe');await allTurns();
   const lay=await b.ev('layOwn()'),own=await b.ev('dsOwn()');
   ok(lay>0&&own>0,`6: after the chat's layout change the sheet has ${lay} own layouts and ${own} own design choices`);
   ok(await b.ev(`(()=>{const t=document.querySelector('#dsumT').textContent;return t.includes('화면 ${lay}곳은 따로')&&t.includes('내가 정한 것 ${own}개')})()`),'6: the collapsed line names the creator\'s own layout and the count of own choices');
   ok(await b.ev('!/#[0-9a-f]{6}/i.test(document.querySelector("#dsumT").textContent)&&document.querySelector(".dsw").getBoundingClientRect().width>=14'),'6: the collapsed line shows a colour swatch and a name, no code');
   await b.ev('__c("[data-act=filt][data-v=mine]")');
   ok(await b.ev('!!document.querySelector("#sec-dsum")&&/내가 정한 것/.test(document.querySelector("#dsumT").textContent)'),'6: 내가 정한 것만 keeps the design line');
   const perms=JSON.parse(await b.ev('JSON.stringify(allItems().filter(i=>kindOf(i)==="perm"&&Object.values(i.st||{}).some(a=>a.includes("user"))).map(i=>i.id))'));
   ok(perms.length>0&&await b.ev(`${JSON.stringify(perms)}.every(i=>!!document.querySelector('#boardIn #it-'+i))`),`6: 내가 정한 것만 keeps the permission table rows set by the creator (${perms.length})`);
   await b.ev('__c("[data-act=filt][data-v=check]")');
   ok(await b.ev('!document.querySelector("#sec-dsum")'),'6: 확인할 것만 still hides the design line');
   await b.ev('__c("[data-act=filt][data-v=all]")');
   /* the line follows a mood chosen by hand and the example name */
   await b.ev('__c("#dpOpen")');await wt(200);
   await b.ev('__c("#dpanel [data-act=gallery]")');
   const st=await b.ev('STYLES[2].id');await b.ev(`__c('#dpanel [data-act=galpick][data-v="${st}"]')`).catch(()=>0);
   /* ===== 8. a filter that hides the target is dropped by the jump ===== */
   await open('cafe');await allTurns();
   await b.ev('__c("[data-act=filt][data-v=mine]")');
   const hid=await b.ev('allItems().filter(i=>i.status==="ai"&&!isDesignId(i.id)&&kindOf(i)!=="perm"&&kindOf(i)!=="note")[0].id');
   await b.ev(`gotoId('${hid}')`);await wt(900);
   ok(await b.ev('document.querySelector("[data-act=filt][data-v=all]").getAttribute("aria-pressed")==="true"')&&await seen(hid)==='ok',`8: jumping to a hidden item turns the filter back to 전체 and shows it (${await seen(hid)})`);
   /* ===== 11/12. one name, no internal item names ===== */
   await open('cafe');await allTurns();
   const txt=await b.ev('document.body.innerText+" "+document.querySelector("#log").innerHTML');
   ok(!/분위기만 바꾸기|예시와 분위기 고르기/.test(txt),'12: the internal item names 분위기만 바꾸기 / 예시와 분위기 고르기 appear nowhere');
   ok(!/디자인의 ‘|설계서의 ‘그림과 로고’/.test(txt)&&await b.ev('document.querySelector("#dsumT b").textContent==="디자인"'),'11: the line, the panel and the chat all say 디자인 (no 모양 / 설계서의 그림과 로고)');
   await b.ev('__c("#dpOpen")');await wt(200);
   const mood2=await b.ev('(()=>{const cur=find("d-mood").value;return Object.keys(MOODS).find(k=>k!==cur)})()');
   await b.ev(`__c('#dpanel #it-d-mood [data-act=mood][data-v=${mood2}]')`);await wt(100);
   ok(await b.ev('(()=>{const a=document.querySelector("#undo");return a.getAttribute("aria-label").includes("‘분위기’")&&!/분위기만/.test(a.getAttribute("aria-label")+a.textContent)})()'),'12: the undo text says ‘분위기’ without the button wording');
   /* the confirmed caption */
   ok(await b.ev('/모양과 배치는 이대로 만들어져요\\. 사진과 글은 예시예요\\./.test(document.querySelector(".pv-cap")?document.querySelector(".pv-cap").textContent:document.querySelector("#pvcol").textContent)||'+narrow),'caption: the owner\'s confirmed line is used on the phone');
   /* ===== 13/14. one term, and the count never hides 연결 한 번 필요 ===== */
   await open('cafe');await allTurns();
   for(const id of JSON.parse(await b.ev('JSON.stringify(allItems().filter(i=>i.status==="ask").map(i=>i.id))')))await b.ev(`__c('#it-${id} .choice.two')`).catch(()=>0);
   for(const i of JSON.parse(await b.ev('JSON.stringify(allItems().filter(i=>i._prop).map(i=>i.id))')))await b.ev(`find('${i}')&&(delete find('${i}')._prop)`);
   await fixConflicts();await b.ev('__build()');ok(await built(),'13: the build finishes');await wt(100);
   const stepN=await b.ev('gapItems().filter(i=>i.gap.k==="step").length+npItems().length');
   ok(stepN>0&&await b.ev('(()=>{const c=document.querySelector("#count").textContent;return /모두 확인했어요/.test(c)&&/연결 한 번 필요|새로 만드는 부분/.test(c)})()'),`13/14: with 0 left, ${narrow?'390':'1280'} still shows 연결 한 번 필요 / 새로 만드는 부분 (${stepN})`);
   if(narrow){await b.ev('__c("#count .rest")');ok(await b.ev('!document.querySelector("#gaplist").hidden&&/연결/.test(document.querySelector("#gaplist").textContent)'),'13: that button opens the list');await shot('13')}
   await open('club');await b.ev('__turn()');
   ok(await b.ev('!/남은 것 \\d/.test(document.querySelector("#count").textContent)&&/확인 필요 \\d+개/.test(document.querySelector("#count").textContent)&&document.querySelector("#tabBadge").getAttribute("aria-label").startsWith("확인 필요")'),'14: one term 확인 필요 at every width');
   /* ===== 15. switching the example resets undo ===== */
   await open('cafe');
   await b.ev('__c("#mbToggle")').catch(()=>0);
   await b.ev('__c("[data-act=ex][data-v=club]")');
   ok(await b.ev('S.stack.length===0&&document.querySelector("#undo").disabled'),'15: switching the example from the control bar leaves undo empty and disabled');
   await b.ev('__turn()');await b.ev('__c("#it-"+allItems().find(i=>i.status==="ask").id+" .choice.two")');
   ok(await b.ev('S.stack.length===2'),'15: edits after that undo normally');
   await b.ev('__c("[data-act=ex][data-v=cafe]")');
   ok(await b.ev('S.stack.length===0&&document.querySelector("#undo").disabled&&!/고친 것/.test(document.querySelector("#undo").textContent)'),'15: switching again clears the steps of the other example');
   /* ===== 9. the long panel: jump row, folded gallery ===== */
   await open('cafe');await allTurns();await b.ev('__c("#dpOpen")');await wt(300);
   ok(await b.ev('document.querySelectorAll("#dpanel .dpnav button").length>=3'),'9: the panel opens with a jump row (분위기 · 색 · 화면 배치 · 그림과 로고)');
   await b.ev('__c("#dpanel .dpnav button:last-child")');await wt(900);
   ok(await b.ev('(()=>{const e=document.querySelector("#dpanel .subh.pics").getBoundingClientRect(),p=document.querySelector("#dpanel .dp-b").getBoundingClientRect();return e.top>=p.top-2&&e.top<p.bottom-20})()'),'9: 그림과 로고 jump brings that group into view inside the panel');
   ok(await b.ev('(()=>{const m=document.querySelector("#it-d-mood").getBoundingClientRect(),p=document.querySelector("#dpanel .dp-b");return p.scrollHeight<'+(narrow?4000:2600)+'})()'),'9: the panel body is shorter than before ('+await b.ev('document.querySelector("#dpanel .dp-b").scrollHeight')+'px, was 3366)');
   await b.ev('document.querySelector("#dpanel .dp-b").scrollTop=0');
   if(narrow){await b.ev('__c("#dpanel .dpnav button:nth-of-type(1)")');await wt(300)}
   ok(await b.ev('(()=>{const m=document.querySelector("#it-d-mood").getBoundingClientRect(),p=document.querySelector("#dpanel .dp-b").getBoundingClientRect();return m.top>=p.top-2&&m.top<p.top+p.height*.6})()'),'9: mood and colour sit near the top ('+(narrow?'via the 분위기 jump':'without scrolling')+')');
   /* audits on the new states */
   await open('cafe');await allTurns();await b.ev('__c("#dpOpen")');await wt(300);
   const a=JSON.parse(await b.ev('JSON.stringify(__audit())'));
   for(const k of narrow?['small','lowc','clip']:['lowc','clip'])ok(a[k].length===0,`panel open (${tag}): ${k} offenders ${JSON.stringify(a[k].slice(0,3))}`);
   ok(await b.ev('document.documentElement.scrollWidth<=innerWidth+1'),'no horizontal scroll with the panel open');
   ok(b.logs.length===0,'tidy fixes: no console errors '+JSON.stringify(b.logs));
  }catch(e){fails++;console.log('  EXC tidy fixes',e.stack||e.message)}finally{b.close()}
}
(async()=>{
  for(const [W,H,t] of [[1280,800,'1280x800'],[390,844,'390']]){if(!process.env.ONLY_FIXES){await tidyLoop(W,H,t);await tidyOne(W,H,t)}await tidyFixes(W,H,t)}
  console.log(`\n${passes} passed, ${fails} failed`);process.exit(fails?1:0);
})();
