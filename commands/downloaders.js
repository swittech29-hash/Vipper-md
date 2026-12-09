import dns from 'node:dns/promises';
import net from 'node:net';
import { withDownload, updateEngine } from '../lib/ytdlp.js';
import { giftedAvailable, withGiftedFile } from '../lib/gifted.js';

const URL_RE = /https?:\/\/[^\s]+/i;
// Links typed without https:// (only used by the link-download commands, never for song searches)
const BARE_RE = /\b(?:www\.[^\s]+|(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|me|be|ly|tv|app|gg|to|cc|fm|link|watch|it|xyz)(?:\/[^\s]*)?)/i;

// Biggest direct file the bot will fetch itself. Change with DL_MAX_MB.
const MAX_FILE = (Number(process.env.DL_MAX_MB) > 0 ? Number(process.env.DL_MAX_MB) : 64) * 1048576;
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
const GET_TIMEOUT = 120_000;

const userError = (message) => Object.assign(new Error(message), { user: true });
const cleanUrl = (u) => u.replace(/[)\]}>.,;!?'"]+$/, '');

function quotedText(msg) {
  const m = msg.message?.ephemeralMessage?.message || msg.message;
  const q = m?.extendedTextMessage?.contextInfo?.quotedMessage;
  return (
    q?.conversation ||
    q?.extendedTextMessage?.text ||
    q?.imageMessage?.caption ||
    q?.videoMessage?.caption ||
    ''
  );
}

// A link typed after the command, or in the message being replied to
function findUrl(args, msg) {
  const hit = args.join(' ').match(URL_RE)?.[0] || quotedText(msg).match(URL_RE)?.[0];
  return hit ? cleanUrl(hit) : null;
}

// Same, but also understands "tiktok.com/@user/video/1" and "www.site.com/page"
function findUrlLoose(args, msg) {
  const sources = [args.join(' '), quotedText(msg)];
  for (const s of sources) {
    const full = s.match(URL_RE)?.[0];
    if (full) return cleanUrl(full);
  }
  for (const s of sources) {
    const bare = s.match(BARE_RE)?.[0];
    if (bare) return `https://${cleanUrl(bare)}`;
  }
  return null;
}

// "video", "audio" or "photo" typed anywhere in the command picks what to download
const CHOICE_WORDS = {
  photo: /^(photo|photos|image|images|pic|pics|picture|pictures|img|jpg)$/i,
  video: /^(video|videos|vid|mp4)$/i,
  audio: /^(audio|music|song|sound|mp3)$/i,
};
const KIND_OF = { photo: 'image', video: 'video', audio: 'audio' }; // how files and engine items name each choice

function takeChoice(args) {
  let choice = 'auto';
  const rest = args.filter((a) => {
    for (const [name, re] of Object.entries(CHOICE_WORDS)) {
      if (re.test(a)) {
        choice = name;
        return false;
      }
    }
    return true;
  });
  return { choice, args: rest };
}

const safeName = (s) => String(s).replace(/[^\w\- ]+/g, '').trim().slice(0, 60) || 'download';

// ---------- Safety: the bot must never open private / internal addresses ----------
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v === '::1' || v === '::') return true;
    if (v.startsWith('::ffff:')) return isPrivateIp(v.slice(7));
    return /^(fc|fd|fe8|fe9|fea|feb)/.test(v);
  }
  return true;
}

async function isSafeUrl(href) {
  let u;
  try {
    u = new URL(href);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(u.protocol)) return false;
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return false;
  }
  if (net.isIP(host)) return !isPrivateIp(host);
  try {
    const addrs = await dns.lookup(host, { all: true });
    return addrs.length > 0 && addrs.every((a) => !isPrivateIp(a.address));
  } catch {
    return false;
  }
}

// ---------- Sending what the download engine produced ----------
async function deliver({ sock, from, msg }, item) {
  const quoted = { quoted: msg };
  if (item.type === 'audio') {
    await sock.sendMessage(
      from,
      { audio: { url: item.file }, mimetype: 'audio/mpeg', fileName: `${safeName(item.title)}.mp3` },
      quoted
    );
    await sock.sendMessage(from, { text: `🎵 ${item.title}` }, quoted);
  } else if (item.type === 'video') {
    await sock.sendMessage(
      from,
      { video: { url: item.file }, caption: `🎬 ${item.title}`, mimetype: 'video/mp4' },
      quoted
    );
  } else {
    await sock.sendMessage(from, { image: { url: item.file }, caption: `🖼️ ${item.title}` }, quoted);
  }
}

