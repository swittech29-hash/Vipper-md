import { renewNumber, renewHelp, statusText } from '../lib/billing.js';

export default [
  {
    name: 'renew',
    aliases: ['subscribe', 'pay'],
    category: 'SUBSCRIPTION',
    description: 'Renew your plan with an M-Pesa code',
    owner: true,
    async run({ sessionId, text, reply }) {
      // No code yet: show the prices and the pay link
      if (!text) return reply(renewHelp(sessionId));
      const r = await renewNumber(sessionId, text.trim(), { tell: false });
      return reply(r.ok ? r.text : `❌ ${r.message}`);
    },
  },
  {
    name: 'plan',
    aliases: ['mysub', 'expiry'],
    category: 'SUBSCRIPTION',
    description: 'Show your plan and the time left',
    owner: true,
    async run({ sessionId, reply }) {
      return reply(statusText(sessionId));
    },
  },
];
