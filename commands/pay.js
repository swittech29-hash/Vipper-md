// M-Pesa STK push through Paystack (owner only).
// Needs PAYSTACK_KEY. Usage: .pay 254712345678 100   |   .pay check <reference>
const headers = () => ({
  Authorization: `Bearer ${process.env.PAYSTACK_KEY}`,
  'Content-Type': 'application/json',
});

export default {
  name: 'pay',
  owner: true,
  async run({ args, reply }) {
    if (!process.env.PAYSTACK_KEY) return reply('❌ Set PAYSTACK_KEY first.');

    try {
      if ((args[0] || '').toLowerCase() === 'check') {
        if (!args[1]) return reply('Usage: .pay check <reference>');
        const res = await fetch(
          `https://api.paystack.co/transaction/verify/${encodeURIComponent(args[1])}`,
          { headers: headers() }
        );
        const j = await res.json();
        return reply(j.status ? `Status: *${j.data.status}*` : `❌ ${j.message}`);
      }

      const phone = String(args[0] || '').replace(/\D/g, '');
      const amount = Number(args[1]);
      if (!phone || !amount || amount < 1) {
        return reply('Usage: .pay 254712345678 100\nCheck a payment: .pay check <reference>');
      }

      const res = await fetch('https://api.paystack.co/charge', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          email: `${phone}@vipper.md`,
          amount: Math.round(amount * 100),
          currency: 'KES',
          mobile_money: { phone: `+${phone}`, provider: 'mpesa' },
        }),
      });
      const j = await res.json();
      if (!j.status) return reply(`❌ ${j.message}`);
      return reply(
        `📲 Payment prompt sent to ${phone}.\nReference: ${j.data.reference}\nCheck it with: .pay check ${j.data.reference}`
      );
    } catch (err) {
      return reply(`❌ ${err.message}`);
    }
  },
};