// ---------- Links that are themselves a picture, video, sound or file ----------
// Follows redirects by hand so every step is checked for safety
async function safeGet(url, accept = '*/*') {
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    if (!(await isSafeUrl(current))) throw userError("I can't open that address. Send a normal public link.");
    const res = await fetch(current, {
      redirect: 'manual',
      headers: { 'User-Agent': UA, Accept: accept },
      signal: AbortSignal.timeout(GET_TIMEOUT),
    });
    const next = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && next) {
      await res.body?.cancel().catch(() => {});
      current = new URL(next, current).href;
      continue;
    }
    return { res, url: current };
  }
  throw new Error('too many redirects');
}

async function readLimited(res, max) {
  if (Number(res.headers.get('content-length') || 0) > max) {
    throw userError(`That file is too big. The limit is ${Math.round(max / 1048576)} MB.`);
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.length;
    if (total > max) throw userError(`That file is too big. The limit is ${Math.round(max / 1048576)} MB.`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readText(res, max) {
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    chunks.push(chunk);
    total += chunk.length;
    if (total > max) break; // the pictures/videos we look for are near the top of a page
  }
  return Buffer.concat(chunks).toString('utf8');
}

const BY_EXT = {
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav', aac: 'audio/aac',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  pdf: 'application/pdf',
};
const PAGE_TYPES = /^(text\/html|application\/xhtml|application\/json|text\/xml|application\/xml)/;
const ICON = { image: '🖼️', video: '🎬', audio: '🎵', document: '📄' };

function fileNameOf(res, finalUrl, mime) {
  let name = (res.headers.get('content-disposition') || '').match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i)?.[1];
  if (!name) name = new URL(finalUrl).pathname.split('/').filter(Boolean).pop();
  try {
    name = decodeURIComponent(name || '');
  } catch {
    name = name || '';
  }
  name = name.replace(/[^\w.\- ]+/g, '_').slice(0, 80) || 'file';
  if (!/\.[a-z0-9]{2,5}$/i.test(name)) {
    const sub = mime.split('/')[1]?.split('+')[0] || 'bin';
    name += `.${/octet|stream/.test(sub) ? 'bin' : sub}`;
  }
  return name;
}

// Returns the file if the link points straight at one, or null if it is a web page
async function fetchDirect(url) {
  const { res, url: finalUrl } = await safeGet(url);
  let mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!res.ok || PAGE_TYPES.test(mime)) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  const ext = (new URL(finalUrl).pathname.match(/\.([a-z0-9]{2,5})$/i) || [])[1]?.toLowerCase();
  if ((!mime || /octet-stream/.test(mime)) && BY_EXT[ext]) mime = BY_EXT[ext];
  mime = mime || 'application/octet-stream';

  let kind = 'document';
  if (mime.startsWith('image/') && mime !== 'image/gif' && mime !== 'image/svg+xml') kind = 'image';
  else if (mime === 'video/mp4') kind = 'video'; // other video types do not play in WhatsApp, so they go as files
  else if (mime.startsWith('audio/')) kind = 'audio';

  const buffer = await readLimited(res, MAX_FILE);
  if (!buffer.length) return null;
  return { kind, buffer, mimetype: mime, filename: fileNameOf(res, finalUrl, mime) };
}

async function deliverFile({ sock, from, msg }, f) {
  const quoted = { quoted: msg };
  const label = f.caption || `${ICON[f.kind]} ${f.filename}`;
  if (f.kind === 'image') {
    await sock.sendMessage(from, { image: f.buffer, mimetype: f.mimetype, caption: label }, quoted);
  } else if (f.kind === 'video') {
    await sock.sendMessage(from, { video: f.buffer, mimetype: f.mimetype, caption: label }, quoted);
  } else if (f.kind === 'audio') {
    await sock.sendMessage(from, { audio: f.buffer, mimetype: f.mimetype, fileName: f.filename }, quoted);
    await sock.sendMessage(from, { text: label }, quoted);
  } else {
    await sock.sendMessage(from, { document: f.buffer, mimetype: f.mimetype, fileName: f.filename, caption: label }, quoted);
  }
}

