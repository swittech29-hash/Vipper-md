import { getSettings, updateSettings } from '../lib/settings.js';

export default {
  name: 'ghostview',
  aliases: ['gview'],
  category: 'OWNER',
  description: 'Silently view statuses and get notified before they expire',
  owner: true,
  async run({ sessionId, args, reply }) {
    const sub = (args[0] || '').toLowerCase();
    const current = !!getSettings(sessionId).ghostView;

    if (sub === 'on') {
      await updateSettings({ ghostView: true }, sessionId);
      return reply(
        '👻 *Ghost view is ON.*\nStatuses are viewed silently. You will get a message here when one is viewed, and a reminder about 1 hour before it disappears.'
      );
    }

    if (sub === 'off') {
      await updateSettings({ ghostView: false, ghostViewPending: [] }, sessionId);
      return reply('👻 *Ghost view is OFF.*');
    }

    return reply(`👻 Ghost view is *${current ? 'ON' : 'OFF'}*.\nUse: ghostview on | ghostview off`);
  },
};
