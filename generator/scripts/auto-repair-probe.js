// Probe for lib/auto-repair.js: repair rounds, the time budget, refusing a
// repair that deletes code, and reading repair answers in the block format.
// No model calls, no build: validate() and repair() are scripted.
//
//   node scripts/auto-repair-probe.js
const crypto = require('crypto');
const { validateWithRepair, repairFormat, readRepairAnswer, repairProgressText, buildRepairPrompt, DEFAULT_REPAIR_ROUNDS } = require('../lib/auto-repair');

let failures = 0;
let checks = 0;
const check = (cond, msg, detail = '') => {
  checks++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}${!cond && detail ? `\n       ${String(detail).slice(0, 800)}` : ''}`);
  if (!cond) failures++;
};

const fail = (n = 1) => ({ ok: false, stage: 'typecheck', error: `src/app/index.tsx(1,1): error TS2304: round ${n}` });

(async () => {
  // 1. four rounds by default; the outcome says how many ran and why it stopped.
  {
    let calls = 0;
    const out = await validateWithRepair({
      slug: 'probe', pipeline: 'probe', currentFiles: { 'src/a.ts': 'x'.repeat(100) },
      validate: () => fail(calls), repair: async () => ({ 'src/a.ts': 'y'.repeat(100) }), applyFiles: () => {},
      onAttempt: async () => { calls++; },
    });
    check(DEFAULT_REPAIR_ROUNDS === 4 && calls === 4 && !out.ok && out.attempts === 4 && out.stopReason === 'gave_up' && out.stage === 'typecheck',
      'four repair rounds by default; a failure reports attempts, stopReason "gave_up" and the stage', JSON.stringify(out));
  }
  // 2. success on the third round.
  {
    let n = 0;
    const out = await validateWithRepair({
      slug: 'probe', pipeline: 'probe', currentFiles: { 'src/a.ts': 'x'.repeat(100) },
      validate: () => (n >= 3 ? { ok: true, loadCheck: 'passed' } : fail(n)), repair: async () => { n++; return { 'src/a.ts': 'z'.repeat(100) }; }, applyFiles: () => {},
    });
    check(out.ok && out.attempts === 3 && out.loadCheck === 'passed' && !out.shrankBy, 'a fix on round 3 passes with attempts 3', JSON.stringify(out));
  }
  // 3. budget: no round starts when the time left cannot fit a call plus a validation.
  {
    let repairs = 0;
    const out = await validateWithRepair({
      slug: 'probe', pipeline: 'probe', currentFiles: {}, budget: { remainingMs: () => 60_000, minCallMs: 120_000 },
      validate: () => fail(), repair: async () => { repairs++; return { 'src/a.ts': 'a' }; }, applyFiles: () => {},
    });
    check(!out.ok && repairs === 0 && out.attempts === 0 && out.stopReason === 'time', 'no time left for a call: no repair round, stopReason "time"', JSON.stringify(out));
    let left = 1_000_000;
    let rounds = 0;
    const out2 = await validateWithRepair({
      slug: 'probe', pipeline: 'probe', currentFiles: {}, budget: { remainingMs: () => left, minCallMs: 120_000 },
      validate: () => fail(), repair: async () => { rounds++; left -= 400_000; return { 'src/a.ts': 'a' }; }, applyFiles: () => {},
    });
    check(!out2.ok && rounds === 3 && out2.stopReason === 'time', 'rounds continue while the time left fits one, then stop with "time" (3 of 4 here)', JSON.stringify({ rounds, out2 }));
  }
  // 4. a repair that deletes >30% of the code is refused, not applied, and the next round is told why.
  {
    const applied = [];
    const errors = [];
    let n = 0;
    const out = await validateWithRepair({
      slug: 'probe', pipeline: 'probe', currentFiles: { 'src/a.ts': 'x'.repeat(1000), 'src/b.ts': 'x'.repeat(1000) },
      validate: () => (applied.length ? { ok: true, loadCheck: 'passed' } : fail()),
      repair: async (errorText) => { errors.push(errorText); n++; return n === 1 ? { 'src/a.ts': '', 'src/b.ts': 'x' } : { 'src/a.ts': 'x'.repeat(990) }; },
      applyFiles: (files) => applied.push(files),
    });
    check(out.ok && out.attempts === 2 && out.rejectedRemovals === 1 && applied.length === 1 && applied[0]['src/a.ts'].length === 990 &&
      !/REJECTED/.test(errors[0]) && /REJECTED and not applied/.test(errors[1]) && /keeping every screen, feature/.test(errors[1]),
      'a repair that deletes most of the code is refused (never written), and round 2 gets the error plus "your previous fix was REJECTED"', JSON.stringify({ out, errors: errors.map((e) => e.slice(-200)) }));
  }
  // 5. accepted repairs that together shrink the code are reported (shrankBy).
  {
    let n = 0;
    const out = await validateWithRepair({
      slug: 'probe', pipeline: 'probe', currentFiles: { 'src/a.ts': 'x'.repeat(1000) },
      validate: () => (n >= 2 ? { ok: true } : fail()), repair: async () => { n++; return { 'src/a.ts': 'x'.repeat(n === 1 ? 800 : 650) }; }, applyFiles: () => {},
    });
    check(out.ok && out.rejectedRemovals === 0 && out.shrankBy > 0.3 && out.shrankBy < 0.4, 'two accepted repairs that shrink the code by 35% together: passes, shrankBy reported', JSON.stringify(out));
  }
  // 6. unrepairable at once.
  {
    let repairs = 0;
    const out = await validateWithRepair({ slug: 'probe', pipeline: 'probe', validate: () => ({ ok: false, stage: 'load', repairable: false, error: 'no browser' }), repair: async () => { repairs++; }, applyFiles: () => {} });
    check(!out.ok && repairs === 0 && out.stopReason === 'unrepairable', 'repairable: false is returned at once', JSON.stringify(out));
  }
  // 7. a repair call that throws stops with "repair_failed".
  {
    const out = await validateWithRepair({ slug: 'probe', pipeline: 'probe', validate: () => fail(), repair: async () => { throw new Error('boom'); }, applyFiles: () => {} });
    check(!out.ok && out.attempts === 1 && out.stopReason === 'repair_failed', 'a repair call that throws: stopReason "repair_failed"', JSON.stringify(out));
  }
  // 8. block answers: JSX quotes and backslashes arrive exactly; JSON is still read; a cut block is dropped.
  {
    const token = crypto.randomBytes(5).toString('hex');
    const jsx = `export default function A() {\n  return <Text style={{ fontWeight: "bold" }}>{'it\\'s "fine" \\\\ ok'}</Text>;\n}\n`;
    const answer = `Here you go\n===${token}:FILE: src/app/a.tsx===\n${jsx}===${token}:END src/app/a.tsx===\n===${token}:FILE: src/app/b.tsx===\nexport const cut = 1;\n`;
    const files = readRepairAnswer(answer, token);
    check(files && files['src/app/a.tsx'] === jsx && !('src/app/b.tsx' in files), 'block repair answer: JSX with quotes and backslashes kept byte for byte; a block without its end line is dropped', JSON.stringify(files));
    const legacy = readRepairAnswer('Sure:\n{"files": {"src/x.ts": "export const x = 1;\\n"}}', token);
    check(legacy && legacy['src/x.ts'] === 'export const x = 1;\n', 'the old single-JSON shape is still read');
    check(readRepairAnswer('no blocks, no json', token) === null, 'an answer with neither is null (the round is declined)');
    const prompt = buildRepairPrompt({ errorText: 'e', files: { 'src/a.ts': 'x' }, responseFormat: repairFormat(token) });
    check(prompt.includes(`===${token}:FILE: src/app/index.tsx===`) && !prompt.includes('Respond with ONLY a single JSON object'), 'repair prompt with repairFormat asks for blocks, not JSON');
  }
  check(repairProgressText(2) === '문제를 발견해서 고치고 있어요 (2번째)...', 'progress text names the round', repairProgressText(2));

  console.log(`\n${checks} checks, ${failures} failure(s).`);
  process.exit(failures ? 1 : 0);
})();
