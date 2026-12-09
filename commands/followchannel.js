import { resolveChannel, CHANNEL_CODE } from '../lib/channel.js';
import { updateSettings } from '../lib/settings.js';

export default {
  name: 'followchannel',
  aliases: ['fc'],
  category: 'SETTINGS',
  description: 'Follow our channel (shows the reason if it fails)',
  owner: true,
  async run({ sock, reply }) {
    try {
      const ch = await resolveChannel(sock);
      await sock.newsletterFollow(ch.jid);
      await updateSettings({ followedChannel: CHANNEL_CODE });
      return reply(`✅ Now following *${ch.name}*.`);
    } catch (err) {
      const msg = String(err?.message || err);
      if (/already|409|subscribed/i.test(msg)) {
        await updateSettings({ followedChannel: CHANNEL_CODE });
        return reply('✅ This number already follows the channel.');
      }
      return reply(`❌ Could not follow the channel.\n\nReason: ${msg}`);
    }
  },
};
