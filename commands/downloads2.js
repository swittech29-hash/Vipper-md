// ---------- Helpers ----------

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const MAX_FILE = 50 * 1024 * 1024; // biggest file the bot will download and send (50 MB)
const MAX_IMAGE = 8 * 1024 * 1024;

const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

async function getText(url, headers = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', ...headers },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.text();
}

// Downloads a file into memory, but stops as soon as it is bigger than maxBytes
async function fetchBuffer(url, maxBytes, headers = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, ...headers },
    redirect: 'follow',
    signal: AbortSignal.timeout(120000),
  });
  const tooBig = () => Object.assign(new Error('TOOBIG'), { size: Number(res.headers.get('content-length') || 0) });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  if (Number(res.headers.get('content-length') || 0) > maxBytes) {
    res.body?.cancel().catch(() => {});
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
  return Buffer.concat(chunks);
}

// ---------- Commands ----------

export default [
  {
    name: 'gitclone',
    category: 'DOWNLOADER',
    description: 'Download a GitHub repo as a zip. Example: !gitclone https://github.com/user/repo',
    async run({ sock, msg, from, text, reply }) {
      const m = text.match(/github\.com\/([^/\s]+)\/([^/\s#?]+)/i);
      if (!m) return reply('Send a GitHub repo link. Example: !gitclone https://github.com/user/repo');
      const owner = m[1];
      const repo = m[2].replace(/\.git$/i, '');
      try {
        await reply(`⏳ Getting *${owner}/${repo}*...`);
        const buffer = await fetchBuffer(`https://api.github.com/repos/${owner}/${repo}/zipball`, MAX_FILE, {
          'User-Agent': 'VipperMD-Bot',
          Accept: 'application/vnd.github+json',
        });
        await sock.sendMessage(
          from,
          { document: buffer, mimetype: 'application/zip', fileName: `${repo}.zip`, caption: `📦 ${owner}/${repo}` },
          { quoted: msg }
        );
      } catch (err) {
        if (err.message === 'TOOBIG') return reply(`❌ That repo is bigger than ${mb(MAX_FILE)}.`);
        if (err.status === 404) return reply('❌ Repo not found. It may be private or the link is wrong.');
        await reply('❌ Could not download that repo right now.');
      }
    },
  },
  {
    name: 'mediafire',
    category: 'DOWNLOADER',
    description: 'Download a MediaFire file. Example: !mediafire https://www.mediafire.com/file/...',
    async run({ sock, msg, from, text, reply }) {
      const link = text.match(/https?:\/\/(?:www\.)?mediafire\.com\/\S+/i)?.[0];
      if (!link) return reply('Send a MediaFire link. Example: !mediafire https://www.mediafire.com/file/...');
      try {
        const html = await getText(link);
        const tag = html.match(/<a[^>]*id="downloadButton"[^>]*>/)?.[0] || '';
        const scrambled = tag.match(/data-scrambled-url="([^"]+)"/)?.[1];
        const direct = scrambled
          ? Buffer.from(scrambled, 'base64').toString('utf8')
          : tag.match(/href="([^"]+)"/)?.[1];
        if (!direct || !/^https?:\/\//.test(direct)) return reply('❌ Could not find the download link on that page.');

        await reply('⏳ Downloading...');
        const buffer = await fetchBuffer(direct, MAX_FILE);
        const fileName = decodeURIComponent(new URL(direct).pathname.split('/').pop() || 'file').slice(0, 100);
        await sock.sendMessage(
          from,
          { document: buffer, mimetype: 'application/octet-stream', fileName, caption: `📁 ${fileName} (${mb(buffer.length)})` },
          { quoted: msg }
        );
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
    description: 'Download an Android app (APK). Example: !apk whatsapp',
    async run({ sock, msg, from, text, reply }) {
      if (!text) return reply('Type an app name. Example: !apk whatsapp');
      try {
        const res = await fetch(
          `https://ws75.aptoide.com/api/7/apps/search?query=${encodeURIComponent(text)}&limit=1`,
          { signal: AbortSignal.timeout(20000) }
        );
        if (!res.ok) throw new Error('search failed');
        const app = (await res.json())?.datalist?.list?.[0];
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
        const res = await fetch(
          `https://api.openverse.org/v1/images/?q=${encodeURIComponent(text)}&page_size=10&mature=false`,
          { headers: { 'User-Agent': 'VipperMD-Bot/1.0' }, signal: AbortSignal.timeout(20000) }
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
