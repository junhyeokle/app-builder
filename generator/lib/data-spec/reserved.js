// Names a spec may not use: SQL reserved words (the compiler quotes every
// identifier, so this is not about injection; it keeps generated code and
// error messages readable), names the compiler adds itself, and schemas a
// prefix may not shadow.
const SQL_RESERVED = new Set(`all analyse analyze and any array as asc asymmetric authorization between binary both case cast check
collate collation column concurrently constraint create cross current_catalog current_date current_role current_schema current_time
current_timestamp current_user default deferrable desc distinct do else end except false fetch for foreign freeze from full grant group
having ilike in initially inner intersect into is isnull join lateral leading left like limit localtime localtimestamp natural not
notnull null offset on only or order outer overlaps placing primary references returning right select session_user similar some
symmetric system_user table tablesample then to trailing true union unique user using variadic verbose when where window with
new old`.split(/\s+/));

// The only words a table, column or other spec name may NOT be: the query parameters of the data API (PostgREST). A column
// named "order" would turn `?order=eq.3` into a sort instruction, so filtering on it could never work. Every other SQL
// reserved word (end, user, group, ...) is fine: the compiler quotes every identifier.
const API_RESERVED = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns', 'and', 'or', 'not']);

const AUTO_COLUMNS = new Set(['id', 'created_at', 'deleted_at', 'tableoid', 'cmin', 'cmax', 'xmin', 'xmax', 'ctid']);

const RESERVED_APPS = new Set(['public', 'auth', 'storage', 'extensions', 'graphql', 'graphql_public', 'realtime', 'vault',
  'supabase_functions', 'supabase_migrations', 'net', 'cron', 'pgsodium', 'pgbouncer', 'information_schema', 'platform']);

const RESERVED_ROLE_WORDS = new Set(['member', 'anyone', 'nobody', 'owner_of']);

module.exports = { SQL_RESERVED, API_RESERVED, AUTO_COLUMNS, RESERVED_APPS, RESERVED_ROLE_WORDS };
