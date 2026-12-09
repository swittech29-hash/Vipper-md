import dns from 'node:dns/promises';
import net from 'node:net';

// ---------- Helpers ----------

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const MAX_FILE = (Number(process.env.DL_MAX_MB) > 0 ? Number(process.env.DL_MAX_MB) : 50) * 1024 * 1024; // biggest file the bot will download and send
const MAX_IMAGE = 8 * 1024 * 1024;

const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const cleanUrl = (u) => String(u).replace(/[)\]}>.,;!?'"]+$/, '');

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

// fetch() that follows redirects by hand, so every step is checked for safety
async function safeFetch(url, { headers = {}, timeout = 20000 } = {}) {
  let current = url;
  let h = { 'User-Agent': UA, ...headers };
  for (let hop = 0; hop < 6; hop++) {
    if (!(await isSafeUrl(current))) throw Object.assign(new Error('UNSAFE'), { unsafe: true });
    const res = await fetch(current, { headers: h, redirect: 'manual', signal: AbortSignal.timeout(timeout) });
    const next = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && next) {
      await res.body?.cancel().catch(() => {});
      const nextUrl = new URL(next, current).href;
      if (new URL(nextUrl).host !== new URL(current).host) {
        // never hand logins or cookies to another site
        h = Object.fromEntries(Object.entries(h).filter(([k]) => !/^(authorization|cookie)$/i.test(k)));
      }
      current = nextUrl;
      continue;
    }
    return { res, url: current };
  }
  throw new Error('too many redirects');
}

async function getText(url, headers = {}) {
  const { res } = await safeFetch(url, { headers: { 'Accept-Language': 'en-US,en;q=0.9', ...headers } });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.text();
}

// ---------- Downloading files ----------

const BY_EXT = {
  zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed',
  apk: 'application/vnd.android.package-archive', pdf: 'application/pdf',
  mp4: 'video/mp4', mkv: 'video/x-matroska', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  txt: 'text/plain', json: 'application/json', js: 'text/javascript',
};

function mimeFor(name, header) {
  const h = String(header || '').split(';')[0].trim().toLowerCase();
  if (h && !/octet-stream|^text\/html/.test(h)) return h;
  const ext = name.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase();
  return BY_EXT[ext] || 'application/octet-stream';
}

function fileNameOf(res, finalUrl) {
  let name = (res.headers.get('content-disposition') || '').match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i)?.[1];
  if (!name) name = new URL(finalUrl).pathname.split('/').filter(Boolean).pop() || 'file';
  try {
    name = decodeURIComponent(name);
  } catch {
    /* keep it as it is */
  }
  return name.replace(/[^\w.\- ]+/g, '_').slice(0, 100) || 'file';
}

// Downloads a file into memory (stops as soon as it is bigger than maxBytes)
// and works out its real name and type
async function fetchFile(url, maxBytes, headers = {}) {
  const { res, url: finalUrl } = await safeFetch(url, { headers, timeout: 120000 });
  const tooBig = () => Object.assign(new Error('TOOBIG'), { size: Number(res.headers.get('content-length') || 0) });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  if (Number(res.headers.get('content-length') || 0) > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw tooBig();
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > maxBytes) {
      res.body.cancel().catch(() => {});
      throw tooBig();
    }
    chunks.push(chunk);
  }
  const fileName = fileNameOf(res, finalUrl);
  return { buffer: Buffer.concat(chunks), fileName, mimetype: mimeFor(fileName, res.headers.get('content-type')) };
}

const fetchBuffer = async (url, maxBytes, headers) => (await fetchFile(url, maxBytes, headers)).buffer;

const sendFile = (sock, from, msg, file, caption) =>
  sock.sendMessage(
    from,
    { document: file.buffer, mimetype: file.mimetype, fileName: file.fileName, caption },
    { quoted: msg }
  );

// ---------- GitHub links ----------

