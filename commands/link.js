import * as baileysNs from '@whiskeysockets/baileys';
import pino from 'pino';

// Works with both Baileys 6.x (CommonJS) and 7.x (ESM)
const b =
  baileysNs.default && typeof baileysNs.default === 'object'
    ? baileysNs.default
    : baileysNs;
const { downloadMediaMessage } = b;

// Copies of media the bot saw arrive (kept by lib/features.js). Loaded this way so
// the command still works if that file is an older version.
let getSaved = () => null;
try {
  const mod = await import('../lib/features.js');
  if (typeof mod.getViewOnce === 'function') getSaved = mod.getViewOnce;
} catch {
  /* optional */
}

// Biggest file a normal user can turn into a link (the owner gets 4x). Change with URL_MAX_MB.
const MAX_MB = Number(process.env.URL_MAX_MB) > 0 ? Number(process.env.URL_MAX_MB) : 25;
const MAX_TEXT = 500 * 1024; // longest text that can be turned into a link
const UA = 'Mozilla/5.0 (compatible; WhatsApp-bot-uploader/1.0)';
const TIMEOUT = 90_000;

// ---------- Free upload hosts, tried in this order ----------
const isUrl = (t) => /^https?:\/\/\S+$/i.test(String(t || '').trim());

const HOSTS = [
  {
    name: 'Catbox',
    keep: 'kept permanently',
    async upload(blob, filename) {
      const form = new FormData();
      form.append('reqtype', 'fileupload');
      form.append('fileToUpload', blob, filename);
      const res = await fetch('https://catbox.moe/user/api.php', {
        method: 'POST',
        body: form,
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(TIMEOUT),
      });
      const text = (await res.text()).trim();
      if (!res.ok || !isUrl(text)) throw new Error(`Catbox said: ${text.slice(0, 80)}`);
      return text;
    },
  },
  {
    name: 'Uguu',
    keep: 'kept for a short time',
    async upload(blob, filename) {
      const form = new FormData();
      form.append('files[]', blob, filename);
      const res = await fetch('https://uguu.se/upload', {
        method: 'POST',
        body: form,
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT),
      });
      const raw = (await res.text()).trim();
      let url = isUrl(raw) ? raw : null;
      if (!url) {
        try {
          url = JSON.parse(raw)?.files?.[0]?.url || null;
        } catch {}
      }
      if (!res.ok || !isUrl(url)) throw new Error(`Uguu said: ${raw.slice(0, 80)}`);
      return url;
    },
  },
  {
    name: '0x0',
    keep: 'kept for weeks or months',
    async upload(blob, filename) {
      const form = new FormData();
      form.append('file', blob, filename);
      const res = await fetch('https://0x0.st', {
        method: 'POST',
        body: form,
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(TIMEOUT),
      });
      const text = (await res.text()).trim();
      if (!res.ok || !isUrl(text)) throw new Error(`0x0 said: ${text.slice(0, 80)}`);
      return text;
    },
  },
];

// Tries each host until one works
async function uploadAnywhere(buffer, filename, mimetype) {
  const blob = new Blob([buffer], { type: mimetype || 'application/octet-stream' });
  const errors = [];
  for (const host of HOSTS) {
    try {
      const url = await host.upload(blob, filename);
      return { url, host };
    } catch (err) {
      // "fetch failed" alone hides the real reason, which is in err.cause (e.g. ENOTFOUND, ECONNRESET)
      const why = err.cause?.code || err.cause?.message || '';
      errors.push(`${host.name}: ${err.message}${why ? ` (${why})` : ''}`);
    }
  }
  console.error('[link] every host failed:', errors.join(' | '));
  return null;
}

// ---------- Reading the message ----------
const unwrap = (message) => {
  const m = message?.ephemeralMessage?.message || message;
  return (
    m?.viewOnceMessage?.message ||
    m?.viewOnceMessageV2?.message ||
    m?.viewOnceMessageV2Extension?.message ||
    m?.documentWithCaptionMessage?.message ||
    m
  );
};

const KINDS = ['imageMessage', 'videoMessage', 'audioMessage', 'stickerMessage', 'documentMessage'];
const mediaOf = (message) => {
  const m = unwrap(message);
  for (const key of KINDS) if (m?.[key]) return { kind: key.replace('Message', ''), node: m[key] };
  return null;
};

