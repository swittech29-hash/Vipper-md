// .ytchannel <channel link or ID>  -> channel name, subscribers, description and recent videos.
//
// Uses the Dave Tech API: GET /api/channel/<channel ID>?limit=10
// Works with a channel ID (starts with UC, 24 characters) or a youtube.com/channel/UC... link.
// Settings (all optional):
//   YTCHANNEL_API_URL   address of the API (without the channel ID)
//   YTCHANNEL_PER_HOUR  lookups per person per hour (default 20)

const API = (process.env.YTCHANNEL_API_URL || 'https://obitotechapis.devs.surf/api/channel').replace(/\/+$/, '');
const UA = 'Mozilla/5.0 (compatible; WhatsApp-bot-ytchannel/1.0)';

const FILE_HOSTS = ['ytimg.com', 'ggpht.com', 'googleusercontent.com', 'youtube.com'];
const API_TIMEOUT = 30_000;
const FILE_TIMEOUT = 30_000;
const MAX_THUMB = 2 * 1024 * 1024;
const SHOW_VIDEOS = 10;
const PER_HOUR = Number(process.env.YTCHANNEL_PER_HOUR) > 0 ? Number(process.env.YTCHANNEL_PER_HOUR) : 20; // per person

const usage = new Map(); // "session:sender" -> [timestamps]
setInterval(() => {
  const now = Date.now();
  for (const [k, list] of usage) {
    const keep = list.filter((t) => now - t < 3600000);
    if (keep.length) usage.set(k, keep);
    else usage.delete(k);
  }
}, 300_000).unref();

const okFile = (u) => {
  try {
    const x = new URL(u);
    if (x.protocol !== 'https:') return false;
    const h = x.hostname.toLowerCase();
    return FILE_HOSTS.some((a) => h === a || h.endsWith(`.${a}`));
  } catch {
    return false;
  }
};

async function fetchBytes(url, maxBytes) {
  let current = url;
  for (let i = 0; i <= 2; i++) {
    if (!okFile(current)) throw new Error('blocked address');
    const res = await fetch(current, {
      redirect: 'manual',
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(FILE_TIMEOUT),
    });
    const next = res.headers?.get?.('location');
    if (res.status >= 300 && res.status < 400 && next) {
      current = new URL(next, current).toString();
      continue;
    }
    if (!res.ok) throw new Error(`file server replied ${res.status}`);
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > maxBytes || buffer.length < 200) throw new Error('bad file size');
    return buffer;
  }
  throw new Error('too many redirects');
}

async function lookup(id) {
  const res = await fetch(`${API}/${encodeURIComponent(id)}?limit=${SHOW_VIDEOS}`, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(API_TIMEOUT),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.status || !data?.result?.title) {
    throw new Error(`API replied ${res.status}: ${JSON.stringify(data)?.slice(0, 160)}`);
  }
  return data.result;
}

// The ID can be typed alone or be part of a youtube.com/channel/... link
const findId = (text) => String(text || '').match(/UC[\w-]{22}/)?.[0] || null;

const videoLine = (v, i) => {
  const id = v.id || v.videoId || v.video_id || '';
  const link = v.url || v.link || (id ? `https://youtu.be/${id}` : '');
  const title = String(v.title || 'Untitled').slice(0, 90);
  const extra = [v.duration, v.views || v.view_count, v.published || v.publishedTime || v.uploaded]
    .filter((x) => x !== undefined && x !== null && x !== '')
    .join(' · ');
  return `${i + 1}. ${title}${extra ? `  (${extra})` : ''}${link ? `\n   ${link}` : ''}`;
};

const USAGE =
  '📺 *YouTube channel info*\n\n' +
  'Send the command with a channel ID or channel link, like:\n' +
  '*.ytchannel UCecnyZYofHiBVDJpx1XNYOQ*\n' +
  '*.ytchannel https://www.youtube.com/channel/UCecnyZYofHiBVDJpx1XNYOQ*\n\n' +
  'Links that use an @name do not work here. Open the channel, tap *Share* and use the link that has /channel/UC… in it.';

export default {
  name: 'ytchannel',
  aliases: ['ytch', 'youtubechannel'],
  category: 'DOWNLOADER',
  description: 'Show a YouTube channel: name, subscribers, description and recent videos',
  async run({ sock, sessionId, msg, from, sender, text, isOwner, reply }) {
    const raw = String(text || '').slice(0, 300);
    const id = findId(raw);
    if (!id) {
      return reply(/youtube\.com\/@|youtu\.be|@/i.test(raw) ? '❌ I need the channel ID or a /channel/UC… link.\n\n' + USAGE : USAGE);
    }

    // Fair use per person (the owner is not limited)
    const key = `${sessionId}:${sender}`;
    if (!isOwner) {
      const now = Date.now();
      const recent = (usage.get(key) || []).filter((t) => now - t < 3600000);
      if (recent.length >= PER_HOUR) {
        return reply(`⏳ You have used your ${PER_HOUR} channel lookups for this hour. Try again a bit later.`);
      }
      usage.set(key, [...recent, now]);
    }
    const refund = () => {
      if (!isOwner) usage.set(key, (usage.get(key) || []).slice(0, -1));
    };

    sock.sendPresenceUpdate?.('composing', from)?.catch?.(() => {});

    let ch;
    try {
      ch = await lookup(id);
    } catch (err) {
      console.error('[ytchannel] lookup failed:', err.message);
      refund();
      return reply('❌ I could not find that channel. Check the ID and try again.');
    }

    const videos = Array.isArray(ch.videos) ? ch.videos.slice(0, SHOW_VIDEOS) : [];
    const desc = String(ch.description || '').replace(/\s+\n/g, '\n').trim();

    const caption =
      `📺 *${ch.title}*\n` +
      (ch.subscribers ? `👥 ${ch.subscribers}\n` : '') +
      (desc ? `\n${desc.length > 300 ? `${desc.slice(0, 300)}…` : desc}\n` : '') +
      `\n🔗 ${ch.vanity_url || `https://www.youtube.com/channel/${ch.id || id}`}` +
      (videos.length
        ? `\n\n🎬 *Recent videos*\n${videos.map(videoLine).join('\n')}`
        : '\n\nℹ️ This channel has no videos to show.');

    if (ch.thumbnail) {
      try {
        const image = await fetchBytes(ch.thumbnail, MAX_THUMB);
        await sock.sendMessage(from, { image, caption }, { quoted: msg });
        return;
      } catch (err) {
        console.error('[ytchannel] thumbnail failed:', err.message);
      }
    }
    await reply(caption);
  },
};
