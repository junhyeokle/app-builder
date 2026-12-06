// App wall runner (docs/research/shared-data-design.md A-5, B-1). NOT wired
// into freeform.js yet (stage 3). Requires the DRAFT migration
// apps-db/migrations/2026-12-06_app_wall.sql on the target database.
//
//   provisionApp({ adminUrl, prefix, slug, projectId })
//       -> { role, password }   creates role app_<prefix>, schema <prefix> ...
//   applyAppSql({ adminUrl, appUrl, prefix, statements, timeoutMs })
//       -> { ok: true, tables } | { ok: false, stage, reason, ... }
//   wallGuard(statement, prefix) -> { sql, violations }
//
// applyAppSql runs the model's statements AS THE APP ROLE (its own login,
// never "set role": a "reset role" in the SQL would undo that), in ONE
// transaction, one statement per protocol message (extended protocol, so
// Postgres itself refuses a second statement hidden in one entry), refuses
// transaction control before sending, closes cursors and fires deferred
// triggers, then calls app_builder.finish_build (verify 'pre' -> attach the
// wall -> verify 'final', owned by the platform) in the same transaction, and
// commits only if all of that passed. A wall-clock limit held by the runner
// ends the app session through the admin connection (pg_terminate_backend):
// the app role can change its own statement_timeout, so that is not relied
// on.
//
// wallGuard is a parser-free FIRST CUT of the B-1 checks. It is a fast filter
// that gives the model a repair message; it is not the boundary (verify_app
// and the app role's privileges are). What a real parser (libpg_query) would
// add is listed at the end of this file.
const crypto = require('crypto');
const { Client } = require('pg');

const PREFIX_RE = /^[a-z0-9]+(_[a-z0-9]+)*$/;

function assertPrefix(prefix) {
  if (typeof prefix !== 'string' || prefix.length > 40 || !PREFIX_RE.test(prefix) || /^(app_builder|pg_)/.test(prefix)) {
    throw new Error('Invalid app prefix');
  }
}

const roleFor = (prefix) => `app_${prefix}`;

// SCRAM-SHA-256 verifier (RFC 5802 / 7677, Postgres's stored format), so the
// plaintext password never reaches the server or its statement log. The
// password is random ASCII hex, so SASLprep is the identity.
function scramVerifier(password, iterations = 4096) {
  const salt = crypto.randomBytes(16);
  const salted = crypto.pbkdf2Sync(Buffer.from(password, 'utf8'), salt, iterations, 32, 'sha256');
  const hmac = (key, msg) => crypto.createHmac('sha256', key).update(msg).digest();
  const storedKey = crypto.createHash('sha256').update(hmac(salted, 'Client Key')).digest();
  const serverKey = hmac(salted, 'Server Key');
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}

