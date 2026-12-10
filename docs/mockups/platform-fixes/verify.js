// Headless check for the platform-fixes mock. Usage: node verify.js [shotsDir]   (Google Chrome, Node 22+)
// One Chrome on port 9871, closed at the end. Reads file://.../index.html only; no network.
const { launch } = require('./cdp.js');
const fs = require('fs');
const path = require('path');
const URL = 'file://' + path.join(__dirname, 'index.html');
const SHOTS = process.argv[2] || path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
let fails = 0, passes = 0;
const ok = (c, m) => { if (c) { passes++; } else { fails++; console.log('  FAIL', m); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const HELPERS = String.raw`
window.q=s=>document.querySelector(s);
window.qa=s=>[...document.querySelectorAll(s)];
window.vis=e=>{const r=e.getBoundingClientRect();if(r.width<1||r.height<1)return false;for(let a=e;a&&a!==document.body;a=a.parentElement){const c=getComputedStyle(a);if(c.display==='none'||c.visibility==='hidden')return false}return true};
window.clickC=(k,v)=>{const b=document.querySelector('[data-c="'+k+'"]'+(v?'[data-v="'+v+'"]':''));b.click();return true};
window.rect=s=>{const e=q(s);if(!e)return null;const r=e.getBoundingClientRect();return {l:Math.round(r.left),t:Math.round(r.top),r:Math.round(r.right),b:Math.round(r.bottom),w:Math.round(r.width),h:Math.round(r.height)}};
window.focusId=()=>{const a=document.activeElement;return a&&(a.dataset&&a.dataset.fid||a.getAttribute&&a.getAttribute('role')||a.tagName)};
window.overflow=()=>{ // anything of #app poking outside the stage, or horizontal page scroll
  const st=q('#stage').getBoundingClientRect(),out=[];
  qa('#app *').forEach(e=>{if(!vis(e))return;if(e.closest('.phone,.row-menu,.sidebar:not(.open)'))return;const r=e.getBoundingClientRect();
    if(r.right>st.right+1||r.left<st.left-1||r.bottom>st.bottom+1){out.push((e.className||e.tagName)+'|'+Math.round(r.left)+'-'+Math.round(r.right)+'|b'+Math.round(r.bottom))}});
  return {out:out.slice(0,6),n:out.length,sx:document.documentElement.scrollWidth>innerWidth+1};
};
// text clipped by its own box (ellipsis excluded)
window.clipped=()=>{const o=[];qa('#app *').forEach(e=>{if(!vis(e)||e.closest('.phone,.fx-sr')||e.classList.contains('fx-sr'))return;const c=getComputedStyle(e);if(c.textOverflow==='ellipsis')return;if(/(hidden|clip)/.test(c.overflowX)&&e.scrollWidth>e.clientWidth+1&&e.children.length===0&&e.textContent.trim())o.push((e.className||e.tagName)+'|'+e.scrollWidth+'>'+e.clientWidth)});return o.slice(0,6)};
window.small=()=>{const o=[];qa('#app button,#app a[href],#app input,#app textarea,#app [role=tab],#app [role=menuitem]').forEach(e=>{if(!vis(e)||e.disabled||e.closest('.phone,[inert]'))return;const r=e.getBoundingClientRect();if(r.width<43.5||r.height<43.5)o.push((e.dataset.act||e.className||e.tagName)+'|'+Math.round(r.width)+'x'+Math.round(r.height))});return o};
// contrast of text we added ([data-added] and .fx-sr-free descendants)
window.contrast=()=>{
  const parse=s=>(s.match(/[\d.]+/g)||[0,0,0,1]).map(Number);const lum=c=>{const f=v=>{v/=255;return v<=.03928?v/12.92:Math.pow((v+.055)/1.055,2.4)};return .2126*f(c[0])+.7152*f(c[1])+.0722*f(c[2])};
  const bgOf=e=>{let ls=[];for(let a=e;a;a=a.parentElement){const c=getComputedStyle(a);if(c.backgroundImage!=='none'&&a!==document.body){ /* gradient: assume surface */ }const p=parse(c.backgroundColor);if(p.length<4)p[3]=1;if(p[3]>0){ls.push(p);if(p[3]>=1)break}}let bg=[255,255,255];for(let i=ls.length-1;i>=0;i--){const f=ls[i];bg=[0,1,2].map(k=>f[k]*f[3]+bg[k]*(1-f[3]))}return bg};
  const out=[];const seen=new Set();
  qa('#app [data-added], #app [data-added] *, .fx .section-label, .fx .account-copy span, .fx .build-meta, .fx .progress-time, .fx .tabs button, .fx .chat-notice').forEach(e=>{if(!vis(e)||seen.has(e))return;seen.add(e);const own=[...e.childNodes].some(n=>n.nodeType===3&&n.nodeValue.trim());if(!own)return;const c=getComputedStyle(e);const fg=parse(c.color);const bg=bgOf(e);const f=fg.slice(0,3).map((v,k)=>v*(fg[3]??1)+bg[k]*(1-(fg[3]??1)));const a=lum(f),b=lum(bg);const r=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);if(r<4.5)out.push((e.className||e.tagName)+'|'+e.textContent.trim().slice(0,16)+'|'+r.toFixed(2))});
  return out};
`;

(async () => {
  const c = await launch(9871);
  const ev = c.ev;
  const shot = async n => c.shot(path.join(SHOTS, n + '.png'));
  const go = async (w, h) => { await c.goto(URL, w, h); await ev(HELPERS); await sleep(200); };
  const setup = async (scn, mode, frame) => {
    await ev(`clickC('mode','${mode}');clickC('scn','${scn}');${frame ? `clickC('frame','${frame}')` : 'true'};true`);
    await sleep(120);
  };
  try {
    // ---------------- 1280x800 ----------------
    await go(1280, 800);
    ok((await ev(`getComputedStyle(document.body).fontFamily`)).includes('Noto'), 'font stack');

    // [1] failed build keeps composer
    await setup('failed', 'now');
    ok(await ev(`q('textarea[data-fid=msg]').disabled`) === true, '[1] now: composer is disabled after failure');
    ok((await ev(`q('.chat-notice.danger').textContent`)).includes('다시 설명해주시면'), '[1] now: contradictory notice present');
    await shot('1280-1-failed-now');
    await setup('failed', 'fixed');
    ok(await ev(`q('textarea[data-fid=msg]').disabled`) === false, '[1] fixed: composer enabled');
    ok(await ev(`focusId()`) === 'msg', '[1] fixed: composer focused (got ' + await ev(`focusId()`) + ')');
    ok(await ev(`!!q('[data-act=retry]')`), '[1] fixed: retry button');
    await ev(`(()=>{const t=q('textarea[data-fid=msg]');t.value='그래프는 빼 주세요';t.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
    ok(await ev(`q('.composer .send-button').disabled`) === false, '[1] fixed: send enabled once typed');
    await shot('1280-1-failed-fixed');
    await ev(`q('.composer .send-button').click();true`); await sleep(150);
    ok((await ev(`q('.progress-screen')?1:0`)) === 1 || (await ev(`q('.build-meta')?1:0`)) === 1, '[1] fixed: sending after failure restarts the build');

    // APK failed
    await setup('apk_failed', 'now');
    ok(await ev(`q('textarea[data-fid=msg]').disabled`) === true && await ev(`q('.apk-button').disabled`) === true, '[1b] now: composer+APK disabled');
    await shot('1280-1b-apk-now');
    await setup('apk_failed', 'fixed');
    ok(await ev(`q('textarea[data-fid=msg]').disabled`) === false && await ev(`q('.apk-button').disabled`) === false, '[1b] fixed: composer+APK usable');
    await shot('1280-1b-apk-fixed');

    // [3] menu
    await setup('normal', 'now');
    ok(await ev(`!q('.row-menu-button')`), '[3] now: no ⋯ in DOM until hover');
    ok(await ev(`q('.rail-avatar')===null`), '[3] now: expanded sidebar (no rail yet)');
    await ev(`q('[data-act=toggle]').click();true`);
    ok(await ev(`q('.rail-avatar').tagName`) === 'DIV', '[3] now: collapsed avatar is a div');
    await ev(`q('[data-act=toggle]').click();true`);
    await setup('normal', 'fixed');
    ok(await ev(`qa('.row-menu-button').length`) === 5, '[3] fixed: ⋯ rendered for every row');
    await ev(`q('[data-fid=rowbtn-p2]').focus();true`);
    await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await sleep(150);
    ok(await ev(`!!q('.row-menu')`), '[3] fixed: Enter opens menu');
    ok((await ev(`document.activeElement.textContent.trim()`)) === '이름 변경', '[3] fixed: focus moved to first item');
    await shot('1280-3-menu-fixed');
    const key = async (k, code, vk) => { await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, ...(k === 'Enter' ? { text: '\r' } : {}) }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }); await sleep(80); };
    await key('ArrowDown', 'ArrowDown', 40);
    ok((await ev(`document.activeElement.textContent.trim()`)) === '삭제', '[3] fixed: ArrowDown -> 삭제');
    await key('ArrowDown', 'ArrowDown', 40);
    ok((await ev(`document.activeElement.textContent.trim()`)) === '이름 변경', '[3] fixed: ArrowDown wraps');
    await key('Escape', 'Escape', 27);
    ok(await ev(`!q('.row-menu')`) && await ev(`focusId()`) === 'rowbtn-p2', '[3] fixed: Esc closes and returns focus to ⋯ (focus ' + await ev(`focusId()`) + ')');
    // rename via keyboard
    await key('Enter', 'Enter', 13); await key('Enter', 'Enter', 13);
    ok(await ev(`focusId()`) === 'rename', '[3] fixed: rename input focused');
    await ev(`(()=>{const i=q('[data-fid=rename]');i.value='책 기록';i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
    await key('Enter', 'Enter', 13); await sleep(100);
    ok((await ev(`q('[data-row=p2] .project-item').textContent`)).includes('책 기록'), '[3] fixed: rename applied');
    ok(await ev(`focusId()`) === 'rowbtn-p2', '[3] fixed: focus back on ⋯ after rename');
    // rail avatar
    await ev(`q('[data-act=toggle]').click();true`);
    ok(await ev(`q('.rail-avatar').tagName`) === 'BUTTON', '[3] fixed: avatar is a button');
    await ev(`q('.rail-avatar').focus();true`); await key('Enter', 'Enter', 13);
    ok(await ev(`qa('.row-menu [role=menuitem]').map(x=>x.textContent.trim()).join()`) === '계정 설정,로그아웃', '[3] fixed: avatar opens account menu');
    await shot('1280-3-rail-avatar-fixed');
    await key('Escape', 'Escape', 27);
    ok(await ev(`focusId()`) === 'railavatar', '[3] fixed: Esc returns to avatar');
    await ev(`q('[data-act=toggle]').click();true`);
    // hover in now mode
    await setup('normal', 'now');
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 100, y: await ev(`Math.round(rect('[data-row=p2]').t+10)`) });
    await sleep(100);
    ok(await ev(`!!q('[data-row=p2] .row-menu-button')`), '[3] now: ⋯ appears on hover only');
    await shot('1280-3-hover-now');

    // [4] building
    await setup('building', 'now');
    ok(await ev(`!q('.progress-screen')&&!q('.user-message')`), '[4] now: no progress, no sent message after returning');
    await shot('1280-4-building-now');
    await ev(`(()=>{const t=q('textarea[data-fid=msg]');t.value='메뉴를 더 넣어 주세요';t.dispatchEvent(new Event('input',{bubbles:true}));q('.composer .send-button').click();return true})()`); await sleep(120);
    ok((await ev(`q('#conv').textContent`)).includes('이미 다른 요청을 처리하고 있어요'), '[4] now: second send -> bare "already processing"');
    await setup('building', 'fixed');
    ok(await ev(`!!q('.progress-screen')`) && /\d+분/.test(await ev(`q('.progress-time').textContent`)), '[4] fixed: progress with elapsed time (' + await ev(`q('.progress-time').textContent`) + ')');
    ok((await ev(`q('.progress-time').textContent`)).includes('3~6분'), '[4] fixed: rough expectation');
    ok((await ev(`q('#conv').textContent`)).includes('주문 앱을 만들어 주세요'), '[4] fixed: sent message shown');
    ok((await ev(`q('[data-tick=stage]').textContent`)).length > 4, '[4] fixed: current stage shown');
    const e1 = await ev(`q('[data-tick=el]').textContent`); await sleep(2100); const e2 = await ev(`q('[data-tick=el]').textContent`);
    ok(e1 !== e2, '[4] fixed: elapsed ticks (' + e1 + ' -> ' + e2 + ')');
    await shot('1280-4-building-fixed');
    // leave and come back
    await ev(`q('[data-act=open][data-id=p2]').click();true`); await sleep(80);
    await ev(`q('[data-act=open][data-id=p1]').click();true`); await sleep(80);
    ok(await ev(`!!q('.progress-screen')`), '[4] fixed: leave + return restores progress');
    await ev(`(()=>{const t=q('textarea[data-fid=msg]');t.value='메뉴를 더 넣어 주세요';t.dispatchEvent(new Event('input',{bubbles:true}));q('.composer .send-button').click();return true})()`); await sleep(120);
    ok((await ev(`q('#conv').textContent`)).includes('만드는 중이라 바로 반영하지 못해요') && await ev(`q('textarea[data-fid=msg]').value`) === '메뉴를 더 넣어 주세요', '[4] fixed: second send explains itself, draft kept');
    await shot('1280-4-second-send-fixed');

    // [5] many
    await setup('many', 'now');
    ok(await ev(`qa('.project-row').length`) === 30, '[5] now: only 30 rows, silently');
    ok(await ev(`!q('.proj-search')&&!q('.more-btn')`), '[5] now: no search, no more');
    ok(await ev(`qa('.project-item').filter(a=>a.textContent.trim()==='새 프로젝트').length`) >= 8, '[5] now: many identical 새 프로젝트');
    await shot('1280-5-many-now');
    await setup('many', 'fixed');
    ok(await ev(`qa('.project-row').length`) === 30 && await ev(`q('.more-btn').textContent`).then(t => t.includes('15')), '[5] fixed: 30 + 더 보기 (15개 남음)');
    ok(await ev(`qa('.project-item').filter(a=>a.textContent.includes('새 프로젝트')).length`) === 0, '[5] fixed: no row is named 새 프로젝트');
    await ev(`q('.more-btn').click();true`); await sleep(80);
    ok(await ev(`qa('.project-row').length`) === 45 && await ev(`!q('.more-btn')`), '[5] fixed: 더 보기 shows all 45');
    await ev(`(()=>{const i=q('[data-fid=search]');i.value='가계';i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`); await sleep(80);
    const sr = await ev(`qa('.project-item').map(a=>a.textContent).join('|')`);
    ok(sr.includes('가계부') && await ev(`qa('.project-row').length`) < 10, '[5] fixed: search narrows (' + sr.slice(0, 40) + ')');
    ok(await ev(`focusId()`) === 'search', '[5] fixed: search keeps focus while typing');
    await shot('1280-5-search-fixed');
    await ev(`(()=>{const i=q('[data-fid=search]');i.value='zzzz';i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`); await sleep(80);
    ok((await ev(`q('.list-note').textContent`)).includes('맞는 프로젝트가 없어요'), '[5] fixed: empty search message');
    await setup('many', 'fixed');
    await shot('1280-5-many-fixed');

    // empty
    await setup('empty', 'now'); await shot('1280-6-empty-now');
    await setup('empty', 'fixed');
    ok((await ev(`q('.list-note').textContent`)).includes('아직 프로젝트가 없어요'), '[6] fixed: empty list message');
    await shot('1280-6-empty-fixed');
    // create from empty: default name from first request
    await ev(`(()=>{const t=q('textarea[data-fid=msg]');t.value='동네 빵집 예약 앱을 만들고 싶어요';t.dispatchEvent(new Event('input',{bubbles:true}));q('.composer .send-button').click();return true})()`); await sleep(150);
    ok((await ev(`q('.project-item').textContent`)).includes('동네 빵집 예약 앱'), '[5] fixed: default name from first request (' + await ev(`q('.project-item').textContent.trim()`) + ')');
    await ev(`clickC('list');true`); await sleep(60); await shot('1280-checklist');
    await ev(`qa('[data-c=check]')[3].click();true`); await sleep(120);
    ok(await ev(`q('[data-c=scn][data-v=building]').getAttribute('aria-pressed')`) === 'true' && await ev(`!!q('.progress-screen')`), 'checklist jumps to scenario 4');

    // layout checks at 1280, fixed mode, all scenarios
    for (const s of ['normal', 'building', 'failed', 'apk_failed', 'many', 'empty']) {
      await setup(s, 'fixed');
      const o = await ev(`overflow()`); const cl = await ev(`clipped()`);
      ok(o.n === 0 && !o.sx, `1280 ${s}: nothing outside the stage ${JSON.stringify(o.out)}`);
      ok(cl.length === 0, `1280 ${s}: no clipped text ${JSON.stringify(cl)}`);
    }

    // ---------------- 900 ----------------
    await go(900, 700);
    for (const s of ['normal', 'building', 'failed', 'many']) {
      await setup(s, 'fixed');
      const o = await ev(`overflow()`); ok(o.n === 0 && !o.sx, `900 ${s}: nothing outside ${JSON.stringify(o.out)}`);
    }
    await setup('failed', 'fixed'); await shot('900-failed-fixed');
    await setup('building', 'fixed'); await shot('900-building-fixed');
    await setup('normal', 'now'); await shot('900-normal-now');

    // ---------------- 390x844 ----------------
    await go(390, 844);
    await setup('normal', 'now');
    const on = await ev(`overflow()`);
    ok(on.n > 0 || await ev(`q('.workspace-shell').scrollWidth > q('.workspace-shell').clientWidth`) || (await ev(`rect('.workspace').r`)) > 390, '[2] now: layout is clipped/overflowing at 390 (workspace right edge ' + await ev(`rect('.workspace').r`) + ')');
    await shot('390-2-normal-now');
    await setup('normal', 'fixed');
    ok(await ev(`q('#app').classList.contains('compact')`), '[2] fixed: compact at 390');
    let o = await ev(`overflow()`); ok(o.n === 0 && !o.sx, '[2] fixed: nothing outside at 390 ' + JSON.stringify(o.out));
    ok(await ev(`rect('.sidebar').r`) <= 0, '[2] fixed: drawer closed offscreen');
    ok(await ev(`!vis(q('.sidebar'))`), '[2] fixed: closed drawer not focusable (visibility hidden)');
    ok(await ev(`!!q('#tab-chat')&&vis(q('#tab-chat'))`), '[2] fixed: tabs visible');
    ok(await ev(`vis(q('.split-chat'))&&!vis(q('.work-panels')||document.body)||!q('.work-panels')||getComputedStyle(q('.work-panels')).display==='none'`), '[2] fixed: only the chat tab is showing');
    await shot('390-2-normal-fixed');
    await ev(`q('[data-act=opendrawer]').click();true`); await sleep(350);
    ok(await ev(`rect('.sidebar').l`) >= 0 && await ev(`focusId()`) === 'drawerclose', '[2] fixed: drawer opens, focus inside (' + await ev(`focusId()`) + ')');
    await shot('390-2-drawer-fixed');
    const sm = await ev(`small()`); ok(sm.length === 0, '390 fixed (drawer open): 44px targets, offenders ' + JSON.stringify(sm));
    // menu in drawer
    await ev(`q('[data-fid=rowbtn-p2]').click();true`); await sleep(100);
    ok(await ev(`!!q('.row-menu')`) && (await ev(`document.activeElement.textContent.trim()`)) === '이름 변경', '[3] 390: touch/click opens menu with focus inside');
    const o3 = await ev(`(()=>{const r=rect('.row-menu');return r.l>=0&&r.r<=innerWidth&&r.t>=0&&r.b<=innerHeight})()`); ok(o3 === true, '[3] 390: menu inside viewport');
    const sm2 = await ev(`small()`); ok(sm2.length === 0, '390 menu open: 44px targets ' + JSON.stringify(sm2));
    await shot('390-3-menu-fixed');
    await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true`); await sleep(100);
    await ev(`q('[data-act=closedrawer]').click();true`); await sleep(300);
    ok(await ev(`focusId()`) === 'navbtn', '[2] fixed: closing drawer returns focus to hamburger');
    await ev(`q('#tab-preview').click();true`); await sleep(150);
    ok(await ev(`vis(q('.work-panels'))&&!vis(q('.chat-composer')||document.body)||getComputedStyle(q('.split-chat')).display==='none'`), '[2] fixed: preview tab swaps the pane');
    o = await ev(`overflow()`); ok(o.n === 0 && !o.sx, '390 preview tab: nothing outside ' + JSON.stringify(o.out));
    const ph = await ev(`(()=>{const r=rect('.phone-stage');const c=rect('#canvas');return r.l>=c.l&&r.r<=c.r&&r.t>=c.t&&r.b<=c.b})()`); ok(ph === true, '390: phone preview fits in its canvas');
    await shot('390-2-preview-tab-fixed');
    const sm3 = await ev(`small()`); ok(sm3.length === 0, '390 preview tab: 44px targets ' + JSON.stringify(sm3));
    for (const s of ['building', 'failed', 'apk_failed', 'many', 'empty']) {
      await setup(s, 'fixed'); const oo = await ev(`overflow()`); const smm = await ev(`small()`);
      ok(oo.n === 0 && !oo.sx, `390 ${s}: nothing outside ${JSON.stringify(oo.out)}`);
      ok(smm.length === 0, `390 ${s}: 44px targets ${JSON.stringify(smm)}`);
      await shot('390-' + s + '-fixed');
    }
    await setup('failed', 'fixed'); ok(await ev(`focusId()`) === 'msg', '390 failed: composer focused');
    await setup('building', 'fixed'); await ev(`q('#tab-preview').click();true`); await sleep(120); await shot('390-4-building-preview-fixed');
    await setup('many', 'fixed'); await ev(`q('[data-act=opendrawer]').click();true`); await sleep(350); await shot('390-5-many-drawer-fixed');
    const sm4 = await ev(`small()`); ok(sm4.length === 0, '390 many drawer: 44px targets ' + JSON.stringify(sm4));
    await setup('failed', 'now'); await shot('390-1-failed-now');
    // contrast of text we added
    const ctr = []; for (const s of ['failed', 'apk_failed', 'building', 'many', 'empty']) { await setup(s, 'fixed'); const r = await ev(`contrast()`); ctr.push(...r); }
    ok(ctr.length === 0, 'contrast >= 4.5 for added text ' + JSON.stringify(ctr));
    const kk = await ev(`getComputedStyle(q('#app')).wordBreak`); ok(kk === 'keep-all', 'word-break keep-all on fixed root');
    ok(c.logs.length === 0, 'no console errors / exceptions: ' + JSON.stringify(c.logs.slice(0, 4)));
  } catch (e) { fails++; console.log('EXCEPTION', e && e.stack || e); }
  c.close();
  console.log(`${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})();
