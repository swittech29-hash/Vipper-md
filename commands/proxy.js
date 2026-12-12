// .proxy [type] [how many]  -> a list of free public proxies.
//   .proxy               10 http proxies
//   .proxy socks5 5      5 socks5 proxies
//
// Uses the Obito Tech API: GET /tools/proxies?type=<type>&limit=<n>
// Settings (all optional):
//   PROXY_API_URL    address of the API
//   PROXY_PER_HOUR   lists per person per hour (default 10)

const API = (process.env.PROXY_API_URL || 'https://obitotechapis.devs.surf/tools/proxies').replace(/\/+$/, '');
const UA = 'Mozilla/5.0 (compatible; WhatsApp-bot-proxy/1.0)';

const TYPES = ['http', 'https', 'socks4', 'socks5'];
const DEFAULT_COUNT = 10;
const MAX_COUNT = 20;
const API_TIMEOUT = 25_000;
const PER_HOUR = Number(process.env.PROXY_PER_HOUR) > 0 ? Number(process.env.PROXY_PER_HOUR) : 10; // per person

const usage = new Map(); // "session:sender" -> [timestamps]
setInterval(() => {
  const now = Date.now();
  for (const [k, list] of usage) {
    const keep = list.filter((t) => now - t < 3600000);
    if (keep.length) usage.set(k, keep);
    else usage.delete(k);
  }
}, 300_000).unref();

const USAGE =
  '🌐 *Free proxy list*\n\n' +
  '*.proxy* gives 10 http proxies\n' +
  '*.proxy socks5 5* gives 5 socks5 proxies\n\n' +
  `Types: ${TYPES.join(', ')}. Up to ${MAX_COUNT} at a time.`;

// IP:port only, so nothing unexpected from the API is ever printed
const goodProxy = (p) => /^[\d.]{7,15}:\d{2,5}$/.test(p) || /^[\w.-]{3,100}:\d{2,5}$/.test(p);

export default {
  name: 'proxy',
  aliases: ['proxies', 'proxylist'],
  category: 'TOOLS',
  description: 'Get a list of free public proxies',
  async run({ sock, sessionId, from, sender, args, isOwner, reply }) {
    let type = 'http';
    let count = DEFAULT_COUNT;
    for (const a of (args || []).map((x) => String(x).toLowerCase()).filter(Boolean)) {
      if (a === 'help') return reply(USAGE);
      if (TYPES.includes(a)) type = a;
      else if (/^\d{1,3}$/.test(a)) count = Math.min(Math.max(Number(a), 1), MAX_COUNT);
      else return reply(`❌ I do not know "${a.slice(0, 20)}".\n\n${USAGE}`);
    }

    // Fair use per person (the owner is not limited)
    const key = `${sessionId}:${sender}`;
    if (!isOwner) {
      const now = Date.now();
      const recent = (usage.get(key) || []).filter((t) => now - t < 3600000);
      if (recent.length >= PER_HOUR) {
        return reply(`⏳ You have used your ${PER_HOUR} proxy lists for this hour. Try again a bit later.`);
      }
      usage.set(key, [...recent, now]);
    }
    const refund = () => {
      if (!isOwner) usage.set(key, (usage.get(key) || []).slice(0, -1));
    };

    sock.sendPresenceUpdate?.('composing', from)?.catch?.(() => {});

    let list;
    try {
      const res = await fetch(`${API}?${new URLSearchParams({ type, limit: String(count) })}`, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(API_TIMEOUT),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.status || !Array.isArray(data?.result?.proxies)) {
        throw new Error(`API replied ${res.status}: ${JSON.stringify(data)?.slice(0, 160)}`);
      }
      list = data.result.proxies.map((p) => String(p?.proxy ?? p ?? '').trim()).filter(goodProxy).slice(0, count);
    } catch (err) {
      console.error('[proxy] failed:', err.message);
      refund();
      return reply('❌ I could not get the proxy list right now. Please try again in a moment.');
    }

    if (!list.length) {
      refund();
      return reply(`🔍 No ${type} proxies came back. Try another type, like *.proxy socks5*.`);
    }

    await reply(
      `🌐 *${list.length} free ${type.toUpperCase()} prox${list.length === 1 ? 'y' : 'ies'}*\n\n` +
        list.map((p) => `\`${p}\``).join('\n') +
        '\n\n⚠️ These are free public proxies. Many are dead or slow, and the people running them can see what goes through them. ' +
        'Never log in to anything or send passwords through them.'
    );
  },
};
