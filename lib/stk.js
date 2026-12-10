// "Pay with an M-Pesa prompt": sends the prompt, then watches the payment on the server.
// The plan is added by the server itself once Courtney Tech says it is completed, even if the
// customer closes the page. The page only shows progress (/stk/status).
import crypto from 'crypto';
import { sendStk, stkStatus } from './courtney.js';
import { PACKAGES, fmtDate } from './subscriptions.js';
import { storePayment } from './payments.js';
import { renewNumber } from './billing.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const entries = new Map(); // id -> payment in progress
const lastByPhone = new Map(); // phone -> time of the last prompt
const lastByIp = new Map(); // ip -> times of the last prompts

// 0712345678, 0112345678, 712345678, +254712345678 -> 254712345678
export function normalizePhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.startsWith('0')) d = `254${d.slice(1)}`;
  else if (/^[71]\d{8}$/.test(d)) d = `254${d}`;
  return /^254[71]\d{8}$/.test(d) ? d : null;
}

export async function startStk({ number, pkgKey, phone, ip }) {
  const pkg = PACKAGES.find((p) => p.key === pkgKey);
  if (!pkg) return { ok: false, message: 'Choose a package.' };

  const msisdn = normalizePhone(phone || number);
  if (!msisdn) return { ok: false, message: 'Enter a valid M-Pesa number, for example 0712345678.' };

  // Keeps people from sending prompts to other phones over and over
  const now = Date.now();
  const recent = (lastByIp.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
  if (recent.length >= 4) return { ok: false, message: 'Too many payment requests. Try again in a few minutes.' };
  if (now - (lastByPhone.get(msisdn) || 0) < 2 * 60 * 1000) {
    return { ok: false, message: 'A prompt was just sent to that number. Wait two minutes before asking again.' };
  }

  for (const [id, e] of entries) if (now - e.created > 60 * 60 * 1000) entries.delete(id); // tidy up

  const r = await sendStk({ phone: msisdn, amount: pkg.price, reference: 'VIPPERMD', description: 'Bot plan' });
  if (!r.ok) return { ok: false, message: r.message };

  recent.push(now);
  lastByIp.set(ip, recent);
  lastByPhone.set(msisdn, now);

  const entry = {
    id: crypto.randomBytes(8).toString('hex'),
    token: crypto.randomBytes(12).toString('hex'),
    number,
    pkg,
    phone: msisdn,
    checkoutId: r.checkoutId,
    state: 'pending',
    message: '',
    created: now,
  };
  entries.set(entry.id, entry);
  watch(entry).catch((err) => console.error('[stk] watcher crashed:', err.message));
  console.log(`[stk] prompt sent: ${pkg.name} KES ${pkg.price} for ${number}`);
  return { ok: true, entry };
}

async function watch(e) {
  const end = e.created + 3 * 60 * 1000;
  await sleep(10000); // the customer needs a moment, and early checks just say "pending"
  while (e.state === 'pending' && Date.now() < end) {
    try {
      const s = await stkStatus(e.checkoutId);
      if (s.status === 'completed') return await finish(e, s);
      if (s.status === 'cancelled') {
        e.state = 'failed';
        e.message = 'The payment was cancelled.';
        return;
      }
      if (s.status === 'failed') {
        e.state = 'failed';
        e.message = s.resultDesc ? `Payment failed: ${s.resultDesc}` : 'The payment failed.';
        return;
      }
    } catch (err) {
      console.error('[stk] status check failed:', err.message);
    }
    await sleep(5000);
  }
  if (e.state === 'pending') {
    e.state = 'timeout';
    e.message = 'We did not get a confirmation. If money was taken from your M-Pesa, wait a few minutes and check your plan again.';
  }
}

async function finish(e, s) {
  // The M-Pesa receipt is the payment code. It is saved like a ProwlPay payment, then used once.
  const receipt =
    String(s.receipt || '').toUpperCase().replace(/[^A-Z0-9]/g, '') ||
    `CT${e.checkoutId.replace(/[^A-Za-z0-9]/g, '').slice(-10).toUpperCase()}`;
  try {
    await storePayment({
      code: receipt,
      amount: s.amount || e.pkg.price,
      phone: e.phone,
      raw: JSON.stringify({ via: 'courtney', checkoutId: e.checkoutId }),
    });
    const r = await renewNumber(e.number, receipt, { tell: true });
    if (r.ok) {
      e.state = 'paid';
      e.message = `${e.pkg.name} is active${r.sub.expiresAt === null ? ' for life.' : ` until ${fmtDate(r.sub.expiresAt)}.`}`;
    } else {
      e.state = 'failed';
      e.message = `Payment received (${receipt}) but the plan could not be added: ${r.message}`;
    }
  } catch (err) {
    console.error('[stk] could not add the plan:', err.message);
    e.state = 'failed';
    e.message = `Payment received (${receipt}) but the plan could not be added. Keep this code and contact support.`;
  }
}

export function getStk(id, token) {
  const e = entries.get(id);
  if (!e || e.token !== token) return { state: 'ended', message: 'This payment page has expired.' };
  return { state: e.state, message: e.message };
}