// Understands repo links, branch/tag links, user/repo, git@ links, release files and single files
function parseGithub(input) {
  const t = String(input || '').trim();

  const asset = t.match(/(?:https?:\/\/)?github\.com\/[^/\s]+\/[^/\s]+\/releases\/download\/\S+/i)?.[0];
  if (asset) return { kind: 'file', url: `https://${cleanUrl(asset).replace(/^https?:\/\//i, '')}` };

  const raw = t.match(/(?:https?:\/\/)?raw\.githubusercontent\.com\/\S+/i)?.[0];
  if (raw) return { kind: 'file', url: `https://${cleanUrl(raw).replace(/^https?:\/\//i, '')}` };

  const blob = t.match(/github\.com\/([^/\s]+)\/([^/\s]+)\/blob\/([^\s?#]+)/i);
  if (blob) return { kind: 'file', url: `https://raw.githubusercontent.com/${blob[1]}/${blob[2]}/${blob[3]}` };

  const repo = t.match(/github\.com[/:]([^/\s]+)\/([^/\s#?]+)(?:\/(?:tree|commit|releases\/tag)\/([^\s#?]+))?/i);
  if (repo) {
    return { kind: 'repo', owner: repo[1], repo: repo[2].replace(/\.git$/i, ''), ref: repo[3] ? cleanUrl(repo[3]) : undefined };
  }

  const short = t.match(/^([\w.-]+)\/([\w.-]+)(?:\s+(\S+))?$/);
  if (short) return { kind: 'repo', owner: short[1], repo: short[2].replace(/\.git$/i, ''), ref: short[3] };

  return null;
}

const ghHeaders = () => ({
  'User-Agent': 'VipperMD-Bot',
  Accept: 'application/vnd.github+json',
  ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
});

// ---------- Commands ----------

export default [
  {
    name: 'gitclone',
    aliases: ['github', 'gitdl'],
    category: 'DOWNLOADER',
    description: 'Download a GitHub repo (or release file) as a file. Example: !gitclone https://github.com/user/repo',
    async run({ sock, msg, from, text, reply }) {
      const target = parseGithub(text);
      if (!target) {
        return reply(
          'Send a GitHub link. Examples:\n' +
            '!gitclone https://github.com/user/repo\n' +
            '!gitclone https://github.com/user/repo/tree/dev\n' +
            '!gitclone user/repo'
        );
      }
      try {
        // A release file or a single file: send it as it is
        if (target.kind === 'file') {
          await reply('⏳ Downloading...');
          const file = await fetchFile(target.url, MAX_FILE);
          return await sendFile(sock, from, msg, file, `📁 ${file.fileName} (${mb(file.buffer.length)})`);
        }

        const { owner, repo, ref } = target;
        await reply(`⏳ Getting *${owner}/${repo}*${ref ? ` (${ref})` : ''}...`);

        // Try the branch/tag as written, then its first part, then the default branch
        const attempts = [...new Set([ref, ref?.split('/')[0], undefined])];
        let file;
        let used;
        for (const r of attempts) {
          const refPath = r ? `/${r.split('/').map(encodeURIComponent).join('/')}` : '';
          try {
            file = await fetchFile(`https://api.github.com/repos/${owner}/${repo}/zipball${refPath}`, MAX_FILE, ghHeaders());
            used = r;
            break;
          } catch (err) {
            if (err.status !== 404 || r === undefined) throw err;
          }
        }

        const label = used || 'default branch';
        await sendFile(
          sock, from, msg,
          { ...file, fileName: `${repo}${used ? `-${used.replace(/[^\w.-]+/g, '_')}` : ''}.zip`, mimetype: 'application/zip' },
          `📦 ${owner}/${repo} (${label}) · ${mb(file.buffer.length)}`
        );
      } catch (err) {
        if (err.message === 'TOOBIG') return reply(`❌ That is bigger than ${mb(MAX_FILE)}.`);
        if (err.status === 404) return reply('❌ Not found. It may be private or the link is wrong.');
        if (err.status === 403 || err.status === 429) return reply('❌ GitHub is limiting requests right now. Try again later.');
        await reply('❌ Could not download that right now.');
      }
    },
  },
  {
    name: 'mediafire',
    aliases: ['mf'],
    category: 'DOWNLOADER',
    description: 'Download a MediaFire file. Example: !mediafire https://www.mediafire.com/file/...',
    async run({ sock, msg, from, text, reply }) {
      const raw = (text || '').match(/(?:https?:\/\/)?(?:www\.|download\d*\.)?mediafire\.com\/\S+/i)?.[0];
      if (!raw) return reply('Send a MediaFire link. Example: !mediafire https://www.mediafire.com/file/...');
      const link = `https://${cleanUrl(raw).replace(/^https?:\/\//i, '')}`;
      if (/mediafire\.com\/(folder|\?)/i.test(link)) {
        return reply('❌ Folder links are not supported. Send the link to one file.');
      }
      try {
        let direct = /^https?:\/\/download\d*\./i.test(link) ? link : null;

        if (!direct) {
          const html = await getText(link);
          const tag = html.match(/<a[^>]*id="downloadButton"[^>]*>/)?.[0] || '';
          const scrambled = tag.match(/data-scrambled-url="([^"]+)"/)?.[1];
          direct =
            (scrambled && Buffer.from(scrambled, 'base64').toString('utf8')) ||
            tag.match(/href="([^"]+)"/)?.[1] ||
            html.match(/https?:\/\/download\d*\.mediafire\.com\/[^"'\s<>]+/i)?.[0];
        }
        if (!direct || !/^https?:\/\//.test(direct)) return reply('❌ Could not find the download link on that page.');

        await reply('⏳ Downloading...');
        const file = await fetchFile(direct, MAX_FILE);
        await sendFile(sock, from, msg, file, `📁 ${file.fileName} (${mb(file.buffer.length)})`);
      } catch (err) {
        if (err.message === 'TOOBIG') {
          return reply(`❌ That file is bigger than ${mb(MAX_FILE)}, which is too big to send here.`);
        }
        await reply('❌ Could not download that file. The link may be dead or protected.');
      }
    },
  },
  {
    name: 'apk',
    category: 'DOWNLOADER',
    aliases: ['app'],
    description: 'Download an Android app (APK). Example: !apk whatsapp (or a Play Store link)',
    async run({ sock, msg, from, text, reply }) {
      if (!text) return reply('Type an app name or send a Play Store link. Example: !apk whatsapp');

      // A Play Store link carries the app id, e.g. ...details?id=com.whatsapp
      const pkg = text.match(/play\.google\.com\/store\/apps\/details\?[^\s]*?\bid=([\w.]+)/i)?.[1];
      const query = pkg || text.trim();

      try {
        const { res } = await safeFetch(
          `https://ws75.aptoide.com/api/7/apps/search?query=${encodeURIComponent(query)}&limit=5`
        );
        if (!res.ok) throw new Error('search failed');
        const list = (await res.json())?.datalist?.list || [];
        const app = (pkg && list.find((a) => a.package === pkg)) || list[0];
        if (!app?.file?.path) return reply('❌ No app found with that name.');

        const size = Number(app.file.filesize || app.size || 0);
        const info =
          `📱 *${app.name}*\n📦 ${app.package}\n🏷️ Version ${app.file.vername || '?'}${size ? `\n💾 ${mb(size)}` : ''}`;

        if (size > MAX_FILE) {
          return reply(`${info}\n\n❌ Too big to send here. Download it yourself:\n${app.file.path}`);
        }
        await reply(`⏳ Downloading *${app.name}*...`);
        const buffer = await fetchBuffer(app.file.path, MAX_FILE);
        await sock.sendMessage(
          from,
          {
            document: buffer,
            mimetype: 'application/vnd.android.package-archive',
            fileName: `${app.name.replace(/[^\w.-]+/g, '_')}.apk`,
            caption: `${info}\n\nOnly install apps you trust.`,
          },
          { quoted: msg }
        );
      } catch (err) {
        if (err.message === 'TOOBIG') return reply(`❌ That app is bigger than ${mb(MAX_FILE)}.`);
        await reply('❌ Could not get that app right now.');
      }
    },
  },
  {
    name: 'img',
    category: 'DOWNLOADER',
    aliases: ['image'],
    description: 'Search free images. Example: !img sunset beach',
    async run({ sock, msg, from, text, reply }) {
      if (!text) return reply('Type what to look for. Example: !img sunset beach');
      try {
        const { res } = await safeFetch(
          `https://api.openverse.org/v1/images/?q=${encodeURIComponent(text)}&page_size=10&mature=false`,
          { headers: { 'User-Agent': 'VipperMD-Bot/1.0' } }
        );
        if (!res.ok) throw new Error('search failed');
        const results = (await res.json())?.results || [];
        if (!results.length) return reply('❌ No images found.');

        let sent = 0;
        for (const r of results) {
          if (sent === 3) break;
          try {
            const image = await fetchBuffer(r.thumbnail || r.url, MAX_IMAGE);
            const credit = [r.title, r.creator ? `by ${r.creator}` : '', r.license ? `(${String(r.license).toUpperCase()})` : '']
              .filter(Boolean)
              .join(' ');
            await sock.sendMessage(from, { image, caption: cut(credit, 200) }, { quoted: msg });
            sent++;
          } catch {
            /* this picture would not load, try the next one */
          }
        }
        if (!sent) await reply('❌ Found images but could not load them. Try again.');
      } catch {
        await reply('❌ Could not search images right now.');
      }
    },
  },
  {
    name: 'yts',
    category: 'DOWNLOADER',
    description: 'Search YouTube. Example: !yts afrobeats mix',
    async run({ text, config, reply }) {
      if (!text) return reply('Type what to search for. Example: !yts afrobeats mix');
      try {
        const html = await getText(
          `https://www.youtube.com/results?search_query=${encodeURIComponent(text)}&hl=en`,
          { Cookie: 'CONSENT=YES+1' }
        );
        const raw = html.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/)?.[1];
        if (!raw) throw new Error('no data');
        const sections =
          JSON.parse(raw)?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
        const videos = sections
          .flatMap((s) => s.itemSectionRenderer?.contents || [])
          .map((c) => c.videoRenderer)
          .filter(Boolean)
          .slice(0, 6);
        if (!videos.length) return reply('❌ No videos found.');

        const lines = videos.map((v, i) => {
          const title = v.title?.runs?.map((r) => r.text).join('') || 'Untitled';
          const channel = v.ownerText?.runs?.[0]?.text || '';
          const details = [v.lengthText?.simpleText, v.viewCountText?.simpleText, v.publishedTimeText?.simpleText]
            .filter(Boolean)
            .join(' • ');
          return `${i + 1}. *${cut(title, 80)}*\n${channel}${details ? ` | ${details}` : ''}\nhttps://youtu.be/${v.videoId}`;
        });
        await reply(`▶️ *YouTube: ${text}*\n\n${lines.join('\n\n')}\n\nTo download, use ${config.prefix}play <title> or ${config.prefix}ytmp4 <link>`);
      } catch {
        await reply('❌ Could not search YouTube right now.');
      }
    },
  },
];