async function provisionApp({ adminUrl, prefix, slug, projectId }) {
  assertPrefix(prefix);
  const password = crypto.randomBytes(24).toString('hex');
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    const r = await admin.query('select app_builder.provision_app($1, $2, $3, $4) as role', [prefix, slug, projectId, scramVerifier(password)]);
    return { role: r.rows[0].role, password };
  } finally {
    await admin.end().catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Lexer: enough of Postgres's lexical rules to find statement boundaries,
// words and quoted names outside literals and comments, and the bodies of
// dollar-quoted blocks. Assumes standard_conforming_strings = on (the
// default on Supabase).
// ---------------------------------------------------------------------------
class GuardError extends Error {}

function lex(sql) {
  const toks = [];
  const n = sql.length;
  let i = 0;
  const isWS = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v';
  const isIdStart = (c) => /[A-Za-z_\u0080-￿]/.test(c);
  const isId = (c) => /[A-Za-z0-9_$\u0080-￿]/.test(c);
  const readQuoted = (start, q, backslash) => {
    let j = start + 1;
    let v = '';
    for (;;) {
      if (j >= n) throw new GuardError('unterminated quoted text');
      const ch = sql[j];
      if (backslash && ch === '\\') { v += sql[j + 1] || ''; j += 2; continue; }
      if (ch === q && sql[j + 1] === q) { v += q; j += 2; continue; }
      if (ch === q) return { v, end: j + 1 };
      v += ch;
      j++;
    }
  };
  while (i < n) {
    const c = sql[i];
    const d = sql[i + 1];
    if (isWS(c)) { i++; continue; }
    if (c === '-' && d === '-') { while (i < n && sql[i] !== '\n' && sql[i] !== '\r') i++; continue; }
    if (c === '/' && d === '*') {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') { depth++; i += 2; } else if (sql[i] === '*' && sql[i + 1] === '/') { depth--; i += 2; } else i++;
      }
      if (depth > 0) throw new GuardError('unterminated /* comment');
      continue;
    }
    if (c === "'") { const r = readQuoted(i, "'", false); toks.push({ t: 'str', v: r.v, s: i, e: r.end }); i = r.end; continue; }
    if (c === '"') { const r = readQuoted(i, '"', false); toks.push({ t: 'qident', v: r.v, s: i, e: r.end }); i = r.end; continue; }
    if (c === '$') {
      const m = /^\$([A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]*)?\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        const bodyStart = i + tag.length;
        const end = sql.indexOf(tag, bodyStart);
        if (end < 0) throw new GuardError('unterminated dollar-quoted block');
        toks.push({ t: 'dollar', tag, body: sql.slice(bodyStart, end), bodyStart, s: i, e: end + tag.length });
        i = end + tag.length;
        continue;
      }
      let j = i + 1;
      while (j < n && /[0-9]/.test(sql[j])) j++;
      toks.push({ t: 'param', v: sql.slice(i, j), s: i, e: j });
      i = j;
      continue;
    }
    if (isIdStart(c)) {
      let j = i + 1;
      while (j < n && isId(sql[j])) j++;
      const w = sql.slice(i, j);
      if (sql[j] === "'" && /^[ebxn]$/i.test(w)) {
        const r = readQuoted(j, "'", /^e$/i.test(w));
        toks.push({ t: 'str', v: r.v, s: i, e: r.end });
        i = r.end;
        continue;
      }
      if (/^u$/i.test(w) && sql[j] === '&' && (sql[j + 1] === "'" || sql[j + 1] === '"')) {
        const r = readQuoted(j + 1, sql[j + 1], false);
        toks.push({ t: 'uamp', v: r.v, s: i, e: r.end });
        i = r.end;
        continue;
      }
      toks.push({ t: 'word', v: w.toLowerCase(), s: i, e: j });
      i = j;
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i + 1;
      while (j < n && /[0-9.eE_]/.test(sql[j])) j++;
      toks.push({ t: 'num', v: sql.slice(i, j), s: i, e: j });
      i = j;
      continue;
    }
    if (c === ':' && d === ':') { toks.push({ t: 'op', v: '::', s: i, e: i + 2 }); i += 2; continue; }
    toks.push({ t: 'op', v: c, s: i, e: i + 1 });
    i++;
  }
  return toks;
}

const nameOf = (t) => (t && (t.t === 'word' || t.t === 'qident') ? t.v : null);

// ---------------------------------------------------------------------------
// Transaction control: refused before anything is sent (A-5 2). A "commit"
// statement in the model's SQL would commit before verify_app runs. The
// extended protocol already refuses two statements in one message; COMMIT on
// its own it accepts, so it is caught here.
// ---------------------------------------------------------------------------
const TX_FIRST = new Set(['begin', 'start', 'commit', 'end', 'abort', 'rollback', 'savepoint', 'release']);

function transactionControlViolation(statement) {
  let toks;
  try {
    toks = lex(statement);
  } catch (err) {
    return `unreadable statement (${err.message})`;
  }
  const semis = toks.filter((t) => t.t === 'op' && t.v === ';');
  if (semis.length > 1 || (semis.length === 1 && semis[0] !== toks[toks.length - 1])) {
    return 'one statement per entry';
  }
  const words = toks.filter((t) => t.t === 'word').map((t) => t.v);
  const [a, b] = words;
  if (TX_FIRST.has(a)) return `transaction control (${a})`;
  if (a === 'prepare' && b === 'transaction') return 'transaction control (prepare transaction)';
  if (a === 'set' && (b === 'transaction' || (b === 'session' && words[2] === 'characteristics'))) return 'transaction control (set transaction)';
  if ((a === 'commit' || a === 'rollback') && b === 'prepared') return 'transaction control (two-phase)';
  return null;
}

