// .scplay <song name>  -> finds a full-length song on SoundCloud and sends it as audio.
//
// Uses the Obito Tech API:
//   search:    GET /downloader/soundcloud?q=<name>
//   download:  GET /downloader/soundcloud?url=<track link>      (response format not confirmed)
//
// 30-second previews are skipped. If the API gives no direct MP3/M4A file for the song,
// the bot sends the cover, the details and the SoundCloud link instead of failing.
// Settings (all optional):
//   SC_API_URL       address of the API
//   SC_MAX_MINUTES   longest song allowed (default 12)
//   SC_PER_HOUR      searches per person per hour (default 20)

const API = (process.env.SC_API_URL || 'https://obitotechapis.devs.surf/downloader/soundcloud').replace(/\/+$/, '');
const UA = 'Mozilla/5.0 (compatible; WhatsApp-bot-soundcloud/1.0)';

const ART_HOSTS = ['sndcdn.com', 'soundcloud.com'];
const API_TIMEOUT = 30_000;
const FILE_TIMEOUT = 120_000;
const MAX_QUERY = 100;
const MAX_ART = 3 * 1024 * 1024;
const MAX_SONG = 60 * 1024 * 1024;
const MAX_AUDIO_MSG = 16 * 1024 * 1024; // above this it is sent as a file
const MAX_SECONDS = (Number(process.env.SC_MAX_MINUTES) > 0 ? Number(process.env.SC_MAX_MINUTES) : 12) * 60;
const PER_HOUR = Number(process.env.SC_PER_HOUR) > 0 ? Number(process.env.SC_PER_HOUR) : 20; // per person

const usage = new Map(); // "session:sender" -> [timestamps]
setInterval(() => {
  const now = Date.now();
  for (const [k, list] of usage) {
    const keep = list.filter((t) => now - t < 3600000);
    if (keep.length) usage.set(k, keep);
    else usage.delete(k);
  }
}, 300_000).unref();

// ---------- Safe downloading ----------
const okArt = (u) => {
  try {
    const x = new URL(u);
    if (x.protocol !== 'https:') return false;
    const h = x.hostname.toLowerCase();
    return ART_HOSTS.some((a) => h === a || h.endsWith(`.${a}`));
  } catch {
    return false;
  }
};

// The song file can live on any public https site, but never on the server's own network
const publicHttps = (u) => {
  try {
    const x = new URL(u);
    if (x.protocol !== 'https:') return false;
    const h = x.hostname.toLowerCase();
    if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h.includes(':')) return false;
    if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return false;
    return true;
  } catch {
    return false;
  }
};

async function fetchBytes(url, maxBytes, allow, timeout) {
  let current = url;
  for (let i = 0; i <= 3; i++) {
    if (!allow(current)) throw new Error(`blocked address: ${String(current).slice(0, 80)}`);
    const res = await fetch(current, {
      redirect: 'manual',
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(timeout),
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
    return { buffer, type: String(res.headers.get('content-type') || '').toLowerCase() };
  }
  throw new Error('too many redirects');
}

async function getJson(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(API_TIMEOUT),
  });
  const data = await res.json().catch(() => null);
  return { res, data };
}

// ---------- Finding the song ----------
async function search(q) {
  const { res, data } = await getJson(`${API}?${new URLSearchParams({ q })}`);
  const list = data?.result?.results;
  if (!res.ok || !data?.status || !Array.isArray(list)) {
    throw new Error(`search replied ${res.status}: ${JSON.stringify(data)?.slice(0, 160)}`);
  }
  return list;
}

const isPreview = (t) => /\/preview\//.test(String(t.play_url || '')) || (Number(t.duration_ms) > 0 && Number(t.duration_ms) <= 31000);

// First full-length result, in the order the API gave them
function pickTrack(results) {
  return (
    results.find((t) => t?.url && !isPreview(t) && (!t.duration_ms || t.duration_ms <= MAX_SECONDS * 1000)) || null
  );
}

// A direct file link (not a streaming playlist) inside whatever JSON the download answer has
function findFileLink(data) {
  const urls = [];
  (function walk(o, key = '') {
    if (typeof o === 'string' && /^https?:\/\//i.test(o)) urls.push([key.toLowerCase(), o]);
    else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) walk(v, k);
  })(data);
  const usable = urls.filter(([, u]) => !/\.m3u8|\/hls(\?|$|\/)|\/hls\b/i.test(u));
  const pick = (re) => usable.find(([k]) => re.test(k));
  return (pick(/download|audio|mp3|file/) || pick(/^url$|link|stream/) || usable[0] || [])[1] || null;
}

