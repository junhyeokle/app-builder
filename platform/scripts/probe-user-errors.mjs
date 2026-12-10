// Offline check of lib/user-errors.ts: the "자세히" detail is off by default in
// production, and secrets are masked in what is shown and what is stored.
// Run: node scripts/probe-user-errors.mjs   (Node >= 23.6 loads the .ts module directly)
import assert from 'node:assert/strict';
import { describeFailure, diagnosticText, errorDetail, scrubSecrets, showErrorDetail } from '../lib/user-errors.ts';

let passed = 0;
const check = (name, fn) => {
  fn();
  passed++;
  console.log(`ok - ${name}`);
};

const withEnv = (vars, fn) => {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
};

check('detail: off by default in production, on only with =1', () => {
  withEnv({ NODE_ENV: 'production', APP_BUILDER_SHOW_ERROR_DETAIL: undefined }, () => assert.equal(showErrorDetail(), false));
  withEnv({ NODE_ENV: 'production', APP_BUILDER_SHOW_ERROR_DETAIL: '0' }, () => assert.equal(showErrorDetail(), false));
  withEnv({ NODE_ENV: 'production', APP_BUILDER_SHOW_ERROR_DETAIL: 'on' }, () => assert.equal(showErrorDetail(), false));
  withEnv({ NODE_ENV: 'production', APP_BUILDER_SHOW_ERROR_DETAIL: '1' }, () => assert.equal(showErrorDetail(), true));
  withEnv({ NODE_ENV: 'production', APP_BUILDER_SHOW_ERROR_DETAIL: undefined }, () => assert.equal(errorDetail('boom'), undefined));
});

check('detail: on in development unless =0', () => {
  withEnv({ NODE_ENV: 'development', APP_BUILDER_SHOW_ERROR_DETAIL: undefined }, () => assert.equal(showErrorDetail(), true));
  withEnv({ NODE_ENV: 'development', APP_BUILDER_SHOW_ERROR_DETAIL: '0' }, () => assert.equal(showErrorDetail(), false));
});

const secrets = [
  ['postgres URL', 'connect failed: postgresql://postgres.abc:hunter2@aws-0.pooler.supabase.com:6543/postgres', /hunter2|pooler\.supabase/],
  ['postgres:// URL', 'using postgres://u:p4ss@db.example:5432/x now', /p4ss|db\.example/],
  ['Bearer token', 'Authorization: Bearer abc.DEF_123-xyz', /abc\.DEF_123/],
  ['JWT', 'token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl rejected', /eyJhbGci|c2lnbmF0dXJl/],
  ['key query parameter', 'GET https://x.supabase.co/rest/v1/t?apikey=SECRETVALUE&select=*', /SECRETVALUE/],
  ['token query parameter', 'GET /cb?code=1&token=TOK123 failed', /TOK123/],
  ['secret query parameter', 'GET /cb?secret=S3CR3T', /S3CR3T/],
  ['Supabase secret key', 'key sb_secret_AbCdEf123456_xyz was refused', /sb_secret_AbCdEf/],
  ['sk- key', 'anthropic: invalid x-api-key sk-ant-api03-ABCDEFGHIJ', /sk-ant-api03-ABCDEFGHIJ/],
];

for (const [name, text, leak] of secrets) {
  check(`scrub: ${name}`, () => {
    assert.doesNotMatch(scrubSecrets(text), leak);
    withEnv({ NODE_ENV: 'development', APP_BUILDER_SHOW_ERROR_DETAIL: undefined }, () => assert.doesNotMatch(errorDetail(text) ?? '', leak));
    assert.doesNotMatch(diagnosticText({ message: text }), leak);
  });
}

check('a model configuration error names the setting and is not a stage failure', () => {
  const { message, stage } = describeFailure('LlmConfigError: LLM_CONFIG: APP_BUILDER_CHAT_MODEL is not set: name the chat model', 'modify');
  assert.match(message, /APP_BUILDER_CHAT_MODEL/);
  assert.match(message, /AI 모델 설정/);
  assert.equal(stage, 'internal');
});

check('scrub: ordinary error text is kept', () => {
  const text = "error TS2339: Property 'x' does not exist on type 'Row'. (key prop missing, task-list)";
  assert.equal(scrubSecrets(text), text);
});

console.log(`\n${passed} checks passed.`);
