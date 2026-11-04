// Lightweight side-channel so the platform UI can show "지금 뭘 하고 있는지"
// while a chat request is in flight. The main request/response flow stays
// synchronous (a generator script runs to completion before the HTTP
// response returns) - this just lets the frontend poll a separate, cheap
// endpoint for a human-readable stage string while it waits, instead of
// showing a single undifferentiated spinner for however long a freeform
// build takes. Never let a progress-write failure break the actual
// generation flow - this is purely cosmetic.
const { Client } = require('pg');

// platform_projects lives in the PLATFORM Supabase project, not the one that
// holds generated apps' tables - see platform/supabase/schema.sql.
async function setProgress(slug, stage) {
  let client;
  try {
    client = new Client({ connectionString: process.env.PLATFORM_DATABASE_URL });
    await client.connect();
    await client.query('update platform_projects set progress_stage = $1 where slug = $2', [stage, slug]);
  } catch {
    // best-effort only
  } finally {
    // Without this, a throw between connect() and end() leaks the connection
    // silently (the catch above swallows it) - and this runs several times
    // per generation.
    await client?.end().catch(() => {});
  }
}

module.exports = { setProgress };
