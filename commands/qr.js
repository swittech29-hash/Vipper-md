// .qr <link or text>   -> a QR code picture for it.
// .qr  (sent as the caption of a photo, or as a reply to a photo)
//                      -> the photo is uploaded to Catbox, and a QR code for its link is sent.
//
// Uses the Obito Tech API: GET /tools/qrcode?q=<text or link>
// (and /tools/image2qr?url=<link> as a second try, then api.qrserver.com directly)
// Settings (all optional):
//   QR_TEXT_API_URL  address of the text/link QR API
//   QR_API_URL       address of the image2qr API
//   QR_PER_HOUR    QR codes per person per hour (default 15)
//
// Privacy: a photo is uploaded to catbox.moe, where anyone who has the link can see it.

import * as baileysNs from '@whiskeysockets/baileys';

const baileys =
  baileysNs.default && typeof baileysNs.default === 'object' ? baileysNs.default : baileysNs;

const TEXT_API = (process.env.QR_TEXT_API_URL || 'https://obitotechapis.devs.surf/tools/qrcode').replace(/\/+$/, '');
const API = (process.env.QR_API_URL || 'https://obitotechapis.devs.surf/tools/image2qr').replace(/\/+$/, '');
const QR_HOST = 'https://api.qrserver.com/v1/create-qr-code/';
const CATBOX = 'https://catbox.moe/user/api.php';
const UA = 'Mozilla/5.0 (compatible; WhatsApp-bot-qr/1.0)';

const API_TIMEOUT = 30_000;
const FILE_TIMEOUT = 40_000;
const MAX_QR_BYTES = 2 * 1024 * 1024;
const MAX_PHOTO = 8 * 1024 * 1024;
const MAX_TEXT = 1000;
const PER_HOUR = Number(process.env.QR_PER_HOUR) > 0 ? Number(process.env.QR_PER_HOUR) : 15; // per person

const usage = new Map(); // "session:sender" -> [timestamps]
setInterval(() => {
  const now = Date.now();
  for (const [k, list] of usage) {
    const keep = list.filter((t) => now - t < 3600000);
    if (keep.length) usage.set(k, keep);
    else usage.delete(k);
  }
}, 300_000).unref();

const isHttpUrl = (s) => /^https?:\/\/\S+$/i.test(s);

// The QR picture is only ever downloaded from QRServer
const okQrUrl = (u) => {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' && x.hostname === 'api.qrserver.com';
  } catch {
    return false;
  }
};

const directQr = (data) => `${QR_HOST}?${new URLSearchParams({ size: '600x600', margin: '10', data })}`;

