// .play <song name>  -> cover, song details and the FULL song, sent right away.
//
// Finds the song with the Wolf Tech / Apix music API, downloads the MP3 and sends it.
// If that service fails, it falls back to the old behaviour: Deezer cover, details,
// a 30-second preview and a link to the full song.
//
// Settings (all optional):
//   MUSIC_SEARCH_URL    search address of the music API
//   MUSIC_DOWNLOAD_URL  download address of the music API
//   PLAY_MAX_MINUTES    longest song allowed (default 12)
//   PLAY_PER_HOUR       searches per person per hour (default 20)

const MUSIC_SEARCH = process.env.MUSIC_SEARCH_URL || 'https://apix.wolvarex.com/api/music/ytmp3-search';
const MUSIC_DOWNLOAD = process.env.MUSIC_DOWNLOAD_URL || 'https://apix.wolvarex.com/api/music/ytmp3-download';
const MAX_MINUTES = Number(process.env.PLAY_MAX_MINUTES) > 0 ? Number(process.env.PLAY_MAX_MINUTES) : 12;

const DEEZER = (process.env.DEEZER_API_URL || 'https://api.deezer.com').replace(/\/+$/, '');
const FALLBACK = process.env.PLAY_FALLBACK_URL || 'https://obitotechapis.devs.surf/spotify/download';
const UA = 'Mozilla/5.0 (compatible; WhatsApp-bot-play/1.0)';

// Covers and Deezer previews may only come from these sites (and their subdomains)
const FILE_HOSTS = ['dzcdn.net', 'deezer.com', 'googleusercontent.com', 'ytimg.com'];

const API_TIMEOUT = 25_000;
const FILE_TIMEOUT = 40_000;
const SONG_TIMEOUT = 120_000;
const MAX_QUERY = 100;
const MAX_COVER = 3 * 1024 * 1024;
const MAX_PREVIEW = 3 * 1024 * 1024;
const MAX_SONG = 60 * 1024 * 1024; // refuse anything bigger than this
const MAX_AUDIO_MSG = 16 * 1024 * 1024; // above this it is sent as a file instead of a voice-style audio
const PER_HOUR = Number(process.env.PLAY_PER_HOUR) > 0 ? Number(process.env.PLAY_PER_HOUR) : 20; // per person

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
function okHost(u) {
  try {
    const x = new URL(u);
    if (x.protocol !== 'https:') return false;
    const h = x.hostname.toLowerCase();
    return FILE_HOSTS.some((a) => h === a || h.endsWith(`.${a}`));
  } catch {
    return false;
  }
}

// For the song itself: any public https address (the music API decides where the file lives),
// but never the server's own network.
function publicHttps(u) {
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
}

// Follows redirects by hand, checking every step with the given rule
async function fetchBytes(url, maxBytes, allow = okHost, timeout = FILE_TIMEOUT) {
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
    if (buffer.length < 200) throw new Error('file is empty');
    return buffer;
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

// ---------- Full song: Wolf Tech / Apix ----------
async function searchMusic(q) {
  const params = new URLSearchParams({ q, query: q, format: 'mp3' });
  const { res, data } = await getJson(`${MUSIC_SEARCH}?${params}`);
  if (!res.ok || !data?.success || !Array.isArray(data?.tracks)) {
    throw new Error(`music search replied ${res.status}: ${JSON.stringify(data)?.slice(0, 120)}`);
  }
  return data.tracks;
}

const toSeconds = (d) => {
  const parts = String(d || '').split(':').map(Number);
  if (!parts.length || parts.some((n) => Number.isNaN(n))) return 0;
  return parts.reduce((a, n) => a * 60 + n, 0);
};

// Pulls a link to the audio out of whatever JSON the download endpoint answers with
function findAudioLink(data) {
  const urls = [];
  (function walk(o, key = '') {
    if (typeof o === 'string' && /^https?:\/\//i.test(o)) urls.push([key.toLowerCase(), o]);
    else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) walk(v, k);
  })(data);
  const pick = (re) => urls.find(([k]) => re.test(k));
  return (pick(/download|audio|mp3|file/) || pick(/url|link/) || urls[0] || [])[1] || null;
}

// Downloads the full MP3 for a track. Returns a Buffer.
async function downloadSong(track) {
  const params = new URLSearchParams({
    id: track.id,
    url: track.youtubeURL || '',
    format: 'mp3',
  });
  const res = await fetch(`${MUSIC_DOWNLOAD}?${params}`, {
    headers: { 'User-Agent': UA, Accept: 'application/json, audio/*' },
    signal: AbortSignal.timeout(SONG_TIMEOUT),
  });
  if (!res.ok) throw new Error(`download endpoint replied ${res.status}`);

  const type = String(res.headers.get('content-type') || '').toLowerCase();

  // The endpoint sent the file itself
  if (/^audio\//.test(type) || type.includes('octet-stream')) {
    if (Number(res.headers.get('content-length')) > MAX_SONG) throw new Error('song file is too big');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_SONG) throw new Error('song file is too big');
    if (buf.length < 50_000) throw new Error('song file is too small');
    return buf;
  }

  // The endpoint sent JSON with a link to the file
  const data = await res.json().catch(() => null);
  const link = findAudioLink(data);
  if (!link) throw new Error(`no download link in reply: ${JSON.stringify(data)?.slice(0, 160)}`);
  const buf = await fetchBytes(link, MAX_SONG, publicHttps, SONG_TIMEOUT);
  if (buf.length < 50_000) throw new Error('song file is too small');
  return buf;
}

