// Timing / validity test: can a model turn a first prompt into the design-board
// document quickly and without malformed output? Claude only (owner-approved,
// <= $2, <= 30 calls). Usage: node run.js
const path = require('path');
const fs = require('fs');
const GEN = '/Users/junhyeokle/Desktop/mobile_app_dev_platform/generator';
require(path.join(GEN, 'node_modules/dotenv')).config({ path: path.join(GEN, '.env'), quiet: true });
const { generateText } = require(path.join(GEN, 'lib/llm'));
const { getModel } = require(path.join(GEN, 'lib/llm/catalog'));

const KINDS = ['text', 'choice', 'list', 'toggle', 'permissions', 'number', 'statemap', 'note'];
const STATUS = ['user', 'ai', 'ask'];

const INSTRUCTIONS = `You turn a person's request for a mobile app into a DESIGN BOARD: a JSON document a screen will draw.
The person is not a developer. Write every label and value in Korean, in plain words.

Rules
- The board's sections and items come from THIS request. There is no fixed list of sections: invent the sections this app needs and leave out what it does not need (an app with no accounts has no joining section).
- Never drop, soften or reword something the person stated. Names, exact sentences, colours, numbers they wrote go in verbatim with status "user".
- Fill what they did not say with a sensible choice for this kind of app, status "ai", with a one-line "reason".
- Use status "ask" ONLY for a choice that is both consequential and genuinely unclear from the request; at most 3 in the whole board; a detailed request should have 0 or 1.
- If the request relies on something the platform does not do, add a "note" item saying so plainly. Known: card/online payment is not available yet; a device (ESP32 etc.) is connected through an address and key the platform issues, never through the person's own Firebase or server.
- Each section may carry up to 4 "suggestions": short things that could be added to this app ("댓글", "사진 올리기").
- Output ONLY the JSON object. No markdown fence, no commentary.

Shape
{"app":{"name":string,"summary":string},
 "sections":[{"id":string,"title":string,"hint":string,"suggestions":[string],
   "items":[ITEM]}]}
ITEM is one of (every item has "id","label","status" in ["user","ai","ask"], optional "reason"):
 {"kind":"text","value":string}
 {"kind":"choice","question":string,"options":[{"label":string,"desc":string}],"recommended":number|null,"selected":number|null}
 {"kind":"list","entries":[string]}
 {"kind":"toggle","value":boolean}
 {"kind":"permissions","data":string,"who":[string],"actions":[string],"grid":[[boolean]]}   // grid[whoIndex][actionIndex]
 {"kind":"number","value":number,"unit":string}
 {"kind":"statemap","states":[{"name":string,"look":string,"text":string,"behaviour":string}]}
 {"kind":"note","value":string}
An item with status "ask" must be kind "choice" with "selected": null.

Request:
`;

function validate(doc) {
  const problems = [];
  let items = 0, ask = 0, user = 0, ai = 0;
  const kinds = {};
  if (!doc || typeof doc !== 'object') return { ok: false, problems: ['not an object'] };
  if (!doc.app || typeof doc.app.name !== 'string') problems.push('app.name');
  if (!Array.isArray(doc.sections) || !doc.sections.length) return { ok: false, problems: [...problems, 'sections'] };
  const ids = new Set();
  for (const s of doc.sections) {
    if (typeof s.title !== 'string' || !Array.isArray(s.items)) { problems.push(`section ${s.id}`); continue; }
    for (const it of s.items) {
      items += 1;
      kinds[it.kind] = (kinds[it.kind] || 0) + 1;
      if (ids.has(it.id)) problems.push(`duplicate id ${it.id}`); ids.add(it.id);
      if (!KINDS.includes(it.kind)) problems.push(`unknown kind ${it.kind}`);
      if (!STATUS.includes(it.status)) problems.push(`status ${it.id}`);
      if (it.status === 'ask') { ask += 1; if (it.kind !== 'choice' || it.selected != null) problems.push(`ask not open choice ${it.id}`); }
      if (it.status === 'user') user += 1; if (it.status === 'ai') ai += 1;
      if (typeof it.label !== 'string') problems.push(`label ${it.id}`);
      if (it.kind === 'choice' && (!Array.isArray(it.options) || it.options.length < 2 || it.options.some((o) => typeof o?.label !== 'string'))) problems.push(`choice options ${it.id}`);
      if (it.kind === 'choice' && it.recommended != null && !(it.recommended >= 0 && it.recommended < (it.options || []).length)) problems.push(`recommended index ${it.id}`);
      if (it.kind === 'list' && !Array.isArray(it.entries)) problems.push(`list ${it.id}`);
      if (it.kind === 'toggle' && typeof it.value !== 'boolean') problems.push(`toggle ${it.id}`);
      if (it.kind === 'number' && typeof it.value !== 'number') problems.push(`number ${it.id}`);
      if (it.kind === 'statemap' && (!Array.isArray(it.states) || !it.states.length)) problems.push(`statemap ${it.id}`);
      if (it.kind === 'permissions') {
        const okGrid = Array.isArray(it.who) && Array.isArray(it.actions) && Array.isArray(it.grid) && it.grid.length === it.who.length && it.grid.every((r) => Array.isArray(r) && r.length === it.actions.length && r.every((c) => typeof c === 'boolean'));
        if (!okGrid) problems.push(`permissions grid ${it.id}`);
      }
      if ((it.kind === 'text' || it.kind === 'note') && typeof it.value !== 'string') problems.push(`value ${it.id}`);
    }
  }
  if (ask > 3) problems.push(`too many ask (${ask})`);
  return { ok: problems.length === 0, problems, sections: doc.sections.length, items, ask, user, ai, kinds, titles: doc.sections.map((s) => s.title) };
}

