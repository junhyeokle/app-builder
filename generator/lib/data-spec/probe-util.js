// Tiny check counter shared by the data-spec probes (same output shape as the
// other generator probes: PASS/FAIL lines and "N/N checks passed").
function makeProbe() {
  const state = { checks: 0, failures: 0, failed: [] };
  const check = (cond, msg, detail = '') => {
    state.checks++;
    console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}${detail ? `  -- ${String(detail).replace(/\s+/g, ' ').slice(0, 220)}` : ''}`);
    if (!cond) { state.failures++; state.failed.push(msg); }
    return !!cond;
  };
  const info = (msg, detail = '') => console.log(`INFO ${msg}${detail ? `  -- ${String(detail).replace(/\s+/g, ' ').slice(0, 400)}` : ''}`);
  const section = (t) => console.log(`\n== ${t}`);
  const finish = (startedAt) => {
    console.log(`\n${state.checks - state.failures}/${state.checks} checks passed, ${state.failures} failed, ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
    if (state.failed.length) console.log(`FAILED:\n- ${state.failed.join('\n- ')}`);
    return state.failures === 0 ? 0 : 1;
  };
  return { state, check, info, section, finish };
}
module.exports = { makeProbe };
