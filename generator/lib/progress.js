// Lightweight side-channel so the platform UI can show "지금 뭘 하고 있는지"
// while a chat request is in flight. The main request/response flow stays
// synchronous (a generator script runs to completion before the HTTP
// response returns) - this just lets the frontend poll a separate, cheap
// endpoint for a human-readable stage string while it waits, instead of
// showing a single undifferentiated spinner for however long a freeform
// build takes. Never let a progress-write failure break the actual
// generation flow - this is purely cosmetic.
const { Client } = require('pg');

async function setProgress(slug, stage) {
  try {
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    await client.query('update platform_projects set progress_stage = $1 where slug = $2', [stage, slug]);
    await client.end();
  } catch {
    // best-effort only
  }
}

module.exports = { setProgress };