const PROMPTS = {
  club: '동아리 게시판 앱 만들어줘',
  budget: '가계부 앱. 수입 지출 적고 달마다 얼마 썼는지 보고 싶어',
  plants: '우리 가족 식물 물주기 앱: 식물마다 물 주는 주기가 다르고, 누가 줬는지 기록이 남고, 사흘 넘게 안 주면 빨갛게 표시됐으면 해. 가족은 4명이야.',
  shop: '동네 쿠키 가게 주문 앱. 손님이 쿠키 골라서 주문하고 카드로 결제, 사장인 내가 주문 들어온 걸 확인하고 준비 완료로 바꾸면 손님한테 표시. 메뉴는 로그인 안 해도 보이게.',
  swim: '수영 강습 예약. 강사 3명이 각자 시간표를 열고 회원이 빈 자리에 신청, 정원 차면 대기. 강습 2시간 전까지만 취소 가능.',
  device: fs.readFileSync(path.join(__dirname, '..', 'devgen', 'turn1.txt'), 'utf8'),
};
const VERBATIM = { device: ['침입 감지 모니터', 'DEMO MODE'], plants: ['사흘'], swim: ['2시간'] };
const MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5'];

(async () => {
  const rows = [];
  let usd = 0, calls = 0;
  fs.mkdirSync(path.join(__dirname, 'out'), { recursive: true });
  for (const modelId of MODELS) {
    const model = getModel(modelId);
    await Promise.all(Object.entries(PROMPTS).map(async ([name, prompt]) => {
      const t0 = Date.now();
      let text = '', usage = null, error = null;
      try {
        const r = await generateText({ model, role: 'chat', prompt: INSTRUCTIONS + prompt, onUsage: (u) => { usage = u; } });
        text = r.text;
      } catch (e) { error = String(e.message).slice(0, 120); }
      const ms = Date.now() - t0;
      calls += 1; if (usage?.costUsd) usd += usage.costUsd;
      let doc = null, parse = 'ok';
      try { doc = JSON.parse(text); } catch {
        const m = text.match(/\{[\s\S]*\}/);
        try { doc = JSON.parse(m[0]); parse = 'needed trimming'; } catch { parse = 'FAILED'; }
      }
      fs.writeFileSync(path.join(__dirname, 'out', `${name}.${modelId}.json`), doc ? JSON.stringify(doc, null, 1) : text);
      const v = doc ? validate(doc) : { ok: false, problems: ['no json'] };
      const whole = doc ? JSON.stringify(doc) : '';
      const missing = (VERBATIM[name] || []).filter((s) => !whole.includes(s));
      rows.push({ model: modelId.replace('claude-', ''), prompt: name, sec: +(ms / 1000).toFixed(1), out: usage?.outputTokens ?? null, usd: usage?.costUsd != null ? +usage.costUsd.toFixed(4) : null, parse, valid: v.ok, problems: (v.problems || []).slice(0, 4).join('; '), sections: v.sections, items: v.items, ask: v.ask, user: v.user, ai: v.ai, missing: missing.join(','), error, titles: (v.titles || []).join(' | ') });
    }));
  }
  rows.sort((a, b) => (a.model + a.prompt).localeCompare(b.model + b.prompt));
  fs.writeFileSync(path.join(__dirname, 'out', 'summary.json'), JSON.stringify({ calls, usd, rows }, null, 1));
  for (const r of rows) console.log([r.model, r.prompt, `${r.sec}s`, `out ${r.out}`, `$${r.usd}`, `parse ${r.parse}`, `valid ${r.valid}`, `sec ${r.sections} items ${r.items} ask ${r.ask} user ${r.user} ai ${r.ai}`, r.missing ? `MISSING ${r.missing}` : '', r.problems, r.error || ''].join(' · '));
  console.log(`calls ${calls}, total $${usd.toFixed(3)}`);
  for (const r of rows) console.log(`[${r.model}/${r.prompt}] ${r.titles}`);
})();