const textOf = (message) => {
  const m = unwrap(message);
  return m?.conversation || m?.extendedTextMessage?.text || '';
};

const contextOf = (message) => {
  const m = unwrap(message);
  for (const key of ['extendedTextMessage', ...KINDS]) {
    if (m?.[key]?.contextInfo) return m[key].contextInfo;
  }
  return null;
};

const EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/3gpp': '3gp',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/amr': 'amr',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
};
const DEFAULT_EXT = { image: 'jpg', video: 'mp4', audio: 'ogg', sticker: 'webp', document: 'bin' };

function filenameFor(kind, node) {
  if (kind === 'document' && node.fileName && /\.[A-Za-z0-9]{1,8}$/.test(node.fileName)) {
    return node.fileName.replace(/[^\w.\- ]/g, '_');
  }
  const mime = String(node.mimetype || '').split(';')[0].trim().toLowerCase();
  return `${Date.now()}.${EXT[mime] || DEFAULT_EXT[kind]}`;
}

const sizeOf = (node) => Number(node.fileLength?.toString?.() ?? node.fileLength ?? 0) || 0;
const human = (bytes) =>
  bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

const LABEL = { image: '🖼️ Image', video: '🎬 Video', audio: '🎵 Audio', sticker: '🏷️ Sticker', document: '📄 File', text: '📝 Text' };

export default {
  name: 'link',
  aliases: ['tourl', 'url', 'upload', 'tolink'],
  category: 'TOOLS',
  description: 'Turn an image, video, audio, sticker, file or text into a link',
  async run({ sock, sessionId, msg, from, text, isOwner, reply }) {
    const usage =
      '📎 *Turn anything into a link*\n\n' +
      'Reply to a photo, video, audio, sticker or file with this command,\n' +
      'or send media with this command as its caption.\n' +
      'For text, reply to a text message, or type it after the command.\n\n' +
      'Anyone who has the link can open it.';

    try {
      const limit = MAX_MB * (isOwner ? 4 : 1) * 1048576;
      const ctx = contextOf(msg.message);
      const quoted = ctx?.quotedMessage;

      // ---- 1. Work out what to upload ----
      let media = mediaOf(msg.message); // media sent with the command as its caption
      let target = msg;

      if (!media && quoted) {
        media = mediaOf(quoted);
        if (media) {
          // Prefer the copy saved when it arrived; the quoted copy can be missing its link
          target = getSaved(sessionId, ctx.stanzaId) || {
            key: { remoteJid: from, id: ctx.stanzaId, participant: ctx.participant, fromMe: false },
            message: quoted,
          };
        }
      }

      let buffer, filename, mimetype, kind;

      if (media) {
        kind = media.kind;
        if (sizeOf(media.node) > limit) {
          return reply(`❌ That file is too big. The limit is ${Math.round(limit / 1048576)} MB.`);
        }
        try {
          buffer = await downloadMediaMessage(
            target,
            'buffer',
            {},
            { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage }
          );
        } catch (err) {
          console.error('[link] download failed:', err.message);
          return reply(
            "❌ I couldn't open that file. It may have expired, or I didn't see it arrive. " +
              'Send it again with the command as its caption.'
          );
        }
        if (buffer.length > limit) {
          return reply(`❌ That file is too big. The limit is ${Math.round(limit / 1048576)} MB.`);
        }
        filename = filenameFor(kind, media.node);
        mimetype = String(media.node.mimetype || '').split(';')[0] || undefined;
      } else {
        // ---- text ----
        const words = (text || '').trim() || textOf(quoted).trim();
        if (!words) return reply(usage);
        if (Buffer.byteLength(words) > MAX_TEXT) return reply('❌ That text is too long (limit 500 KB).');
        kind = 'text';
        buffer = Buffer.from(words, 'utf8');
        filename = `${Date.now()}.txt`;
        mimetype = 'text/plain';
      }

      // ---- 2. Upload ----
      const result = await uploadAnywhere(buffer, filename, mimetype);
      if (!result) return reply('❌ I could not upload that right now. Please try again in a moment.');

      return reply(
        `✅ *Link ready*\n\n${result.url}\n\n` +
          `${LABEL[kind]} · ${human(buffer.length)}\n` +
          `☁️ ${result.host.name} · ${result.host.keep}`
      );
    } catch (err) {
      console.error('[link] failed:', err);
      return reply('❌ Something went wrong turning that into a link.').catch(() => {});
    }
  },
};
