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
window.__rows=()=>[...document.querySelectorAll('#dataList .row')].length;
`;
const KEY=(k,code,vk)=>[{type:'keyDown',key:k,code,windowsVirtualKeyCode:vk},{type:'keyUp',key:k,code,windowsVirtualKeyCode:vk}];
async function run(W,H,tag){
  const b=await launch(9740+W%100);
  const open=async(q='')=>{await b.goto(URL+(q?'?'+q:''),W,H);await b.ev(PRE);if(W<=600)await b.ev('document.getElementById("mockbar").open=true')};
  const shot=async name=>{await sleep(250);await b.shot(path.join(SHOTS,`${name}-${tag}.png`))};
  const full=async name=>{await sleep(250);const h=await b.ev('document.documentElement.scrollHeight');const r=await b.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width:W,height:h,scale:1}});fs.writeFileSync(path.join(SHOTS,`${name}-${tag}.png`),Buffer.from(r.result.data,'base64'))};
  const key=async(k,code,vk)=>{for(const e of KEY(k,code,vk))await b.send('Input.dispatchKeyEvent',e)};
  const fit=async label=>{const f=await b.ev('JSON.stringify(__fit())');ok(f==='[]',`${label}: nothing clipped/outside @${W} ${f.slice(0,300)}`)};
  const con=async label=>{const c=await b.ev('JSON.stringify(__contrast())');const o=JSON.parse(c);ok(o.bad.length===0&&o.n>3,`${label}: contrast >=4.5 (${o.n} texts) @${W} ${o.bad.slice(0,4).join(' | ')}`)};
  const hit=async label=>{if(W>600)return;const h=await b.ev('JSON.stringify(__hit())');ok(h==='[]',`${label}: hit areas >=44 @${W} ${h.slice(0,400)}`)};
  const closed=async()=>await b.ev('!document.getElementById("dlg").open');
  const agree=async label=>{const r=JSON.parse(await b.ev(`JSON.stringify({n:S.d.members.length,hd:__txt('#memH'),tile:__txt('#tiles a:nth-child(1) .n'),use:__txt('#usage .meter:nth-child(1) .top b'),roles:__txt('.rolesum'),
     k:[...document.querySelectorAll('.kinds button small')].map(e=>+e.textContent),real:Object.values({o:S.d.orders.length,m:S.d.menu.length,s:S.d.stamps.length}),tileData:__txt('#tiles a:nth-child(3)'),pend:S.d.orders.filter(o=>o.state==='접수').length,todo:__txt('#todo')})`));
     ok(r.hd===`사용자 ${r.n}명`&&r.tile===`${r.n}명`&&r.use.startsWith(`${r.n}명 /`),`${label}: member count agrees in header, tile, usage (${r.n})`);
     const sum=(r.roles.match(/\d+(?=명)/g)||[]).map(Number).reduce((a,c)=>a+c,0);ok(sum===r.n,`${label}: role counts add up to ${r.n} (got ${sum})`);
     ok(JSON.stringify(r.k)===JSON.stringify(r.real),`${label}: data kind counts agree with data ${r.k}`);
     ok(r.tileData.includes(`주문 ${r.real[0]}건`)&&r.tileData.includes(`메뉴 ${r.real[1]}개`)&&r.tileData.includes(`도장 ${r.real[2]}장`),`${label}: data tile agrees`);
     const m=r.todo.match(/접수 대기 주문 (\d+)건/);ok((m?+m[1]:0)===r.pend,`${label}: pending-order to-do agrees with data (${r.pend})`);};
  try{
   console.log('== '+tag);
   /* ---------- cafe, healthy ---------- */
   await open();
   ok(await b.ev('document.documentElement.lang==="ko"'),'lang ko');
   ok(await b.ev('document.querySelector(".tabs a[href=\\"../design-board/index.html\\"]").textContent==="설계서"&&document.querySelector(".tabs a[aria-current=page]").textContent==="대시보드"'),'tab pair 설계서 | 대시보드, 설계서 links to the sheet');
   ok(await b.ev('/정상이에요/.test(__txt("#hero"))&&/버전 3/.test(__txt("#hero"))&&/반영 안 된 변경/.test(__txt("#hero"))&&/2개/.test(__txt("#hero"))'),'hero: status line, live version, 2 unreleased changes');
   ok(await b.ev('!!document.querySelector("#hero .qr svg")&&document.querySelector("#shareLink").value.length>3'),'share link and QR placeholder');
   ok(await b.ev('[...document.querySelectorAll("#hero a")].some(a=>a.getAttribute("href")==="../design-board/index.html")'),'link back to the sheet from hero');
   ok(await b.ev('document.querySelectorAll("#todo li").length===4'),'cafe: 4 to-dos (mix of app and platform)');
   ok(await b.ev('/접수 대기 주문 3건/.test(__txt("#todo"))&&/연결이 한 번 필요/.test(__txt("#todo"))&&/한도의 82%/.test(__txt("#todo"))&&/확인 안 한 신고 1건/.test(__txt("#todo"))'),'to-do texts');
   ok(await b.ev('[...document.querySelectorAll("#todo li")].every(l=>l.querySelectorAll("button").length===1)'),'each to-do has exactly one action');
   const bad=await b.ev('/\\bDB\\b|API|RLS|SQL|토큰|token|UUID|테이블|schema|왼쪽|오른쪽|아래|위쪽/i.test(document.body.innerText)');
   ok(bad===false,'no developer words or left/right wording on the surface');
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
   ok(await b.ev('!document.querySelector("[data-fk=row-o0]")&&S.d.orders.length===22'),'row is gone');
   await agree('after delete');
   ok(await b.ev('/주문 22건/.test(__txt("#tiles a:nth-child(3)"))&&/전체 22건/.test(__txt("#dataList .dsum"))&&/접수 대기 주문 2건/.test(__txt("#todo"))&&/오늘 주문 12건/.test(__txt("#data .card-h"))'),'counts, summary tile, to-do and today total updated');
   ok(await b.ev('/사장님이 주문 1건을 지웠어요/.test(__txt("#activity .feed li:first-child"))'),'activity feed records the delete');
   ok(await b.ev('!!document.querySelector("#toast [data-act=undo]")&&/지웠어요/.test(__txt("#toast"))&&document.getElementById("toast").getAttribute("role")==="status"'),'undo toast (live region)');
   await shot('05-after-delete-toast');await fit('toast');await hit('toast');await con('toast');
   await b.ev('__c("#toast [data-act=undo]")');
   ok(await b.ev('S.d.orders.length===23&&!!document.querySelector("[data-fk=row-o0]")&&/되돌렸어요/.test(__txt("#toast"))'),'undo restores the row');
   await agree('after undo');
   ok(await b.ev('/접수 대기 주문 3건/.test(__txt("#todo"))&&!/지웠어요/.test(__txt("#activity"))'),'undo restores to-do count and removes the activity line');
   ok(await b.ev('document.querySelector("[data-fk=row-o0]").parentElement===document.querySelectorAll("#dataList li")[0]'),'restored row is back in its place');
   /* delete a picked-up order: stamp card follows */
   const st0=await b.ev('S.d.stamps.find(s=>s.cust==="태오").n');
   await b.ev('__c("[data-fk=row-o7]")');await b.ev('__c("[data-d=ask]")');
   ok(await b.ev('/태오 님의 도장이 1개 줄어요/.test(__txt("#dlg"))'),'picked-up order: warns the stamp card changes');
   await b.ev('__c("[data-d=del]")');
   ok(await b.ev('S.d.stamps.find(s=>s.cust==="태오").n')===st0-1,'stamp count reduced with the order');
   await b.ev('__c("#toast [data-act=undo]")');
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
   ok(await b.ev('/지울 수 없어요/.test(__txt("#dlg"))&&/정산이 끝난/.test(__txt("#dlg"))&&!document.querySelector("[data-d=ask]")'),'settled order: no delete button, reason explained');
   await shot('06-locked-row');await fit('locked dialog');await con('locked dialog');await hit('locked dialog');
   await b.ev('__c("[data-d=close]")');
   /* filters + search */
   await b.ev('__c("[data-act=prev]")');await b.ev('__c("[data-act=prev]")');
   await b.ev('__set("#q","아메리카노")');
   ok(await b.ev('(()=>{const n=S.d.orders.filter(o=>o.items.includes("아메리카노")).length;return __rows()===Math.min(8,n)&&new RegExp(n+"건").test(__txt("#dataList .dsum"))})()'),'search narrows orders');
   await b.ev('__set("#q","없는말")');
   ok(await b.ev('/와 맞는 주문이 없어요/.test(__txt("#dataList"))&&!!document.querySelector("[data-act=clearf]")'),'no-result state with a way out');
   await b.ev('__c("[data-act=clearf]")');
   await b.ev('__set("#stSel","접수")');
   ok(await b.ev('__rows()===3&&[...document.querySelectorAll("#dataList .row")].every(r=>/접수/.test(r.innerText))&&/접수.*만 보고 있어요/.test(__txt("#dataList"))'),'state filter shows 3 접수 orders and says so');
   await b.ev('__c("[data-act=clearf]")');
   await b.ev('__c("[data-act=kind][data-v=stamps]")');
   ok(await b.ev('__rows()===8&&/전체 9장/.test(__txt("#dataList .dsum"))&&!!document.querySelector("[data-fk=next]")'),'stamps: 9 cards, paged');
   await b.ev('__c("[data-act=kind][data-v=menu]")');
   ok(await b.ev('__rows()===8&&!document.querySelector(".pager")'),'menu: 8 rows, no pager');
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
   ok(await b.ev('document.querySelectorAll("#activity .feed li").length===S.d.activity.length'),'더 보기 shows all');
   await b.ev('__c("[data-act=actf][data-v=주문]")');
   ok(await b.ev('(()=>{const n=S.d.activity.filter(a=>a.kind==="주문").length;return document.querySelectorAll("#activity .feed li").length===n&&new RegExp(n+"건").test(__txt("#activity .card-h"))&&document.querySelector("[data-act=actf][data-v=주문]").getAttribute("aria-pressed")==="true"})()'),'filter by kind 주문');
   await b.ev('__c("[data-act=actf][data-v=도장]")');
   ok(await b.ev('document.querySelectorAll("#activity .feed li").length===2&&[...document.querySelectorAll("#activity .feed li")].every(l=>/도장/.test(l.innerText))'),'filter by kind 도장');
   await b.ev('__c("[data-act=actf][data-v=전체]")');
   await shot('08-activity-filter');
   /* members */
   ok(await b.ev('document.querySelectorAll("#members .mem li").length===5'),'members: first 5 listed');
   await b.ev('__c("[data-act=memall]")');ok(await b.ev('document.querySelectorAll("#members .mem li").length===12'),'모두 보기 lists all 12');
   await b.ev('__c("[data-fk=mem-m0]")');
   ok(await b.ev('document.querySelector("#roleSel").disabled&&!document.querySelector("[data-d=ask]")'),'owner role fixed, owner cannot be removed');
   await b.ev('__c("[data-d=close]")');
   await b.ev('__c("[data-fk=mem-m3]")');
   ok(await b.ev('/민지/.test(__txt("#dlg"))&&/주문 3건/.test(__txt("#dlg"))&&/••••/.test(__txt("#dlg"))'),'member dialog: activity and masked contact');
   await shot('09-member');await fit('member dialog');await con('member dialog');await hit('member dialog');
   await b.ev('__set("#roleSel","직원")');await b.ev('__c("[data-d=save]")');
   ok(await closed()&&await b.ev('S.d.members.find(m=>m.id==="m3").role==="직원"&&/직원 3명/.test(__txt(".rolesum"))&&/손님 8명/.test(__txt(".rolesum"))&&/민지 님을 직원으로 바꿨어요/.test(__txt("#toast"))&&/역할이 직원/.test(__txt("#activity"))'),'role change saved, counts and activity updated '+await b.ev('JSON.stringify([__txt(".rolesum"),__txt("#toast"),__txt("#activity").slice(0,120),document.getElementById("dlg").open])'));
   await agree('after role change');
   await b.ev('__c("[data-fk=mem-m3]")');await b.ev('__c("[data-d=ask]")');
   ok(await b.ev('/앱에서 뺄까요/.test(__txt("#dlg"))&&/나간 사용자/.test(__txt("#dlg"))&&/합계는 그대로/.test(__txt("#dlg"))&&/다시 초대/.test(__txt("#dlg"))'),'remove member: says what happens to their data');
   await shot('10-remove-member');await fit('remove dialog');await con('remove dialog');await hit('remove dialog');
   await b.ev('__c("[data-d=remove]")');
   ok(await closed()&&await b.ev('S.d.members.length===11&&!S.d.members.some(m=>m.id==="m3")&&!document.querySelector("[data-fk=mem-m3]")&&S.d.orders.every(o=>o.cust!=="민지")'),'member removed; their orders kept under 나간 사용자');
   await agree('after member removed');
   ok(await b.ev('/11명 \\/ 100명/.test(__txt("#usage"))'),'usage shows 11 / 100');
   /* to-do actions */
   await b.ev('__c("[data-fk=todo-connect]")');
   ok(await b.ev('/한 번 필요/.test(__txt("#dlg"))'),'connect dialog');await b.ev('__c("[data-d=go]")');
   ok(await b.ev('S.d.connected&&!/연결이 한 번/.test(__txt("#todo"))'),'connect clears its to-do');
   await b.ev('__c("[data-fk=todo-plan]")');await b.ev('__c("[data-d=go]")');
   ok(await b.ev('!/한도의/.test(__txt("#todo"))&&/기본 요금제/.test(__txt("#usage"))&&/412건 \\/ 5000건/.test(__txt("#usage"))'),'plan change clears the limit to-do and usage follows');
   await b.ev('__c("[data-fk=todo-report]")');await b.ev('__c("[data-d=go]")');
   ok(await b.ev('S.d.reports.length===0&&/접수 대기/.test(__txt("#todo"))'),'report acknowledged');
   await b.ev('__c("[data-fk=todo-pend]")');
   ok(await b.ev('S.st==="접수"&&__rows()===3'),'접수 대기 action jumps to the data filtered to 접수');
   await shot('11-after-todos');
   /* danger zone */
   await b.ev('document.querySelector("#zone summary").click()');
   ok(await b.ev('document.getElementById("zone").open&&document.querySelectorAll("#zoneIn .zrow").length===3'),'danger zone opens with 3 actions');
   await shot('12-zone');await fit('zone');await con('zone');await hit('zone');
   await b.ev('__c("[data-fk=z-hand]")');await b.ev('__set("#hoMail","bad")');await b.ev('__c("[data-d=go]")');
   ok(await b.ev('/이메일 주소를 확인/.test(__txt("#dlg"))&&document.getElementById("dlg").open'),'handover validates the email');
   await b.ev('__set("#hoMail","new@owner.kr")');await b.ev('__c("[data-d=go]")');ok(await closed()&&await b.ev('/초대를 보냈어요/.test(__txt("#toast"))'),'handover sends an invitation');
   await b.ev('__c("[data-fk=z-wipe]")');
   ok(await b.ev('/되돌릴 수 없어요/.test(__txt("#dlg"))&&/사용자 11명/.test(__txt("#dlg"))'),'wipe states consequences');
   await b.ev('__set("#wipeIn","틀림")');await b.ev('__c("[data-d=go]")');ok(await b.ev('/앱 이름이 달라요/.test(__txt("#dlg"))'),'wipe needs the app name '+await b.ev('__txt("#dlg")'));
   await key('Escape','Escape',27);await sleep(400);ok(await closed()&&await b.ev('document.activeElement.dataset.fk==="z-wipe"'),'Esc closes wipe dialog, focus returns to its button');
   await b.ev('__c("[data-fk=z-pause]")');await shot('13-pause-confirm');await fit('pause dialog');await b.ev('__c("[data-d=go]")');
   ok(await b.ev('S.status==="off"&&/멈춰 있어요/.test(__txt("#hero"))&&/이미 멈춰 있어요/.test(__txt("#zoneIn"))'),'pause stops the app and the hero says so');
   /* ---------- states ---------- */
   await open('status=bad');
   ok(await b.ev('/문제 있음/.test(__txt("#hero"))&&/4번/.test(__txt("#hero"))&&!!document.querySelector("[data-act=recheck]")'),'problem state: one line + help + action');
   await shot('14-problem');await fit('problem');await con('problem');await hit('problem');await full('15-problem-full');
   await b.ev('__c("[data-act=recheck]")');ok(await b.ev('/아직 같은 문제/.test(__txt("#hero"))'),'problem: recheck answers');
   await open('status=off');
   ok(await b.ev('/멈춰 있어요/.test(__txt("#hero"))&&/다시 시작하기/.test(__txt("#hero"))&&/앱이 열리지 않아요/.test(__txt("#hero"))'),'paused state');
   await shot('16-paused');await fit('paused');await con('paused');await hit('paused');
   await b.ev('__c("[data-act=resume]")');ok(await b.ev('S.status==="ok"&&/정상이에요/.test(__txt("#hero"))&&/다시 시작했어요/.test(__txt("#toast"))'),'resume returns to 정상');
   await b.ev('__c("[data-mock=status][data-v=bad]")');ok(await b.ev('S.status==="bad"&&document.querySelector("[data-mock=status][data-v=bad]").getAttribute("aria-pressed")==="true"'),'mock bar status toggle works');
   /* ---------- club: almost no data ---------- */
   await open('app=club');
   ok(await b.ev('/한강 러닝 동아리/.test(__txt(".brand"))&&S.d.members.length===3&&/회장 1명 · 운영진 1명 · 회원 1명/.test(__txt(".rolesum"))'),'club: roles as the app defines them');
   ok(await b.ev('/반영 안 된 변경.*없어요/.test(__txt("#hero"))'),'club: no unreleased changes');
   await shot('17-club-top');await full('18-club-full');await fit('club');await con('club');await hit('club');
   ok(await b.ev('(()=>{const n=S.d.members.length;return __txt("#memH")==="사용자 "+n+"명"&&__txt("#tiles a:nth-child(1) .n")===n+"명"&&/^[0-9]+명 \\//.test(__txt("#usage .meter:nth-child(1) .top b"))})()'),'club: member counts agree');
   ok(await b.ev('document.querySelectorAll("#todo li").length===2'),'club to-dos');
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
   await b.ev('__c("#toast [data-act=undo]")');ok(await b.ev('S.d.posts.length===1'),'undo brings back the last post');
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
