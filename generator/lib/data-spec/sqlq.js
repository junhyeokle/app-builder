// Quoting for compiler output. Every identifier and every literal that the
// compiler writes into SQL goes through here; nothing from a spec is ever
// concatenated raw. Identifiers are validated by validate.js first, and
// quoteIdent re-checks (defence in depth): a name that is not [a-z0-9_] is a
// bug, not something to escape.
const SAFE_IDENT = /^[a-z][a-z0-9_]{0,62}$/;

function quoteIdent(name) {
  if (typeof name !== 'string' || !SAFE_IDENT.test(name)) throw new Error(`unsafe identifier: ${JSON.stringify(name)}`);
  return `"${name}"`;
}

// A SQL string literal that reads the same whatever standard_conforming_strings
// is: no backslash -> plain '...'; with a backslash -> E'...' with doubled
// backslashes. NUL and other control characters are refused.
function quoteLiteral(value) {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('non-finite number literal');
    return String(value);
  }
  if (typeof value !== 'string') throw new Error(`unsupported literal: ${typeof value}`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) throw new Error('control character in string literal');
  const body = value.replace(/'/g, "''");
  if (value.includes('\\')) return `E'${body.replace(/\\/g, '\\\\')}'`;
  return `'${body}'`;
}

module.exports = { quoteIdent, quoteLiteral, SAFE_IDENT };