// Last resort for ordinary web pages: the video, sound or picture the page itself advertises
async function scrapeMedia(pageUrl, choice = 'auto') {
  const { res, url: finalUrl } = await safeGet(pageUrl, 'text/html,application/xhtml+xml,*/*');
  const type = (res.headers.get('content-type') || '').toLowerCase();
  if (!res.ok || !/html/.test(type)) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  const html = await readText(res, 2 * 1048576);

  const tags = html.match(/<meta\s[^>]*>/gi) || [];
  const found = {};
  for (const tag of tags) {
    const key = tag.match(/(?:property|name)=(["'])(.*?)\1/i)?.[2]?.toLowerCase();
    const val = tag.match(/content=(["'])(.*?)\1/i)?.[2];
    if (key && val) found[key] = val.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'");
  }

  const groups = [
    ['og:video:secure_url', 'og:video:url', 'og:video', 'twitter:player:stream'],
    ['og:audio:secure_url', 'og:audio:url', 'og:audio'],
    ['og:image:secure_url', 'og:image', 'twitter:image'],
  ];
  const pick = choice === 'video' ? [0] : choice === 'audio' ? [1] : choice === 'photo' ? [2] : [0, 1, 2];
  const candidates = pick.flatMap((i) => groups[i]).map((k) => found[k]).filter(Boolean);

  for (const c of [...new Set(candidates)]) {
    try {
      const file = await fetchDirect(new URL(c, finalUrl).href);
      if (file) return { ...file, caption: `${ICON[file.kind]} Found on that page: ${file.filename}` };
    } catch (err) {
      if (err.user) throw err;
    }
  }
  return null;
}

// ---------- YouTube helpers ----------
// Title of a YouTube link, without downloading it (used to find it on SoundCloud)
async function youtubeTitle(url) {
  try {
    const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return [data.title, data.author_name].filter(Boolean).join(' ') || null;
  } catch {
    return null;
  }
}

const isYouTube = (u) => /(youtube\.com|youtu\.be)/i.test(u || '');
const NOT_FOUND =
  'I could not find that song on SoundCloud. Try the artist and the title, for example: !play burna boy last last';

// Optional backup service for YouTube (only runs when GIFTED_FALLBACK=1)
async function tryBackup(ctx, input, mode) {
  if (!(await giftedAvailable())) return false;
  await ctx.reply('⚠️ YouTube blocked me, trying a backup service...');
  try {
    await withGiftedFile(input, mode, (item) => deliver(ctx, item));
    return true;
  } catch (err) {
    console.error('[gifted] failed:', err.message);
    return false;
  }
}

/**
 * fallback (audio only): a search text, or a function returning one.
 * If YouTube blocks the server, the bot looks the song up on SoundCloud instead.
 * opts.search: the target is a SoundCloud search, so give a "not found" message.
 */
async function handle(ctx, target, mode, icon, fallback, opts = {}) {
  await ctx.reply(`⏳ ${icon} ${opts.search ? 'Searching SoundCloud...' : 'Downloading... this can take a minute.'}`);
  try {
    await withDownload(target, mode, (item) => deliver(ctx, item));
  } catch (err) {
    if (err.blocked && opts.youtube && (await tryBackup(ctx, opts.youtube, mode))) return;
    if (err.blocked && fallback && mode === 'audio') {
      const query = typeof fallback === 'function' ? await fallback() : fallback;
      if (query) {
        await ctx.reply('⚠️ YouTube blocked me, so I am searching SoundCloud instead...');
        try {
          await withDownload(`scsearch1:${query}`, 'audio', (item) => deliver(ctx, item));
          return;
        } catch (err2) {
          if (!err2.user) console.error('SoundCloud fallback error:', err2);
          return ctx.reply(`❌ ${err2.generic ? NOT_FOUND : err2.user ? err2.message : 'Something went wrong.'}`);
        }
      }
    }
    if (!err.user) console.error('Download error:', err);
    const extra =
      err.blocked && mode === 'video'
        ? '\nVideo from YouTube is blocked on this server. Songs via !play still work.'
        : '';
    const text = err.user ? (err.generic && opts.search ? NOT_FOUND : err.message) : 'Something went wrong while downloading.';
    await ctx.reply(`❌ ${text}${extra}`);
  }
}

// The picture YouTube shows for a video
function youtubeId(u) {
  return String(u).match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([\w-]{11})/)?.[1] || null;
}

async function youtubeThumbnail(url) {
  const id = youtubeId(url);
  if (!id) return null;
  for (const name of ['maxresdefault', 'hqdefault']) {
    try {
      const file = await fetchDirect(`https://i.ytimg.com/vi/${id}/${name}.jpg`);
      if (file?.kind === 'image') return { ...file, caption: '🖼️ Thumbnail' };
    } catch {
      /* try the next size */
    }
  }
  return null;
}

/**
 * Downloads what a link holds. choice: 'video' | 'audio' | 'photo' | 'auto' (whatever the link has).
 * Order of attempts:
 *  1. the link is itself a picture / video / sound / file  -> sent as is
 *  2. the download engine (video and pictures; sound only when audio is chosen)
 *  3. the video / picture the web page itself advertises
 */
async function smartDownload(ctx, url, icon = '📥', choice = 'auto') {
  const kind = KIND_OF[choice]; // undefined when choice is "auto"
  if (choice !== 'audio') await ctx.reply(`⏳ ${icon} Downloading... this can take a minute.`);

  // 1. Direct file
  try {
    const file = await fetchDirect(url);
    if (file && (!kind || file.kind === kind)) return await deliverFile(ctx, file);
  } catch (err) {
    if (err.user) return ctx.reply(`❌ ${err.message}`);
    console.error('[download] direct fetch failed:', err.message);
  }

  // Audio: same route as !ytmp3 (includes the YouTube backup and SoundCloud search)
  if (choice === 'audio') {
    return handle(ctx, url, 'audio', '🎵', isYouTube(url) ? () => youtubeTitle(url) : null, {
      youtube: isYouTube(url) ? url : null,
    });
  }

  // Photo from a YouTube link = its thumbnail
  if (choice === 'photo' && isYouTube(url)) {
    const thumb = await youtubeThumbnail(url);
    if (thumb) return deliverFile(ctx, thumb);
  }

  // 2. Download engine: send only the kind that was asked for
  let delivered = 0;
  const onItem = async (item) => {
    if (kind && item.type !== kind) return;
    await deliver(ctx, item);
    delivered++;
  };
  let firstErr = null;
  for (const mode of choice === 'auto' ? ['video', 'audio'] : ['video']) {
    try {
      await withDownload(url, mode, onItem);
      if (delivered > 0) return;
    } catch (err) {
      if (delivered > 0) {
        console.error('Download error after sending:', err);
        return ctx.reply('⚠️ I sent what I could, but part of that link failed to download.');
      }
      firstErr ??= err;
      if (mode === 'video' && err.blocked && isYouTube(url) && choice !== 'photo' && (await tryBackup(ctx, url, 'video'))) return;
    }
  }

  // 3. Whatever the page itself advertises (skipped for YouTube: that would only be a thumbnail)
  if (!isYouTube(url)) {
    try {
      const file = await scrapeMedia(url, choice);
      if (file) return await deliverFile(ctx, file);
    } catch (err) {
      if (err.user) return ctx.reply(`❌ ${err.message}`);
      console.error('[download] page scan failed:', err.message);
    }
  }

  if (firstErr && !firstErr.user) console.error('Download error:', firstErr);
  const extra = firstErr?.blocked && isYouTube(url) ? '\nYouTube is blocking this server right now. Songs via !play still work.' : '';
  const none =
    choice === 'auto'
      ? 'I could not find any media to download from that link.'
      : `I could not find a ${choice} in that link. Try another option: video, audio or photo.`;
  await ctx.reply(`❌ ${firstErr?.user ? firstErr.message : none}${extra}`);
}

// A song name goes to SoundCloud. A link goes straight to that site.
async function audioCommand(ctx, example) {
  const url = findUrl(ctx.args, ctx.msg);
  const query = ctx.args.join(' ').trim();
  if (!url && !query) return ctx.reply(`Type a song name or send a link. Example: ${example}`);
  if (url) {
    return handle(ctx, url, 'audio', '🎵', isYouTube(url) ? () => youtubeTitle(url) : null, {
      youtube: isYouTube(url) ? url : null,
    });
  }
  return handle(ctx, `scsearch1:${query}`, 'audio', '🎵', null, { search: true });
}

// Commands named after a site. They still work if the link is from another site.
function siteCommand({ name, aliases = [], mode = 'video', icon, description, example }) {
  return {
    name,
    aliases,
    category: 'DOWNLOADER',
    description,
    async run(ctx) {
      const { choice, args } = takeChoice(ctx.args);
      const url = findUrlLoose(args, ctx.msg);
      if (!url) return ctx.reply(`Send a link. Example: ${example}`);
      if (mode === 'audio') return handle(ctx, url, 'audio', icon);
      return smartDownload(ctx, url, icon, choice);
    },
  };
}

export default [
  {
    name: 'play',
    aliases: ['song', 'music', 'p'],
    category: 'DOWNLOADER',
    description: 'Find a song by name (SoundCloud) and send it as audio',
    async run(ctx) {
      await audioCommand(ctx, '!play burna boy last last');
    },
  },
  {
    name: 'soundcloud',
    aliases: ['scloud', 'sc'],
    category: 'DOWNLOADER',
    description: 'Song by name or SoundCloud link, as audio',
    async run(ctx) {
      await audioCommand(ctx, '!soundcloud https://soundcloud.com/artist/track');
    },
  },
  {
    name: 'ytmp3',
    aliases: ['mp3', 'yta'],
    category: 'DOWNLOADER',
    description: 'Link or song name to MP3',
    async run(ctx) {
      await audioCommand(ctx, '!ytmp3 https://youtu.be/xxxx');
    },
  },
  {
    name: 'ytmp4',
    aliases: ['video', 'ytv', 'yt'],
    category: 'DOWNLOADER',
    description: 'YouTube link or search to video',
    async run(ctx) {
      const url = findUrl(ctx.args, ctx.msg);
      const query = ctx.args.join(' ').trim();
      if (!url && !query) return ctx.reply('Send a link. Example: !ytmp4 https://youtu.be/xxxx');
      await handle(ctx, url || `ytsearch1:${query}`, 'video', '🎬', null, { youtube: url || query });
    },
  },
  siteCommand({
    name: 'tiktok',
    aliases: ['tt', 'tk'],
    icon: '🎬',
    description: 'Download a TikTok video',
    example: '!tiktok https://www.tiktok.com/@user/video/123',
  }),
  siteCommand({
    name: 'tiktokmp3',
    aliases: ['ttmp3', 'tkmp3'],
    mode: 'audio',
    icon: '🎵',
    description: 'Get the sound from a TikTok',
    example: '!tiktokmp3 https://www.tiktok.com/@user/video/123',
  }),
  siteCommand({
    name: 'instagram',
    aliases: ['ig', 'insta'],
    icon: '📸',
    description: 'Download an Instagram reel or post',
    example: '!instagram https://www.instagram.com/reel/xxxx',
  }),
  siteCommand({
    name: 'facebook',
    aliases: ['fb'],
    icon: '📘',
    description: 'Download a Facebook video',
    example: '!facebook https://www.facebook.com/watch?v=123',
  }),
  siteCommand({
    name: 'pinterest',
    aliases: ['pin', 'pt'],
    icon: '📌',
    description: 'Download a Pinterest video or image',
    example: '!pinterest https://pin.it/xxxx',
  }),
  siteCommand({
    name: 'xdown',
    aliases: ['twitter', 'x', 'tw'],
    icon: '🐦',
    description: 'Download a video from X (Twitter)',
    example: '!xdown https://x.com/user/status/123',
  }),
  {
    name: 'download',
    aliases: ['dl'],
    category: 'DOWNLOADER',
    description: 'Download from a link. Add video, audio or photo to choose',
    async run(ctx) {
      const { choice, args } = takeChoice(ctx.args);
      const url = findUrlLoose(args, ctx.msg);
      if (!url) {
        return ctx.reply(
          '📥 *Download from a link*\n\n' +
            'Send a link, or reply to a message that has one, and say what you want:\n' +
            '🎬 !download <link> video\n' +
            '🎵 !download <link> audio\n' +
            '🖼️ !download <link> photo\n\n' +
            'Without a choice I send whatever the link has.'
        );
      }
      await smartDownload(ctx, url, '📥', choice);
    },
  },
  {
    name: 'ytupdate',
    category: 'DOWNLOADER',
    owner: true,
    description: 'Update the downloader engine (owner only)',
    async run(ctx) {
      await ctx.reply('🔄 Checking for a downloader update...');
      try {
        await ctx.reply(await updateEngine());
      } catch (err) {
        await ctx.reply(`❌ ${err.user ? err.message : 'Update failed.'}`);
      }
    },
  },
];