async function fetchQrImage(url) {
  if (!okQrUrl(url)) throw new Error('blocked address');
  const res = await fetch(url, {
    redirect: 'error',
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(FILE_TIMEOUT),
  });
  if (!res.ok) throw new Error(`QR server replied ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length < 100 || buffer.length > MAX_QR_BYTES) throw new Error('bad QR picture');
  return buffer;
}

// Asks one of the Obito endpoints for a QR picture address, then downloads that picture
async function viaApi(endpoint, param, data) {
  const res = await fetch(`${endpoint}?${new URLSearchParams({ [param]: data })}`, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(API_TIMEOUT),
  });
  const json = await res.json().catch(() => null);
  const url = json?.result?.url || json?.result?.qr;
  if (!res.ok || !json?.status || typeof url !== 'string') {
    throw new Error(`API replied ${res.status}: ${JSON.stringify(json)?.slice(0, 120)}`);
  }
  // The API makes a small picture; ask QRServer for a bigger one so it scans easily
  return fetchQrImage(url.replace(/size=\d+x\d+/, 'size=600x600'));
}

// Makes the QR picture: text/link API first, then image2qr (links only), then QRServer directly
async function makeQr(data) {
  try {
    return await viaApi(TEXT_API, 'q', data);
  } catch (err) {
    console.error('[qr] text API failed:', err.message);
  }
  if (isHttpUrl(data)) {
    try {
      return await viaApi(API, 'url', data);
    } catch (err) {
      console.error('[qr] image2qr API failed:', err.message);
    }
  }
  return fetchQrImage(directQr(data));
}

// ---------- A photo sent with the command, or replied to ----------
function findPhoto(msg) {
  const inner = (m) =>
    m?.ephemeralMessage?.message || m?.viewOnceMessage?.message || m?.documentWithCaptionMessage?.message || m;
  const own = inner(msg.message);
  if (own?.imageMessage) return { key: msg.key, message: own };

  const ctx = own?.extendedTextMessage?.contextInfo;
  const quoted = inner(ctx?.quotedMessage);
  if (quoted?.imageMessage) {
    return {
      key: { remoteJid: msg.key.remoteJid, id: ctx.stanzaId, participant: ctx.participant, fromMe: false },
      message: quoted,
    };
  }
  return null;
}

async function uploadToCatbox(buffer) {
  const form = new FormData();
  form.append('reqtype', 'fileupload');
  form.append('fileToUpload', new Blob([buffer], { type: 'image/jpeg' }), 'photo.jpg');
  const res = await fetch(CATBOX, {
    method: 'POST',
    body: form,
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(60_000),
  });
  const link = (await res.text()).trim();
  if (!res.ok || !/^https:\/\/files\.catbox\.moe\/\S+$/i.test(link)) {
    throw new Error(`Catbox replied ${res.status}: ${link.slice(0, 100)}`);
  }
  return link;
}

const USAGE =
  '🔲 *QR code maker*\n\n' +
  'Turn a link or text into a QR code:\n' +
  '*.qr https://example.com*\n' +
  '*.qr any text you want*\n\n' +
  'Or send a photo with *.qr* as the caption (or reply to a photo with *.qr*). ' +
  'The photo is uploaded online, and you get a QR code that opens it.';

export default {
  name: 'qr',
  aliases: ['qrcode', 'image2qr', 'toqr'],
  category: 'TOOLS',
  description: 'Make a QR code from a link, text or a photo',
  async run({ sock, sessionId, msg, from, sender, text, isOwner, reply }) {
    const input = String(text || '').trim().slice(0, MAX_TEXT);
    const photo = !input ? findPhoto(msg) : null;
    if (!input && !photo) return reply(USAGE);

    // Fair use per person (the owner is not limited)
    const key = `${sessionId}:${sender}`;
    if (!isOwner) {
      const now = Date.now();
      const recent = (usage.get(key) || []).filter((t) => now - t < 3600000);
      if (recent.length >= PER_HOUR) {
        return reply(`⏳ You have used your ${PER_HOUR} QR codes for this hour. Try again a bit later.`);
      }
      usage.set(key, [...recent, now]);
    }
    const refund = () => {
      if (!isOwner) usage.set(key, (usage.get(key) || []).slice(0, -1));
    };

    sock.sendPresenceUpdate?.('composing', from)?.catch?.(() => {});

    let data = input;
    let caption = isHttpUrl(input) ? `🔲 QR code for:\n${input}` : '🔲 Your QR code';

    // ---- A photo: upload it, then make a QR for its link ----
    if (photo) {
      try {
        const buffer = await baileys.downloadMediaMessage(photo, 'buffer', {});
        if (!buffer?.length || buffer.length > MAX_PHOTO) {
          refund();
          return reply(`❌ That photo is too big. The limit is ${MAX_PHOTO / 1024 / 1024} MB.`);
        }
        data = await uploadToCatbox(buffer);
        caption = `🔲 Scan to open the photo\n${data}\n\n⚠️ The photo is now online. Anyone with this link can see it.`;
      } catch (err) {
        console.error('[qr] photo failed:', err.message);
        refund();
        return reply('❌ I could not upload that photo. Please try again in a moment.');
      }
    }

    // ---- Make and send the QR ----
    try {
      const image = await makeQr(data);
      await sock.sendMessage(from, { image, caption }, { quoted: msg });
    } catch (err) {
      console.error('[qr] failed:', err.message);
      refund();
      await reply('❌ I could not make the QR code. Please try again in a moment.');
    }
  },
};
