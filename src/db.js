'use strict';

/**
 * D1 helpers. The database is provided by Cloudflare as a binding (`env.DB`),
 * so there is no connection or schema bootstrap here — see `schema.sql`.
 */

/** Get a single setting value (or fallback). */
async function getSetting(env, key, fallback = null) {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  return row ? row.value : fallback;
}

/** Upsert a setting value. */
async function setSetting(env, key, value) {
  await env.DB.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  )
    .bind(key, String(value))
    .run();
}

export { getSetting, setSetting };
