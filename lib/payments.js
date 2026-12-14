// Pay-to-link: ProwlPay webhook + one-time M-Pesa receipt codes + packages.
//
// Settings (Render -> Environment):
//   PROWLPAY_WEBHOOK_SECRET  secret from ProwlPay (turns payments ON when set)
//   PAY_URL                  your ProwlPay link (default below)
//   PAYMENT_REQUIRED=0       switch the payment step off again
//   FREE_NUMBERS             numbers that never need a plan, e.g. 254700000000,254711111111
// The package is picked by the amount paid (see PACKAGES in subscriptions.js).
import crypto from 'crypto';
import { supabase, pgPool } from './db.js';
import {
  CHEAPEST,
  packageForAmount,
  addPackage,
  startTrial,
  getSub,
  isActive,
  isLifetime,
  isFreeNumber,
} from './subscriptions.js';

export const PAY_URL = process.env.PAY_URL || 'https://pay.prowlpay.co.ke/pay/swifttech-payment-xwpwz';
const SECRET = (process.env.PROWLPAY_WEBHOOK_SECRET || '').trim();

// On when the ProwlPay secret is set and there is a database
export const paymentsOn = () =>
  !!SECRET && process.env.PAYMENT_REQUIRED !== '0' && !!(pgPool || supabase);

if (process.env.PAYMENT_REQUIRED !== '0') {
  if (!SECRET) console.warn('[pay] PROWLPAY_WEBHOOK_SECRET is not set: the payment step is OFF.');
  else if (!pgPool && !supabase) console.warn('[pay] no database: the payment step is OFF.');
}

const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// ---------- Storage (PostgreSQL, or Supabase as a fallback) ----------
export async function storePayment({ code, amount, phone, raw }) {
  if (pgPool) {
    await pgPool.query(
      'INSERT INTO payments (code, amount, phone, raw) VALUES ($1,$2,$3,$4) ON CONFLICT (code) DO NOTHING',
      [code, amount, phone, raw]
    );
    return;
  }
  const { error } = await supabase
    .from('payments')
    .upsert({ code, amount, phone, raw }, { onConflict: 'code', ignoreDuplicates: true });
  if (error) throw new Error(error.message);
}

// Marks the code as used by this number, only if it is unused and covers the cheapest package.
// Returns the amount that was paid, or null.
async function claim(code, number) {
  if (pgPool) {
    const r = await pgPool.query(
      'UPDATE payments SET used_by=$1, used_at=now() WHERE code=$2 AND used_by IS NULL AND amount>=$3 RETURNING amount',
      [number, code, CHEAPEST]
    );
    return r.rowCount > 0 ? Number(r.rows[0].amount) : null;
  }
  const { data, error } = await supabase
    .from('payments')
    .update({ used_by: number, used_at: new Date().toISOString() })
    .eq('code', code)
    .is('used_by', null)
    .gte('amount', CHEAPEST)
    .select('code,amount');
  if (error) throw new Error(error.message);
  return data && data.length ? Number(data[0].amount) : null;
}

// Gives the code back if the plan could not be saved, so the payment is not lost
async function unclaim(code) {
  try {
    if (pgPool) await pgPool.query('UPDATE payments SET used_by=NULL, used_at=NULL WHERE code=$1', [code]);
    else await supabase.from('payments').update({ used_by: null, used_at: null }).eq('code', code);
  } catch (err) {
    console.error('[pay] could not release the code:', err.message);
  }
}

async function lookup(code) {
  if (pgPool) {
    const r = await pgPool.query('SELECT code, amount, used_by FROM payments WHERE code=$1', [code]);
    return r.rows[0] || null;
  }
  const { data } = await supabase.from('payments').select('code,amount,used_by').eq('code', code).limit(1);
  return data?.[0] || null;
}

// Numbers that paid before packages existed
async function alreadyPaid(number) {
  if (pgPool) {
    const r = await pgPool.query('SELECT 1 FROM payments WHERE used_by=$1 LIMIT 1', [number]);
    return r.rowCount > 0;
  }
  const { data } = await supabase.from('payments').select('code').eq('used_by', number).limit(1);
  return (data || []).length > 0;
}

