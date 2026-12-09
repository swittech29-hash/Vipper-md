// ProwlPay M-Pesa payments (owner only).
//   .pay 0712345678 100        send an STK prompt (KES 100)
//   .pay check <checkout id>   check a payment
//   .pay channels              list your Till / Paybill channels
//   .pay setchannel <id>       choose which channel receives payments
// Needs PROWLPAY_KEY. Optional: PROWLPAY_CHANNEL (default channel id).
// A key starting with pwp_test_ talks to the sandbox (no real money).
import { getSettings, updateSettings } from '../lib/settings.js';

const LIVE = 'https://api.prowlpay.co.ke/v1';
const TEST = 'https://sandbox-api.prowlpay.co.ke/v1';
const key = () => process.env.PROWLPAY_KEY || '';
const isTest = () => key().startsWith('pwp_test_');
const base = () => (isTest() ? TEST : LIVE);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, path, body, extra = {}) {
  const res = await fetch(base() + path, {
    method,
    headers: {
      Authorization: `Bearer ${key()}`,
      'Content-Type': 'application/json',
      ...extra,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = {};
  try {
    json = await res.json();
  } catch {}
  if (!res.ok || json.success === false) {
    throw new Error(json.message || json.data?.message || `ProwlPay replied ${res.status}`);
  }
  return json;
}

const normalizePhone = (p) => {
  const d = String(p || '').replace(/\D/g, '');
  return d.startsWith('0') ? `254${d.slice(1)}` : d;
};

export default {
  name: 'pay',
  aliases: ['prowl'],
  owner: true,
  async run({ args, reply, sessionId }) {
    if (!key()) return reply('❌ Set PROWLPAY_KEY first.');
    const sub = (args[0] || '').toLowerCase();

    try {
      if (sub === 'channels') {
        const { data } = await api('GET', '/payment-channels');
        if (!data?.length) return reply('No payment channels found.');
        return reply(
          '🏦 *Payment channels*\n\n' +
            data
              .map((c) => `• ${c.label} (${c.method} ${c.account})${c.isFavorite ? ' ⭐' : ''}\n  ${c.id}`)
              .join('\n\n') +
            '\n\nUse one with: .pay setchannel <id>'
        );
      }

      if (sub === 'setchannel') {
        if (!args[1]) return reply('Usage: .pay setchannel <channel id>');
        await updateSettings({ prowlpayChannel: args[1] }, sessionId);
        return reply('✅ Payment channel saved.');
      }

      if (sub === 'check') {
        if (!args[1]) return reply('Usage: .pay check <checkout id>');
        const { data } = await api('GET', `/stk-push/${encodeURIComponent(args[1])}/status`);
        return reply(
          `Status: *${data.status}*` +
            (data.mpesaRef ? `\nM-Pesa ref: ${data.mpesaRef}` : '') +
            (data.amount ? `\nAmount: KES ${data.amount}` : '')
        );
      }

      // Send a payment prompt
      const phone = normalizePhone(args[0]);
      const amount = Math.floor(Number(args[1]));
      if (!phone || !amount || amount < 1) {
        return reply(
          'Usage: .pay 0712345678 100\n.pay check <checkout id>\n.pay channels\n.pay setchannel <id>'
        );
      }
      const reference = `WA${Date.now().toString(36).toUpperCase().slice(-8)}`; // 10 chars, max is 12

      if (isTest()) {
        const j = await api(
          'POST',
          '/sandbox/payments',
          { amount, phone, reference, scenario: 'SUCCESS' },
          { 'Idempotency-Key': reference }
        );
        return reply(`🧪 Sandbox payment sent (no real money).\nReference: ${reference}\n${j.message || ''}`.trim());
      }

      const channel = getSettings(sessionId).prowlpayChannel || process.env.PROWLPAY_CHANNEL;
      const j = await api('POST', '/stk-push', {
        phone,
        amount,
        reference,
        description: 'Payment',
        ...(channel ? { paymentChannelId: channel } : {}),
      });
      const id = j.data?.provider_reference;
      await reply(
        `📲 Payment prompt sent to ${phone} for KES ${amount}.\nReference: ${reference}` +
          (id ? `\nCheck: .pay check ${id}` : '')
      );

      // Watch the payment for up to 90 seconds and report the result
      if (id) {
        (async () => {
          for (let i = 0; i < 18; i++) {
            await sleep(5000);
            try {
              const { data } = await api('GET', `/stk-push/${encodeURIComponent(id)}/status`);
              if (data.status === 'SUCCESS') {
                return reply(`✅ Payment received: KES ${data.amount || amount}${data.mpesaRef ? `\nM-Pesa ref: ${data.mpesaRef}` : ''}`);
              }
              if (data.status === 'FAILED') return reply('❌ The payment failed or was cancelled.');
            } catch {}
          }
          reply(`⏳ Still pending. Check later with: .pay check ${id}`);
        })().catch(() => {});
      }
    } catch (err) {
      return reply(`❌ ${err.message}`);
    }
  },
};
