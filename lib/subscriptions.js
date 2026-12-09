// Plans, subscriptions and free trials. One row per phone number.
//   subscriptions: the plan a number has and when it ends (expires_at NULL = lifetime)
//   free_trials:   numbers that already used the free trial (kept forever, so it can't be reused)
import { supabase, pgPool } from './db.js';

export const DAY = 86400000;
export const HOUR = 3600000;
export const TRIAL_HOURS = 24;

// Prices in KES. Keep this list ordered from cheapest to most expensive.
export const PACKAGES = [
  { key: '3days', name: '3 Days', price: 50, days: 3 },
  { key: '7days', name: '7 Days', price: 100, days: 7 },
  { key: 'monthly', name: 'Monthly', price: 150, days: 30 },
  { key: 'yearly', name: 'Yearly', price: 400, days: 365 },
  { key: 'premium', name: 'Premium', price: 1000, days: null }, // null = lifetime
];
export const CHEAPEST = PACKAGES[0].price;

// A payment gets the highest package it covers (120 pays for 7 Days, 100)
export function packageForAmount(amount) {
  let hit = null;
  for (const p of PACKAGES) if (Number(amount) >= p.price) hit = p;
  return hit;
}

export const planName = (key) =>
  key === 'trial' ? 'Free trial' : PACKAGES.find((p) => p.key === key)?.name || key;

// Numbers that never need a plan, e.g. FREE_NUMBERS=254700000000,254711111111
const FREE = new Set(
  (process.env.FREE_NUMBERS || '').split(',').map((s) => s.replace(/\D/g, '')).filter(Boolean)
);
export const isFreeNumber = (n) => FREE.has(String(n));

// ---------- Dates ----------
function zone() {
  try {
    const z = process.env.TIMEZONE || 'UTC';
    new Intl.DateTimeFormat('en-US', { timeZone: z });
    return z;
  } catch {
    return 'UTC';
  }
}
export const fmtDate = (ms) =>
  new Date(ms).toLocaleString('en-US', { timeZone: zone(), dateStyle: 'medium', timeStyle: 'short' });

