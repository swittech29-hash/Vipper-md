// Expiry checks, reminders and renewals. Started once from index.js with initBilling().
import { paymentsOn, PAY_URL, redeem } from './payments.js';
import {
  PACKAGES,
  HOUR,
  getSub,
  isActive,
  isFreeNumber,
  markReminded,
  planName,
  timeLeft,
  fmtDate,
  payLines,
} from './subscriptions.js';

const REMINDER_MS = 12 * HOUR; // reminder goes out this long before the plan ends
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ctx = null; // { sessions, freshSession, baileys, getSettings, config, onDisconnected }

const siteUrl = () => (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
const prefixOf = (id) => ctx.getSettings(id).prefix || ctx.config.prefix;

// True when a number's plan has ended (so the bot must stay off until it is renewed)
export function isBlocked(id) {
  if (!paymentsOn() || isFreeNumber(id)) return false;
  const sub = getSub(id);
  return !!sub && !isActive(sub);
}

// ---------- Messages ----------
export function renewHelp(id) {
  const site = siteUrl();
  const lines = ['💳 *Renew your plan*', '', '1️⃣ Pay for the package you want:', ...payLines(PAY_URL)];
  lines.push('', `2️⃣ Send *${prefixOf(id)}renew <M-Pesa code>* in this chat.`);
  if (site) lines.push(`🌐 Or renew on the website: ${site}/renew?number=${id}`);
  lines.push('', 'The amount you pay decides the package.');
  return lines.join('\n');
}

export function statusText(id) {
  if (!paymentsOn()) return 'ℹ️ Plans are not turned on for this bot.';
  if (isFreeNumber(id)) return '♾️ This number does not need a plan.';
  const sub = getSub(id);
  if (!sub) return 'ℹ️ No plan is on record for this number, so it is not limited.';
  const lines = [`📦 *Plan:* ${planName(sub.plan)}`];
  if (sub.expiresAt === null) lines.push('📅 *Valid:* lifetime ♾️');
  else if (isActive(sub)) {
    lines.push(`📅 *Ends:* ${fmtDate(sub.expiresAt)}`, `⏳ *Left:* ${timeLeft(sub.expiresAt - Date.now())}`);
  } else lines.push(`📅 *Ended:* ${fmtDate(sub.expiresAt)}`);
  if (sub.expiresAt !== null) lines.push('', `Renew with *${prefixOf(id)}renew <M-Pesa code>*`);
  return lines.join('\n');
}

function renewedText(id, r) {
  const { pkg, sub } = r;
  const lines = [
    '✅ *Renewal successful!*',
    '',
    `📦 *Package:* ${pkg.name} (KES ${pkg.price})`,
    `➕ *Added:* ${pkg.days === null ? 'lifetime access' : `${pkg.days} day${pkg.days === 1 ? '' : 's'}`}`,
  ];
  if (sub.expiresAt === null) lines.push('📅 *Valid:* lifetime ♾️');
  else lines.push(`📅 *Active until:* ${fmtDate(sub.expiresAt)}`, `⏳ *Left:* ${timeLeft(sub.expiresAt - Date.now())}`);
  lines.push('', 'Thank you! 🙏');
  return lines.join('\n');
}

function reminderText(sess, sub) {
  const site = siteUrl();
  const lines = [
    `⏰ *Your ${planName(sub.plan)} ends in about ${timeLeft(sub.expiresAt - Date.now())}.*`,
    '',
    'Renew now so the bot keeps running when it ends.',
    '',
    ...payLines(PAY_URL),
    '',
  ];
  if (site) lines.push(`🔁 Renew: ${site}/renew?number=${sess.id}`);
  lines.push(`🔁 Or send *${prefixOf(sess.id)}renew <M-Pesa code>* in this chat.`);
  return lines.join('\n');
}

function expiredText(sess, sub) {
  const site = siteUrl();
  const lines = [
    `⛔ *Your ${planName(sub.plan)} has ended.* The bot is now stopped.`,
    '',
    'Renew to switch it back on. You do not need to link again.',
    '',
    ...payLines(PAY_URL),
    '',
  ];
  if (site) lines.push(`🔁 Renew: ${site}/renew?number=${sess.id}`);
  return lines.join('\n');
}

// ---------- Sending to the number's own chat ----------
async function sendSelf(sess, text) {
  if (!sess.sock?.user) return false;
  const jid = ctx.baileys.jidNormalizedUser(sess.sock.user.id);
  await sess.sock.sendMessage(jid, { text });
  return true;
}

// Messages waiting for a bot that was off while its renewal was made
export function flushNotes(sess, sock) {
  if (!sess.notes?.length || !sock?.user) return;
  const jid = ctx.baileys.jidNormalizedUser(sock.user.id);
  for (const text of sess.notes.splice(0)) sock.sendMessage(jid, { text }).catch(() => {});
}

// ---------- Renewal (!renew command and the /renew page) ----------
// tell: also send the confirmation to the number's own WhatsApp chat
// (the command does not need it, it replies in the chat itself)
export async function renewNumber(number, code, { tell = true } = {}) {
  const r = await redeem(number, code);
  if (!r.ok) return r;

  r.text = renewedText(number, r);
  const sess = ctx?.sessions.get(number);

  if (sess?.expired) {
    // The bot was stopped: start it again, and tell the number once it is back
    sess.expired = false;
    sess.notes = [...(sess.notes || []), r.text];
    ctx.freshSession(number).catch((err) => console.error(`[${number}] restart after renewal failed:`, err.message));
  } else if (tell && sess?.isOnline) {
    sendSelf(sess, r.text).catch(() => {});
  }
  console.log(`[${number}] renewed: ${r.pkg.name} (KES ${r.amount}).`);
  return r;
}

// ---------- Stop expired numbers, remind the ones about to end ----------
async function expire(sess, sub) {
  sess.expired = true;
  if (sess.isOnline) {
    await sendSelf(sess, expiredText(sess, sub)).catch(() => {});
    await sleep(1500); // let the message go out first
  }
  if (sess.timer) {
    clearTimeout(sess.timer);
    sess.timer = null;
  }
  sess.gen++; // anything the old socket still reports is ignored
  sess.isOnline = false;
  sess.onlineSince = null;
  sess.qr = null;
  ctx.onDisconnected(sess.id);
  try {
    sess.sock?.end(undefined); // disconnects, but the number stays linked so renewing is enough
  } catch {}
  console.log(`[${sess.id}] ${planName(sub.plan)} ended. Bot stopped until it is renewed.`);
}

async function sweep() {
  if (!ctx || !paymentsOn()) return;
  const now = Date.now();
  for (const sess of [...ctx.sessions.values()]) {
    try {
      const sub = getSub(sess.id);
      if (!sub || sub.expiresAt === null || isFreeNumber(sess.id)) continue;

      if (sub.expiresAt <= now) {
        if (!sess.expired) await expire(sess, sub);
        continue;
      }
      if (sub.expiresAt - now <= REMINDER_MS && sub.remindedFor !== sub.expiresAt && sess.isOnline) {
        if (await sendSelf(sess, reminderText(sess, sub))) await markReminded(sess.id, sub.expiresAt);
      }
    } catch (err) {
      console.error(`[${sess.id}] billing check failed:`, err.message);
    }
  }
}

export function initBilling(context) {
  ctx = context;
  setInterval(() => sweep().catch((e) => console.error('[billing] sweep failed:', e.message)), 60 * 1000);
  setTimeout(() => sweep().catch(() => {}), 20 * 1000);
}