// ---------- Use a payment code: adds the package it paid for ----------
// Returns { ok: true, pkg, sub, amount } or { ok: false, message, fail }.
export async function redeem(number, rawCode) {
  try {
    if (isLifetime(getSub(number))) {
      return { ok: false, message: 'This number already has Premium (lifetime). Nothing to renew.' };
    }

    const code = normCode(rawCode);
    if (!code) {
      return { ok: false, message: 'Enter your M-Pesa payment code. Pay first if you have not paid yet.' };
    }

    const amount = await claim(code, number);
    if (amount === null) {
      const row = await lookup(code);
      if (!row) {
        return {
          ok: false,
          fail: true,
          message: 'That code was not found. If you just paid, wait a minute and try again. Check the code matches your M-Pesa message.',
        };
      }
      if (row.used_by) return { ok: false, fail: true, message: 'That payment code was already used.' };
      return { ok: false, fail: true, message: `That payment is less than the cheapest package (KES ${CHEAPEST}).` };
    }

    try {
      const r = await addPackage(number, packageForAmount(amount));
      return { ok: true, pkg: r.pkg, sub: r.sub, amount };
    } catch (err) {
      await unclaim(code);
      throw err;
    }
  } catch (err) {
    console.error('[pay] redeem failed:', err.message);
    return { ok: false, message: 'Could not check the payment right now. Try again in a moment.' };
  }
}

// ---------- Check used by the website form ----------
// Returns { ok: true } or { ok: false, message, fail }.
// A number with a running plan can link again without paying twice.
export async function checkPayment(number, rawCode, { trial = false } = {}) {
  try {
    if (isFreeNumber(number)) return { ok: true };

    const cur = getSub(number);
    if (isActive(cur)) return { ok: true };
    if (!cur && (await alreadyPaid(number))) return { ok: true }; // paid before packages existed

    if (trial) {
      const t = await startTrial(number);
      return t.ok ? { ok: true } : { ok: false, message: t.message };
    }

    if (!normCode(rawCode)) {
      // first: true = a new number that has not paid yet, so the site just shows the payment page
      return {
        ok: false,
        first: !cur,
        message: cur
          ? 'Your plan has ended. Pay to continue.'
          : 'Enter your M-Pesa payment code, or use the free trial.',
      };
    }

    const r = await redeem(number, rawCode);
    return r.ok ? { ok: true } : r;
  } catch (err) {
    console.error('[pay] check failed:', err.message);
    return { ok: false, message: 'Could not check the payment right now. Try again in a moment.' };
  }
}

// ---------- Webhook ----------
const safeEq = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// ProwlPay sends x-prowlpay-signature, x-prowlpay-timestamp and x-prowlpay-event.
// Their signing format is not in public docs I could find, and the old check only tried
// the body on its own, which is why every webhook was rejected. This now also tries the
// timestamp combined with the body in the usual ways, and the signature as hex or base64.
function verify(req, raw) {
  const rawStr = raw.toString('utf8');
  const ts = String(req.get('x-prowlpay-timestamp') || req.get('webhook-timestamp') || '');
  const id = String(req.get('webhook-id') || '');

  const keys = [SECRET];
  if (SECRET.startsWith('whsec_')) {
    try {
      keys.push(Buffer.from(SECRET.slice(6), 'base64'));
    } catch {}
  }

  const payloads = [raw];
  if (ts) {
    payloads.push(
      `${ts}.${rawStr}`,
      `${ts}${rawStr}`,
      `${ts}:${rawStr}`,
      `${rawStr}.${ts}`,
      `${rawStr}${ts}`,
      `v1:${ts}:${rawStr}`,
      `v0:${ts}:${rawStr}`
    );
    if (id) payloads.push(`${id}.${ts}.${rawStr}`);
  }

  const macs = [];
  for (const key of keys) {
    for (const data of payloads) {
      const h = crypto.createHmac('sha256', key).update(data);
      const digest = h.digest();
      macs.push(digest.toString('hex'), digest.toString('base64'), digest.toString('base64url'));
    }
  }

  for (const [name, value] of Object.entries(req.headers)) {
    if (!/sign|secret|token|auth/i.test(name)) continue;
    for (const part of String(value).split(/[\s,]+/)) {
      const v = part.replace(/^[a-z0-9_]{1,10}[=:]/i, ''); // sha256=..., v1=..., t=... -> the value
      if (!v) continue;
      if (safeEq(v, SECRET)) return true;
      if (macs.some((m) => safeEq(v.toLowerCase(), m.toLowerCase()) || safeEq(v, m))) return true;
    }
  }
  return false;
}

