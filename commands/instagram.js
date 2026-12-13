// .ig <instagram link>  -> downloads the reel, video or photo and sends it.
//
// Uses the Dave Tech API: GET /downloader/instagram?url=<link>
// Settings (all optional):
//   IG_API_URL     address of the API
//   IG_MAX_MB      biggest file to send, in MB (default 45)
//   IG_PER_HOUR    downloads per person per hour (default 10)

const API = (process.env.IG_API_URL || 'https://obitotechapis.devs.surf/downloader/instagram').replace(/\/+$/, '');
const UA = 'Mozilla/5.0 (compatible; WhatsApp-bot-ig/1.0)';

// Only Instagram links are accepted
const IG_HOSTS = ['instagram.com', 'instagr.am'];
// The bot only downloads files from these sites (and their subdomains)
const FILE_HOSTS = ['cdninstagram.com', 'fbcdn.net'];

const API_TIMEOUT = 40_000;
const FILE_TIMEOUT = 120_000;
const MAX_THUMB = 2 * 1024 * 1024;
const MAX_FILE = (Number(process.env.IG_MAX_MB) > 0 ? Number(process.env.IG_MAX_MB) : 45) * 1024 * 1024;
const MAX_QUERY = 500;
const PER_HOUR = Number(process.env.IG_PER_HOUR) > 0 ? Number(process.env.IG_PER_HOUR) : 10; // per person

const usage = new Map(); // "session:sender" -> [timestamps]
setInterval(() => {
  const now = Date.now();
  for (const [k, list] of usage) {
    const keep = list.filter((t) => now - t < 3600000);
    if (keep.length) usage.set(k, keep);
    else usage.delete(k);
  }
}, 300_000).unref();

const hostIn = (u, list) => {
  try {
    const x = new URL(u);
    if (x.protocol !== 'https:' && x.protocol !== 'http:') return false;
    const h = x.hostname.toLowerCase();
    return list.some((a) => h === a || h.endsWith(`.${a}`));
  } catch {
    return false;
  }
};
const isInstagramLink = (u) => hostIn(u, IG_HOSTS);
const okFile = (u) => {
  try {
    return new URL(u).protocol === 'https:' && hostIn(u, FILE_HOSTS);
  } catch {
    return false;
  }
};

// The API sometimes leaves "&amp;" in its links
const clean = (u) => (typeof u === 'string' ? u.replace(/&amp;/g, '&').trim() : '');

// Follows redirects by hand, checking every step against the allowed sites
async function fetchBytes(url, maxBytes) {
  let current = url;
  for (let i = 0; i <= 3; i++) {
    if (!okFile(current)) throw new Error(`blocked address: ${String(current).slice(0, 80)}`);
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
    if (Number(res.headers.get('content-length')) > maxBytes) throw new Error('file is too big');
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > maxBytes) throw new Error('file is too big');
    if (buffer.length < 2000) throw new Error('file is empty');
    return buffer;
  }
  throw new Error('too many redirects');
}

async function lookup(link) {
  const res = await fetch(`${API}?${new URLSearchParams({ url: link })}`, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(API_TIMEOUT),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.status || !data?.result) {
    throw new Error(`API replied ${res.status}: ${JSON.stringify(data)?.slice(0, 160)}`);
  }
  const r = data.result;
  const type = String(r.type || 'video').toLowerCase();
  const qualities = Array.isArray(r.qualities) ? r.qualities : [];

  // Candidate files of the right kind, best first, no repeats
  const want = type === 'image' || type === 'photo' ? 'image' : 'video';
  const ofKind = qualities.filter((q) => !q.type || String(q.type).toLowerCase() === want);
  ofKind.sort((a, b) => Number(/source|hd|high/i.test(b.quality)) - Number(/source|hd|high/i.test(a.quality)));
  const seen = new Set();
  const files = [clean(r.media_url), ...ofKind.map((q) => clean(q.url))].filter(
    (u) => u && !seen.has(u) && seen.add(u)
  );

  return {
    kind: want,
    author: String(r.author_name || r.author || '').trim(),
    title: String(r.title || '').trim(),
    thumbnail: clean(r.thumbnail),
    files,
  };
}

