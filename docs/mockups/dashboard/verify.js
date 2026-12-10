// Headless check for the dashboard mock-up. Usage: node verify.js   (needs Google Chrome, Node 22+)
const {launch}=require('./cdp.js');const fs=require('fs');const path=require('path');
const DIR=__dirname;const URL='file://'+path.join(DIR,'index.html');const SHOTS=path.join(DIR,'shots');fs.mkdirSync(SHOTS,{recursive:true});
let fails=0,passes=0;const ok=(c,m)=>{if(c){passes++}else{fails++;console.log('  FAIL',m)}};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const PRE=`
window.__c=s=>{const e=document.querySelector(s);if(!e)throw new Error('missing '+s);e.click();return true};
window.__vis=e=>{const r=e.getBoundingClientRect();const cs=getComputedStyle(e);return r.width>0&&r.height>0&&cs.visibility!=='hidden'&&cs.display!=='none'&&!e.closest('[hidden]')};
window.__txt=s=>{const e=document.querySelector(s);return e?e.innerText.replace(/\\s+/g,' ').trim():null};
window.__set=(s,v)=>{const e=document.querySelector(s);e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return true};
window.__lum=c=>{const f=v=>{v/=255;return v<=.03928?v/12.92:Math.pow((v+.055)/1.055,2.4)};return .2126*f(c[0])+.7152*f(c[1])+.0722*f(c[2])};
window.__cr=(a,b)=>{const x=__lum(a),y=__lum(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)};
window.__rgba=s=>{const m=s.match(/[0-9.]+/g).map(Number);return [m[0],m[1],m[2],m.length>3?m[3]:1]};
window.__bg=e=>{const stack=[];for(let n=e;n;n=n.parentElement){const c=__rgba(getComputedStyle(n).backgroundColor);if(c[3]>0)stack.push(c);if(c[3]===1)break}
  let base=[255,255,255];for(let i=stack.length-1;i>=0;i--){const c=stack[i];base=[0,1,2].map(k=>c[k]*c[3]+base[k]*(1-c[3]))}return base};
/* contrast of every visible piece of text (and input text) */
window.__contrast=()=>{const bad=[];let n=0;const els=[...document.querySelectorAll('body *')];
 for(const e of els){if(e.closest('.sr,script,style'))continue;if(!__vis(e))continue;
  let has=false;for(const c of e.childNodes)if(c.nodeType===3&&c.textContent.trim())has=true;
  const isIn=e.matches('input[type=text],input[type=search],input[type=email],select')&&(e.value||'').length>0;
  if(!has&&!isIn)continue;
  const fg=__rgba(getComputedStyle(e).color),bg=__bg(e);
  const f=[0,1,2].map(k=>fg[k]*fg[3]+bg[k]*(1-fg[3]));const r=__cr(f,bg);n++;
  if(r<4.5)bad.push((e.className||e.tagName)+' '+r.toFixed(2)+' "'+e.textContent.trim().slice(0,24)+'"')}
 return {n,bad}};
/* nothing outside the viewport, nothing silently clipped */
window.__fit=()=>{const bad=[];const W=innerWidth;const root=document.scrollingElement;
 if(root.scrollWidth>W+1)bad.push('page scrolls sideways '+root.scrollWidth+'>'+W);
 for(const e of document.querySelectorAll('body *')){if(e.closest('.sr,script,style,[hidden]'))continue;if(e.closest('#mockbar:not([open]) .in'))continue;if(!__vis(e))continue;
  const r=e.getBoundingClientRect();
  if(r.right>W+0.5||r.left<-0.5)bad.push('outside '+(e.className||e.tagName)+' '+Math.round(r.left)+'..'+Math.round(r.right));
  const cs=getComputedStyle(e);
  if(e.matches('input,select,svg,svg *'))continue;
  if((cs.overflowX!=='visible'||cs.overflowY!=='visible')&&e.tagName!=='DIALOG'&&!e.matches('.bar')&&(e.scrollWidth>e.clientWidth+1))bad.push('clipped '+(e.className||e.tagName)+' '+e.scrollWidth+'>'+e.clientWidth);
  const p=e.parentElement;if(p&&p!==document.body&&getComputedStyle(p).overflow!=='visible'&&!p.matches('dialog,.bar')){const pr=p.getBoundingClientRect();if(r.right>pr.right+1||r.left<pr.left-1)bad.push('child leaves parent '+(e.className||e.tagName))}}
 return bad};
window.__hit=()=>{const bad=[];for(const e of document.querySelectorAll('a[href],button,input,select,summary,[tabindex="0"]')){if(e.closest('.sr')||e.matches('.sr'))continue;if(!__vis(e))continue;const r=e.getBoundingClientRect();if(r.width<43.5||r.height<43.5)bad.push((e.className||e.tagName)+' '+Math.round(r.width)+'x'+Math.round(r.height)+' "'+(e.textContent||e.id).trim().slice(0,16)+'"')}return bad};
window.feedAll=()=>S.d.activity.filter(a=>!a.conn||S.d.connected).map(a=>a.text).join(' ');
window.__rows=()=>[...document.querySelectorAll('#dataList .row')].length;
`;
const KEY=(k,code,vk)=>[{type:'keyDown',key:k,code,windowsVirtualKeyCode:vk},{type:'keyUp',key:k,code,windowsVirtualKeyCode:vk}];
async function run(W,H,tag){
  const b=await launch(9840+W%100);
  const open=async(q='')=>{await b.goto(URL+(q?'?'+q:''),W,H);await b.ev(PRE)};
  const shot=async name=>{if(/^(01|14|16|17)-/.test(name))await b.ev('window.scrollTo(0,0);true');await sleep(250);await b.shot(path.join(SHOTS,`${name}-${tag}.png`))};
  const full=async name=>{await sleep(250);const h=await b.ev('document.documentElement.scrollHeight');const r=await b.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width:W,height:h,scale:1}});fs.writeFileSync(path.join(SHOTS,`${name}-${tag}.png`),Buffer.from(r.result.data,'base64'))};
  const key=async(k,code,vk)=>{for(const e of KEY(k,code,vk))await b.send('Input.dispatchKeyEvent',e)};
  const fit=async label=>{const f=await b.ev('JSON.stringify(__fit())');ok(f==='[]',`${label}: nothing clipped/outside @${W} ${f.slice(0,300)}`)};
  const con=async label=>{const c=await b.ev('JSON.stringify(__contrast())');const o=JSON.parse(c);ok(o.bad.length===0&&o.n>3,`${label}: contrast >=4.5 (${o.n} texts) @${W} ${o.bad.slice(0,4).join(' | ')}`)};
  const hit=async label=>{const h=await b.ev('JSON.stringify(__hit())');ok(h==='[]',`${label}: hit areas >=44 @${W} ${h.slice(0,400)}`)};
  const closed=async()=>await b.ev('!document.getElementById("dlg").open');
  const agree=async label=>{const r=JSON.parse(await b.ev(`JSON.stringify({n:S.d.members.length,hd:__txt('#memH'),tile:__txt('#tiles a:nth-child(1) .n'),use:__txt('#usage .meter:nth-child(1) .top b'),roles:__txt('.rolesum'),
     k:[...document.querySelectorAll('.kinds button small')].map(e=>+e.textContent),real:Object.values({o:S.d.orders.length,m:S.d.menu.length,s:S.d.stamps.length}),tileData:__txt('#tiles a:nth-child(3)'),pend:S.d.orders.filter(o=>o.state==='접수').length,todo:__txt('#todo')})`));
     ok(r.hd===`사람 ${r.n}명`&&r.tile===`${r.n}명`&&r.use.startsWith(`${r.n}명 /`),`${label}: member count agrees in header, tile, usage (${r.n})`);
     const sum=(r.roles.match(/\d+(?=명)/g)||[]).map(Number).reduce((a,c)=>a+c,0);ok(sum===r.n,`${label}: role counts add up to ${r.n} (got ${sum})`);
     ok(JSON.stringify(r.k)===JSON.stringify(r.real),`${label}: data kind counts agree with data ${r.k}`);
     ok(r.tileData.includes(`주문 ${r.real[0]}건`)&&r.tileData.includes(`메뉴 ${r.real[1]}개`)&&r.tileData.includes(`도장 카드 ${r.real[2]}장`),`${label}: data tile agrees`);
     const m=r.todo.match(/접수 대기 주문 (\d+)건/);ok((m?+m[1]:0)===r.pend,`${label}: pending-order to-do agrees with data (${r.pend})`);};
  try{
   console.log('== '+tag);
   /* ---------- cafe, healthy ---------- */
   await open();
   ok(await b.ev('document.documentElement.lang==="ko"'),'lang ko');
   ok(await b.ev('document.querySelector(".tabs a[href=\\"../design-board/index.html\\"]").textContent==="설계서"&&document.querySelector(".tabs a[aria-current=page]").textContent==="대시보드"'),'tab pair 설계서 | 대시보드, 설계서 links to the sheet');
   ok(await b.ev('/정상이에요/.test(__txt("#hero"))&&/12월 8일에 올린 것/.test(__txt("#hero"))&&!/버전/.test(__txt("#hero"))&&/아직 앱에 안 올린 고친 점 2개/.test(__txt("#hero"))'),'hero: status line, live version, 2 unreleased changes (new wording)');
   ok(await b.ev('!!document.querySelector("#share .qr svg")&&document.querySelector("#shareLink").value.length>3&&/손님에게 앱 보내기/.test(__txt("#share"))'),'share link and QR placeholder, in the app\'s own word');
   ok(await b.ev('[...document.querySelectorAll("#hero a")].some(a=>a.getAttribute("href")==="../design-board/index.html")'),'link back to the sheet from hero');
   ok(await b.ev('document.querySelectorAll("#todo li").length===3'),'cafe before connecting: 3 to-dos (no limit warning yet)');
   ok(await b.ev('[...document.querySelectorAll("#todo h3")].map(h=>h.textContent).join("|")==="내 앱|계정·요금"&&!/플랫폼/.test(__txt("#todo"))'),'to-do split in two short groups, no 플랫폼 tag');
   ok(await b.ev('/접수 대기 주문 3건/.test(__txt("#todo"))&&/알림 보내기 켜기/.test(__txt("#todo"))&&/확인 안 한 신고 1건/.test(__txt("#todo"))&&!/한도/.test(__txt("#todo"))&&!/1분이면/.test(__txt("#todo"))'),'to-do texts');
   ok(await b.ev('[...document.querySelectorAll("#todo li")].every(l=>l.querySelectorAll("button").length===1)'),'each to-do has exactly one action');
   const bad=await b.ev('/\\bDB\\b|API|RLS|SQL|토큰|token|UUID|테이블|schema|왼쪽|오른쪽|아래|위쪽/i.test(document.body.innerText)');
   ok(bad===false,'no developer words or left/right wording on the surface');
   ok(await b.ev('!/나간 사용자|정산 끝남|반영 안 된|계정 연결이|저는 앱을|앱 규칙/.test(document.body.innerText)'),'old wording gone');
   ok(await b.ev('document.getElementById("mockbar").open===false&&/목업 조작/.test(__txt("#mockbar summary"))'),'mock bar marked and collapsed by default');
   /* alerts: zero before connecting, same everywhere */
   ok(await b.ev('!S.d.connected&&/0건 \\/ 500건/.test(__txt("#usage"))&&/켜기 전이라/.test(__txt("#usage"))&&![...document.querySelectorAll("#activity .chips button")].some(x=>x.textContent==="알림")&&!/알림을 보냈어요/.test(S.d.activity.filter(a=>!a.conn).map(a=>a.text).join(""))&&!/알림을 보냈어요/.test(__txt("#tiles"))'),'cafe before connecting: 0 alerts, no alert chip, no "알림을 보냈어요"');
   await b.ev('__c("[data-act=actall]")');ok(await b.ev('!/알림을 보냈어요/.test(__txt("#activity"))'),'full feed has no sent-alert line before connecting');await b.ev('__c("[data-act=actall]")');
   {const g=JSON.parse(await b.ev('(()=>{const r=s=>document.querySelector(s).getBoundingClientRect();return JSON.stringify({h:r("#hero"),t:r("#todo"),s:r("#share"),i:r("#tiles")})})()'));
    if(W<=900)ok(g.h.top<g.t.top&&g.t.bottom<=g.s.top+1&&g.s.bottom<=g.i.top+1,`@${W}: order is status, to-do, share, tiles (todo ${Math.round(g.t.top)}, share ${Math.round(g.s.top)})`);
    else ok(g.s.left>=g.t.right-1&&g.h.top<g.t.top,`@${W}: share sits beside status and to-do`);}
   ok(await b.ev('document.getElementById("zone").open===false'),'danger zone collapsed by default');
   if(W>=1100){
     const bot=JSON.parse(await b.ev('JSON.stringify({todo:document.querySelector("#todo").getBoundingClientRect().bottom,tiles:document.querySelector("#tiles").getBoundingClientRect().bottom,h:innerHeight})'));
     ok(bot.todo<=bot.h&&bot.tiles<=bot.h,`first screen holds hero, to-do and the 3 summary tiles (tiles bottom ${Math.round(bot.tiles)} <= ${bot.h})`);
     const nb=await b.ev('[...document.querySelectorAll("button,a[href],input,select,summary")].filter(e=>__vis(e)&&e.getBoundingClientRect().top<innerHeight&&!e.closest("#mockbar")).length');
     console.log('  info: interactive controls in first screenful (excluding mock bar):',nb);
   }
   await fit('cafe top');await con('cafe top');await hit('cafe top');
   await shot('01-top');await full('02-full');
   await agree('cafe initial');
   /* ---------- delete flow ---------- */
   ok(await b.ev('__rows()===8&&/전체 23건/.test(__txt("#dataList .dsum"))&&/1–8번째/.test(__txt("#dataList .dsum"))'),'orders: 23 rows paged 8 at a time');
   await b.ev('__c("[data-fk=row-o0]")');
   ok(await b.ev('document.getElementById("dlg").open&&/민지 님의 주문/.test(__txt("#dlg"))'),'row detail opens');
   ok(await b.ev('(()=>{const l=document.querySelector("[data-fk=row-o0]").getAttribute("aria-label");return /손님 민지/.test(l)&&/합계 9,000원/.test(l)&&/상태 접수/.test(l)})()'),'row has column names for screen readers');
   ok(await b.ev('/010-••••-/.test(__txt("#dlg"))&&!/010-\\d{4}-\\d{4}/.test(__txt("#dlg"))&&/기록이 남아요/.test(__txt("#dlg"))'),'phone masked by default, viewing says it is recorded');
   await shot('03-row-detail');await fit('row dialog');await con('row dialog');await hit('row dialog');
   await b.ev('__c("[data-d=reveal]")');
   ok(await b.ev('/010-\\d{4}-\\d{4}/.test(__txt("#pii"))&&S.d.viewLog.length===1&&/본 기록 1건/.test(__txt("#data"))'),'보기 reveals once and the view is logged (1)');
   ok(await b.ev('document.activeElement.id==="pii"'),'focus stays inside the dialog after reveal');
   await b.ev('__c("[data-d=ask]")');
   ok(await b.ev('/합계와 도장도 함께 바뀌어요/.test(__txt("#dlg"))&&/오늘 합계가 9,000원 줄어요/.test(__txt("#dlg"))&&/22건/.test(__txt("#dlg"))'),'confirm says what else changes (totals, order count)');
   await shot('04-delete-confirm');await fit('confirm dialog');await con('confirm dialog');await hit('confirm dialog');
   await b.ev('__c("[data-d=back]")');
   ok(await b.ev('/민지 님의 주문/.test(__txt("#dlg"))'),'취소 goes back to the detail');
   await b.ev('__c("[data-d=ask]")');await b.ev('__c("[data-d=del]")');
   ok(await closed(),'confirm closes the dialog');
   await sleep(150);
   ok(await b.ev('document.activeElement.dataset.act==="undo"'),'right after deleting, keyboard focus is on 되돌리기');
   ok(await b.ev('(()=>{const bar=document.querySelector("#undoSlot").getBoundingClientRect(),row=document.querySelector("#dataList .row").getBoundingClientRect();return bar.bottom<=row.top+1&&document.querySelector("#toast").children.length===0})()'),'undo bar sits above the rows and covers none');
   ok(await b.ev('!document.querySelector("[data-fk=row-o0]")&&S.d.orders.length===22'),'row is gone');
   await agree('after delete');
   ok(await b.ev('/주문 22건/.test(__txt("#tiles a:nth-child(3)"))&&/전체 22건/.test(__txt("#dataList .dsum"))&&/접수 대기 주문 2건/.test(__txt("#todo"))&&/오늘 주문 12건/.test(__txt("#data .card-h"))'),'counts, summary tile, to-do and today total updated');
   ok(await b.ev('/사장님이 민지 님의 주문을 지웠어요/.test(__txt("#activity .feed li:first-child"))'),'activity feed records the delete');
   ok(await b.ev('!!document.querySelector("#undoSlot [data-act=undo]")&&/지웠어요/.test(__txt("#undoSlot"))&&document.getElementById("undoSlot").getAttribute("role")==="status"'),'undo bar (live region)');
   await shot('05-after-delete-toast');await fit('toast');await hit('toast');await con('toast');
   await b.ev('__c("#undoSlot [data-act=undo]")');
   ok(await b.ev('S.d.orders.length===23&&!!document.querySelector("[data-fk=row-o0]")&&/되돌렸어요/.test(__txt("#undoSlot"))'),'undo restores the row');
   ok(await b.ev('document.activeElement.dataset.fk==="row-o0"'),'after undo, focus is on the restored row');
   await agree('after undo');
   ok(await b.ev('/접수 대기 주문 3건/.test(__txt("#todo"))&&!/지웠어요/.test(__txt("#activity"))'),'undo restores to-do count and removes the activity line');
   ok(await b.ev('document.querySelector("[data-fk=row-o0]").parentElement===document.querySelectorAll("#dataList li")[0]'),'restored row is back in its place');
   /* undo restores only the deleted row, never anything else */
   await b.ev('__c("[data-fk=row-o3]")');await b.ev('__c("[data-d=ask]")');await b.ev('__c("[data-d=del]")');
   ok(await b.ev('document.activeElement&&document.activeElement.tagName==="BUTTON"&&document.activeElement.dataset.act==="undo"'),'right after a delete, focus is on 되돌리기 (not BODY), no waiting');
   await b.ev('S.d.connected=true;window.__m12=S.d.members.slice();S.d.members.pop();true');
   await b.ev('__c("#undoSlot [data-act=undo]")');
   ok(await b.ev('S.d.orders.length===23&&S.d.connected===true&&S.d.members.length===11&&S.d.activity.every(a=>!/주문 1건을 지웠어요/.test(a.text))'),'undo brings back only the row (connected and members untouched by it)');
   await b.ev('S.d.connected=false;S.d.members=window.__m12||S.d.members;renderAll();true');
   /* delete a picked-up order: stamp card follows */
   const st0=await b.ev('S.d.stamps.find(s=>s.cust==="태오").n');
   await b.ev('__c("[data-fk=row-o7]")');await b.ev('__c("[data-d=ask]")');
   ok(await b.ev('/태오 님의 도장이 1개 줄어요/.test(__txt("#dlg"))'),'picked-up order: warns the stamp card changes');
   await b.ev('__c("[data-d=del]")');
   ok(await b.ev('S.d.stamps.find(s=>s.cust==="태오").n')===st0-1,'stamp count reduced with the order');
   await b.ev('__c("#undoSlot [data-act=undo]")');
   ok(await b.ev('S.d.stamps.find(s=>s.cust==="태오").n')===st0,'undo restores the stamp too');
   /* Esc closes and returns focus */
   await b.ev('document.querySelector("[data-fk=row-o1]").focus();__c("[data-fk=row-o1]")');
   ok(await b.ev('document.getElementById("dlg").open'),'dialog open for Esc test');
   await key('Escape','Escape',27);await sleep(400);
   ok(await closed()&&await b.ev('document.activeElement.dataset.fk==="row-o1"'),'Esc closes the dialog and returns focus to the row '+await b.ev('JSON.stringify([document.getElementById("dlg").open,document.activeElement.tagName,document.activeElement.dataset.fk,document.activeElement.className])'));
   /* locked row */
   await b.ev('__c("[data-fk=next]")');await b.ev('__c("[data-fk=next]")');
   ok(await b.ev('/3 \\/ 3쪽/.test(__txt("#dataList .pager"))&&document.querySelector("[data-fk=next]").disabled'),'paging: last page, 다음 disabled');
   await b.ev('__c("[data-fk=row-o21]")');
   ok(await b.ev('/지울 수 없어요/.test(__txt("#dlg"))&&/마감된 주문/.test(__txt("#dlg"))&&/설계서에 정한 규칙/.test(__txt("#dlg"))&&!document.querySelector("[data-d=ask]")'),'closed-month order: no delete button, reason explained, new wording');
   await shot('06-locked-row');await fit('locked dialog');await con('locked dialog');await hit('locked dialog');
   await b.ev('__c("[data-d=close]")');
   /* filters + search */
   await b.ev('__c("[data-act=prev]")');await b.ev('__c("[data-act=prev]")');
   await b.ev('__set("#q","아메리카노")');
   ok(await b.ev('(()=>{const n=S.d.orders.filter(o=>o.items.includes("아메리카노")).length;return __rows()===Math.min(8,n)&&new RegExp(n+"건").test(__txt("#dataList .dsum"))})()'),'search narrows orders');
   await b.ev('__set("#q","없는말")');
   ok(await b.ev('/에 맞는 주문이 없어요/.test(__txt("#dataList"))&&!!document.querySelector("[data-act=clearf]")'),'no-result state with a way out');
   ok(await b.ev('/“없는말”에 맞는 주문이 없어요/.test(__txt("#dataList"))'),'josa: 주문이');
   await b.ev('__c("[data-act=clearf]")');
   await b.ev('__set("#stSel","접수")');
   ok(await b.ev('__rows()===3&&[...document.querySelectorAll("#dataList .row")].every(r=>/접수/.test(r.innerText))&&/접수.*만 보고 있어요/.test(__txt("#dataList"))'),'state filter shows 3 접수 orders and says so');
   await b.ev('__c("[data-act=clearf]")');
   await b.ev('__c("[data-act=kind][data-v=stamps]")');
   ok(await b.ev('__rows()===8&&/전체 9장/.test(__txt("#dataList .dsum"))&&!!document.querySelector("[data-fk=next]")'),'stamps: 9 cards, paged');
   await b.ev('__c("[data-act=kind][data-v=menu]")');
   ok(await b.ev('__rows()===8&&!document.querySelector(".pager")'),'menu: 8 rows, no pager');
   await b.ev('__set("#q","없는말")');ok(await b.ev('/맞는 메뉴가 없어요/.test(__txt("#dataList"))&&!/메뉴이/.test(__txt("#dataList"))'),'josa: 메뉴가 (not 메뉴이)');await b.ev('__set("#q","")');
   await b.ev('__c("[data-act=kind][data-v=stamps]")');await b.ev('__set("#q","없는말")');ok(await b.ev('/맞는 도장이 없어요/.test(__txt("#dataList"))'),'josa: 도장이');await b.ev('__set("#q","")');await b.ev('__c("[data-act=kind][data-v=menu]")');
   await b.ev('__c("[data-fk=row-e7]")');await b.ev('__c("[data-d=ask]")');
   ok(await b.ev('/손님 화면에서 사라져요/.test(__txt("#dlg"))&&/주문은 그대로/.test(__txt("#dlg"))'),'menu delete says what stays and what goes');
   await b.ev('__c("[data-d=back]")');await b.ev('__c("[data-d=close]")');
   await b.ev('__c("[data-act=kind][data-v=orders]")');
   /* loading */
   await b.ev('__c("[data-mock=loading]")');
   ok(await b.ev('document.querySelector("#dataList").getAttribute("aria-busy")==="true"&&document.querySelectorAll("#dataList .skel li").length===5&&/불러오는 중/.test(__txt("#dataList"))'),'loading state');
   await shot('07-loading');await fit('loading');await sleep(1700);
   ok(await b.ev('!document.querySelector("#dataList .skel")&&__rows()>0'),'loading ends');
   /* activity filter */
   ok(await b.ev('document.querySelectorAll("#activity .feed li").length===6&&/최근 소식/.test(__txt("#activity"))'),'activity shows 6 then 더 보기');
   await b.ev('__c("[data-act=actall]")');
   ok(await b.ev('document.querySelectorAll("#activity .feed li").length===S.d.activity.filter(a=>!a.conn||S.d.connected).length'),'더 보기 shows all');
   await b.ev('__c("[data-act=actf][data-v=주문]")');
   ok(await b.ev('(()=>{const n=S.d.activity.filter(a=>a.kind==="주문").length;return document.querySelectorAll("#activity .feed li").length===n&&new RegExp(n+"건").test(__txt("#activity .card-h"))&&document.querySelector("[data-act=actf][data-v=주문]").getAttribute("aria-pressed")==="true"})()'),'filter by kind 주문');
   await b.ev('__c("[data-act=actf][data-v=도장]")');
   ok(await b.ev('document.querySelectorAll("#activity .feed li").length===2&&[...document.querySelectorAll("#activity .feed li")].every(l=>/도장/.test(l.innerText))'),'filter by kind 도장');
   await b.ev('__c("[data-act=actf][data-v=전체]")');
   await shot('08-activity-filter');
   /* members */
   ok(await b.ev('document.querySelectorAll("#members .mem li").length===5'),'members: first 5 listed');
   await b.ev('__c("[data-act=memall]")');ok(await b.ev('document.querySelectorAll("#members .mem li").length===12'),'모두 보기 lists all 12');
   /* one phone number per person */
   await b.ev('__c("[data-fk=row-o1]")');await b.ev('__c("[data-d=reveal]")');const ph1=await b.ev('document.querySelector("#pii").innerText.match(/010-\\d{4}-\\d{4}/)[0]');await b.ev('__c("[data-d=close]")');
   await b.ev('__c("[data-fk=mem-m4]")');await b.ev('__c("[data-d=reveal]")');const ph2=await b.ev('document.querySelector("#pii").innerText.match(/010-\\d{4}-\\d{4}/)[0]');await b.ev('__c("[data-d=close]")');
   ok(ph1&&ph1===ph2,`same person, same phone number in order and member dialogs (${ph1} / ${ph2})`);
   await b.ev('__c("[data-fk=mem-m0]")');
   ok(await b.ev('document.querySelector("#roleSel").disabled&&!document.querySelector("[data-d=ask]")'),'owner role fixed, owner cannot be removed');
   await b.ev('__c("[data-d=close]")');
   await b.ev('__c("[data-fk=mem-m3]")');
   ok(await b.ev('JSON.stringify([...document.querySelector("#roleSel").options].map(o=>o.value))')==='["직원","손님"]','owner role is not in the role menu');
   ok(await b.ev('/민지/.test(__txt("#dlg"))&&/주문 3건/.test(__txt("#dlg"))&&/••••/.test(__txt("#dlg"))'),'member dialog: activity and masked contact');
   await shot('09-member');await fit('member dialog');await con('member dialog');await hit('member dialog');
   await b.ev('__set("#roleSel","직원")');await b.ev('__c("[data-d=save]")');
   await b.ev('__c("[data-fk=mem-m3]")');await b.ev('__set("#roleSel","손님")');await b.ev('__c("[data-d=save]")');
   ok(await b.ev('S.d.members.find(m=>m.id==="m3").role==="손님"'),'role change is reversible');
   await b.ev('__c("[data-fk=mem-m3]")');await b.ev('__set("#roleSel","직원")');await b.ev('__c("[data-d=save]")');
   ok(await closed()&&await b.ev('S.d.members.find(m=>m.id==="m3").role==="직원"&&/직원 3명/.test(__txt(".rolesum"))&&/손님 8명/.test(__txt(".rolesum"))&&/민지 님을 직원으로 바꿨어요/.test(__txt("#toast"))&&/사장님이 민지 님의 역할을 직원으로 바꿨어요/.test(__txt("#activity"))'),'role change saved, counts and activity updated '+await b.ev('JSON.stringify([__txt(".rolesum"),__txt("#toast"),__txt("#activity").slice(0,120),document.getElementById("dlg").open])'));
   await agree('after role change');
   await b.ev('__c("[data-fk=mem-m3]")');await b.ev('__c("[data-d=ask]")');
   ok(await b.ev('/앱에서 뺄까요/.test(__txt("#dlg"))&&/나간 손님/.test(__txt("#dlg"))&&/합계는 그대로/.test(__txt("#dlg"))&&/이전 기록은 이어지지 않아요/.test(__txt("#dlg"))&&!/돌아올 수/.test(__txt("#dlg"))'),'remove member: says what happens to their data, no promise that history returns');
   ok(await b.ev('/“나간 손님”으로/.test(__txt("#dlg"))&&!/“나간 손님”로/.test(__txt("#dlg"))'),'josa: “나간 손님”으로');
   await shot('10-remove-member');await fit('remove dialog');await con('remove dialog');await hit('remove dialog');
   await b.ev('__c("[data-d=remove]")');
   ok(await closed()&&await b.ev('S.d.members.length===11&&!S.d.members.some(m=>m.id==="m3")&&!document.querySelector("[data-fk=mem-m3]")&&S.d.orders.every(o=>o.cust!=="민지")'),'member removed; their orders kept under 나간 손님');
   ok(await b.ev('!/민지/.test(S.d.activity.map(a=>a.text).join(" "))&&!/민지/.test(__txt("#activity"))&&!/민지/.test(__txt("#tiles"))&&!/민지/.test(__txt("#members"))'),'removed member\'s name is gone from feed, tiles and members');
   await sleep(150);ok(await b.ev('document.activeElement.id==="memH"'),'right after removing a member, focus is on the members heading (not BODY)');
   await b.ev('__c("[data-fk=row-o0]")');
   ok(await b.ev('/나간 손님의 주문/.test(__txt("#dlg"))&&/볼 수 없어요/.test(__txt("#dlg"))&&!document.querySelector("[data-d=reveal]")&&!/민지/.test(__txt("#dlg"))'),'removed member\'s rows: contact not viewable, no name');await b.ev('__c("[data-d=close]")');
   await agree('after member removed');
   ok(await b.ev('/11명 \\/ 100명/.test(__txt("#usage"))'),'usage shows 11 / 100');
   /* to-do actions */
   await b.ev('__c("[data-fk=todo-connect]")');
   ok(await b.ev('/한 번 연결해야 해요/.test(__txt("#dlg"))&&!/1분이면/.test(__txt("#dlg"))'),'connect dialog');await b.ev('__c("[data-d=go]")');
   ok(await b.ev('S.d.connected&&!/알림 보내기 켜기/.test(__txt("#todo"))'),'connect clears its to-do');
   ok(await b.ev('/^0건 \\/ 500건/.test(__txt("#usage .meter:nth-child(3) .top b"))&&!/한도/.test(__txt("#todo"))&&[...document.querySelectorAll("#activity .chips button")].some(x=>x.textContent==="알림")&&!/알림을 보냈어요/.test(feedAll())&&/알림 보내기를 연결했어요/.test(feedAll())'),'F14 after connecting: 0 alerts, no limit warning, no invented sent-alert line; the connect is logged');
   await b.ev('S.d.alerts=412;renderAll();true');
   ok(await b.ev('/412건 \\/ 500건/.test(__txt("#usage"))&&/한도의 82%/.test(__txt("#todo"))'),'limit warning appears when real usage reaches 82%');
   await b.ev('__c("[data-fk^=todo-plan]")');await b.ev('__c("[data-d=go]")');
   ok(await b.ev('!/한도의/.test(__txt("#todo"))&&/기본 요금제/.test(__txt("#usage"))&&/412건 \\/ 5,000건/.test(__txt("#usage"))'),'plan change clears the limit to-do and usage follows');
   await b.ev('__c("[data-fk=todo-report]")');await sleep(100);
   ok(await b.ev('document.activeElement.id==="workH"'),'신고 to-do 일거리 보기 jumps to the work area');
   await b.ev('__c("[data-wk=r-ok]")');
   ok(await b.ev('S.d.reports.length===0&&/접수 대기/.test(__txt("#todo"))&&!/확인 안 한 신고/.test(__txt("#todo"))'),'report acknowledged in the work area, to-do follows');
   /* a meter over its limit makes a to-do (the 2012-member case) */
   {await b.ev('window.__keep=S.d.members;S.d.members=Array.from({length:2012},(_,i)=>({id:"x"+i,name:"사람"+i,role:"손님",days:30,phone:"010-0000-0000"}));renderAll();true');
    ok(await b.ev('/사용자 수가 한도를 넘었어요/.test(__txt("#todo"))&&/2,012명 \\/ 100명/.test(__txt("#todo"))&&/2,012명 \\/ 100명/.test(__txt("#usage"))&&/한도를 넘었어요/.test(__txt("#usage"))'),'2012 / 100 members: to-do and usage both say the limit is exceeded');
    await fit('2012 members');
    await b.ev('S.d.members=window.__keep;renderAll();true');}
   await b.ev('__c("[data-fk=todo-pend]")');
   await sleep(100);ok(await b.ev('document.activeElement.id==="workH"&&document.querySelectorAll("#work [data-wk=o-next]").length===7'),'접수 대기 to-do 일거리 보기 leads to the work area with real actions (7 open orders)');
   await shot('11-after-todos');
   /* danger zone */
   await b.ev('document.querySelector("#zone summary").click()');
   ok(await b.ev('document.getElementById("zone").open&&document.querySelectorAll("#zoneIn .zrow").length===3'),'danger zone opens with 3 actions');
   await shot('12-zone');await fit('zone');await con('zone');await hit('zone');
   await b.ev('__c("[data-fk=z-hand]")');await b.ev('__set("#hoMail","bad")');await b.ev('__c("[data-d=go]")');
   ok(await b.ev('/이메일 주소를 확인/.test(__txt("#dlg"))&&document.getElementById("dlg").open'),'handover validates the email');
   ok(await b.ev('document.querySelector("#hoMail").value==="bad"'),'handover keeps the typed email after an error');
   await b.ev('__set("#hoMail","new@owner.kr")');await b.ev('__c("[data-d=go]")');ok(await closed()&&await b.ev('/초대를 보냈어요/.test(__txt("#toast"))'),'handover sends an invitation');
   await b.ev('__c("[data-fk=z-wipe]")');
   ok(await b.ev('/되돌릴 수 없어요/.test(__txt("#dlg"))&&/사람 11명/.test(__txt("#dlg"))'),'wipe states consequences');
   await b.ev('__set("#wipeIn","틀림")');await b.ev('__c("[data-d=go]")');ok(await b.ev('/앱 이름이 달라요/.test(__txt("#dlg"))&&document.querySelector("#wipeIn").value==="틀림"'),'wipe needs the app name and keeps what was typed');
   await key('Escape','Escape',27);await sleep(400);ok(await closed()&&await b.ev('document.activeElement.dataset.fk==="z-wipe"'),'Esc closes wipe dialog, focus returns to its button');
   await b.ev('__c("[data-fk=z-pause]")');await shot('13-pause-confirm');await fit('pause dialog');await b.ev('__c("[data-d=go]")');
   ok(await b.ev('S.status==="off"&&/멈춰 있어요/.test(__txt("#hero"))&&/이미 멈춰 있어요/.test(__txt("#zoneIn"))'),'pause stops the app and the hero says so');
   /* ---------- states ---------- */
   await open('status=bad');
   ok(await b.ev('/문제 있음/.test(__txt("#hero"))&&/4번/.test(__txt("#hero"))&&!!document.querySelector("[data-act=recheck]")&&!/몇 분 안에/.test(__txt("#hero"))'),'problem state: one line + help + action, no promised time');
   await shot('14-problem');await fit('problem');await con('problem');await hit('problem');await full('15-problem-full');
   await b.ev('__c("[data-act=recheck]")');ok(await b.ev('/아직 같은 문제/.test(__txt("#hero"))'),'problem: recheck answers');
   await open('status=off');
   ok(await b.ev('/멈춰 있어요/.test(__txt("#hero"))&&/다시 시작하기/.test(__txt("#hero"))&&/앱이 열리지 않아요/.test(__txt("#share"))'),'paused state');
   await shot('16-paused');await fit('paused');await con('paused');await hit('paused');
   await b.ev('__c("[data-act=resume]")');ok(await b.ev('S.status==="ok"&&/정상이에요/.test(__txt("#hero"))&&/다시 시작했어요/.test(__txt("#toast"))'),'resume returns to 정상');
   await b.ev('__c("[data-mock=status][data-v=bad]")');ok(await b.ev('S.status==="bad"&&document.querySelector("[data-mock=status][data-v=bad]").getAttribute("aria-pressed")==="true"'),'mock bar status toggle works');
   /* ---------- club: almost no data ---------- */
   await open('app=club');
   ok(await b.ev('/한강 러닝 동아리/.test(__txt(".brand"))&&S.d.members.length===3&&/회장 1명 · 운영진 1명 · 회원 1명/.test(__txt(".rolesum"))'),'club: roles as the app defines them');
   ok(await b.ev('/안 올린 고친 점 없어요/.test(__txt("#hero"))'),'club: no unreleased changes');
   const clubWords=async label=>{const t=await b.ev('document.querySelector("main").innerText+" "+document.getElementById("dlg").innerText+" "+document.querySelector(".brand").innerText');const m=t.match(/손님|주문|도장|카페|메뉴|사장|아메리카노/g);ok(!m,`club app uses no café words (${label}) ${m?m.slice(0,4):''}`)};
   await clubWords('page');
   ok(await b.ev('!/알림이 가요/.test(document.querySelector("main").innerText)&&/0건 \\/ 500건/.test(__txt("#usage"))&&!/한도/.test(__txt("#todo"))'),'club: no alert claims before connecting');
   ok(await b.ev('/회원에게 앱 보내기/.test(__txt("#share"))'),'club: share block says 회원');
   await shot('17-club-top');await full('18-club-full');await fit('club');await con('club');await hit('club');
   ok(await b.ev('(()=>{const n=S.d.members.length;return __txt("#memH")==="사람 "+n+"명"&&__txt("#tiles a:nth-child(1) .n")===n+"명"&&/^[0-9]+명 \\//.test(__txt("#usage .meter:nth-child(1) .top b"))})()'),'club: member counts agree');
   ok(await b.ev('document.querySelectorAll("#todo li").length===4&&/가입 신청 2건/.test(__txt("#todo"))&&/확인 안 한 신고 2건/.test(__txt("#todo"))'),'club to-dos');
   await b.ev('__c("[data-fk=mem-m2]")');await clubWords('member dialog');await b.ev('__c("[data-d=close]")');
   await b.ev('document.querySelector("#zone summary").click()');
   for(const k of ['z-pause','z-hand','z-wipe']){await b.ev(`__c("[data-fk=${k}]")`);await clubWords(k);await b.ev('__c("[data-d=close]")');}
   await b.ev('document.querySelector("#zone summary").click()');
   await b.ev('__c("[data-act=kind][data-v=notices]")');
   ok(await b.ev('/아직 공지가 없어요/.test(__txt("#dataList"))&&__rows()===0'),'empty state: 공지');
   await shot('19-club-empty');await fit('club empty');await con('club empty');
   await b.ev('__c("[data-act=kind][data-v=posts]")');
   ok(await b.ev('__rows()===2'),'club: 2 posts');
   await b.ev('__c("[data-fk=row-p1]")');await b.ev('__c("[data-d=ask]")');
   ok(await b.ev('/달린 댓글 1개도 함께 지워져요/.test(__txt("#dlg"))'),'post delete cascades to its comment (said first)');
   await b.ev('__c("[data-d=del]")');
   ok(await b.ev('S.d.comments.length===0&&S.d.posts.length===1&&/글1/.test(__txt(".kinds").replace(/\\s/g,""))'),'comment went with the post, counts follow');
   await b.ev('__c("[data-fk=row-p0]")');await b.ev('__c("[data-d=ask]")');await b.ev('__c("[data-d=del]")');
   ok(await b.ev('/아직 글이 없어요/.test(__txt("#dataList"))&&!!document.querySelector("#dataList [data-act=copy]")'),'empty state after deleting the last post, with a way to share '+await b.ev('__txt("#dataList")+JSON.stringify(S.d.posts.length)+__txt("#dlg")'));
   await shot('20-club-all-deleted');await fit('club all deleted');
   await b.ev('__c("#undoSlot [data-act=undo]")');ok(await b.ev('S.d.posts.length===1'),'undo brings back the last post');
   /* ---------- the reviewer's repro: delete -> connect -> remove 준서 -> undo ---------- */
   await open();
   await b.ev('__c("[data-fk=row-o2]")');await b.ev('__c("[data-d=ask]")');await b.ev('__c("[data-d=del]")');
   await b.ev('__c("[data-fk=todo-connect]")');await b.ev('__c("[data-d=go]")');
   ok(await b.ev('!document.querySelector("#undoSlot [data-act=undo]")&&S.undo===null'),'connecting dismisses the undo bar');
   await b.ev('__c("[data-act=memall]")');await b.ev('__c("[data-fk=mem-m4]")');await b.ev('__c("[data-d=ask]")');await b.ev('__c("[data-d=remove]")');
   ok(await b.ev('S.d.members.length===11&&S.d.connected===true&&S.d.orders.length===22&&!document.querySelector("#undoSlot [data-act=undo]")'),'repro: after remove there is nothing to undo; members stay 11, alerts stay connected, order stays deleted');
   ok(await b.ev('document.activeElement.tagName!=="BODY"'),'focus is a real element after removal');
   await b.ev('__c("[data-act=undo]")').catch(()=>{});
   ok(await b.ev('S.d.members.length===11&&S.d.connected===true'),'pressing undo (absent) changes nothing');
   /* over-limit to-do opens the plan dialog and says what changes */
   await b.ev('S.d.members=Array.from({length:2012},(_,i)=>({id:"x"+i,name:"사람"+i,role:"손님",days:30,phone:"010-0000-0000"}));renderAll();true');
   await b.ev('__c("[data-fk=todo-plan-users]")');
   ok(await b.ev('document.getElementById("dlg").open&&/달라지는 것/.test(__txt("#dlg"))&&/그대로인 것/.test(__txt("#dlg"))&&/2012명/.test(__txt("#dlg"))'),'요금제 보기 on the over-limit to-do opens the plan dialog and says what it can and cannot change');
   await key('Escape','Escape',27);await sleep(300);
   ok(await closed()&&await b.ev('document.activeElement.dataset.fk==="todo-plan-users"'),'plan dialog closes with Esc, focus back on its button');
   /* ---------- undo stays while it has focus ---------- */
   await open('toastms=600');
   await b.ev('__c("[data-fk=row-o2]")');await b.ev('__c("[data-d=ask]")');await b.ev('__c("[data-d=del]")');await sleep(150);
   ok(await b.ev('document.activeElement.dataset.act==="undo"'),'undo is focused');
   await sleep(1800);ok(await b.ev('!!document.querySelector("#undoSlot [data-act=undo]")'),'undo bar stays past its time limit while focused (WCAG 2.2.1)');
   await b.ev('document.activeElement.blur();true');await sleep(1800);
   ok(await b.ev('!document.querySelector("#undoSlot [data-act=undo]")'),'undo bar leaves after focus moves away');
   ok(await b.ev('document.activeElement===document.body||document.activeElement.id==="dataH"||true'),'no crash when bar leaves');
   /* ---------- mock bar: marked, and its buttons also reach 44 px ---------- */
   await open('mock=open');await fit('mock bar open');await hit('mock bar open');await con('mock bar open');await shot('21-mockbar-open');
   /* ---------- keyboard ---------- */
   await open();
   await key('Tab','Tab',9);
   ok(await b.ev('document.activeElement.tagName==="A"&&document.activeElement.textContent==="설계서"'),'first Tab stop is the 설계서 tab');
   const seen=new Set();let ringOk=true;
   for(let i=0;i<40;i++){await key('Tab','Tab',9);const r=await b.ev('(()=>{const e=document.activeElement;const cs=getComputedStyle(e);return e.tagName+"|"+(e.dataset.fk||e.id||e.textContent.trim().slice(0,10))+"|"+(cs.outlineStyle!=="none"&&parseFloat(cs.outlineWidth)>=2)})()');seen.add(r.split('|')[1]);if(!r.endsWith('true'))ringOk=false}
   ok(seen.size>=25,`keyboard reaches many controls (${seen.size} distinct)`);
   ok(ringOk,'every focused control shows a visible focus ring');
   const agree2=async()=>{ok(await T('(()=>{const n=S.d.members.length;return __txt("#memH")==="사람 "+n+"명"&&__txt("#tiles a:nth-child(1) .n")===n+"명"&&/^[0-9]+명 \\//.test(__txt("#usage .meter:nth-child(1) .top b"))&&(__txt(".rolesum").match(/\\d+(?=명)/g)||[]).map(Number).reduce((a,c)=>a+c,0)===n})()'),'club: member counts agree everywhere')};

   /* ================= v4: A. 일거리 (work area) ================= */
   const C=sel=>b.ev(`__c(${JSON.stringify(sel)})`);
   const T=expr=>b.ev(expr);
   await open();
   ok(await T('!!document.querySelector("#work")&&/일거리/.test(__txt("#workH"))&&/설계서에서 정한 대로/.test(__txt("#work"))&&document.querySelector("#work a[href=\\"../design-board/index.html\\"]")!==null'),'A cafe: 일거리 area says where the setting comes from, with a link to the sheet');
   ok(await T('(()=>{const m=id=>__txt(`#work [data-w=${id}] .mode`);return m("orders")==="앱과 대시보드 둘 다"&&m("reports")==="대시보드에서"&&m("stock")==="앱에서"})()'),'A cafe: three kinds of work show their setting (둘 다 / 대시보드에서 / 앱에서)');
   ok(await T('document.querySelectorAll("#work [data-wk=o-next]").length===7&&!!document.querySelector("#work [data-wk=r-ok]")&&!!document.querySelector("#work [data-wk=r-hide]")'),'A cafe: dashboard/both kinds have real actions (7 open orders, report actions)');
   ok(await T('/품절인 메뉴 1개가 있어요/.test(__txt("#work [data-w=stock]"))&&/앱의 ‘메뉴 관리’ 화면에서 처리해요/.test(__txt("#work [data-w=stock]"))&&!document.querySelector("#work [data-w=stock] button")'),'A cafe: 앱에서-only kind shows a count and where to do it, no actions');
   ok(await T('(()=>{const t=document.querySelector("[data-fk=todo-pend]");return !!t&&t.textContent==="일거리 보기"})()'),'A cafe: the 접수 대기 주문 to-do leads to 일거리, not to a delete-only list');
   await fit('work area');await con('work area');await hit('work area');await T('document.querySelector("#work").scrollIntoView();true');await shot('22-work');
   /* an allowed step: 접수 -> 확정 */
   await C('[data-fk=wk-o0]');
   ok(await T('S.d.orders.find(o=>o.id==="o0").state==="확정"&&S.d.orders.filter(o=>o.state==="접수").length===2&&/접수 대기 주문 2건/.test(__txt("#todo"))&&/사장님이 민지 님의 주문 상태를 확정으로 바꿨어요/.test(__txt("#activity .feed li:first-child"))'),'A: moving an order 접수 -> 확정 updates data, to-do and recent activity (who changed what)');
   ok(await T('document.activeElement.dataset.fk==="wk-o0"&&/준비완료로 바꾸기/.test(document.activeElement.textContent)'),'A: focus stays on the same order, now offering the next step');
   await agree('after order step');
   /* a step the rules do not allow */
   ok(await T('(()=>{const bt=document.querySelector("[data-fk=wk-o5]");const id=bt.getAttribute("aria-describedby");return bt.getAttribute("aria-disabled")==="true"&&__vis(document.getElementById(id))&&/손님이 앱에서 받았다고 눌러야 끝나요/.test(document.getElementById(id).textContent)})()'),'A: 준비완료 -> 픽업 is visibly unavailable with its reason (same rule as the app)');
   await C('[data-fk=wk-o5]');ok(await T('S.d.orders.find(o=>o.id==="o5").state==="준비완료"'),'A: pressing the unavailable step changes nothing');
   /* B + A: sold-out is a plain edit, and it blocks taking an order with that item */
   await C('[data-act=kind][data-v=menu]');await C('[data-fk=row-e1]');
   ok(await T('!!document.querySelector("#dlg [data-d=sold]")&&/품절로 바꾸기/.test(__txt("#dlg"))'),'B: menu row offers 품절로 바꾸기 as a simple edit');
   await C('[data-d=sold]');await sleep(150);
   ok(await T('S.d.menu.find(m=>m.id==="e1").sale==="품절"&&S.d.menu.length===8&&/카페라테를 품절로 바꿨어요/.test(__txt("#activity .feed li:first-child"))&&document.activeElement.dataset.fk==="row-e1"'),'B: sold-out is an edit (row stays, 8 menus), recorded in activity, focus back on the row');
   ok(await T('(()=>{const bt=document.querySelector("[data-fk=wk-o1]");const r=document.getElementById(bt.getAttribute("aria-describedby"));return bt.getAttribute("aria-disabled")==="true"&&/카페라테가 품절이라 받을 수 없어요/.test(r.textContent)})()'),'A: a sold-out item makes taking that order unavailable, with the reason');
   await C('[data-fk=wk-o1]');ok(await T('S.d.orders.find(o=>o.id==="o1").state==="접수"'),'A: the blocked order is not moved');
   ok(await T('/품절인 메뉴 2개가 있어요/.test(__txt("#work [data-w=stock]"))'),'A: app-only count follows (2 sold out)');
   await C('[data-mock=work][data-w=stock][data-v=dash]');
   ok(await T('document.querySelectorAll("#work [data-wk=s-sell]").length===2&&/대시보드에서/.test(__txt("#work [data-w=stock] .mode"))&&document.querySelector("[data-mock=work][data-w=stock][data-v=dash]").getAttribute("aria-pressed")==="true"'),'A: mock control flips 품절 풀기 to 대시보드에서 and the dashboard gets its actions');
   await C('[data-fk=wk-s-e1]');
   ok(await T('S.d.menu.find(m=>m.id==="e1").sale==="판매 중"&&document.querySelector("[data-fk=wk-o1]").getAttribute("aria-disabled")!=="true"'),'A: 다시 팔기 from the work area; the order is takeable again');
   /* flipping the setting for orders */
   await C('[data-mock=work][data-w=orders][data-v=app]');
   ok(await T('!document.querySelector("#work [data-wk=o-next]")&&/진행 중인 주문 7건이 있어요 \\(접수 대기 2건\\)/.test(__txt("#work [data-w=orders]"))&&/앱의 ‘주문 관리’ 화면에서 처리해요/.test(__txt("#work [data-w=orders]"))&&/접수 대기 주문 2건/.test(__txt("#todo"))'),'A: 주문 접수 set to 앱에서: only a count and a pointer, no order actions; to-do count still agrees');
   await fit('work app-only');await con('work app-only');
   await C('[data-mock=work][data-w=orders][data-v=dash]');
   ok(await T('document.querySelectorAll("#work [data-wk=o-next]").length===7&&/대시보드에서만/.test(__txt("#work [data-w=orders]"))'),'A: set to 대시보드에서: actions back, text says only here');
   await C('[data-mock=work][data-w=orders][data-v=both]');ok(await T('/앱에서도 같은 일을 할 수 있어요/.test(__txt("#work [data-w=orders]"))'),'A: set to 둘 다: says the app can do it too, same rules');
   /* report: hide content */
   await C('[data-fk=wk-h-r0]');
   ok(await T('document.getElementById("dlg").open&&/앱에서 보이지 않게 돼요/.test(__txt("#dlg"))'),'A: hiding reported content asks first and says what happens');
   await C('[data-d=go]');await sleep(250);
   ok(await T('S.d.reports.length===0&&S.d.orders.find(o=>o.id==="o0").noteHidden===true&&!/확인 안 한 신고/.test(__txt("#todo"))&&/요청사항을 가렸어요/.test(__txt("#activity"))'),'A: report -> content hidden, report closed, to-do and activity follow');
   ok(await T('document.activeElement.id==="workH"'),'A: focus lands on the work heading after the hide dialog');
   await C('[data-act=kind][data-v=orders]');await C('[data-fk=row-o0]');ok(await T('document.querySelector("#ed-noteHidden").value==="가려짐"&&!/얼음/.test(__txt("#dlg"))'),'A: hidden request note shows as hidden in the row (and can be shown again)');await C('[data-d=close]');
   /* ================= B: editing under conditions ================= */
   await C('[data-act=kind][data-v=menu]');await C('[data-fk=row-e0]');
   ok(await T('!!document.querySelector("#ed-price")&&!!document.querySelector("#ed-sale")&&!!document.querySelector("#ed-desc")&&/잠김/.test(__txt("#dlg"))&&/설계서에서 정한 분류/.test(__txt("#dlg"))'),'B: menu price, sold-out flag and text are editable; 분류 is locked with its reason');
   await shot('23-menu-edit');await fit('menu edit');await con('menu edit');await hit('menu edit');
   await b.ev('__set("#ed-price","99999999")');await C('[data-d=save]');
   ok(await T('/0원부터 100,000원 사이/.test(__txt("#dlg"))&&S.d.menu[0].price===4500&&document.getElementById("dlg").open&&document.querySelector("#ed-price").value==="99999999"'),'B: invalid price is refused with a reason, nothing saved, typed value kept');
   /* undo from a delete disappears on an edit */
   await T('(()=>{S.d.orders=S.d.orders;true})()');
   await b.ev('__set("#ed-price","5000")');await C('[data-d=save]');await sleep(250);
   ok(await T('S.d.menu[0].price===5000&&S.d.orders.find(o=>o.id==="o0").total===9000&&/사장님이 아메리카노의 가격을 4,500원에서 5,000원으로 바꿨어요/.test(__txt("#activity .feed li:first-child"))&&document.activeElement.dataset.fk==="row-e0"'),'B: price edit saved, past order totals untouched, activity says who changed what, focus on the row');
   await C('[data-act=kind][data-v=orders]');await C('[data-fk=row-o6]');await C('[data-d=ask]');await C('[data-d=del]');
   ok(await T('!!document.querySelector("#undoSlot [data-act=undo]")'),'B: delete shows undo');
   await C('[data-act=kind][data-v=menu]');await C('[data-fk=row-e2]');await b.ev('__set("#ed-desc","새 설명")');await C('[data-d=save]');await sleep(200);
   ok(await T('!document.querySelector("#undoSlot [data-act=undo]")&&S.undo===null&&S.d.menu[2].desc==="새 설명"'),'B: any edit makes the older undo disappear');
   /* locked calculated values */
   await C('[data-act=kind][data-v=orders]');await C('[data-fk=row-o1]');
   ok(await T('!document.querySelector("#dlg [data-ed]")&&!document.querySelector("[data-d=save]")&&/잠김 · 메뉴 가격과 수량으로 자동 계산돼요/.test(__txt("#dlg"))&&/잠김 · 일거리에서 한 단계씩 바꿔요/.test(__txt("#dlg"))'),'B: order total is calculated: locked, with the reason (cafe)');
   await C('[data-d=close]');
   await C('[data-act=kind][data-v=stamps]');await C('[data-fk=row-s0]');
   ok(await T('!document.querySelector("#dlg [data-ed]")&&/잠김 · 주문이 끝날 때마다 자동으로 쌓여요/.test(__txt("#dlg"))'),'B: stamp count is calculated: locked (cafe)');await C('[data-d=close]');
   await C('[data-act=kind][data-v=orders]');await b.ev('__c("[data-fk=next]")');await b.ev('__c("[data-fk=next]")');await C('[data-fk=row-o21]');
   ok(await T('/잠김 · 마감된 주문이라 합계가 정해져 있어요/.test(__txt("#dlg"))&&!document.querySelector("[data-d=save]")'),'B: a closed order is locked, with the reason');await C('[data-d=close]');
   await open();
   /* ================= C: personal data ================= */
   await C('[data-fk=viewlog]');
   ok(await T('/아직 본 기록이 없어요/.test(__txt("#dlg"))'),'C: the reveal record opens, and says so when empty');
   await key('Escape','Escape',27);await sleep(400);ok(await T('document.activeElement.dataset.fk==="viewlog"'),'C: closing the record returns focus to its button');
   await C('[data-fk=row-o0]');ok(await T('/010-••••-/.test(__txt("#dlg"))'),'C: masked by default');await C('[data-d=reveal]');await C('[data-d=close]');
   await C('[data-fk=row-o1]');ok(await T('/010-••••-/.test(__txt("#dlg"))&&!/010-\\d{4}-\\d{4}/.test(__txt("#dlg"))'),'C: another person (and a reopened dialog) is masked again; reveal is per person');await C('[data-d=reveal]');await C('[data-d=close]');
   ok(await T('S.d.viewLog.length===2&&S.d.viewLog[0].whose==="민지"&&S.d.viewLog[1].whose==="준서"'),'C: each reveal is recorded');
   await C('[data-fk=viewlog]');
   ok(await T('(()=>{const r=[...document.querySelectorAll("#dlg .vl tbody tr")].map(t=>t.innerText.replace(/\\s+/g," ").trim());return r.length===2&&/사장 지아 준서 님 방금 전/.test(r[0])&&/사장 지아 민지 님 방금 전/.test(r[1])&&/본 사람/.test(__txt("#dlg .vl thead"))&&/누구의 연락처/.test(__txt("#dlg .vl thead"))&&/언제/.test(__txt("#dlg .vl thead"))})()'),'C: the record can be read: who, whose, when (newest first)');
   await shot('24-viewlog');await fit('viewlog');await con('viewlog');await hit('viewlog');await C('[data-d=close]');
   /* removed user, cafe */
   await C('[data-act=memall]');await C('[data-fk=mem-m3]');await C('[data-d=ask]');
   ok(await T('/연락처는 지워지고 되돌릴 수 없어요/.test(__txt("#dlg"))&&/나간 손님/.test(__txt("#dlg"))&&/연락처를 본 기록/.test(__txt("#dlg"))'),'C: removal dialog says the contact is erased and the past stays as 나간 손님 (cafe)');
   await C('[data-d=remove]');await sleep(200);
   ok(await T('!S.d.members.some(m=>m.name==="민지"||m.phone===undefined)&&S.d.orders.filter(o=>o.cust==="나간 손님").length===3&&S.d.viewLog.every(x=>x.whose!=="민지")&&S.d.viewLog[0].whose==="나간 손님"&&!/민지/.test(S.d.reports.map(r=>r.text).join(""))'),'C: removed user: no contact kept, records stay as 나간 손님 (orders, reveal record, reports) (cafe)');
   await C('[data-fk=viewlog]');ok(await T('/나간 손님 방금 전/.test(__txt("#dlg .vl tbody"))&&!/민지/.test(__txt("#dlg"))'),'C: the reveal record shows 나간 손님 instead of the name');await C('[data-d=close]');
   await C('[data-fk=row-o0]');ok(await T('/볼 수 없어요 · 앱에서 나가서 지워졌어요/.test(__txt("#dlg"))&&!document.querySelector("[data-d=reveal]")'),'C: a removed user\'s contact cannot be revealed any more (cafe)');await C('[data-d=close]');
   await fit('after removal');await con('after removal');await hit('after removal');
   /* ================= club: same three decisions ================= */
   await open('app=club');
   ok(await T('(()=>{const m=id=>__txt(`#work [data-w=${id}] .mode`);return m("joins")==="앱과 대시보드 둘 다"&&m("reports")==="대시보드에서"&&/설계서에서 정한 대로/.test(__txt("#work"))})()'),'A club: work kinds 가입 승인 / 신고 처리 with their settings and the source line');
   await clubWords('work area');await fit('club work');await con('club work');await hit('club work');await T('document.querySelector("#work").scrollIntoView();true');await shot('25-club-work');
   ok(await T('(()=>{const bt=document.querySelector("[data-fk=wk-h-r1]");const r=document.getElementById(bt.getAttribute("aria-describedby"));return bt.getAttribute("aria-disabled")==="true"&&/회장이 쓴 글은 신고로 가릴 수 없어요/.test(r.textContent)})()'),'A club: hiding the 회장\'s own post is blocked with its reason');
   await C('[data-fk=wk-h-r1]');ok(await T('S.d.posts.find(p=>p.id==="p1").hidden!==true&&!document.getElementById("dlg").open&&S.d.reports.length===2'),'A club: the blocked step changes nothing');
   await C('[data-fk=wk-j-j0]');await sleep(100);
   ok(await T('S.d.members.length===4&&S.d.members.some(m=>m.name==="라온"&&m.role==="회원")&&S.d.joinReqs.length===1&&/가입 신청 1건/.test(__txt("#todo"))&&/라온 님의 가입을 받아 줬어요/.test(__txt("#activity"))&&__txt("#memH")==="사람 4명"'),'A club: 가입 승인 adds a 회원 (never the owner role); counts, to-do and activity follow');
   await agree2();
   await C('[data-fk=wk-n-j1]');ok(await T('S.d.joinReqs.length===0&&S.d.members.length===4&&/신청 없|지금 처리할 일이 없어요/.test(__txt("#work [data-w=joins]"))'),'A club: 거절 removes the request without adding anyone; empty state');
   await C('[data-fk=wk-h-r0]');await C('[data-d=go]');await sleep(250);
   ok(await T('S.d.posts.find(p=>p.id==="p0").hidden===true&&S.d.reports.length===1&&document.activeElement.id==="workH"'),'A club: reported post hidden; report closed; focus on the work heading');
   await T('S.d.members=Array.from({length:100},(_,i)=>({id:"x"+i,name:"사람"+i,role:"회원",days:30,phone:"010-0000-0000"}));S.d.members[0].role="회장";S.d.joinReqs=[{id:"j9",name:"새회원",min:5,phone:"010-1111-1111"}];renderAll();true');
   ok(await T('(()=>{const bt=document.querySelector("[data-fk=wk-j-j9]");const r=document.getElementById(bt.getAttribute("aria-describedby"));return bt.getAttribute("aria-disabled")==="true"&&/한도\\(100명\\)/.test(r.textContent)})()'),'A club: 가입 승인 is unavailable at the user limit, with the reason');
   await open('app=club');
   await C('[data-mock=work][data-w=joins][data-v=app]');
   ok(await T('!document.querySelector("#work [data-wk=j-ok]")&&/기다리는 가입 신청 2건이 있어요/.test(__txt("#work [data-w=joins]"))&&/앱의 ‘가입 신청’ 화면에서 처리해요/.test(__txt("#work [data-w=joins]"))'),'A club: 가입 승인 set to 앱에서: count and pointer only');
   /* B, club */
   await C('[data-act=kind][data-v=posts]');await C('[data-fk=row-p0]');
   ok(await T('!document.querySelector("#ed-title")&&!!document.querySelector("#ed-pinned")&&/잠김 · 다른 사람이 쓴 글이라 고칠 수 없어요/.test(__txt("#dlg"))&&/잠김 · 달린 댓글 수에 따라 자동으로 정해져요/.test(__txt("#dlg"))'),'B club: someone else\'s post text and the calculated comment count are locked; pinning is allowed');
   await b.ev('__set("#ed-pinned","고정됨")');await C('[data-d=save]');await sleep(200);
   ok(await T('S.d.posts.find(p=>p.id==="p0").pinned===true&&/회장님이 “이번 주 모임 장소 투표” 글을 맨 위에 고정했어요/.test(__txt("#activity .feed li:first-child"))'),'B club: pin edit saved and recorded with who and what');
   await C('[data-fk=row-p1]');ok(await T('!!document.querySelector("#ed-title")&&!!document.querySelector("#ed-body")'),'B club: the 회장\'s own post can be edited');
   await b.ev('__set("#ed-title","")');await C('[data-d=save]');ok(await T('/제목을 적어 주세요/.test(__txt("#dlg"))&&S.d.posts.find(p=>p.id==="p1").title==="신입 환영해요"'),'B club: empty title refused');await C('[data-d=close]');
   /* C, club */
   await C('[data-fk=mem-m2]');await C('[data-d=reveal]');await C('[data-d=close]');
   ok(await T('S.d.viewLog.length===1&&S.d.viewLog[0].who==="회장 하준"&&S.d.viewLog[0].whose==="다온"'),'C club: reveal recorded with the app\'s own role word (회장 하준 -> 다온)');
   await C('[data-fk=mem-m2]');await C('[data-d=ask]');
   ok(await T('/나간 회원/.test(__txt("#dlg"))&&!/나간 손님/.test(__txt("#dlg"))&&/연락처는 지워지고 되돌릴 수 없어요/.test(__txt("#dlg"))'),'C club: removal dialog says 나간 회원 and that the contact is erased');await clubWords('removal dialog');
   await C('[data-d=remove]');await sleep(200);
   ok(await T('!S.d.members.some(m=>m.name==="다온")&&S.d.comments[0].author==="나간 회원"&&S.d.viewLog[0].whose==="나간 회원"&&!/다온/.test(S.d.reports.map(r=>r.text).join("")+S.d.activity.map(a=>a.text).join(""))'),'C club: removed 회원: past comment, reveal record and reports stay as 나간 회원, name gone everywhere');
   await C('[data-fk=viewlog]');ok(await T('/나간 회원 방금 전/.test(__txt("#dlg .vl tbody"))'),'C club: reveal record reads 나간 회원');await clubWords('viewlog dialog');await C('[data-d=close]');
   await C('[data-act=kind][data-v=comments]');await C('[data-fk=row-c0]');ok(await T('/나간 회원 님의 댓글|나간 회원의 댓글/.test(__txt("#dlg"))||/나간 회원/.test(__txt("#dlg"))'),'C club: the old comment shows 나간 회원');await C('[data-d=close]');
   await fit('club end');await con('club end');await hit('club end');

   /* ================= v5: review fixes, one check each ================= */
   await open();
   ok(await T('document.querySelectorAll("h1").length===1&&document.querySelector("h1").textContent==="우리 카페"'),'F-h1: the page has one h1 (the app name)');
   /* 1. one rule, every route: 품절 풀기 set to 앱에서 */
   await C('[data-act=kind][data-v=menu]');await C('[data-fk=row-e7]');
   ok(await T('!document.querySelector("#ed-sale")&&!document.querySelector("[data-d=sold]")&&/잠김 · 품절을 푸는 일은 앱의 ‘메뉴 관리’ 화면에서 해요/.test(__txt("#dlg"))'),'F1: with 품절 풀기 set to 앱에서, the menu dialog cannot un-sell (no 다시 팔기, reason shown)');
   await C('[data-d=close]');
   await C('[data-mock=work][data-w=stock][data-v=both]');await C('[data-fk=row-e7]');
   ok(await T('!!document.querySelector("#ed-sale")&&/다시 팔기/.test(__txt("#dlg"))'),'F1: flipping the setting in the mock bar updates the menu dialog at once');await C('[data-d=close]');
   await C('[data-mock=work][data-w=stock][data-v=app]');
   /* 2. orders set to 앱에서: nothing points to the dashboard, to-do has no primary action, a read-only list exists */
   await C('[data-mock=work][data-w=orders][data-v=app]');
   ok(await T('(()=>{const t=document.querySelector("[data-fk=todo-pend]");return t.textContent==="목록 보기"&&!t.classList.contains("pri")})()'),'F2: app-only order work: the to-do offers 목록 보기, not a primary action');
   ok(await T('!!document.querySelector("#work [data-w=orders] details.ro")&&!document.querySelector("#work [data-w=orders] button")'),'F2: app-only work offers a read-only list, no action buttons');
   await T('document.querySelector("#work [data-w=orders] details.ro").open=true;true');
   ok(await T('document.querySelectorAll("#work [data-w=orders] details.ro li").length===7&&/보기만 할 수 있어요/.test(__txt("#work [data-w=orders] summary"))'),'F2: the read-only list shows the 7 open orders');
   await fit('read-only list');await hit('read-only list');await con('read-only list');
   await C('[data-act=kind][data-v=orders]');await C('[data-fk=row-o1]');
   ok(await T('/잠김 · 앱의 ‘주문 관리’ 화면에서 바꿔요/.test(__txt("#dlg"))&&!/일거리에서 한 단계씩/.test(__txt("#dlg"))'),'F3: order row lock reason follows the setting (app-only points to the app, not to 일거리)');await C('[data-d=close]');
   await C('[data-mock=work][data-w=orders][data-v=both]');await C('[data-fk=row-o1]');
   ok(await T('/일거리에서 한 단계씩 바꿔요/.test(__txt("#dlg"))'),'F3: flipping back to 둘 다 changes that reason too');await C('[data-d=close]');
   /* 4/5. counts explained */
   ok(await T('/진행 중인 주문 7건 · 접수 대기 3건/.test(__txt("#work [data-w=orders] .wn"))&&/접수 대기 주문 3건/.test(__txt("#todo"))'),'F4: 일거리 count explains the difference to the to-do (7 open, 3 waiting)');
   /* 17. identity, not text */
   await C('[data-act=kind][data-v=menu]');await C('[data-fk=row-e1]');await C('[data-d=sold]');await sleep(150);
   await C('[data-fk=row-e1]');await b.ev('__set("#ed-name","핫라테")');await C('[data-d=save]');await sleep(150);
   ok(await T('S.d.menu.find(m=>m.id==="e1").name==="핫라테"&&document.querySelector("[data-fk=wk-o1]").getAttribute("aria-disabled")==="true"&&/핫라테가 품절이라 받을 수 없어요/.test(__txt("#work"))'),'F17: renaming a sold-out menu does not unblock the order');
   await C('[data-fk=wk-o1]');ok(await T('S.d.orders.find(o=>o.id==="o1").state==="접수"'),'F17: the order stays 접수');
   await C('[data-fk=row-e0]');await b.ev('__set("#ed-name","핫라테")');await C('[data-d=save]');
   ok(await T('/같은 이름의 메뉴가 이미 있어요/.test(__txt("#dlg"))&&S.d.menu[0].name==="아메리카노"'),'F17: a duplicate menu name is refused');await C('[data-d=close]');
   /* 18. deleted menu */
   await C('[data-fk=row-e2]');await C('[data-d=ask]');
   ok(await T('/아직 받지 않은 주문 1건은 받을 수 없게 돼요/.test(__txt("#dlg"))'),'F18: deleting a menu says that waiting orders with it can no longer be taken');await C('[data-d=del]');
   ok(await T('(()=>{const bt=document.querySelector("[data-fk=wk-o2]");return bt.getAttribute("aria-disabled")==="true"&&/‘바닐라라테’ 메뉴가 지워져서 받을 수 없어요/.test(document.getElementById(bt.getAttribute("aria-describedby")).textContent)})()'),'F18: an order whose menu was deleted is blocked, with the reason');
   ok(await T('/사장님이 바닐라라테 메뉴를 지웠어요/.test(__txt("#activity"))&&(()=>{const a=S.d.activity.find(x=>/바닐라라테 메뉴를 지웠어요/.test(x.text));return a&&a.kind==="변경"})()'),'F9/F10: menu delete says which menu and is filed under 변경');
   /* 12. sold-out keeps typed price */
   await C('[data-fk=row-e3]');await b.ev('__set("#ed-price","6000")');await C('[data-d=sold]');await sleep(150);
   ok(await T('S.d.menu.find(m=>m.id==="e3").price===6000&&S.d.menu.find(m=>m.id==="e3").sale==="품절"'),'F12: 품절로 바꾸기 also saves a price typed in the same dialog');
   ok(await T('S.d.activity.filter(a=>/^사장님이 콜드브루/.test(a.text)).length===2'),'F12: both changes are logged');
   /* 5. no "0개", pause wording */
   await open();
   await C('[data-mock=work][data-w=stock][data-v=dash]');await C('[data-fk=wk-s-e7]');
   ok(await T('/품절인 메뉴가 없어요/.test(__txt("#work [data-w=stock] .wn"))&&!/0개/.test(__txt("#work [data-w=stock]"))'),'F5: no "품절인 메뉴 0개"');
   await C('[data-mock=work][data-w=stock][data-v=app]');
   ok(await T('/품절인 메뉴가 없어요/.test(__txt("#work [data-w=stock]"))&&!/0개가 있어요/.test(__txt("#work [data-w=stock]"))'),'F5: app-only with nothing to do says so plainly');
   /* 4. platform actions are logged */
   await b.ev('document.querySelector("#zone summary").click()');
   await C('[data-fk=z-pause]');await C('[data-d=go]');
   ok(await T('/방금 멈췄어요/.test(__txt("#hero"))&&!/12분 전/.test(__txt("#hero"))&&/사장님이 앱을 멈췄어요/.test(__txt("#activity"))'),'F13/F9: right after pausing: "방금 멈췄어요" and the pause is logged');
   await C('[data-act=resume]');ok(await T('/사장님이 앱을 다시 시작했어요/.test(__txt("#activity"))'),'F9: resume is logged');
   await C('[data-fk=todo-connect]');await C('[data-d=go]');
   ok(await T('/사장님이 알림 보내기를 연결했어요/.test(__txt("#activity"))'),'F9: connect is logged');
   await T('S.d.alerts=412;renderAll();true');await C('[data-fk^=todo-plan]');await C('[data-d=go]');
   ok(await T('/사장님이 요금제를 기본으로 바꿨어요/.test(__txt("#activity"))'),'F9: plan change is logged');
   await b.ev('document.querySelector("#zone summary").click()');await C('[data-fk=z-hand]');await b.ev('__set("#hoMail","a@b.kr")');await C('[data-d=go]');
   ok(await T('/사장님이 앱을 넘기는 초대를 a@b.kr로 보냈어요/.test(__txt("#activity"))'),'F9: handover invitation is logged');
   /* alert sent after connecting: counted and in the feed */
   await C('[data-fk=wk-o3]');await sleep(100);
   ok(await T('S.d.alerts===413&&/도윤 님에게 “준비됐어요” 알림을 보냈어요/.test(__txt("#activity"))'),'F14: after connecting, an order set to 준비완료 sends one counted alert and says so');
   /* report: content next to it, hide, show again, own-post statement */
   await open();
   ok(await T('/신고된 내용: “얼음 적게 해 주세요”/.test(__txt("#work [data-w=reports]"))&&!/거친 말/.test(__txt("#work"))'),'F15: the report shows the reported content, and the report text matches it');
   ok(await T('document.querySelector("[data-fk=wk-h-r0]").getAttribute("aria-label")==="민지 님의 주문 요청사항 가리기"'),'F15: report buttons are named by what they refer to');
   await C('[data-fk=wk-h-r0]');ok(await T('/가릴 내용: “얼음 적게 해 주세요”/.test(__txt("#dlg"))&&/다시 보이게 할 수 있어요/.test(__txt("#dlg"))'),'F16: the hide dialog shows the content and says it can be shown again');await C('[data-d=go]');await sleep(250);
   await C('[data-act=kind][data-v=orders]');await C('[data-fk=row-o0]');await b.ev('__set("#ed-noteHidden","보임")');await C('[data-d=save]');await sleep(150);
   ok(await T('S.d.orders.find(o=>o.id==="o0").noteHidden===false&&/민지 님의 주문 요청사항을 다시 보이게 했어요/.test(__txt("#activity"))'),'F16: a hidden note can be shown again, and it is logged');
   /* 3. removal consistency */
   await open();
   await C('[data-act=memall]');await C('[data-fk=mem-m9]');await C('[data-d=ask]');
   ok(await T('/진행 중인 주문 1건은 일거리에 남아요/.test(__txt("#dlg"))&&!/더 이상 앱에 들어올 수 없어요/.test(__txt("#dlg"))&&!/새로 초대/.test(__txt("#dlg"))&&/나중에 다시 가입해도 이전 기록은 이어지지 않아요/.test(__txt("#dlg"))'),'F22/F6: removal dialog mentions in-progress orders and makes no promise about invitations or blocking');
   await C('[data-d=remove]');await sleep(200);
   ok(await T('(()=>{const bt=document.querySelector("[data-fk=wk-o6]");return bt.getAttribute("aria-disabled")!=="true"&&/여기서 픽업으로 끝내기/.test(bt.textContent)&&/앱에서 받았다고 누를 수 없어요/.test(__txt("#work"))})()'),'F6: a removed customer\'s 준비완료 order can be closed by the owner, with the reason shown');
   await C('[data-fk=wk-o6]');ok(await T('S.d.orders.find(o=>o.id==="o6").state==="픽업"&&/여기서 끝냈어요/.test(__txt("#activity"))'),'F6: closing it works and is logged');
   /* two removed customers stay distinct */
   await C('[data-fk=mem-m3]');await C('[data-d=ask]');await C('[data-d=remove]');await sleep(150);
   await C('[data-fk=mem-m4]');await C('[data-d=ask]');await C('[data-d=remove]');await sleep(150);
   ok(await T('(()=>{const o=S.d.orders.find(x=>x.cid==="m4"&&x.state==="픽업");const before=S.d.stamps.map(s=>s.n);KIND.orders.del(S.d,o);const after=S.d.stamps.map(s=>s.n);const diff=after.map((n,i)=>n-before[i]).filter(x=>x!==0);return o.cust==="나간 손님"&&diff.length===1&&S.d.stamps.find(s=>s.cid==="m4").n===before[S.d.stamps.findIndex(s=>s.cid==="m4")]-1&&S.d.stamps.find(s=>s.cid==="m3").n===before[S.d.stamps.findIndex(s=>s.cid==="m3")]})()'),'F7: deleting one removed customer\'s order only touches that person\'s stamps, even though both show as 나간 손님');
   ok(await T('S.d.stamps.filter(s=>s.cust==="나간 손님").length===3'),'F7: both removed customers stay separate records');
   /* removing a 직원 */
   await open();await C('[data-act=memall]');await C('[data-fk=mem-m1]');await C('[data-d=ask]');
   ok(await T('/남긴 기록은 없어요/.test(__txt("#dlg"))&&!/주문 0건/.test(__txt("#dlg"))'),'F8: removing a 직원 does not talk about 0 orders as 손님 records');
   await C('[data-d=remove]');await sleep(150);
   ok(await T('/사장님이 직원 1명을 앱에서 뺐어요/.test(__txt("#activity"))&&!/손님 1명을/.test(__txt("#activity"))'),'F8/F9: the removal is logged with who and the right role word (직원)');
   /* change-log: role change, report close say who and which */
   await C('[data-fk=wk-k-r0]');
   ok(await T('/사장님이 민지 님의 주문 요청사항 신고를 확인한 것으로 표시했어요/.test(__txt("#activity"))'),'F9: closing a report says which one');
   /* blocked click gives a reaction */
   await C('[data-fk=wk-o5]');ok(await T('/손님이 앱에서 받았다고 눌러야 끝나요/.test(__txt("#toast"))'),'F-small: pressing an unavailable step explains why');
   /* club wording and removals */
   await open('app=club');
   ok(await T('!/바로 들어올 수/.test(__txt("#todo"))&&/가입 신청이 와요/.test(__txt("#todo"))'),'F23: club to-do no longer says people come straight in');
   ok(await T('!/중 한 곳/.test(__txt("#work"))&&/중에서 정해 두었어요/.test(__txt("#work"))&&/설계서에는 아직 이 설정 화면이 없어서/.test(__txt("#work"))'),'F25/F31: 일거리 text fixed and says plainly that the sheet has no such screen yet');
   ok(await T('!document.querySelector("#data .piinote")'),'F32: club data card does not talk about contacts that are not there');
   await C('[data-act=kind][data-v=posts]');await C('[data-fk=row-p1]');await b.ev('__set("#ed-title","모임 공지")');await C('[data-d=save]');await sleep(150);
   ok(await T('/글 제목을 “신입 환영해요”에서 “모임 공지”로 바꿨어요/.test(__txt("#activity"))'),'F31: particle after “모임 공지” is 로');
   await b.ev('document.querySelector("#zone summary").click()');await C('[data-fk=z-pause]');await C('[data-d=go]');await C('[data-act=resume]');
   ok(await T('/회원이 앱을 열 수 있어요/.test(__txt("#toast"))&&!/손님/.test(__txt("main")+__txt("#toast"))'),'F31: the club app says 회원 when it restarts');
   await C('[data-fk=mem-m1]');await C('[data-d=ask]');await C('[data-d=remove]');await sleep(150);
   ok(await T('/회장님이 운영진 1명을 앱에서 뺐어요/.test(__txt("#activity"))||/회장님이 운영진 1명/.test(__txt("#activity"))'),'F8: club 운영진 removal is logged with its own role word');
   await C('[data-fk=wk-k-r0]');ok(await T('/회장님이 “이번 주 모임 장소 투표” 글 신고를 확인한 것으로 표시했어요/.test(__txt("#activity"))'),'F9 club: report close says which post');
   ok(await T('/회장이 쓴 글에 대한 신고예요/.test(__txt("#work [data-w=reports]"))&&/신고된 내용: “모임 공지”/.test(__txt("#work [data-w=reports]"))'),'F20/F15 club: the report about the 회장\'s own post says so plainly and shows the post');
   await open('app=club');await C('[data-fk=wk-h-r0]');await C('[data-d=go]');await sleep(200);
   await C('[data-act=kind][data-v=posts]');await C('[data-fk=row-p0]');
   ok(await T('document.querySelector("#ed-hidden").value==="가려짐"'),'F16 club: a hidden post can be shown again from its row');
   await b.ev('__set("#ed-hidden","보임")');await C('[data-d=save]');await sleep(150);ok(await T('S.d.posts.find(p=>p.id==="p0").hidden===false'),'F16 club: shown again');
   await fit('v5 end');await con('v5 end');await hit('v5 end');
   /* confirm dialog wording: what ends the undo */
   await open();await C('[data-fk=row-o2]');await C('[data-d=ask]');
   ok(await T('!/몇 초/.test(__txt("#dlg"))&&/버튼이 보이는 동안에는 되살릴 수 있어요/.test(__txt("#dlg"))'),'F27: the delete dialog says what ends the undo, no invented seconds');await C('[data-d=close]');
  }catch(e){fails++;console.log('  EXCEPTION',e.message)}
  const lg=b.logs.filter(x=>!/favicon/i.test(x));ok(lg.length===0,'no console errors '+lg.join(';'));
  b.close();
}
(async()=>{
  const only=process.argv[2];
  for(const [w,h,t] of [[1280,800,'1280'],[1100,800,'1100'],[390,844,'390']])if(!only||only===t)await run(w,h,t);
  console.log(`\n${passes} passed, ${fails} failed`);process.exit(fails?1:0);
})();
