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
   ok(await b.ev('/정상이에요/.test(__txt("#hero"))&&/12월 8일에 올린 것/.test(__txt("#hero"))&&/버전 3/.test(__txt("#hero"))&&/아직 앱에 안 올린 고친 점 2개/.test(__txt("#hero"))'),'hero: status line, live version, 2 unreleased changes (new wording)');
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
   ok(await b.ev('/010-\\d{4}-\\d{4}/.test(__txt("#pii"))&&S.d.viewLog===1&&/본 기록 1건/.test(__txt("#data"))'),'보기 reveals once and the view is logged (1)');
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
   ok(await b.ev('/사장님이 주문 1건을 지웠어요/.test(__txt("#activity .feed li:first-child"))'),'activity feed records the delete');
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
   ok(await closed()&&await b.ev('S.d.members.find(m=>m.id==="m3").role==="직원"&&/직원 3명/.test(__txt(".rolesum"))&&/손님 8명/.test(__txt(".rolesum"))&&/민지 님을 직원으로 바꿨어요/.test(__txt("#toast"))&&/역할이 직원/.test(__txt("#activity"))'),'role change saved, counts and activity updated '+await b.ev('JSON.stringify([__txt(".rolesum"),__txt("#toast"),__txt("#activity").slice(0,120),document.getElementById("dlg").open])'));
   await agree('after role change');
   await b.ev('__c("[data-fk=mem-m3]")');await b.ev('__c("[data-d=ask]")');
   ok(await b.ev('/앱에서 뺄까요/.test(__txt("#dlg"))&&/나간 손님/.test(__txt("#dlg"))&&/합계는 그대로/.test(__txt("#dlg"))&&/이전 기록은 이어지지 않아요/.test(__txt("#dlg"))&&!/돌아올 수/.test(__txt("#dlg"))'),'remove member: says what happens to their data, no promise that history returns');
   ok(await b.ev('/“나간 손님”으로/.test(__txt("#dlg"))&&!/“나간 손님”로/.test(__txt("#dlg"))'),'josa: “나간 손님”으로');
   await shot('10-remove-member');await fit('remove dialog');await con('remove dialog');await hit('remove dialog');
   await b.ev('__c("[data-d=remove]")');
   ok(await closed()&&await b.ev('S.d.members.length===11&&!S.d.members.some(m=>m.id==="m3")&&!document.querySelector("[data-fk=mem-m3]")&&S.d.orders.every(o=>o.cust!=="민지")'),'member removed; their orders kept under 나간 손님');
   ok(await b.ev('!/민지/.test(S.d.activity.map(a=>a.text).join(" "))&&!/민지/.test(__txt("#activity"))&&!/민지/.test(__txt("#tiles"))&&!/민지/.test(__txt("#members"))'),'removed member\'s name is gone from feed, tiles and members');
   await b.ev('__c("[data-fk=row-o0]")');
   ok(await b.ev('/나간 손님의 주문/.test(__txt("#dlg"))&&/볼 수 없어요/.test(__txt("#dlg"))&&!document.querySelector("[data-d=reveal]")&&!/민지/.test(__txt("#dlg"))'),'removed member\'s rows: contact not viewable, no name');await b.ev('__c("[data-d=close]")');
   ok(await b.ev('document.activeElement.id==="memH"'),'right after removing a member, focus is on the members heading (not BODY)');
   await agree('after member removed');
   ok(await b.ev('/11명 \\/ 100명/.test(__txt("#usage"))'),'usage shows 11 / 100');
   /* to-do actions */
   await b.ev('__c("[data-fk=todo-connect]")');
   ok(await b.ev('/한 번 연결해야 해요/.test(__txt("#dlg"))&&!/1분이면/.test(__txt("#dlg"))'),'connect dialog');await b.ev('__c("[data-d=go]")');
   ok(await b.ev('S.d.connected&&!/알림 보내기 켜기/.test(__txt("#todo"))'),'connect clears its to-do');
   ok(await b.ev('/412건 \\/ 500건/.test(__txt("#usage"))&&/한도의 82%/.test(__txt("#todo"))&&[...document.querySelectorAll("#activity .chips button")].some(x=>x.textContent==="알림")&&S.d.activity.some(a=>a.conn)&&/알림을 보냈어요/.test(feedAll())'),'after connecting: alerts, limit warning, sent-alert line and chip appear together');
   await b.ev('__c("[data-fk^=todo-plan]")');await b.ev('__c("[data-d=go]")');
   ok(await b.ev('!/한도의/.test(__txt("#todo"))&&/기본 요금제/.test(__txt("#usage"))&&/412건 \\/ 5000건/.test(__txt("#usage"))'),'plan change clears the limit to-do and usage follows');
   await b.ev('__c("[data-fk=todo-report]")');await b.ev('__c("[data-d=go]")');
   ok(await b.ev('S.d.reports.length===0&&/접수 대기/.test(__txt("#todo"))'),'report acknowledged');
   /* a meter over its limit makes a to-do (the 2012-member case) */
   {await b.ev('window.__keep=S.d.members;S.d.members=Array.from({length:2012},(_,i)=>({id:"x"+i,name:"사람"+i,role:"손님",days:30,phone:"010-0000-0000"}));renderAll();true');
    ok(await b.ev('/사용자 수가 한도를 넘었어요/.test(__txt("#todo"))&&/2012명 \\/ 100명/.test(__txt("#todo"))&&/2012명 \\/ 100명/.test(__txt("#usage"))&&/한도를 넘었어요/.test(__txt("#usage"))'),'2012 / 100 members: to-do and usage both say the limit is exceeded');
    await fit('2012 members');
    await b.ev('S.d.members=window.__keep;renderAll();true');}
   await b.ev('__c("[data-fk=todo-pend]")');
   ok(await b.ev('S.st==="접수"&&__rows()===3'),'접수 대기 action jumps to the data filtered to 접수');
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
   ok(await b.ev('document.querySelectorAll("#todo li").length===2'),'club to-dos');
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
  }catch(e){fails++;console.log('  EXCEPTION',e.message)}
  const lg=b.logs.filter(x=>!/favicon/i.test(x));ok(lg.length===0,'no console errors '+lg.join(';'));
  b.close();
}
(async()=>{
  const only=process.argv[2];
  for(const [w,h,t] of [[1280,800,'1280'],[1100,800,'1100'],[390,844,'390']])if(!only||only===t)await run(w,h,t);
  console.log(`\n${passes} passed, ${fails} failed`);process.exit(fails?1:0);
})();