// A link typed after the command, or one inside the message that was replied to
function findLink(text, msg) {
  const quoted =
    msg?.message?.extendedTextMessage?.contextInfo?.quotedMessage?.conversation ||
    msg?.message?.extendedTextMessage?.contextInfo?.quotedMessage?.extendedTextMessage?.text ||
    '';
  const found = `${text || ''} ${quoted}`.match(/https?:\/\/[^\s<>"']+/g) || [];
  return found.map((u) => u.replace(/[)\].,;!?]+$/, '')).find(isInstagramLink) || null;
}

const USAGE =
  '📸 *Instagram downloader*\n\n' +
  'Send the command with an Instagram link, like:\n' +
  '*.ig https://www.instagram.com/reel/…*\n\n' +
  'It works with reels, videos and photos from public accounts. ' +
  'You can also reply to a message that has the link.';

export default {
  name: 'ig',
  aliases: ['instagram', 'igdl', 'reel'],
  category: 'DOWNLOADER',
  description: 'Download an Instagram reel, video or photo from its link',
  async run({ sock, sessionId, msg, from, sender, text, isOwner, reply }) {
    const raw = String(text || '').slice(0, MAX_QUERY);
    const link = findLink(raw, msg);
    if (!link) {
      return reply(/https?:\/\//i.test(raw) ? '❌ That is not an Instagram link.\n\n' + USAGE : USAGE);
    }

    // Fair use per person (the owner is not limited)
    const key = `${sessionId}:${sender}`;
    if (!isOwner) {
      const now = Date.now();
      const recent = (usage.get(key) || []).filter((t) => now - t < 3600000);
      if (recent.length >= PER_HOUR) {
        return reply(`⏳ You have used your ${PER_HOUR} Instagram downloads for this hour. Try again a bit later.`);
      }
      usage.set(key, [...recent, now]);
    }
    const refund = () => {
      if (!isOwner) usage.set(key, (usage.get(key) || []).slice(0, -1));
    };

    sock.sendPresenceUpdate?.('composing', from)?.catch?.(() => {});

    // ---- 1. Ask the API ----
    let info;
    try {
      info = await lookup(link);
    } catch (err) {
      console.error('[ig] lookup failed:', err.message);
      refund();
      return reply('❌ I could not get that post. Check that the account is public and the link is right.');
    }
    if (!info.files.length) {
      refund();
      return reply('❌ I could not find a downloadable file at that link.');
    }

    if (info.kind === 'video') await reply('⏳ Downloading the video…');

    // ---- 2. Download ----
    let file = null;
    let tooBig = false;
    for (const u of info.files.slice(0, 3)) {
      try {
        file = await fetchBytes(u, MAX_FILE);
        break;
      } catch (err) {
        console.error('[ig] download failed:', err.message);
        if (/too big/.test(err.message)) tooBig = true;
      }
    }
    if (!file) {
      refund();
      return reply(
        tooBig
          ? `❌ That file is bigger than ${Math.round(MAX_FILE / 1024 / 1024)} MB, so I cannot send it here.`
          : '❌ The download failed. Please try again in a moment.'
      );
    }

    // ---- 3. Send ----
    // The API's title is only "N likes, N comments - name on date", so it is not shown
    const caption = `📸 *Instagram ${info.kind === 'video' ? 'video' : 'photo'}*` + (info.author ? `\n👤 @${info.author}` : '');

    try {
      if (info.kind === 'image') {
        await sock.sendMessage(from, { image: file, caption }, { quoted: msg });
        return;
      }
      let jpegThumbnail;
      if (info.thumbnail && okFile(info.thumbnail)) {
        jpegThumbnail = await fetchBytes(info.thumbnail, MAX_THUMB).catch(() => undefined);
      }
      await sock.sendMessage(
        from,
        { video: file, mimetype: 'video/mp4', caption, ...(jpegThumbnail ? { jpegThumbnail } : {}) },
        { quoted: msg }
      );
    } catch (err) {
      console.error('[ig] send failed, sending as a file:', err.message);
      try {
        await sock.sendMessage(
          from,
          info.kind === 'image'
            ? { document: file, mimetype: 'image/jpeg', fileName: 'instagram.jpg', caption }
            : { document: file, mimetype: 'video/mp4', fileName: 'instagram.mp4', caption },
          { quoted: msg }
        );
      } catch (err2) {
        console.error('[ig] send as file failed:', err2.message);
        refund();
        await reply('❌ I got the file but could not send it. Please try again.');
      }
    }
  },
};