// ---------------------------------------------------------------------------
// wallGuard: B-1 refusals (first cut) + auth.* rewriting (A-5 1-c).
// ---------------------------------------------------------------------------
const IDENTITY = new Set(['uid', 'jwt', 'email', 'role']);
const APP_BUILDER_CALLABLE = new Set(['uid', 'jwt', 'email', 'role', 'in_app']);
const PLATFORM_SCHEMAS = new Set([
  'storage', 'realtime', 'extensions', 'vault', 'net', 'cron', 'supabase_functions', 'graphql', 'graphql_public',
  'pgsodium', 'pgsodium_masks', 'information_schema', 'pg_toast', 'pg_temp', 'supabase_migrations', 'supautils_sim',
]);
const DENIED_FN = /^(set_config|query_to_xml.*|cursor_to_xml.*|table_to_xml.*|schema_to_xml.*|database_to_xml.*|ts_stat|ts_rewrite|pg_sleep.*|dblink.*|lo_import|lo_export|lo_create|lo_from_bytea|lo_open|pg_read_file|pg_read_binary_file|pg_ls_.*|pg_stat_file|pg_terminate_backend|pg_cancel_backend|pg_advisory_lock.*|pg_try_advisory_lock.*|pg_reload_conf)$/;
const NOT_ALLOWED_FIRST = new Set([
  'load', 'copy', 'listen', 'notify', 'unlisten', 'vacuum', 'cluster', 'reindex', 'checkpoint', 'discard', 'prepare',
  'execute', 'deallocate', 'security', 'import', 'refresh', 'declare', 'fetch', 'move', 'close', 'reassign',
]);
const NOT_ALLOWED_CREATE = new Set([
  'event', 'publication', 'subscription', 'server', 'foreign', 'language', 'rule', 'transform', 'cast', 'access',
  'tablespace', 'database', 'schema', 'materialized', 'extension', 'role', 'user', 'group', 'conversion',
]);
const CREATE_SKIP = new Set(['or', 'replace', 'temp', 'temporary', 'unlogged', 'recursive', 'trusted', 'procedural', 'constraint', 'unique', 'default', 'global', 'local']);
const BODY_STATEMENT_START = new Set(['begin', 'then', 'else', 'loop', 'declare', 'exception']);