// Returns { buffer, mimetype } or throws
async function downloadTrack(trackUrl) {
  const { res, data } = await getJson(`${API}?${new URLSearchParams({ url: trackUrl })}`);
  if (!res.ok || !data) throw new Error(`download replied ${res.status}: ${JSON.stringify(data)?.slice(0, 160)}`);
  const link = findFileLink(data.result ?? data);
  if (!link) throw new Error(`no direct file link in reply: ${JSON.stringify(data)?.slice(0, 200)}`);

  const { buffer, type } = await fetchBytes(link, MAX_SONG, publicHttps, FILE_TIMEOUT);
  if (/text\/|json|html|mpegurl/.test(type)) throw new Error(`link is not an audio file (${type})`);
  if (buffer.length < 50_000) throw new Error('song file is too small');
  const mimetype = /mp4|m4a|aac/.test(type) || /\.(m4a|mp4|aac)(\?|$)/i.test(link) ? 'audio/mp4' : 'audio/mpeg';
  return { buffer, mimetype };
}

const mmss = (ms) => {
  const s = Math.round((Number(ms) || 0) / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const USAGE =
  '☁️ *SoundCloud song*\n\n' +
  'Type the song name after the command, like:\n' +
  '*.scplay kante davido*\n\n' +
  'You get the cover, the details and the song as audio.';

export default {
  name: 'scplay',
  aliases: ['soundcloud', 'sc'],
  category: 'DOWNLOADER',
  description: 'Find a full song on SoundCloud and send it',
  async run({ sock, sessionId, msg, from, sender, text, isOwner, reply }) {
    const query = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY);
    if (!query) return reply(USAGE);

    // Fair use per person (the owner is not limited)
    const key = `${sessionId}:${sender}`;
    if (!isOwner) {
      const now = Date.now();
      const recent = (usage.get(key) || []).filter((t) => now - t < 3600000);
      if (recent.length >= PER_HOUR) {
        return reply(`⏳ You have used your ${PER_HOUR} song searches for this hour. Try again a bit later.`);
      }
      usage.set(key, [...recent, now]);
    }
    const refund = () => {
      if (!isOwner) usage.set(key, (usage.get(key) || []).slice(0, -1));
    };

    sock.sendPresenceUpdate?.('composing', from)?.catch?.(() => {});

    // ---- 1. Search ----
    let results;
    try {
      results = await search(query);
    } catch (err) {
      console.error('[scplay] search failed:', err.message);
      refund();
      return reply('❌ I could not reach SoundCloud right now. Please try again in a moment.');
    }
    if (!results.length) {
      refund();
      return reply(`🔍 I could not find "${query}". Try the artist name too, like *.scplay song name artist*.`);
    }

    const track = pickTrack(results);
    if (!track) {
      refund();
      return reply(
        '❌ I only found 30-second previews or very long tracks for that. Try a different song, or add the artist name.'
      );
    }

    const caption =
      `☁️ *${track.title}*\n` +
      `👤 ${track.artist || 'Unknown artist'}\n` +
      (track.genre ? `🎼 ${track.genre}\n` : '') +
      (track.duration_ms ? `⏱️ ${mmss(track.duration_ms)}\n` : '') +
      `\n🔗 ${track.url}\n` +
      '\n_Not the right song? Add the artist name._';

    // ---- 2. Card ----
    let sentCard = false;
    if (track.artwork && okArt(track.artwork)) {
      try {
        const { buffer } = await fetchBytes(track.artwork, MAX_ART, okArt, 40_000);
        await sock.sendMessage(from, { image: buffer, caption }, { quoted: msg });
        sentCard = true;
      } catch (err) {
        console.error('[scplay] artwork failed:', err.message);
      }
    }
    if (!sentCard) await reply(caption);

    // ---- 3. The song ----
    try {
      const { buffer, mimetype } = await downloadTrack(track.url);
      const fileName = `${track.artist || 'Song'} - ${track.title}`.replace(/[\\/:*?"<>|]/g, '').slice(0, 100) + (mimetype === 'audio/mp4' ? '.m4a' : '.mp3');
      if (buffer.length <= MAX_AUDIO_MSG) {
        await sock.sendMessage(from, { audio: buffer, mimetype, ptt: false, fileName }, { quoted: msg });
      } else {
        await sock.sendMessage(from, { document: buffer, mimetype, fileName }, { quoted: msg });
      }
    } catch (err) {
      console.error('[scplay] download failed:', err.message);
      await sock.sendMessage(from, {
        text: 'ℹ️ I could not get the audio file for this song. Open the link above to listen on SoundCloud.',
      });
    }
  },
};
