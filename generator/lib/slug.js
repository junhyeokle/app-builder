// The project slug arrives on argv from the platform and is then used as a
// directory name under OUT_BASE (freeform.js recursively deletes that
// directory before regenerating) and as a SQL table prefix via
// slug.replace(/-/g, '_'). So every script checks it against one shape
// before touching the filesystem, the database or the model.
//
// Lowercase alphanumeric words joined by single hyphens, at most 40 chars:
//   - no dots or separators (path traversal);
//   - no underscores, because "a-b" and "a_b" would both become the table
//     prefix "a_b" and one project could read the other's tables;
//   - no doubled, leading or trailing hyphen, for the same reason: "proj-a--b"
//     becomes the prefix "proj_a__b", which sits inside proj-a's own
//     "proj_a__<table>" namespace;
//   - 40 chars leaves room for "__<table>" under Postgres's 63-byte
//     identifier limit (longer names are silently truncated, which can merge
//     two projects' tables).
// Must stay in sync with platform/lib/generated-projects.ts and the
// platform_projects_slug_shape constraint in platform/supabase/schema.sql.
// (In JS, $ without the m flag does not match before a trailing newline, so
// "proj-x\n" is rejected - unlike Perl/PCRE's $.)
const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SLUG_MAX_LENGTH = 40;

function isValidSlug(s) {
  return typeof s === 'string' && s.length <= SLUG_MAX_LENGTH && SLUG_PATTERN.test(s);
}

function assertValidSlug(s) {
  if (!isValidSlug(s)) throw new Error('Invalid project slug');
}

// Per-app identifiers, so two generated apps can be installed side by side
// and do not answer each other's deep links. The scaffold's app.json has
// fixed ones ("apptemplate", com.appbuilder.apptemplate) that every
// generated app inherited.
//   - scheme: a URI scheme must start with a letter and contain only
//     letters, digits, "+", "-", "."; a valid slug plus the "appbuilder-"
//     prefix always does.
//   - Android package: dot-separated segments, each a Java identifier
//     (letter first, [a-zA-Z0-9_], not a Java or Kotlin hard keyword). Kept as
//     com.appbuilder.<slug with "_" for "-"> - what build-apk.js has always
//     used, so an existing install still upgrades - and prefixed with "app__"
//     only when that segment would be invalid (leading digit, keyword).
//     Two underscores, because a slug cannot contain "--": "app-1abc" maps to
//     "app_1abc", so "1abc" -> "app__1abc" can never collide with a real slug.
//   - iOS bundle identifier: letters, digits, "-" and "."; the same name.
const JAVA_KEYWORDS = new Set(
  ('abstract assert boolean break byte case catch char class const continue default do double else enum extends ' +
    'final finally float for goto if implements import instanceof int interface long native new package private ' +
    'protected public return short static strictfp super switch synchronized this throw throws transient try void ' +
    'volatile while true false null _ ' +
    // Kotlin hard keywords: the generated Android project's Kotlin sources
    // (MainActivity.kt) declare this package, and Kotlin rejects these too.
    'as fun in interface is object typealias typeof val var when').split(' ')
);

function appIdentifiers(slug) {
  assertValidSlug(slug);
  let segment = slug.replace(/-/g, '_');
  if (!/^[a-z]/.test(segment) || JAVA_KEYWORDS.has(segment)) segment = `app__${segment}`;
  return {
    scheme: `appbuilder-${slug}`,
    androidPackage: `com.appbuilder.${segment}`,
    iosBundleIdentifier: `com.appbuilder.${segment.replace(/_/g, '-')}`,
  };
}

module.exports = { SLUG_PATTERN, SLUG_MAX_LENGTH, isValidSlug, assertValidSlug, appIdentifiers };
