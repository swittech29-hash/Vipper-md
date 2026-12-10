import fs from 'fs';
import { fileURLToPath } from 'url';
import { resolveChannel } from '../lib/channel.js';

const imagePath = fileURLToPath(new URL('../menu.jpg', import.meta.url));
const image = fs.existsSync(imagePath) ? fs.readFileSync(imagePath) : null;

export default {
  name: 'repo',
  aliases: ['sc', 'script'],
  category: 'GITHUB',
  description: 'Show bot repository info',
  async run({ sock, msg, from, config }) {
    const OWNER_REPO = 'swittech29-hash/Vipper-md';
    const URL = `https://github.com/${OWNER_REPO}`;
    const botName = config.botName || 'SWIFT MD';
    const DESC = `Official ${botName} repo. Star ⭐ and fork 🍴 it!`;
    const FOOTER = "SWIFT TECH, don't forget to fork and star the repo.";

    let caption;
    try {
      const res = await fetch(`https://api.github.com/repos/${OWNER_REPO}`, {
        headers: { 'User-Agent': 'swift-md-bot' },
      });
      if (!res.ok) throw new Error(`GitHub API ${res.status}`);
      const d = await res.json();

      const size = (d.size / 1024).toFixed(2);
      const t = new Date(d.pushed_at || d.updated_at);
      const p = (n) => String(n).padStart(2, '0');
      const updated =
        `${p(t.getDate())}/${p(t.getMonth() + 1)}/${String(t.getFullYear()).slice(2)}` +
        ` - ${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())}`;

      caption =
        `🔷 *BOT REPO INFO.*\n\n` +
        `🔶 *Name* : ${botName}\n` +
        `🔶 *Watchers* : ${d.subscribers_count ?? d.watchers_count}\n` +
        `🔶 *Size* : ${size} MB\n` +
        `🔶 *Last Updated* : ${updated}\n\n` +
        `🔷 *Forks* : ${d.forks_count}\n` +
        `🔷 *Stars* : ${d.stargazers_count}\n` +
        `🔷 *Desc* : _${DESC}_\n\n` +
        `${FOOTER}\n\n` +
        `🔗 ${URL}`;
    } catch {
      caption = `❌ Could not fetch repo info.\n\n🔗 ${URL}`;
    }

    const channel = process.env.CHANNEL_JID
      ? { jid: process.env.CHANNEL_JID, name: process.env.CHANNEL_NAME || 'Channel' }
      : await resolveChannel(sock).catch(() => null);

    const contextInfo = channel
      ? {
          forwardingScore: 999,
          isForwarded: true,
          forwardedNewsletterMessageInfo: {
            newsletterJid: channel.jid,
            newsletterName: channel.name,
            serverMessageId: -1,
          },
        }
      : undefined;

    await sock.sendMessage(
      from,
      image ? { image, caption, contextInfo } : { text: caption, contextInfo },
      { quoted: msg }
    );
  },
};