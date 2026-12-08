const API = 'https://obitotechapis.devs.surf/search/wallpaper';
const DEFAULT_COUNT = 3;
const MAX_COUNT = 6;
const MAX_BYTES = 15 * 1024 * 1024; // wallpapers are big; WhatsApp allows pictures up to about 16 MB

// A wallpaper search must not turn into an explicit search. Those words are refused here.
const BLOCKED = /\b(porn|porno|nude|nudes|naked|nsfw|xxx|sex|sexy|hentai|boobs|breasts|nipples|pussy|dick|cock|cum|blowjob|onlyfans|erotic|loli|lolita|jailbait|underage|teen\s*(porn|nude|sex))\b/i;

// Downloads one picture ourselves (some sites refuse to be loaded by WhatsApp directly)
async function download(url, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36', Accept: 'image/*' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!type.startsWith('image/') || type === 'image/svg+xml') throw new Error('not a picture');
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > MAX_BYTES) throw new Error('empty or too big');
    return { buffer: buf, mimetype: type };
  } finally {
    clearTimeout(timer);
  }
}

// Mixes the list so the same search does not always give the same pictures
function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export default {
  name: 'wallpaper',
  aliases: ['wall', 'wallpapers'],
  category: 'SEARCH',
  description: 'Search for wallpapers',

  async run({ sock, msg, from, args, reply, config }) {
    const p = [config.prefix].flat()[0] || '!';
    const words = [...args];

    // Optional trailing number = how many wallpapers
    let count = DEFAULT_COUNT;
    if (words.length > 1 && /^\d+$/.test(words[words.length - 1])) {
      count = Math.min(MAX_COUNT, Math.max(1, parseInt(words.pop(), 10)));
    }
    const query = words.join(' ').trim();

    if (!query) return reply(`Usage: ${p}wallpaper <what to search> [count]\nExample: ${p}wallpaper mountain lake 4`);
    if (BLOCKED.test(query)) return reply('❌ That search isn’t allowed.');

    let items;
    try {
      const params = new URLSearchParams({ q: query, page: 1, limit: 20 });
      const res = await fetch(`${API}?${params}`, { signal: AbortSignal.timeout(15000) });
      const data = await res.json();
      if (!data.status) throw new Error('bad status');
      items = (Array.isArray(data.result) ? data.result : []).filter(
        (r) => /^https?:\/\//i.test(r?.image || '') && (!r.purity || r.purity === 'sfw')
      );
    } catch {
      return reply('❌ Search failed. Try again later.');
    }
    if (!items.length) return reply(`No wallpapers found for "${query}".`);

    // Keep trying down the list until enough were sent (some links are dead)
    let sent = 0;
    for (const item of shuffle(items).slice(0, count * 3)) {
      if (sent >= count) break;

      // Full size first. If it is too big or fails, the smaller preview is sent instead.
      let file = null;
      for (const url of [item.image, item.thumbnail]) {
        if (!/^https?:\/\//i.test(url || '')) continue;
        try {
          file = await download(url);
          break;
        } catch {
          /* try the next link */
        }
      }
      if (!file) continue;

      const size = item.resolution ? ` (${item.resolution})` : '';
      try {
        await sock.sendMessage(
          from,
          { image: file.buffer, mimetype: file.mimetype, caption: sent === 0 ? `🖼️ ${query}${size}` : size.trim() },
          { quoted: msg }
        );
        sent++;
      } catch {
        /* could not send this one: try the next */
      }
    }

    if (!sent) await reply('❌ Found results, but none of the wallpapers could be loaded. Try a different search.');
  },
};