// ---------- Old behaviour: Deezer card + 30-second preview ----------
async function searchDeezer(q) {
  const { res, data } = await getJson(`${DEEZER}/search?${new URLSearchParams({ q, limit: '5' })}`);
  if (!res.ok || data?.error || !Array.isArray(data?.data)) {
    throw new Error(`Deezer replied ${res.status}: ${JSON.stringify(data?.error || data)?.slice(0, 120)}`);
  }
  return data.data;
}

async function searchBackup(q) {
  const { res, data } = await getJson(`${FALLBACK}?${new URLSearchParams({ q, provider: 'auto' })}`);
  if (!res.ok || !data?.status || !data?.result?.title) {
    throw new Error(`backup replied ${res.status}: ${JSON.stringify(data)?.slice(0, 120)}`);
  }
  return [data.result];
}

function tidy(t) {
  return {
    title: t.title || t.title_short || 'Unknown title',
    artist: t.artist?.name || 'Unknown artist',
    album: t.album?.title || '',
    cover: t.album?.cover_xl || t.album?.cover_big || t.album?.cover_medium || '',
    duration: Number(t.duration) || 0,
    explicit: !!t.explicit_lyrics,
    link: t.link || '',
    preview: t.preview || '',
  };
}

const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

async function sendCard(sock, from, msg, reply, cover, caption) {
  if (cover) {
    try {
      const img = await fetchBytes(cover, MAX_COVER);
      await sock.sendMessage(from, { image: img, caption }, { quoted: msg });
      return;
    } catch (err) {
      console.error('[play] cover failed:', err.message);
    }
  }
  await reply(caption);
}

async function previewFlow({ sock, from, msg, reply, query }) {
  let results;
  try {
    results = await searchDeezer(query);
  } catch (err) {
    console.error('[play] Deezer failed:', err.message);
    try {
      results = await searchBackup(query);
    } catch (err2) {
      console.error('[play] backup failed:', err2.message);
      return { failed: true };
    }
  }
  if (!results.length) return { empty: true };

  const song = tidy(results[0]);
  const caption =
    `🎵 *${song.title}*\n` +
    `👤 ${song.artist}\n` +
    (song.album ? `💿 ${song.album}\n` : '') +
    (song.duration ? `⏱️ ${mmss(song.duration)}${song.explicit ? '  ·  🔞 explicit' : ''}\n` : song.explicit ? '🔞 explicit\n' : '') +
    (song.link ? `\n🔗 ${song.link}\n` : '') +
    '\n🎧 The audio below is a 30-second preview. Open the link to hear the full song.\n' +
    '_Not the right song? Add the artist name._';
  await sendCard(sock, from, msg, reply, song.cover, caption);

  if (!song.preview) {
    await sock.sendMessage(from, { text: 'ℹ️ There is no preview clip for this song. Use the link above to listen.' });
    return {};
  }
  try {
    const audio = await fetchBytes(song.preview, MAX_PREVIEW);
    await sock.sendMessage(from, { audio, mimetype: 'audio/mpeg', ptt: false });
  } catch (err) {
    console.error('[play] preview failed:', err.message);
    await sock.sendMessage(from, { text: 'ℹ️ I could not load the preview clip. Use the link above to listen.' });
  }
  return {};
}

const USAGE =
  '🎵 *Download a song*\n\n' +
  'Type the song name after the command, like:\n' +
  '*.play kante davido*\n\n' +
  'The full song is sent to you as audio.';

export default {
  name: 'play',
  aliases: ['song', 'music'],
  category: 'DOWNLOADER',
  description: 'Download a song: cover, details and the full audio',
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

    // ---- 1. Full song ----
    let track = null;
    try {
      const tracks = await searchMusic(query);
      // First result that is not absurdly long
      track = tracks.find((t) => t?.id && (!toSeconds(t.duration) || toSeconds(t.duration) <= MAX_MINUTES * 60)) || null;
      if (!track && tracks.length) {
        refund();
        return reply(`❌ That song is longer than ${MAX_MINUTES} minutes. Try a different one.`);
      }
      if (!tracks.length) {
        refund();
        return reply(`🔍 I could not find "${query}". Try the artist name too, like *.play song name artist*.`);
      }
    } catch (err) {
      console.error('[play] music search failed:', err.message);
    }

    if (track) {
      try {
        await reply(`⏳ Getting *${track.title}* by ${track.artist}…`);
        const audio = await downloadSong(track);

        const caption =
          `🎵 *${track.title}*\n` +
          `👤 ${track.artist}\n` +
          (track.album && track.album.trim() !== '&' ? `💿 ${track.album.trim()}\n` : '') +
          (track.duration ? `⏱️ ${track.duration}\n` : '') +
          (track.youtubeURL ? `\n🔗 ${track.youtubeURL}\n` : '') +
          '\n_Not the right song? Add the artist name._';
        await sendCard(sock, from, msg, reply, track.thumbnail, caption);

        const fileName = `${track.artist} - ${track.title}`.replace(/[\\/:*?"<>|]/g, '').slice(0, 100) + '.mp3';
        if (audio.length <= MAX_AUDIO_MSG) {
          await sock.sendMessage(from, { audio, mimetype: 'audio/mpeg', ptt: false, fileName }, { quoted: msg });
        } else {
          await sock.sendMessage(from, { document: audio, mimetype: 'audio/mpeg', fileName }, { quoted: msg });
        }
        return;
      } catch (err) {
        console.error('[play] full song failed, using the preview instead:', err.message);
      }
    }

    // ---- 2. Fallback: card + 30-second preview ----
    const out = await previewFlow({ sock, from, msg, reply, query });
    if (out.failed) {
      refund();
      return reply('❌ I could not reach the music service right now. Please try again in a moment.');
    }
    if (out.empty) {
      refund();
      return reply(`🔍 I could not find "${query}". Try the artist name too, like *.play song name artist*.`);
    }
  },
};
