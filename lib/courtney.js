// Courtney Tech: sends an M-Pesa prompt (STK push) to the customer's phone and checks the result.
//
// Settings (Render -> Environment). Keep the secret ONLY here, never in the code:
//   COURTNEY_API_KEY      your API key
//   COURTNEY_API_SECRET   your API secret
//   COURTNEY_ACCOUNT_ID   the payment_account_id from GET /v2/accounts (a number, NOT the long UUID)
//   COURTNEY_BASE_URL     optional, default https://courtneytech.xyz/api
const BASE = (process.env.COURTNEY_BASE_URL || 'https://courtneytech.xyz/api').trim().replace(/\/+$/, '');
const KEY = (process.env.COURTNEY_API_KEY || '').trim();
const SECRET = (process.env.COURTNEY_API_SECRET || '').trim();
const ACCOUNT = Number(process.env.COURTNEY_ACCOUNT_ID || 0);

export const courtneyOn = () => !!(KEY && SECRET && ACCOUNT);

async function call(path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'X-API-Key': KEY, 'X-API-Secret': SECRET, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  let data = {};
  try {
    data = await res.json();
  } catch {}
  return { status: res.status, data };
}

// Sends the prompt. Returns { ok: true, checkoutId } or { ok: false, message }.
export async function sendStk({ phone, amount, reference, description }) {
  try {
    const { status, data } = await call('/v2/stkpush', {
      payment_account_id: ACCOUNT,
      phone,
      amount,
      reference,
      description,
    });
    const checkoutId = data.checkoutRequestId || data.checkout_request_id;
    if (data.success && checkoutId) return { ok: true, checkoutId };

    console.error(`[courtney] stk push refused (HTTP ${status}):`, data.message || JSON.stringify(data).slice(0, 200));
    if (status === 400) return { ok: false, message: data.message || 'Check the M-Pesa number and try again.' };
    return { ok: false, message: 'M-Pesa prompts are not available right now. Use another payment option.' };
  } catch (err) {
    console.error('[courtney] stk push failed:', err.message);
    return { ok: false, message: 'Could not reach the payment service. Try again in a moment.' };
  }
}

// status: pending | completed | cancelled | failed
export async function stkStatus(checkoutId) {
  const { data } = await call('/v2/status', { checkout_request_id: checkoutId });
  return {
    status: String(data.status || 'pending').toLowerCase(),
    receipt: data.mpesaReceipt || data.transaction_code || null,
    amount: Number(data.amountKes ?? data.amount) || null,
    resultDesc: data.resultDesc || '',
  };
}
