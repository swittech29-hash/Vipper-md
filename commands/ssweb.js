import dns from 'node:dns/promises';
import net from 'node:net';

// ---------- Settings ----------
const WIDTH = 1280;
const HEIGHT = 800;
const MAX_FULL_HEIGHT = 8000; // tallest "full" screenshot (px)
const MOBILE = { width: 390, height: 844 }; // phone-sized view (like an iPhone)
const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const NAV_TIMEOUT = 30_000;
const API_TIMEOUT = 60_000;
const UA = 'Mozilla/5.0 (compatible; WhatsApp-bot-screenshot/1.0)';

// Optional: if `puppeteer` is installed (npm i puppeteer) the bot takes the
// screenshot itself. If not, it falls back to free screenshot web services.
let puppeteer = null;
try {
  puppeteer = (await import('puppeteer')).default;
} catch {
  /* optional */
}

// ---------- Safety: never let the bot open private / internal addresses ----------
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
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
    return v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb');
  }
  return true;
}

const safeCache = new Map();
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
  if (safeCache.has(host)) return safeCache.get(host);
  let ok = false;
  try {
    const addrs = await dns.lookup(host, { all: true });
    ok = addrs.length > 0 && addrs.every((a) => !isPrivateIp(a.address));
  } catch {
    ok = false;
  }
  if (safeCache.size > 500) safeCache.clear();
  safeCache.set(host, ok);
  return ok;
}

// ---------- Reading what the user typed ----------
const unwrap = (message) => {
  const m = message?.ephemeralMessage?.message || message;
  return (
    m?.viewOnceMessage?.message ||
    m?.viewOnceMessageV2?.message ||
    m?.documentWithCaptionMessage?.message ||
    m
  );
};
const textOf = (message) => {
  const m = unwrap(message);
  return m?.conversation || m?.extendedTextMessage?.text || m?.imageMessage?.caption || m?.videoMessage?.caption || '';
};
const quotedOf = (message) => {
  const m = unwrap(message);
  for (const key of ['extendedTextMessage', 'imageMessage', 'videoMessage', 'documentMessage']) {
    if (m?.[key]?.contextInfo?.quotedMessage) return m[key].contextInfo.quotedMessage;
  }
  return null;
};