export function timeLeft(ms) {
  const m = Math.max(0, Math.floor(ms / 60000));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m % 60}m`;
  return `${m}m`;
}

// ---------- Memory copy (so checks are instant) ----------
// number -> { number, plan, expiresAt (ms, or null = lifetime), remindedFor (ms or null) }
const cache = new Map();

const toMs = (v) => (v === null || v === undefined ? null : new Date(v).getTime());
const iso = (ms) => (ms === null || ms === undefined ? null : new Date(ms).toISOString());
const fromRow = (r) => ({
  number: r.number,
  plan: r.plan,
  expiresAt: toMs(r.expires_at),
  remindedFor: toMs(r.reminded_for),
});

export const getSub = (number) => cache.get(String(number)) || null;
export const isLifetime = (s) => !!s && s.expiresAt === null;
export const isActive = (s) => !!s && (s.expiresAt === null || s.expiresAt > Date.now());

export async function loadSubscriptions() {
  try {
    let rows = [];
    if (pgPool) {
      rows = (await pgPool.query('SELECT number, plan, expires_at, reminded_for FROM subscriptions')).rows;
    } else if (supabase) {
      const { data, error } = await supabase.from('subscriptions').select('number,plan,expires_at,reminded_for');
      if (error) throw new Error(error.message);
      rows = data || [];
    }
    cache.clear();
    for (const r of rows) cache.set(r.number, fromRow(r));
    console.log(`[billing] loaded ${cache.size} subscription(s).`);
  } catch (err) {
    console.error('[billing] could not load subscriptions:', err.message);
  }
}

async function save(sub) {
  cache.set(sub.number, sub);
  if (pgPool) {
    await pgPool.query(
      `INSERT INTO subscriptions (number, plan, expires_at, reminded_for) VALUES ($1,$2,$3,$4)
       ON CONFLICT (number) DO UPDATE SET plan=EXCLUDED.plan, expires_at=EXCLUDED.expires_at, reminded_for=EXCLUDED.reminded_for`,
      [sub.number, sub.plan, iso(sub.expiresAt), iso(sub.remindedFor)]
    );
    return;
  }
  if (!supabase) return;
  const { error } = await supabase
    .from('subscriptions')
    .upsert(
      { number: sub.number, plan: sub.plan, expires_at: iso(sub.expiresAt), reminded_for: iso(sub.remindedFor) },
      { onConflict: 'number' }
    );
  if (error) throw new Error(error.message);
}

export async function markReminded(number, expiresAt) {
  const sub = getSub(number);
  if (!sub) return;
  await save({ ...sub, remindedFor: expiresAt });
}

// ---------- Free trial ----------
async function trialUsed(number) {
  if (pgPool) return (await pgPool.query('SELECT 1 FROM free_trials WHERE number=$1', [number])).rowCount > 0;
  const { data, error } = await supabase.from('free_trials').select('number').eq('number', number).limit(1);
  if (error) throw new Error(error.message);
  return (data || []).length > 0;
}

// true only the very first time a number is recorded, false if it was already there.
// Any other problem (for example a missing table) is thrown, not mistaken for "already used".
async function recordTrial(number) {
  if (pgPool) {
    const r = await pgPool.query(
      'INSERT INTO free_trials (number) VALUES ($1) ON CONFLICT DO NOTHING RETURNING number',
      [number]
    );
    return r.rowCount > 0;
  }
  const { error } = await supabase.from('free_trials').insert({ number });
  if (!error) return true;
  if (error.code === '23505' || /duplicate/i.test(error.message)) return false;
  throw new Error(error.message);
}

export async function startTrial(number) {
  const used = { ok: false, message: 'The free trial was already used on this number. Pay to continue.' };
  if (!pgPool && !supabase) return { ok: false, message: 'The free trial is not available right now.' };
  try {
    if (getSub(number) || (await trialUsed(number))) return used;
    if (!(await recordTrial(number))) return used; // saved first, so it can never be claimed twice
    const sub = { number, plan: 'trial', expiresAt: Date.now() + TRIAL_HOURS * HOUR, remindedFor: null };
    await save(sub);
    return { ok: true, sub };
  } catch (err) {
    console.error('[billing] free trial failed:', err.message);
    return { ok: false, message: 'Could not start the free trial right now. Please try again later.' };
  }
}

// ---------- Paid packages ----------
// Adds a package to a number. Time is added on top of what is left; a lapsed plan restarts from now.
export async function addPackage(number, pkg) {
  const cur = getSub(number);
  if (isLifetime(cur)) return { lifetime: true, sub: cur };
  let expiresAt = null;
  if (pkg.days !== null) {
    const base = Math.max(Date.now(), cur?.expiresAt || 0);
    expiresAt = base + pkg.days * DAY;
  }
  const sub = { number, plan: pkg.key, expiresAt, remindedFor: null };
  await save(sub);
  return { sub, pkg };
}

export const priceLines = () =>
  PACKAGES.map((p) => `• ${p.name}: KES ${p.price} (${p.days === null ? 'lifetime' : `${p.days} days`})`);

// One ProwlPay link per package, set in your environment:
//   PAY_URL_3DAYS, PAY_URL_7DAYS, PAY_URL_MONTHLY, PAY_URL_YEARLY, PAY_URL_PREMIUM
// A package without its own link is simply shown without a pay button.
const LINK_ENV = {
  '3days': 'PAY_URL_3DAYS',
  '7days': 'PAY_URL_7DAYS',
  monthly: 'PAY_URL_MONTHLY',
  yearly: 'PAY_URL_YEARLY',
  premium: 'PAY_URL_PREMIUM',
};
export const linkFor = (pkg) => (process.env[LINK_ENV[pkg.key]] || '').trim();
export const packageLinks = () =>
  PACKAGES.map((pkg) => ({ pkg, url: linkFor(pkg) })).filter((x) => x.url);

// Lines for WhatsApp messages: every package with its own pay link.
// With no per-package links set, it falls back to the single link.
export function payLines(fallbackUrl) {
  if (!packageLinks().length) return [...priceLines(), '', `💳 Pay: ${fallbackUrl}`];
  const out = [];
  for (const p of PACKAGES) {
    const url = linkFor(p);
    out.push(`• ${p.name}: KES ${p.price} (${p.days === null ? 'lifetime' : `${p.days} days`})`);
    if (url) out.push(`   👉 ${url}`);
  }
  return out;
}
