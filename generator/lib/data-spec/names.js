// The naming grammar that makes ownership by name unambiguous (review S1).
// An app prefix and every table name match ^[a-z][a-z0-9]*(_[a-z0-9]+)*$: no
// "__", no leading or trailing "_". An object that belongs to an app is named
// <prefix>__<rest> with <rest> of the same grammar, so the text before the
// FIRST "__" is the prefix and nothing can be read in two ways: "club" is not
// a prefix of "club_board__notes" and "a_b" is not a prefix of "a__b".
// Ownership is decided by EXACT equality here and in SQL (app_builder.owns_name);
// no LIKE, regex or startsWith on a prefix is used for it anywhere.
const IDENT = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

// The prefix an object name belongs to, or null if the name is not app-shaped.
function prefixOfObject(name) {
  if (typeof name !== 'string') return null;
  const i = name.indexOf('__');
  if (i <= 0) return null;
  const prefix = name.slice(0, i);
  const rest = name.slice(i + 2);
  return IDENT.test(prefix) && IDENT.test(rest) ? prefix : null;
}

const ownsName = (prefix, name) => typeof prefix === 'string' && IDENT.test(prefix) && prefixOfObject(name) === prefix;

module.exports = { IDENT, prefixOfObject, ownsName };
