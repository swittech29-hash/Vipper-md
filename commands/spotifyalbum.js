const API = 'https://obitotechapis.devs.surf/search/spotifyalbum';
const MAX_TRACKS = 50;
const MAX_BYTES = 8 * 1024 * 1024;

// Finds the 22 character album ID in a Spotify link, or accepts the bare ID
function albumId(input) {
  const text = String(input || '').trim();
  const fromLink = text.match(/album\/([A-Za-z0-9]{22})/);
  if (fromLink) return fromLink[1];
  const bare = text.match(/^[A-Za-z0-9]{22}$/);
  return bare ? bare[0] : null;
}

// Downloads the cover picture ourselves, so WhatsApp does not have to load it
async function downloadCover(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'image/*' } });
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

// The album itself has no artist in this API, so use the artist that appears most on its tracks
function mainArtist(tracks) {
  const counts = new Map();
  for (const t of tracks) {
    if (t?.artist) counts.set(t.artist, (counts.get(t.artist) || 0) + 1);
  }
  let best = '';
  let top = 0;
  for (const [name, n] of counts) {
    if (n > top) {
      best = name;
      top = n;
    }
  }
  return best;
}

function totalLength(tracks) {
  const mins = Math.round(tracks.reduce((sum, t) => sum + (Number(t.duration_ms) || 0), 0) / 60000);
  if (!mins) return '';
  return mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
}

export default {
  name: 'spotifyalbum',
  aliases: ['spalbum', 'album'],
  category: 'SEARCH',
  description: 'Show the details and tracks of a Spotify album',

  async run({ sock, msg, from, args, reply, config }) {
    const p = [config.prefix].flat()[0] || '!';
    const input = args.join(' ').trim();

    if (!input) {
      return reply(
        `Usage: ${p}spotifyalbum <Spotify album link or ID>\nExample: ${p}spotifyalbum https://open.spotify.com/album/4m2880jivSbbyEGAKfITCa`
      );
    }

    const id = albumId(input);
    if (!id) return reply('❌ That is not a Spotify album link or ID. Copy the album link from Spotify and try again.');

    let album;
    try {
      const res = await fetch(`${API}/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(20000) });
      const data = await res.json();
      if (!data.status) throw new Error('bad status');
      album = data.result?.album;
    } catch {
      return reply('❌ Could not load that album. Try again later.');
    }
    if (!album?.name) return reply('❌ Album not found. Check the link and try again.');

    const tracks = Array.isArray(album.tracks) ? album.tracks : [];
    const artist = album.artist || mainArtist(tracks);
    const length = totalLength(tracks);
    const count = album.total_tracks || tracks.length;

    const info =
      `💿 *${album.name}*\n` +
      (artist ? `🎤 ${artist}\n` : '') +
      `🎵 ${count} track${count === 1 ? '' : 's'}${length ? ` • ${length}` : ''}\n` +
      (album.release_date ? `📅 ${album.release_date}\n` : '') +
      (album.spotify_url ? `🔗 ${album.spotify_url}` : '');

    // Cover picture with the main details; if the picture cannot be loaded, plain text is sent
    let sentInfo = false;
    if (/^https?:\/\//i.test(album.thumbnail || '')) {
      try {
        const { buffer, mimetype } = await downloadCover(album.thumbnail);
        await sock.sendMessage(from, { image: buffer, mimetype, caption: info.trim() }, { quoted: msg });
        sentInfo = true;
      } catch {
        /* send it as text below */
      }
    }
    if (!sentInfo) await reply(info.trim());

    if (!tracks.length) return;

    const lines = tracks.slice(0, MAX_TRACKS).map((t, i) => {
      const num = t.track_number || i + 1;
      return `${num}. ${t.title || 'Unknown'}${t.explicit ? ' 🅴' : ''}${t.duration ? ` • ${t.duration}` : ''}`;
    });
    if (tracks.length > MAX_TRACKS) lines.push(`…and ${tracks.length - MAX_TRACKS} more`);

    await reply(`*Tracklist*\n\n${lines.join('\n')}`);
  },
};