// Finds the first link-looking thing in some text. "example.com/page" works without https://
function findUrl(str) {
  const s = String(str || '');
  const full = s.match(/https?:\/\/[^\s<>"']+/i);
  if (full) return full[0].replace(/[),.;!?]+$/, '');
  const bare = s.match(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:\/[^\s<>"']*)?/i);
  return bare ? `https://${bare[0].replace(/[),.;!?]+$/, '')}` : null;
}

// ---------- Way 1: the bot's own browser (needs puppeteer) ----------
let browserPromise = null;
function getBrowser() {
  if (!browserPromise) {
    browserPromise = puppeteer
      .launch({
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
      })
      .then((br) => {
        br.on('disconnected', () => (browserPromise = null));
        return br;
      })
      .catch((err) => {
        browserPromise = null;
        throw err;
      });
  }
  return browserPromise;
}

async function shotWithBrowser(url, full, mobile) {
  const browser = await getBrowser();
  const page = await browser.newPage();
  const vw = mobile ? MOBILE.width : WIDTH;
  const vh = mobile ? MOBILE.height : HEIGHT;
  try {
    await page.setUserAgent(
      mobile
        ? MOBILE_UA
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'
    );
    await page.setViewport({
      width: vw,
      height: vh,
      deviceScaleFactor: mobile ? 2 : 1,
      isMobile: !!mobile,
      hasTouch: !!mobile,
    });

    // Check every request (including redirects) so nothing internal can be reached
    await page.setRequestInterception(true);
    page.on('request', async (req) => {
      try {
        const u = req.url();
        if (u.startsWith('data:') || u.startsWith('blob:') || u.startsWith('about:') || (await isSafeUrl(u))) {
          return req.continue();
        }
        return req.abort('blockedbyclient');
      } catch {
        /* request already handled */
      }
    });

    await page.goto(url, { waitUntil: 'networkidle2', timeout: NAV_TIMEOUT }).catch(async (err) => {
      // Slow pages: take what has loaded so far instead of failing
      if (!/timeout/i.test(err.message)) throw err;
    });
    await new Promise((r) => setTimeout(r, 800));

    const opts = { type: 'jpeg', quality: 80 };
    if (full) {
      const height = await page.evaluate(() => document.documentElement.scrollHeight).catch(() => vh);
      opts.clip = { x: 0, y: 0, width: vw, height: Math.min(Math.max(height, vh), MAX_FULL_HEIGHT) };
      opts.captureBeyondViewport = true;
    }
    const buf = await page.screenshot(opts);
    return Buffer.from(buf);
  } finally {
    await page.close().catch(() => {});
  }
}

// ---------- Way 2: free screenshot web services ----------
async function fetchImage(endpoint) {
  const res = await fetch(endpoint, {
    headers: { 'User-Agent': UA },
    redirect: 'follow',
    signal: AbortSignal.timeout(API_TIMEOUT),
  });
  const type = String(res.headers.get('content-type') || '').toLowerCase();
  if (!res.ok || !/^image\/(jpeg|png|webp)/.test(type)) throw new Error(`bad response (${res.status} ${type})`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 5000) throw new Error('image too small');
  return buf;
}

const SERVICES = [
  {
    name: 'thum.io',
    get: (url, full, mobile) => {
      const w = mobile ? MOBILE.width : WIDTH;
      const h = mobile ? MOBILE.height : HEIGHT;
      return fetchImage(
        `https://image.thum.io/get/${full ? 'fullpage/' : ''}width/${w}/${full ? '' : `crop/${h}/`}noanimate/${url}`
      );
    },
  },
  {
    name: 'mshots',
    get: (url, full, mobile) => {
      const w = mobile ? MOBILE.width : WIDTH;
      const h = mobile ? MOBILE.height : HEIGHT;
      return fetchImage(`https://s.wordpress.com/mshots/v1/${encodeURIComponent(url)}?w=${w}&h=${h}`);
    },
  },
];

async function screenshot(url, full, mobile) {
  const errors = [];

  if (puppeteer) {
    try {
      return await shotWithBrowser(url, full, mobile);
    } catch (err) {
      errors.push(`browser: ${err.message}`);
    }
  }

  for (const svc of SERVICES) {
    try {
      return await svc.get(url, full, mobile);
    } catch (err) {
      errors.push(`${svc.name}: ${err.message}`);
    }
  }
  console.error('[ssweb] every method failed:', errors.join(' | '));
  return null;
}

// ---------- Sending the picture ----------
function detectMime(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
  if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return 'image/jpeg';
}

// Tries a normal image first, then without "quoted", then as a document.
async function sendShot(sock, from, msg, buffer, caption) {
  const mimetype = detectMime(buffer);
  const ext = mimetype.split('/')[1].replace('jpeg', 'jpg');
  const attempts = [
    ['image', () => sock.sendMessage(from, { image: buffer, mimetype, caption }, { quoted: msg })],
    ['image (no quote)', () => sock.sendMessage(from, { image: buffer, mimetype, caption })],
    ['document', () => sock.sendMessage(from, { document: buffer, mimetype, fileName: `screenshot.${ext}`, caption })],
  ];
  let lastErr;
  for (const [label, send] of attempts) {
    try {
      return await send();
    } catch (err) {
      lastErr = err;
      console.error(`[ssweb] sending as ${label} failed:`, err?.message || err);
    }
  }
  throw lastErr;
}

// ---------- Command ----------
export default {
  name: 'ssweb',
  aliases: ['ss', 'screenshot', 'webshot'],
  category: 'TOOLS',
  description: 'Take a screenshot of any link or website',
  async run({ sock, msg, from, text, reply }) {
    const usage =
      '📸 *Website screenshot*\n\n' +
      'Type the command and a link:\n' +
      '*!ssweb example.com*\n\n' +
      'Add *full* to capture the whole page:\n' +
      '*!ssweb example.com full*\n\n' +
      'Add *mobile* to see it as on a phone:\n' +
      '*!ssweb example.com mobile*\n' +
      '(you can combine them: *!ssweb example.com mobile full*)\n\n' +
      'You can also reply to a message that has a link in it.';

    try {
      const args = String(text || '').trim();
      const full = /(^|\s)(full|fullpage|long)(\s|$)/i.test(args);
      const mobile = /(^|\s)(mobile|phone|m)(\s|$)/i.test(args);
      const cleaned = args.replace(/(^|\s)(full|fullpage|long|mobile|phone|m)(?=\s|$)/gi, ' ');

      const quoted = quotedOf(msg.message);
      const url = findUrl(cleaned) || findUrl(textOf(quoted));
      if (!url) return reply(usage);

      if (!(await isSafeUrl(url))) {
        return reply("❌ I can't open that address. Please send a normal public website link.");
      }

      await reply(`⏳ Taking a screenshot of ${url} ...`).catch(() => {});

      const buffer = await screenshot(url, full, mobile);
      if (!buffer) {
        return reply("❌ I couldn't take a screenshot of that site. It may be down, blocking bots, or too slow. Try again in a moment.");
      }

      return await sendShot(sock, from, msg, buffer, `📸 ${url}${mobile || full ? `\n(${[mobile && 'mobile view', full && 'full page'].filter(Boolean).join(', ')})` : ''}`);
    } catch (err) {
      console.error('[ssweb] failed:', err);
      return reply(`❌ Couldn't send the screenshot.\n\nReason: ${String(err?.message || err).slice(0, 150)}`).catch(() => {});
    }
  },
};
