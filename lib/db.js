import 'dotenv/config';
import ws from 'ws';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { createPgClient } from './pgshim.js';

const { SUPABASE_URL, SUPABASE_KEY, DATABASE_URL } = process.env;

// Order of choice: DATABASE_URL (PostgreSQL) -> Supabase -> no database.
let client = null;
let pgPool = null;

if (DATABASE_URL) {
  try {
    let conn = DATABASE_URL.trim();
    let ssl = { rejectUnauthorized: false }; // hosted databases (Heroku, Neon...) use their own certificates
    try {
      const u = new URL(conn);
      const mode = u.searchParams.get('sslmode');
      if (mode === 'disable' || ['localhost', '127.0.0.1'].includes(u.hostname)) ssl = false;
      u.searchParams.delete('sslmode'); // pg would otherwise override the ssl setting above
      conn = u.toString();
    } catch {}

    const pool = new pg.Pool({ connectionString: conn, ssl, max: 5 });
    pool.on('error', (err) => console.error('[db] postgres error:', err.message));

    await pool.query(`
      CREATE TABLE IF NOT EXISTS auth_state (
        id   TEXT PRIMARY KEY,
        data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS users (
        jid       TEXT PRIMARY KEY,
        name      TEXT,
        last_seen TIMESTAMPTZ DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS payments (
        code    TEXT PRIMARY KEY,
        amount  NUMERIC NOT NULL,
        phone   TEXT,
        raw     TEXT,
        paid_at TIMESTAMPTZ DEFAULT now(),
        used_by TEXT,
        used_at TIMESTAMPTZ
      );
      CREATE TABLE IF NOT EXISTS subscriptions (
        number       TEXT PRIMARY KEY,
        plan         TEXT NOT NULL,
        expires_at   TIMESTAMPTZ,
        reminded_for TIMESTAMPTZ,
        started_at   TIMESTAMPTZ DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS free_trials (
        number     TEXT PRIMARY KEY,
        started_at TIMESTAMPTZ DEFAULT now()
      );
    `);

    client = createPgClient(pool);
    pgPool = pool;
    console.log('[db] using PostgreSQL (DATABASE_URL).');
  } catch (err) {
    console.error('[db] could not use DATABASE_URL:', err.message);
  }
}

if (!client && SUPABASE_URL && SUPABASE_KEY) {
  client = createClient(SUPABASE_URL, SUPABASE_KEY, { realtime: { transport: ws } });
  console.log('[db] using Supabase.');
}

export const supabase = client;
export { pgPool };

if (!supabase) {
  console.warn('[db] No database configured - running without a database.');
}

export async function saveUser(jid, name) {
  if (!supabase || !jid) return;
  try {
    const { error } = await supabase
      .from('users')
      .upsert({ jid, name, last_seen: new Date().toISOString() }, { onConflict: 'jid' });
    if (error) console.error('[db] saveUser error:', error.message);
  } catch (err) {
    console.error('[db] saveUser failed:', err.message);
  }
}