function flatten(o, p = '', out = []) {
  if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) flatten(v, p ? `${p}.${k}` : k, out);
  else out.push([p, o]);
  return out;
}

// Pulls the receipt code, amount and phone out of the payload, whatever its exact shape
function extract(body) {
  const flat = flatten(body);
  const key = (p) => p.split('.').pop().toLowerCase();
  const looksLikeReceipt = (c) => /^[A-Z0-9]{10}$/.test(c) && /[A-Z]/.test(c) && /\d/.test(c);

  let code = null;
  for (const [p, v] of flat) {
    if (typeof v === 'string' && /receipt|mpesa|transaction|trans_?id|reference|code/i.test(key(p))) {
      const c = normCode(v);
      if (looksLikeReceipt(c)) { code = c; break; }
    }
  }
  if (!code) {
    for (const [, v] of flat) {
      if (typeof v !== 'string') continue;
      const c = normCode(v);
      if (looksLikeReceipt(c)) { code = c; break; }
    }
  }

  let amount = null;
  for (const [p, v] of flat) {
    if (/amount|paid|total/i.test(key(p)) && v !== '' && v !== null && !isNaN(Number(v)) && Number(v) > 0) {
      amount = Number(v);
      break;
    }
  }

  let phone = null;
  for (const [p, v] of flat) {
    if (/phone|msisdn|payer|mobile/i.test(key(p)) && v) { phone = String(v); break; }
  }

  const event = String(body?.event || body?.type || '');
  const status = String(flat.find(([p]) => key(p) === 'status')?.[1] || '');
  const success = !event && !status ? true : /success|complete|paid/i.test(`${event} ${status}`);

  return { code, amount, phone, success };
}

// Must be mounted with express.raw(), so the signature is checked on the exact bytes
export async function prowlpayWebhook(req, res) {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {}));

  if (!SECRET) return res.status(503).end();
  if (!verify(req, raw)) {
    // Safe to log: lengths and the first few characters only, never the secret itself
    const sig = String(req.get('x-prowlpay-signature') || '');
    console.warn(
      `[pay] webhook rejected: signature did not match. ` +
        `sigLen=${sig.length} sigStart=${sig.slice(0, 8)} ts=${req.get('x-prowlpay-timestamp') || 'none'} ` +
        `event=${req.get('x-prowlpay-event') || 'none'} bodyLen=${raw.length} secretLen=${SECRET.length}`
    );
    return res.status(401).end();
  }

  let body;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    console.warn('[pay] webhook body was not JSON.');
    return res.status(400).end();
  }

  const { code, amount, phone, success } = extract(body);
  if (!success) return res.status(200).json({ ok: true, ignored: true });

  if (!code || amount === null) {
    // Answer 200 so ProwlPay stops retrying, but leave a trace to fix the field names
    console.warn(`[pay] could not find a receipt code and amount in: ${raw.toString('utf8').slice(0, 600)}`);
    return res.status(200).json({ ok: true, stored: false });
  }

  try {
    await storePayment({ code, amount, phone, raw: raw.toString('utf8').slice(0, 4000) });
    console.log(`[pay] payment stored: ${code} KES ${amount}`);
    res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[pay] could not store payment:', err.message);
    res.status(500).end(); // ProwlPay will retry
  }
}