function wallGuard(statement, prefix) {
  assertPrefix(prefix);
  const violations = [];
  const add = (code, msg) => { if (!violations.some((v) => v.code === code && v.msg === msg)) violations.push({ code, msg }); };
  const own = `${prefix}__`;

  // Scans one token stream (depth 0 = the statement, > 0 = a dollar body) and
  // returns the text with auth.* rewritten.
  function scan(text, depth) {
    let toks;
    try {
      toks = lex(text);
    } catch (err) {
      if (depth === 0) add('unreadable', err.message);
      return text; // a dollar-quoted string that is not code
    }
    const edits = [];
    for (let k = 0; k < toks.length; k++) {
      const t = toks[k];
      if (t.t === 'uamp') add('unicode_escape', 'U&"..." / U&\'...\' escapes are not allowed');
      if (t.t === 'dollar') {
        const body = scan(t.body, depth + 1);
        if (body !== t.body) edits.push({ s: t.bodyStart, e: t.bodyStart + t.body.length, v: body });
        continue;
      }
      const nm = nameOf(t);
      if (!nm) continue;
      const next = toks[k + 1];
      const dotted = next && next.t === 'op' && next.v === '.';
      const member = dotted ? nameOf(toks[k + 2]) : null;
      if (nm === 'auth' && dotted) {
        const call = toks[k + 3] && toks[k + 3].v === '(' && toks[k + 4] && toks[k + 4].v === ')';
        if (IDENTITY.has(member) && call) {
          edits.push({ s: t.s, e: toks[k + 2].e, v: `app_builder.${member}` });
          k += 2;
        } else {
          add('auth_reference', `apps cannot reach schema auth directly ("auth.${member}"); use app_builder.uid(), app_builder.jwt(), app_builder.email() or app_builder.role()`);
        }
        continue;
      }
      if (DENIED_FN.test(nm)) add('denied_function', `${nm} is not allowed (session/identity change, SQL from text, files, network, other sessions)`);
      if (nm.startsWith('app_builder')) {
        if (!(nm === 'app_builder' && dotted && APP_BUILDER_CALLABLE.has(member))) add('reserved_name', `names starting with app_builder are the platform's ("${nm}${member ? `.${member}` : ''}")`);
      } else if (nm.includes('__') && nm.split('__')[0] !== prefix) {
        add('other_app_name', `"${nm}" is not one of this app's names (they start with ${own})`);
      }
      if (dotted && PLATFORM_SCHEMAS.has(nm)) add('platform_schema', `schema ${nm} is not reachable from app SQL`);
      if (dotted && nm === 'pg_catalog' && !(toks[k + 3] && toks[k + 3].v === '(')) add('catalog_table', `pg_catalog.${member} is not readable from app SQL`);
      if (dotted && nm === 'public' && member && !member.startsWith(own) && !member.startsWith('app_builder')) {
        add('outside_public', `public.${member} is not one of this app's tables (${own}*)`);
      }
      if (depth > 0) {
        if (nm === 'execute' && t.t === 'word') add('dynamic_sql', 'dynamic SQL (EXECUTE) is not allowed in functions');
        if ((nm === 'set' || nm === 'reset') && t.t === 'word') {
          const prev = toks[k - 1];
          const prevName = nameOf(prev);
          if (!prev || (prev.t === 'op' && (prev.v === ';' || prev.v === '>' || prev.v === '(')) || (prev.t === 'word' && BODY_STATEMENT_START.has(prevName))) {
            add('session_setting', 'SET/RESET inside a function body is not allowed');
          }
        }
      }
    }
    if (depth === 0) statementRules(toks);
    let out = text;
    for (const ed of edits.sort((x, y) => y.s - x.s)) out = out.slice(0, ed.s) + ed.v + out.slice(ed.e);
    return out;
  }

  function statementRules(toks) {
    const W = toks.filter((t) => t.t === 'word').map((t) => t.v);
    const [a, b] = W;
    if (a === 'set' || a === 'reset') add('session_setting', 'SET/RESET (settings, role, session authorization) is not allowed');
    if (a === 'grant' || a === 'revoke') add('privileges', 'GRANT/REVOKE is the platform\'s job (it grants the app\'s tables to the API roles)');
    if (a === 'alter' && ['role', 'user', 'group', 'system'].includes(b)) add('role_or_system', `ALTER ${b.toUpperCase()} is not allowed`);
    if (a === 'alter' && b === 'default') add('default_privileges', 'ALTER DEFAULT PRIVILEGES is not allowed');
    if (a === 'drop' && ['role', 'user', 'group'].includes(b)) add('role_or_system', `DROP ${b.toUpperCase()} is not allowed`);
    if (['create', 'alter', 'drop'].includes(a) && W.slice(1, 4).includes('extension')) add('extension', 'extensions are installed by the platform, not by app SQL');
    if (a === 'comment' && W[2] === 'extension') add('extension', 'extensions are the platform\'s');
    if (NOT_ALLOWED_FIRST.has(a)) add('statement_kind', `${a.toUpperCase()} is not allowed in app SQL`);
    if (a === 'alter' || a === 'create') {
      for (let k = 0; k < W.length - 1; k++) {
        if (W[k] === 'owner' && W[k + 1] === 'to') add('owner_change', 'changing an owner is not allowed');
        if (W[k] === 'set' && W[k + 1] === 'schema') add('set_schema', 'moving objects between schemas is not allowed');
        if (W[k] === 'disable' && W[k + 1] === 'row') add('rls_off', 'row level security cannot be turned off');
        if (W[k] === 'no' && W[k + 1] === 'force') add('rls_off', 'row level security cannot be weakened');
      }
      const si = toks.findIndex((t) => t.t === 'word' && t.v === 'security_invoker');
      if (si >= 0 && toks[si + 1] && toks[si + 1].v === '=' && toks[si + 2] && /^(false|off|0|'false'|'off')$/i.test(toks[si + 2].v)) {
        add('view_invoker', 'views must keep security_invoker = true');
      }
    }
    if (a === 'create' || (a === 'alter' && ['function', 'procedure'].includes(b))) {
      let k = 1;
      while (k < W.length && CREATE_SKIP.has(W[k])) k++;
      const kind = W[k];
      if (NOT_ALLOWED_CREATE.has(kind)) add('object_kind', `CREATE ${kind.toUpperCase()} is not allowed in app SQL`);
      // object name tokens after the kind keyword
      const kindIdx = toks.findIndex((t) => t.t === 'word' && t.v === kind);
      let j = kindIdx + 1;
      while (toks[j] && toks[j].t === 'word' && ['if', 'not', 'exists', 'concurrently', 'only'].includes(toks[j].v)) j++;
      const n1 = nameOf(toks[j]);
      const qualified = toks[j + 1] && toks[j + 1].v === '.';
      const n2 = qualified ? nameOf(toks[j + 2]) : null;
      const temp = W.slice(1, k).some((w) => w === 'temp' || w === 'temporary');
      if (['function', 'procedure', 'aggregate', 'operator'].includes(kind)) {
        if (!(qualified && n1 === prefix)) add('function_place', `app ${kind}s belong in schema ${prefix} ("create ${kind} ${prefix}.<name> ..."); the platform makes the public entrances`);
        if (kind === 'function' || kind === 'procedure') {
          for (let m = 0; m < toks.length - 1; m++) {
            if (toks[m].t === 'word' && toks[m].v === 'set' && nameOf(toks[m + 1]) !== 'search_path') {
              add('function_setting', 'a function may set only search_path (no statement_timeout, role, request.jwt.* ...)');
            }
          }
        }
      }
      if (['type', 'domain'].includes(kind)) {
        const ok = (qualified && (n1 === prefix || (n1 === 'public' && n2 && n2.startsWith(own)))) || (!qualified && n1 && n1.startsWith(own));
        if (!ok) add('object_name', `types go in schema ${prefix} or are named ${own}*`);
      }
      if (['table', 'sequence', 'view'].includes(kind) && !temp) {
        const ok = (qualified && n1 === 'public' && n2 && n2.startsWith(own)) || (!qualified && n1 && n1.startsWith(own));
        if (!ok) add('object_name', `${kind}s are named ${own}* in schema public`);
      }
      if (kind === 'view' && !toks.some((t) => t.t === 'word' && t.v === 'security_invoker')) {
        add('view_invoker', 'create views WITH (security_invoker = true)');
      }
    }
  }

  const sql = scan(statement, 0);
  const tx = transactionControlViolation(statement);
  if (tx) add('transaction_control', tx);
  return { sql, violations };
}

