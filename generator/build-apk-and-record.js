// Runs build-apk.js's buildApk() and writes the result into the platform's
// platform_projects row, so the Next.js UI (which only has synchronous HTTP
// requests) can poll the DB instead of holding open a 10+ minute connection.
// Meant to be spawned detached by the platform's /api/projects/[slug]/apk route.
//
// Usage: node build-apk-and-record.js <slug> <claim-token>

require('dotenv').config();
const { Client } = require('pg');
const { buildApk } = require('./build-apk');
const { assertValidSlug } = require('./lib/slug');

// platform_projects lives in the PLATFORM Supabase project (project A), not
// the generated-apps one - see platform/supabase/schema.sql.
//
// The row's app_name: build-apk.js names the app from it when the project
// has no spec file (every freeform project).
async function readAppName(slug) {
  const client = new Client({ connectionString: process.env.PLATFORM_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query('select app_name from public.platform_projects where slug = $1', [slug]);
    return rows[0]?.app_name ?? null;
  } finally {
    await client.end();
  }
}

// Writes only while the row still belongs to THIS build: status
// 'building_apk' and updated_at equal to the token the platform's claim wrote
// (passed on argv). A build that outlived the platform's staleness limit
// (APK_BUILD_STALE_MS) has been marked failed and may have been retried
// since; its late result must not overwrite the newer state.
async function recordResult(slug, claimToken, fields) {
  const client = new Client({ connectionString: process.env.PLATFORM_DATABASE_URL });
  await client.connect();
  try {
    const sets = Object.keys(fields)
      .map((k, i) => `${k} = $${i + 3}`)
      .join(', ');
    const { rowCount } = await client.query(
      `update public.platform_projects set ${sets}, updated_at = now() ` +
        `where slug = $1 and status = 'building_apk' and updated_at = $2::timestamptz`,
      [slug, claimToken, ...Object.values(fields)]
    );
    if (rowCount === 0) {
      console.error(`Result not recorded: ${slug} no longer carries this build's claim (expired or superseded).`);
    }
  } finally {
    await client.end();
  }
}

async function main() {
  const [slug, claimToken] = process.argv.slice(2);
  if (!slug || !claimToken) {
    console.error('Usage: node build-apk-and-record.js <slug> <claim-token>');
    process.exit(1);
  }
  // Checked first: an invalid slug cannot name a real row, and it must never
  // reach the filesystem or EAS commands in buildApk.
  try {
    assertValidSlug(slug);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  if (Number.isNaN(Date.parse(claimToken))) {
    console.error('Invalid claim token');
    process.exit(1);
  }

  // No initial status write: the platform's claim already set 'building_apk'.
  try {
    const apkUrl = await buildApk(slug, await readAppName(slug));
    await recordResult(slug, claimToken, { status: 'ready_with_apk', apk_url: apkUrl });
  } catch (err) {
    console.error(err);
    // Full output is in the build log (state dir, logs/apk-<slug>.log).
    try {
      await recordResult(slug, claimToken, {
        status: 'apk_failed',
        last_error: String(err?.message ?? err).slice(-4000),
      });
    } catch (recordErr) {
      console.error('Could not record the failure:', recordErr.message);
    }
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