// ---------------------------------------------------------------------------
// applyAppSql
// ---------------------------------------------------------------------------
async function applyAppSql({ adminUrl, appUrl, prefix, statements, timeoutMs = 120000, skipGuard = false }) {
  assertPrefix(prefix);
  if (!Array.isArray(statements) || statements.some((s) => typeof s !== 'string')) throw new Error('statements must be an array of strings');

  let toRun = statements;
  if (!skipGuard) {
    const rejected = [];
    toRun = statements.map((s, index) => {
      const g = wallGuard(s, prefix);
      if (g.violations.length) rejected.push({ index, violations: g.violations });
      return g.sql;
    });
    if (rejected.length) return { ok: false, stage: 'guard', reason: rejected.map((r) => `#${r.index}: ${r.violations.map((v) => v.msg).join('; ')}`).join(' | '), rejected };
  }
  for (let index = 0; index < toRun.length; index++) {
    const v = transactionControlViolation(toRun[index]);
    if (v) return { ok: false, stage: 'runner', index, reason: v };
  }

  const role = roleFor(prefix);
  const admin = new Client({ connectionString: adminUrl });
  const app = new Client({ connectionString: appUrl });
  app.on('error', () => {});
  admin.on('error', () => {});
  let timedOut = false;
  let timer = null;
  await admin.connect();
  try {
    // A-5 1-f: the app role may have changed its own settings last time.
    await admin.query(`alter role "${role}" reset all`);
    await app.connect();
    const me = await app.query('select pg_catalog.pg_backend_pid() pid, current_user u, session_user s');
    if (me.rows[0].u !== role || me.rows[0].s !== role) throw new Error('app connection is not the app role');
    const pid = me.rows[0].pid;
    timer = setTimeout(() => {
      timedOut = true;
      admin.query('select pg_catalog.pg_terminate_backend($1)', [pid]).catch(() => {});
    }, timeoutMs);

    await app.query('begin');
    const xid = (await app.query('select pg_catalog.txid_current()::text x')).rows[0].x;
    const sameTx = async () => (await app.query('select pg_catalog.txid_current_if_assigned()::text x')).rows[0].x === xid;
    const fail = async (out) => {
      await app.query('rollback').catch(() => {});
      return timedOut ? { ok: false, stage: 'timeout', reason: `build exceeded ${timeoutMs} ms; session ended` } : out;
    };

    for (let index = 0; index < toRun.length; index++) {
      try {
        await app.query({ text: toRun[index], queryMode: 'extended' });
      } catch (err) {
        return await fail({ ok: false, stage: 'statement', index, code: err.code, reason: err.message });
      }
      if (!(await sameTx())) {
        // Should be impossible (transaction control is refused above); if it
        // happens, something committed outside verify_app: alert.
        return { ok: false, stage: 'transaction_escaped', index, reason: 'the build transaction ended early - investigate' };
      }
    }
    try {
      // Nothing of the app's may run after verify_app: cursors WITH HOLD are
      // computed at commit, deferred triggers fire at commit.
      await app.query('close all');
      await app.query('set constraints all immediate');
      const fin = await app.query({ text: 'select app_builder.finish_build($1) n', values: [prefix] });
      if (!(await sameTx())) return { ok: false, stage: 'transaction_escaped', reason: 'transaction ended during finish_build' };
      await app.query('commit');
      const ext = await admin.query('select x::text as extname from app_builder.extension_violations() x');
      if (ext.rows.length) {
        for (const r of ext.rows) await admin.query(`drop extension if exists "${r.extname.replace(/"/g, '""')}" cascade`);
        return { ok: false, stage: 'post_commit_extension', reason: `extension(s) appeared after commit and were dropped: ${ext.rows.map((r) => r.extname).join(', ')}` };
      }
      return { ok: true, tables: fin.rows[0].n };
    } catch (err) {
      return await fail({ ok: false, stage: err.code === 'WALL1' ? 'verify' : 'finish', code: err.code, reason: err.message });
    }
  } catch (err) {
    if (timedOut) return { ok: false, stage: 'timeout', reason: `build exceeded ${timeoutMs} ms; session ended` };
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    await app.end().catch(() => {});
    await admin.end().catch(() => {});
  }
}

module.exports = { applyAppSql, provisionApp, wallGuard, transactionControlViolation, scramVerifier, assertPrefix, roleFor, lex };

// What a real parser (libpg_query + its PL/pgSQL parser; not installed, not
// added here) would add over this first cut:
//   - name resolution: telling a schema from a table alias ("d.x"), so calls
//     into ANOTHER app's schema can be refused (today: only privileges and,
//     at run time, the revoked EXECUTE on definer functions stop them);
//   - a function ALLOW-list (B-1) instead of this deny-list, for statements
//     and PL/pgSQL bodies alike;
//   - statement kinds from the AST (CREATE/ALTER forms, view options,
//     function SET clauses) instead of keyword positions;
//   - PL/pgSQL statements from the AST (SET/RESET, EXECUTE, OPEN FOR EXECUTE,
//     RETURN QUERY EXECUTE) instead of the "statement start" heuristic;
//   - telling a dollar-quoted string literal from a function body (today a
//     $$...$$ value is scanned as if it were code: false positives only).
